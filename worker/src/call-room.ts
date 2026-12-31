import {
  CLOSE_EXPIRED,
  CLOSE_REPLACED,
  CLOSE_REVOKED,
  encodeMessage,
  keepsStandby,
  parseMessage,
  PING,
  PONG,
  type EndReason,
  type IceServer,
  type Message,
  type MessageFrom,
  type MessageOf,
  type MissingItem,
} from "@oya-sapo/protocol";
import { DurableObject } from "cloudflare:workers";
import {
  checkTime,
  confirmContinue,
  createCall,
  endCall,
  nextDeadline,
  reportIce,
  reportSockets,
  type Call,
  type Party,
} from "./call.ts";
import { REGISTRY_NAME, type Env } from "./env.ts";
import { errorName, log } from "./log.ts";
import { generateIceServers, STUN_ONLY, TurnError } from "./turn.ts";

/**
 * クライアントは30秒ごとに ping を送信する。ブラウザが背面のタイマーを1分間隔まで
 * 遅らせる場合があるため、余裕を持たせる。
 */
const ALIVE_WINDOW = 150_000;
/** 端末が最後に報告した、不足している設定を保存するキー */
const MISSING_KEY = "missing";

/** Worker が認証した子のメールアドレスを渡すヘッダー */
export const VIEWER_HEADER = "X-Oya-Sapo-Viewer";
/** 子のログインの有効期限(Unix 時間、ミリ秒)を渡すヘッダー */
export const VIEWER_EXPIRES_HEADER = "X-Oya-Sapo-Viewer-Expires";
/** Worker が認証した親の端末の ID を渡すヘッダー */
export const DEVICE_HEADER = "X-Oya-Sapo-Device";

interface DeviceSocket {
  role: "device";
  deviceId: string;
  callId: string | null;
  connectedAt: number;
}
interface ViewerSocket {
  role: "viewer";
  email: string;
  /** ログインの有効期限。この項目がない以前の版の接続は、期限切れとして扱う。 */
  expiresAt?: number;
  standbySince: number | null;
  callId: string | null;
  /**
   * この接続から最後にメッセージを受信した通話。callId と異なる場合は、ページが call.started を
   * 受信したことを確認できていない。切断を検知できずに残った接続を特定するために使用する。
   */
  confirmedCallId?: string;
  /** 待機を維持したまま終了した、直前の通話。復帰を要求したページの古い接続を特定するために使用する。 */
  previousCallId?: string;
  connectedAt: number;
}
type SocketInfo = DeviceSocket | ViewerSocket;

type SnapshotColumn = "device_screen" | "device_audio" | "viewer_audio";

