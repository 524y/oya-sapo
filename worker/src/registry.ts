import type { MissingItem } from "@oya-sapo/protocol";
import { DurableObject } from "cloudflare:workers";
import { generateDeviceToken, generatePairingCode, hash } from "./credentials.ts";
import type { Env } from "./env.ts";
import { log } from "./log.ts";

const CODE_TTL = 10 * 60_000;
const MAX_CODE_FAILURES = 5;

export interface Device {
  id: string;
  name: string;
  /** 要求した子が、この端末を使用できるようになった時刻 */
  addedAt: number;
  lastSeenAt: number | null;
  /** 端末で不足している設定。端末が一度も報告していない場合は null。 */
  missing: MissingItem[] | null;
  /** この端末を使用できる、ほかの子のメールアドレス */
  sharedWith: string[];
}

export interface IssuedCode {
  code: string;
  expiresAt: number;
}

/** pair は親アプリに入力するコード、share は別の子の閲覧ページに入力するコード。 */
type CodeKind = "pair" | "share";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_seen_at INTEGER,
  missing TEXT
);
CREATE TABLE IF NOT EXISTS device_viewers (
  device_id TEXT NOT NULL,
  email TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, email)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS device_viewers_email ON device_viewers (email);
CREATE TABLE IF NOT EXISTS codes (
  code_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  email TEXT NOT NULL,
  device_id TEXT,
  expires_at INTEGER NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * 端末と、端末を使用できる子を管理する。全体で1つだけ生成する。
 *
 * 子の権限は、このクラスの device_viewers だけで判定する。子の操作のメソッドは、必ずメールアドレスを
 * 受け取り、使用できない端末については、存在しない端末と同じ結果を返す。
 */
export class Registry extends DurableObject<Env> {
  private readonly sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(SCHEMA);
  }

  // --- コード ---

  issuePairingCode(email: string): Promise<IssuedCode> {
    return this.issueCode("pair", email, null);
  }

  /** 端末を別の子と共有するためのコードを発行する。 */
  async issueShareCode(email: string, deviceId: string): Promise<IssuedCode | null> {
    return this.hasDevice(email, deviceId) ? this.issueCode("share", email, deviceId) : null;
  }

  /**
   * 親アプリに入力されたコードで、発行した子に端末を追加する。
   *
   * token が登録済みの端末のものである場合は、その端末を使用できる子を増やし、同じトークンを返す。
   * コードが無効な場合は、理由(誤り、期限切れ、失効)を区別せずに null を返す。
   */
  async redeemPairingCode(
    code: string, name: string, token: string | null,
  ): Promise<{ deviceId: string; token: string } | null> {
    const newToken = generateDeviceToken();
    const [codeHash, tokenHash, newTokenHash] = await Promise.all([hash(code), token && hash(token), hash(newToken)]);
    const issued = this.takeCode("pair", codeHash);
    if (!issued) return null;
    const existing = tokenHash && this.findByToken(tokenHash);
    if (existing) {
      this.link(existing, issued.email);
      return { deviceId: existing, token: token! };
    }
    const deviceId = crypto.randomUUID();
    this.sql.exec("INSERT INTO devices (id, name, token_hash) VALUES (?, ?, ?)", deviceId, name, newTokenHash);
    log("device_registered", { deviceId });
    this.link(deviceId, issued.email);
    return { deviceId, token: newToken };
  }

  /** 別の子が発行した共有のコードで、端末を使用できるようにする。 */
  async redeemShareCode(email: string, code: string): Promise<{ id: string; name: string } | null> {
    const issued = this.takeCode("share", await hash(code));
    // 発行した子が、発行と同時に端末を使用できなくなった場合は、共有しない。
    const name = issued?.device_id && this.deviceName(issued.email, issued.device_id);
    if (!name) return null;
    this.link(issued.device_id!, email);
    return { id: issued.device_id!, name };
  }

  private async issueCode(kind: CodeKind, email: string, deviceId: string | null): Promise<IssuedCode> {
    const code = generatePairingCode();
    const codeHash = await hash(code);
    const expiresAt = Date.now() + CODE_TTL;
    // 有効なコードは、子と用途ごとに1件とする。共有のコードは端末ごとに1件とする。
    this.sql.exec("DELETE FROM codes WHERE kind = ? AND email = ? AND device_id IS ?", kind, email, deviceId);
    this.sql.exec(
      "INSERT INTO codes (code_hash, kind, email, device_id, expires_at) VALUES (?, ?, ?, ?, ?)",
      codeHash, kind, email, deviceId, expiresAt,
    );
    log("code_issued", { kind });
    return { code, expiresAt };
  }

  /**
   * 有効なコードを使用済みにして返す。
   *
   * 誤ったコードは、どの子が発行したコードを入力しようとしたものかを特定できない。総当たりを防ぐため、
   * 同じ用途の有効なコードすべてに失敗を記録する。
   */
  private takeCode(kind: CodeKind, codeHash: string): { email: string; device_id: string | null } | null {
    this.sql.exec("DELETE FROM codes WHERE expires_at <= ?", Date.now());
    const row = this.sql
      .exec<{ email: string; device_id: string | null }>(
        "DELETE FROM codes WHERE code_hash = ? AND kind = ? RETURNING email, device_id", codeHash, kind,
      )
      .toArray()[0];
    if (row) return row;
    this.sql.exec("UPDATE codes SET failed_attempts = failed_attempts + 1 WHERE kind = ?", kind);
    const locked = this.sql.exec("DELETE FROM codes WHERE failed_attempts >= ?", MAX_CODE_FAILURES);
    if (locked.rowsWritten > 0) log("code_locked", { kind });
    return null;
  }

  // --- 子の操作 ---

  listDevices(email: string): Device[] {
    const others = this.sql
      .exec<{ device_id: string; email: string }>(
        `SELECT device_id, email FROM device_viewers
         WHERE email != ?1 AND device_id IN (SELECT device_id FROM device_viewers WHERE email = ?1)
         ORDER BY added_at`,
        email,
      )
      .toArray();
    return this.sql
      .exec<{ id: string; name: string; added_at: number; last_seen_at: number | null; missing: string | null }>(
        `SELECT id, name, added_at, last_seen_at, missing FROM devices
         JOIN device_viewers ON device_id = id WHERE email = ? ORDER BY added_at, id`,
        email,
      )
      .toArray()
      .map((row) => ({
        id: row.id, name: row.name, addedAt: row.added_at, lastSeenAt: row.last_seen_at,
        missing: row.missing === null ? null : (JSON.parse(row.missing) as MissingItem[]),
        sharedWith: others.filter((other) => other.device_id === row.id).map((other) => other.email),
      }));
  }

  hasDevice(email: string, deviceId: string): boolean {
    return this.deviceName(email, deviceId) !== null;
  }

  /** 子が使用できる端末の名前を返す。使用できない場合は null を返す。 */
  deviceName(email: string, deviceId: string): string | null {
    return (
      this.sql
        .exec<{ name: string }>(
          "SELECT name FROM devices JOIN device_viewers ON device_id = id WHERE id = ? AND email = ?", deviceId, email,
        )
        .toArray()[0]?.name ?? null
    );
  }

  renameDevice(email: string, deviceId: string, name: string): boolean {
    if (!this.hasDevice(email, deviceId)) return false;
    this.sql.exec("UPDATE devices SET name = ? WHERE id = ?", name, deviceId);
    return true;
  }

  /**
   * target の子が端末を使用できないようにする。自分のほか、同じ端末を共有している子も指定できる。
   * 使用できる子がいなくなった場合は、端末の登録を削除する。
   * 呼び出し元は、続けて CallRoom の removeViewer で接続と通話を終了する。
   */
  removeViewer(email: string, deviceId: string, target: string): { deviceDeleted: boolean } | null {
    if (!this.hasDevice(email, deviceId) || !this.hasDevice(target, deviceId)) return null;
    this.sql.exec("DELETE FROM device_viewers WHERE device_id = ? AND email = ?", deviceId, target);
    this.sql.exec("DELETE FROM codes WHERE device_id = ? AND email = ?", deviceId, target);
    log("viewer_removed", { deviceId });
    const { count } = this.sql
      .exec<{ count: number }>("SELECT COUNT(*) AS count FROM device_viewers WHERE device_id = ?", deviceId).one();
    if (count > 0) return { deviceDeleted: false };
    this.sql.exec("DELETE FROM devices WHERE id = ?", deviceId);
    log("device_deleted", { deviceId });
    return { deviceDeleted: true };
  }

  private link(deviceId: string, email: string): void {
    this.sql.exec(
      `INSERT INTO device_viewers (device_id, email, added_at) VALUES (?, ?, ?)
       ON CONFLICT (device_id, email) DO UPDATE SET added_at = excluded.added_at`,
      deviceId, email, Date.now(),
    );
    log("viewer_added", { deviceId });
  }

  // --- 端末 ---

  /** 端末トークンを検証し、端末の ID を返す。接続の時刻も記録する。 */
  async connectDevice(token: string): Promise<string | null> {
    const deviceId = this.findByToken(await hash(token));
    if (deviceId) this.sql.exec("UPDATE devices SET last_seen_at = ? WHERE id = ?", Date.now(), deviceId);
    return deviceId;
  }

  saveMissing(deviceId: string, missing: MissingItem[]): void {
    this.sql.exec("UPDATE devices SET missing = ? WHERE id = ?", JSON.stringify(missing), deviceId);
  }

  private findByToken(tokenHash: string): string | null {
    return this.sql
      .exec<{ id: string }>("SELECT id FROM devices WHERE token_hash = ?", tokenHash)
      .toArray()[0]?.id ?? null;
  }
}
