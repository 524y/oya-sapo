import { MAX_NAME_LENGTH } from "@oya-sapo/protocol";
import type { AuthResult } from "./access.ts";
import { DEVICE_HEADER, VIEWER_EXPIRES_HEADER, VIEWER_HEADER } from "./call-room.ts";
import { readDeviceToken } from "./credentials.ts";
import { REGISTRY_NAME, type Env } from "./env.ts";
import { errorName, log } from "./log.ts";

export type AuthenticateViewer = (request: Request, env: Env) => Promise<AuthResult>;

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: HEADERS });
}
const failure = (status: number, error: string) => json({ error }, status);
const notFound = () => failure(404, "not_found");
const methodNotAllowed = () => failure(405, "method_not_allowed");

const upgradeRequired = () => new Response(null, { status: 426, headers: { ...HEADERS, Upgrade: "websocket" } });

const registryOf = (env: Env) => env.REGISTRY.getByName(REGISTRY_NAME);

/** 端末の CallRoom に WebSocket を接続する。クライアントのヘッダーは転送せず、認証した結果だけを渡す。 */
const connectToRoom = (env: Env, deviceId: string, url: URL, headers: Record<string, string>) =>
  env.CALL_ROOM.getByName(deviceId).fetch(new Request(url, { headers: { Upgrade: "websocket", ...headers } }));

const isWebSocketUpgrade = (request: Request) => request.headers.get("Upgrade")?.toLowerCase() === "websocket";

const DEVICE_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const DEVICE_PATH = new RegExp(`^/api/viewer/devices/(${DEVICE_ID})(/share-codes|/viewers/remove)?$`);

/** 受け付ける要求の本文の上限(バイト) */
const MAX_BODY_SIZE = 4096;

/** 上限を超えた時点で受信を中止する。Content-Length は省略できるため、受信した大きさで判定する。 */
async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.body) return {};
  try {
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for await (const chunk of request.body as ReadableStream<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_BODY_SIZE) return {};
      text += decoder.decode(chunk, { stream: true });
    }
    const body: unknown = JSON.parse(text + decoder.decode());
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const readCode = (value: unknown): string | null =>
  typeof value === "string" && /^\d{8}$/.test(value) ? value : null;

function readName(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim() : "";
  return name.length >= 1 && name.length <= MAX_NAME_LENGTH ? name : null;
}

/** 認証の方法は呼び出し側が指定する。本番の src/index.ts は Cloudflare Access だけを指定する。 */
export function createFetchHandler(authenticateViewer: AuthenticateViewer) {
  async function handleViewer(request: Request, env: Env, url: URL): Promise<Response> {
    const auth = await authenticateViewer(request, env);
    if (!auth.ok) return failure(auth.status, auth.error);

    const isWebSocket = url.pathname === "/api/viewer/ws";
    // 別サイトからの要求を拒否する。WebSocket は GET のため、常に検証する。
    if ((isWebSocket || request.method !== "GET") && request.headers.get("Origin") !== url.origin) {
      return failure(403, "origin_not_allowed");
    }
    const { email, expiresAt } = auth.viewer;
    // 子の要求では、必ずメールアドレスを渡し、使用できる端末だけを対象にする。
    const registry = registryOf(env);

    if (isWebSocket) {
      if (!isWebSocketUpgrade(request)) return upgradeRequired();
      const deviceId = url.searchParams.get("device") ?? "";
      if (!(await registry.hasDevice(email, deviceId))) return notFound();
      return connectToRoom(env, deviceId, url, { [VIEWER_HEADER]: email, [VIEWER_EXPIRES_HEADER]: String(expiresAt) });
    }
    if (url.pathname === "/api/viewer/pairing-codes") {
      if (request.method !== "POST") return methodNotAllowed();
      return json(await registry.issuePairingCode(email), 201);
    }
    if (url.pathname === "/api/viewer/devices") {
      if (request.method === "GET") return json({ devices: await registry.listDevices(email) });
      if (request.method !== "POST") return methodNotAllowed();
      // 別の子が発行した共有のコードで、端末を追加する。
      if (await isRateLimited(env.PAIR_RATE_LIMITER, `viewer:${email}`)) return failure(429, "rate_limited");
      const code = readCode((await readJson(request)).code);
      const device = code && (await registry.redeemShareCode(email, code));
      return device ? json(device, 201) : failure(400, "invalid_code");
    }
    const [, deviceId, action] = DEVICE_PATH.exec(url.pathname) ?? [];
    if (!deviceId) return notFound();
    /** 登録を更新してから、対象の子の接続と通話を終了する。 */
    const removeViewer = async (target: string) => {
      const removed = await registry.removeViewer(email, deviceId, target);
      if (!removed) return notFound();
      await env.CALL_ROOM.getByName(deviceId).removeViewer(target, removed.deviceDeleted);
      return json({ id: deviceId });
    };
    if (action === "/viewers/remove") {
      if (request.method !== "POST") return methodNotAllowed();
      // メールアドレスを URL に含めないように、本文で受け取る。
      const target = (await readJson(request)).email;
      return typeof target === "string" ? removeViewer(target) : failure(400, "invalid_email");
    }
    if (action === "/share-codes") {
      if (request.method !== "POST") return methodNotAllowed();
      const issued = await registry.issueShareCode(email, deviceId);
      return issued ? json(issued, 201) : notFound();
    }
    if (request.method === "PATCH") {
      const name = readName((await readJson(request)).name);
      if (!name) return failure(400, "invalid_name");
      return (await registry.renameDevice(email, deviceId, name)) ? json({ id: deviceId, name }) : notFound();
    }
    if (request.method === "DELETE") return removeViewer(email);
    return methodNotAllowed();
  }

  async function isRateLimited(limiter: RateLimit, key: string): Promise<boolean> {
    return !(await limiter.limit({ key })).success;
  }

  async function handleDevice(request: Request, env: Env, url: URL): Promise<Response> {
    // 認証していない要求の回数を、接続元の IP アドレスごとに制限する。
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (url.pathname === "/api/device/pair") {
      if (request.method !== "POST") return methodNotAllowed();
      if (await isRateLimited(env.PAIR_RATE_LIMITER, ip)) return failure(429, "rate_limited");
      const body = await readJson(request);
      const name = readName(body.name);
      if (!name) return failure(400, "invalid_name");
      const code = readCode(body.code);
      if (!code) return failure(400, "invalid_code");
      // 登録済みの端末がトークンを送信した場合は、使用できる子を追加する。
      const paired = await registryOf(env).redeemPairingCode(code, name, readDeviceToken(request));
      return paired ? json(paired, 201) : failure(403, "invalid_code");
    }
    if (url.pathname === "/api/device/ws") {
      // 認証していない要求で Durable Object の利用枠を消費しないように、転送する前に形式と回数を確認する。
      if (!isWebSocketUpgrade(request)) return upgradeRequired();
      const token = readDeviceToken(request);
      if (!token) return failure(401, "invalid_token");
      if (await isRateLimited(env.DEVICE_RATE_LIMITER, ip)) return failure(429, "rate_limited");
      const deviceId = await registryOf(env).connectDevice(token);
      if (!deviceId) return failure(401, "invalid_token");
      return connectToRoom(env, deviceId, url, { [DEVICE_HEADER]: deviceId });
    }
    return notFound();
  }

  return async function fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/viewer/")) return await handleViewer(request, env, url);
      if (url.pathname.startsWith("/api/device/")) return await handleDevice(request, env, url);
      return notFound();
    } catch (error) {
      log("unhandled_error", { errorName: errorName(error) });
      return failure(500, "internal_error");
    }
  };
}