type CallRow = {
  id: string;
  device_id: string;
  viewer_email: string;
  state: Call["state"];
  started_at: number;
  ended_at: number | null;
  end_reason: EndReason | null;
  device_ice_lost: number;
  viewer_ice_lost: number;
  reconnecting_since: number | null;
  orphaned_since: number | null;
  next_confirm_at: number;
  confirm_deadline: number | null;
} & Record<SnapshotColumn, string | null>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS viewers (
  email TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  last_standby_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  viewer_email TEXT NOT NULL,
  state TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  device_ice_lost INTEGER NOT NULL,
  viewer_ice_lost INTEGER NOT NULL,
  reconnecting_since INTEGER,
  orphaned_since INTEGER,
  next_confirm_at INTEGER NOT NULL,
  confirm_deadline INTEGER,
  device_screen TEXT,
  device_audio TEXT,
  viewer_audio TEXT
);
CREATE INDEX IF NOT EXISTS calls_active ON calls (state) WHERE state != 'ended';
`;

/**
 * 1台の親の端末の、待機と通話を管理する。端末ごとに、端末の ID を名前として生成する。
 *
 * 接続できるかどうかは、Worker が Registry で確認してから転送する。
 */
export class CallRoom extends DurableObject<Env> {
  private readonly sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(SCHEMA);
    // 休止から復帰させずに死活確認へ応答する。
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /**
   * Registry で端末を使用できなくなった子の、接続と通話を終了する。Worker から RPC で呼び出す。
   * deviceDeleted が true の場合は、親の端末の接続も終了し、保存した情報を削除する。
   */
  async removeViewer(email: string, deviceDeleted: boolean): Promise<void> {
    const call = this.activeCall();
    if (call && (deviceDeleted || call.viewerEmail === email)) await this.finish(call, "device_revoked");
    for (const [ws, info] of this.sockets()) {
      if (info.role === "device" ? deviceDeleted : info.email === email) this.close(ws, CLOSE_REVOKED, "revoked");
    }
    this.sql.exec("DELETE FROM viewers WHERE email = ?", email);
    if (deviceDeleted) {
      this.sql.exec("DELETE FROM calls");
      this.ctx.storage.kv.delete(MISSING_KEY);
    }
    this.notifyPresence();
  }

  // --- WebSocket ---

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 426, headers: { Upgrade: "websocket" } });
    }
    const viewerEmail = request.headers.get(VIEWER_HEADER);
    if (viewerEmail) return this.acceptViewer(viewerEmail, Number(request.headers.get(VIEWER_EXPIRES_HEADER)));
    const deviceId = request.headers.get(DEVICE_HEADER);
    return deviceId ? this.acceptDevice(deviceId) : new Response(null, { status: 403 });
  }

  private async acceptViewer(email: string, expiresAt: number): Promise<Response> {
    const response = this.accept({
      role: "viewer", email, expiresAt, standbySince: null, callId: null, connectedAt: Date.now(),
    });
    await this.schedule();
    return response;
  }

  private async acceptDevice(deviceId: string): Promise<Response> {
    // 回線の切り替えなどで残った古い接続を閉じる。通話への復帰は call.resume で行う。
    for (const [ws] of this.sockets("device")) this.close(ws, CLOSE_REPLACED, "replaced");
    this.closeExpiredViewers();
    await this.updateSockets();
    const response = this.accept({ role: "device", deviceId, callId: null, connectedAt: Date.now() });
    this.notifyPresence();
    return response;
  }

  private accept(info: SocketInfo): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [info.role]);
    server.serializeAttachment(info);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const info = ws.deserializeAttachment() as SocketInfo;
    if (info.role === "viewer" && mustClose(info)) return this.close(ws, CLOSE_EXPIRED, "expired");
    const parsed = parseMessage(typeof data === "string" ? data : "", [info.role]);
    if (!parsed.ok) {
      this.send(ws, { type: "error", code: parsed.code });
      return;
    }
    const message = parsed.message;
    if (info.role === "device") {
      if (message.type === "call.start") return this.startCall(ws, info);
      if (message.type === "device.status") return this.updateDeviceStatus(info.deviceId, message);
    } else if (message.type === "viewer.standby") {
      return this.setStandby(ws, info, message.active, message.displayName);
    }
    if (!("callId" in message)) return;
    if (message.type === "call.resume") return this.resume(ws, info, message.callId);

    const call = this.activeCall();
    if (!call || call.id !== message.callId || info.callId !== call.id) {
      const ended = this.findCall(message.callId, info);
      this.send(
        ws,
        ended?.state === "ended"
          ? { type: "call.ended", callId: ended.id, reason: ended.endReason ?? "not_found" }
          : { type: "error", code: "not_in_call", callId: message.callId },
      );
      return;
    }
    if (info.role === "viewer" && info.confirmedCallId !== call.id) {
      ws.serializeAttachment({ ...info, confirmedCallId: call.id });
    }
    await this.handleCallMessage(call, info.role, message);
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.close(ws, code, reason);
    await this.handleDisconnect(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const info = ws.deserializeAttachment() as SocketInfo;
    await this.updateSockets(ws);
    if (info.role === "viewer" && info.standbySince !== null) this.notifyPresence(ws);
  }

  /**
   * ログインの有効期限が切れた子の接続を閉じる。Access は接続時にだけログインを確認するため、
   * 閉じない場合は、期限が切れた後も待機と通話を続けられる。
   *
   * @return 閉じた接続がある場合は true
   */
  private closeExpiredViewers(): boolean {
    const expired = this.sockets("viewer").filter(([, info]) => mustClose(info));
    for (const [ws] of expired) this.close(ws, CLOSE_EXPIRED, "expired");
    return expired.length > 0;
  }

  // --- 待機 ---

  private async setStandby(
    ws: WebSocket, info: ViewerSocket, active: boolean, displayName: string | undefined,
  ): Promise<void> {
    if (active) {
      const now = Date.now();
      this.sql.exec(
        `INSERT INTO viewers (email, display_name, last_standby_at) VALUES (?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET display_name = excluded.display_name, last_standby_at = excluded.last_standby_at`,
        info.email, displayName ?? defaultDisplayName(info.email), now,
      );
      ws.serializeAttachment({ ...info, standbySince: info.standbySince ?? now });
      this.releaseStandby(info.email, ws);
      const call = this.activeCall();
      if (call?.viewerEmail === info.email && info.callId !== call.id && !this.hasConfirmedViewer(call)) {
        const old = this.participant(call, "viewer");
        await this.finish(call, "viewer_restarted");
        if (old) this.close(old, CLOSE_REPLACED, "replaced");
        return;
      }
    } else {
      ws.serializeAttachment({ ...info, standbySince: null });
    }
    this.notifyPresence();
  }

  /**
   * 子のページが通話に参加しているかどうか。次の場合は false を返す。呼び出し元は前の通話を終了し、
   * 親アプリは続けて届く viewer.presence を受けて、新しいページに自動で接続し直す。
   *
   * - 通話中のページを再読み込みし、WebRTC の接続が失われた場合。
   * - 切断を検知できずに残った接続に、通話を割り当てた場合。閲覧ページは call.started を
   *   受信するとすぐに audio.state を送信するため、応答がない接続は切断されているとみなす。
   *
   * 応答したページは、接続の途中(connecting)でも通話を続けられるため、true を返す。
   */
  private hasConfirmedViewer(call: Call): boolean {
    return this.sockets("viewer").some(([, info]) => info.callId === call.id && info.confirmedCallId === call.id);
  }

  /**
   * 待機を1人につき1接続に限定する。別のページの待機や、切断を検知できずに残った接続が
   * あると、通話の終了後に親アプリが自動で再び接続するためである。
   */
  private releaseStandby(email: string, except?: WebSocket): void {
    for (const [ws, info] of this.sockets("viewer")) {
      if (ws === except || info.email !== email || info.standbySince === null || info.callId !== null) continue;
      ws.serializeAttachment({ ...info, standbySince: null });
      this.close(ws, CLOSE_REPLACED, "replaced");
    }
  }

  /** 最後に待機を始めた子を選択する。応答が途絶えた接続と、ログインの期限が切れた接続は対象にしない。 */
  private standbyViewer(except?: WebSocket): [WebSocket, ViewerSocket] | undefined {
    const now = Date.now();
    return this.sockets("viewer")
      .filter(([ws, info]) => {
        const lastSeen = Math.max(
          info.connectedAt,
          info.standbySince ?? 0,
          this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0,
        );
        return ws !== except && info.standbySince !== null && !isExpired(info) && now - lastSeen < ALIVE_WINDOW;
      })
      .sort(([, a], [, b]) => b.standbySince! - a.standbySince!)[0];
  }

  private notifyPresence(except?: WebSocket): void {
    const viewer = this.standbyViewer(except);
    const call = this.activeCall();
    const email = call?.viewerEmail ?? viewer?.[1].email;
    const displayName = email ? this.displayName(email) : this.lastDisplayName();
    for (const [ws] of this.sockets("device")) {
      this.send(ws, { type: "viewer.presence", standby: viewer !== undefined, displayName, busy: false });
    }
  }

  private displayName(email: string): string {
    return (
      this.sql
        .exec<{ display_name: string }>("SELECT display_name FROM viewers WHERE email = ?", email)
        .toArray()[0]?.display_name ?? defaultDisplayName(email)
    );
  }

  private lastDisplayName(): string | null {
    return (
      this.sql
        .exec<{ display_name: string }>("SELECT display_name FROM viewers ORDER BY last_standby_at DESC LIMIT 1")
        .toArray()[0]?.display_name ?? null
    );
  }

  // --- 端末の状態 ---

  /** 親アプリは再接続後の call.resume より先に送信するため、接続に通話が割り当てられていない場合も転送する。 */
  private async updateDeviceStatus(deviceId: string, message: MessageOf<"device.status">): Promise<void> {
    this.ctx.storage.kv.put(MISSING_KEY, message.missing);
    const call = this.activeCall();
    if (call) this.sendTo(call, "viewer", message);
    // 端末の一覧に表示するために、Registry にも保存する。失敗しても、通話には影響しない。
    try {
      await this.registry().saveMissing(deviceId, message.missing);
    } catch (error) {
      log("device_status_not_saved", { deviceId, errorName: errorName(error) });
    }
  }

  /** 通話を開始または復帰した子に、保存した端末の状態を送信する。 */
  private sendDeviceStatus(call: Call): void {
    const missing = this.ctx.storage.kv.get<MissingItem[]>(MISSING_KEY);
    if (missing) this.sendTo(call, "viewer", { type: "device.status", missing });
  }

  // --- 通話 ---

  private async startCall(ws: WebSocket, info: DeviceSocket): Promise<void> {
    const existing = this.activeCall();
    if (existing) {
      if (info.callId === existing.id) return; // 重複した要求
      // 親がアプリを開き直した場合は、待機を維持したまま新しい通話に置き換える。
      await this.finish(existing, "device_restarted");
    }
    const viewer = this.standbyViewer();
    if (!viewer) {
      this.send(ws, { type: "error", code: "viewer_unavailable" });
      return;
    }
    const [viewerSocket, viewerInfo] = viewer;
    const call = createCall(crypto.randomUUID(), info.deviceId, viewerInfo.email, Date.now());
    ws.serializeAttachment({ ...info, callId: call.id });
    viewerSocket.serializeAttachment({ ...viewerInfo, callId: call.id });
    await this.save(call);
    log("call_started", { callId: call.id, deviceId: call.deviceId });
    this.notifyPresence();

    // 接続の確認の直後に解除された場合に備えて、子が端末を使用できることを、通話を始める前にもう一度確認する。
    const [iceServers, deviceName] = await Promise.all([
      this.issueIceServers(call.id), this.registry().deviceName(call.viewerEmail, call.deviceId),
    ]);
    // 認証情報の取得中に通話が終了した場合は、開始を通知しない。
    if (this.activeCall()?.id !== call.id) return;
    if (deviceName === null) return this.removeViewer(call.viewerEmail, false);
    this.sendTo(call, "device", {
      type: "call.started", callId: call.id, iceServers: iceServers.device, peerName: this.displayName(call.viewerEmail),
    });
    this.sendTo(call, "viewer", {
      type: "call.started", callId: call.id, iceServers: iceServers.viewer, peerName: deviceName,
    });
    this.sendDeviceStatus(call);
    if (iceServers.fallback) {
      this.sendTo(call, "viewer", { type: "error", callId: call.id, code: "turn_unavailable" });
    }
  }

  private async issueIceServers(
    callId: string,
  ): Promise<{ device: IceServer[]; viewer: IceServer[]; fallback: boolean }> {
    try {
      const [device, viewer] = await Promise.all([this.createIceServers(), this.createIceServers()]);
      return { device, viewer, fallback: false };
    } catch (error) {
      // 直接通信で接続できる可能性があるため、通話を中止せずに STUN だけで続ける。
      log("turn_unavailable", {
        callId,
        errorName: errorName(error),
        ...(error instanceof TurnError && error.status !== undefined ? { status: error.status } : {}),
      });
      return { device: STUN_ONLY, viewer: STUN_ONLY, fallback: true };
    }
  }

  protected createIceServers(): Promise<IceServer[]> {
    return generateIceServers(this.env);
  }

  private async handleCallMessage(
    call: Call, party: Party, message: MessageFrom<"device" | "viewer">,
  ): Promise<void> {
    const peer = party === "device" ? "viewer" : "device";
    switch (message.type) {
      case "call.end":
        return this.finish(call, party === "device" ? "ended_by_device" : "ended_by_viewer");
      case "call.state": {
        const next = reportIce(call, party, message.state === "connected", Date.now());
        if (next.state !== call.state) log("call_state", { callId: call.id, state: next.state });
        return this.save(next);
      }
      case "call.continue":
        return this.save(confirmContinue(call));
      case "screen.state":
        this.saveSnapshot(call.id, "device_screen", message);
        break;
      case "audio.state":
        this.saveSnapshot(call.id, party === "device" ? "device_audio" : "viewer_audio", message);
        break;
      default:
        break;
    }
    this.sendTo(call, peer, message);
  }

  private async resume(ws: WebSocket, info: SocketInfo, callId: string): Promise<void> {
    const call = this.findCall(callId, info);
    if (!call || call.state === "ended") {
      // 子の切断を検知する前に親がアプリを開き直すと、新しい通話が子の古い接続に割り当てられる。
      // 古い接続を閉じ、続けて届く viewer.standby で、復帰したページとの通話に置き換える。
      if (call && info.role === "viewer") {
        for (const [old, oldInfo] of this.sockets("viewer")) {
          if (old !== ws && oldInfo.previousCallId === call.id) this.close(old, CLOSE_REPLACED, "replaced");
        }
      }
      this.send(ws, { type: "call.ended", callId, reason: call?.endReason ?? "not_found" });
      // 親アプリは、接続の直後に受信した viewer.presence を通話中とみなして処理しない。
      // 切断中に子が開き直した場合に自動で接続できるように、終了の通知の後にもう一度送信する。
      if (info.role === "device") this.notifyPresence();
      return;
    }
    // 切断を検知できずに残った古い接続を閉じる。
    for (const [old, oldInfo] of this.sockets(info.role)) {
      if (old !== ws && oldInfo.callId === call.id) this.close(old, CLOSE_REPLACED, "replaced");
    }
    // 待機は通話中も維持する。親がアプリを開き直した場合に、子の操作なしで再び接続するためである。
    ws.serializeAttachment(
      info.role === "viewer"
        ? {
            ...info, callId: call.id, confirmedCallId: call.id,
            standbySince: info.standbySince ?? call.startedAt,
          }
        : { ...info, callId: call.id },
    );
    await this.updateSockets();

    // 切断中に届かなかった状態を再送する。
    const row = this.callRow(call.id)!;
    const columns: SnapshotColumn[] =
      info.role === "viewer" ? ["device_screen", "device_audio"] : ["viewer_audio"];
    for (const column of columns) {
      const snapshot = row[column];
      if (snapshot) ws.send(snapshot);
    }
    if (info.role === "viewer") {
      this.sendDeviceStatus(call);
      if (call.confirmDeadline !== null) this.sendConfirm(call);
      // 切断中に親がアプリを開き直した場合は、子の復帰を待っている。
      this.notifyPresence();
    }
  }

  private async finish(call: Call, reason: EndReason): Promise<void> {
    const ended = endCall(call, reason, Date.now());
    await this.save(ended);
    log("call_ended", { callId: call.id, reason });
    for (const [ws, info] of this.sockets()) {
      if (info.callId !== call.id) continue;
      this.send(ws, { type: "call.ended", callId: call.id, reason });
      ws.serializeAttachment(
        info.role === "device"
          ? { ...info, callId: null }
          : keepsStandby(reason)
            ? { ...info, callId: null, previousCallId: call.id }
            : { ...info, callId: null, standbySince: null },
      );
    }
    if (!keepsStandby(reason) && !keepsOtherStandby(reason)) this.releaseStandby(call.viewerEmail);
    // 通話中に子のログインの期限が切れた場合は、通話が終了した時点で接続を閉じる。
    this.closeExpiredViewers();
    await this.schedule();
    this.notifyPresence();
  }

  private sendConfirm(call: Call): void {
    const remaining = Math.max(0, call.confirmDeadline! - Date.now());
    this.sendTo(call, "viewer", {
      type: "call.confirm", callId: call.id, timeoutSeconds: Math.ceil(remaining / 1000),
    });
  }

  override async alarm(): Promise<void> {
    if (this.closeExpiredViewers()) this.notifyPresence();
    const call = this.activeCall();
    if (!call) return this.schedule();
    const result = checkTime(call, Date.now());
    if (result.type === "end") {
      await this.finish(call, result.call.endReason!);
    } else if (result.type === "confirm") {
      await this.save(result.call);
      this.sendConfirm(result.call);
    } else {
      await this.schedule();
    }
  }

  /** 参加者の WebSocket の接続状況を通話の状態に反映する。except には切断中の接続を指定する。 */
  private async updateSockets(except?: WebSocket): Promise<void> {
    const call = this.activeCall();
    if (!call) return;
    const connected =
      this.participant(call, "device", except) !== undefined ||
      this.participant(call, "viewer", except) !== undefined;
    await this.save(reportSockets(call, connected, Date.now()));
  }

  private participant(call: Call, party: Party, except?: WebSocket): WebSocket | undefined {
    return this.sockets(party).find(([ws, info]) => ws !== except && info.callId === call.id)?.[0];
  }

  // --- 保存 ---

  private callRow(id: string): CallRow | undefined {
    return this.sql.exec<CallRow>("SELECT * FROM calls WHERE id = ?", id).toArray()[0];
  }

  private activeCall(): Call | undefined {
    const row = this.sql.exec<CallRow>("SELECT * FROM calls WHERE state != 'ended' LIMIT 1").toArray()[0];
    return row && toCall(row);
  }

  /** 要求した接続が参加していた通話だけを返す。 */
  private findCall(id: string, info: SocketInfo): Call | undefined {
    const row = this.callRow(id);
    if (!row) return undefined;
    return info.role === "device" || row.viewer_email === info.email ? toCall(row) : undefined;
  }

  private async save(call: Call): Promise<void> {
    this.sql.exec(
      `INSERT INTO calls (
         id, device_id, viewer_email, state, started_at, ended_at, end_reason, device_ice_lost, viewer_ice_lost,
         reconnecting_since, orphaned_since, next_confirm_at, confirm_deadline
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         state = excluded.state, ended_at = excluded.ended_at, end_reason = excluded.end_reason,
         device_ice_lost = excluded.device_ice_lost, viewer_ice_lost = excluded.viewer_ice_lost,
         reconnecting_since = excluded.reconnecting_since, orphaned_since = excluded.orphaned_since,
         next_confirm_at = excluded.next_confirm_at, confirm_deadline = excluded.confirm_deadline`,
      call.id, call.deviceId, call.viewerEmail, call.state, call.startedAt, call.endedAt, call.endReason,
      Number(call.deviceIceLost), Number(call.viewerIceLost), call.reconnectingSince, call.orphanedSince,
      call.nextConfirmAt, call.confirmDeadline,
    );
    await this.schedule();
  }

  /** 通話の時間制限と、通話していない子のログインの有効期限のうち、最も早い時刻に Alarm を設定する。 */
  private async schedule(): Promise<void> {
    const call = this.activeCall();
    const deadlines = this.sockets("viewer")
      .filter(([, info]) => info.callId === null)
      .map(([, info]) => info.expiresAt ?? 0);
    const callDeadline = call ? nextDeadline(call) : null;
    if (callDeadline !== null) deadlines.push(callDeadline);
    if (deadlines.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  private saveSnapshot(callId: string, column: SnapshotColumn, message: Message): void {
    this.sql.exec(`UPDATE calls SET ${column} = ? WHERE id = ?`, encodeMessage(message), callId);
  }

  private registry() {
    return this.env.REGISTRY.getByName(REGISTRY_NAME);
  }

  // --- 送信 ---

  private sockets(role: "device"): [WebSocket, DeviceSocket][];
  private sockets(role: "viewer"): [WebSocket, ViewerSocket][];
  private sockets(role?: Party): [WebSocket, SocketInfo][];
  private sockets(role?: Party): [WebSocket, SocketInfo][] {
    return this.ctx
      .getWebSockets(role)
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .map((ws) => [ws, ws.deserializeAttachment() as SocketInfo]);
  }

  private sendTo(call: Call, party: Party, message: Message): void {
    const ws = this.participant(call, party);
    if (ws) this.send(ws, message);
  }

  private send(ws: WebSocket, message: Message): void {
    try {
      ws.send(encodeMessage(message));
    } catch {
      // 切断された接続への送信。続いて webSocketClose または webSocketError が呼び出される。
    }
  }

  private close(ws: WebSocket, code: number, reason: string): void {
    try {
      // 1005 や 1006 など、送信できない終了コードは省略する。
      if (code === 1000 || (code >= 3000 && code < 5000)) ws.close(code, reason);
      else ws.close();
    } catch {
      // すでに閉じている接続
    }
  }
}

/**
 * 通話に参加していないページの待機を継続する終了の理由。
 *
 * 子の回線が切断された状態でページを開き直すと、サーバーは古い接続の切断を検知できず、通話は
 * 時間切れで終了する。開き直したページの待機を維持し、子の操作なしで親アプリと接続する。
 */
function keepsOtherStandby(reason: EndReason): boolean {
  return reason === "viewer_restarted" || reason === "connect_timeout" || reason === "connection_lost";
}

function isExpired(info: ViewerSocket): boolean {
  return (info.expiresAt ?? 0) <= Date.now();
}

/** サポートを中断しないように、通話中の接続は、期限が切れても通話が終了するまで維持する。 */
function mustClose(info: ViewerSocket): boolean {
  return info.callId === null && isExpired(info);
}

function defaultDisplayName(email: string): string {
  return email.split("@")[0]!.slice(0, 40) || "家族";
}

function toCall(row: CallRow): Call {
  return {
    id: row.id,
    deviceId: row.device_id,
    viewerEmail: row.viewer_email,
    state: row.state,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    deviceIceLost: row.device_ice_lost === 1,
    viewerIceLost: row.viewer_ice_lost === 1,
    reconnectingSince: row.reconnecting_since,
    orphanedSince: row.orphaned_since,
    nextConfirmAt: row.next_confirm_at,
    confirmDeadline: row.confirm_deadline,
  };
}

