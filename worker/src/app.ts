import { MAX_NAME_LENGTH } from "@oya-sapo/protocol";
import type { AuthResult } from "./access.ts";
import { readDeviceToken } from "./credentials.ts";
import type { Env } from "./env.ts";
import { VIEWER_HEADER } from "./family-hub.ts";
import { errorName, log } from "./log.ts";

export type AuthenticateViewer = (request: Request, env: Env) => Promise<AuthResult>;

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: HEADERS });
}
const failure = (status: number, error: string) => json({ error }, status);
const notFound = () => failure(404, "not_found");
const methodNotAllowed = () => failure(405, "method_not_allowed");

/** 初版は1家族だけを想定し、固定の名前で生成する。 */
const familyHub = (env: Env) => env.FAMILY_HUB.getByName("family");

async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("Content-Length") ?? 0) > 4096) return {};
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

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
    const hub = familyHub(env);

    if (isWebSocket) {
      const headers = new Headers({ Upgrade: request.headers.get("Upgrade") ?? "" });
      headers.set(VIEWER_HEADER, auth.viewer.email);
      return hub.fetch(new Request(url, { headers }));
    }
    if (url.pathname === "/api/viewer/pairing-codes") {
      if (request.method !== "POST") return methodNotAllowed();
      return json(await hub.issuePairingCode(), 201);
    }
    if (url.pathname === "/api/viewer/devices") {
      if (request.method !== "GET") return methodNotAllowed();
      return json({ devices: await hub.listDevices() });
    }
    const deviceId = /^\/api\/viewer\/devices\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
    if (deviceId) {
      if (request.method === "PATCH") {
        const name = readName((await readJson(request)).name);
        if (!name) return failure(400, "invalid_name");
        return (await hub.renameDevice(deviceId, name)) ? json({ id: deviceId, name }) : notFound();
      }
      if (request.method === "DELETE") {
        return (await hub.revokeDevice(deviceId)) ? json({ id: deviceId }) : notFound();
      }
      return methodNotAllowed();
    }
    return notFound();
  }

  /** 接続元の IP アドレスごとに、要求の回数を制限する。 */
  async function isRateLimited(limiter: RateLimit, request: Request): Promise<boolean> {
    const { success } = await limiter.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
    return !success;
  }

  async function handleDevice(request: Request, env: Env, url: URL): Promise<Response> {
    if (url.pathname === "/api/device/pair") {
      if (request.method !== "POST") return methodNotAllowed();
      if (await isRateLimited(env.PAIR_RATE_LIMITER, request)) return failure(429, "rate_limited");
      const body = await readJson(request);
      const name = readName(body.name);
      if (!name) return failure(400, "invalid_name");
      if (typeof body.code !== "string" || !/^\d{8}$/.test(body.code)) return failure(400, "invalid_code");
      const paired = await familyHub(env).pairDevice(body.code, name);
      return paired ? json(paired, 201) : failure(403, "invalid_code");
    }
    if (url.pathname === "/api/device/ws") {
      // 認証していない要求で Durable Object の利用枠を消費しないように、転送する前に形式と回数を確認する。
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response(null, { status: 426, headers: { ...HEADERS, Upgrade: "websocket" } });
      }
      if (!readDeviceToken(request)) return failure(401, "invalid_token");
      if (await isRateLimited(env.DEVICE_RATE_LIMITER, request)) return failure(429, "rate_limited");
      // 端末トークンは Durable Object が検証する。転送するヘッダーは必要なものだけに限定する。
      const headers = new Headers({
        Upgrade: request.headers.get("Upgrade") ?? "",
        Authorization: request.headers.get("Authorization") ?? "",
      });
      return familyHub(env).fetch(new Request(url, { headers }));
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
