import { PONG, type IceServer, type Message, type MessageOf, type MessageType } from "@oya-sapo/protocol";
import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env as rawEnv, exports } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { Env } from "../src/env.ts";

export const env = rawEnv as unknown as Env;
export const ORIGIN = "https://oya-sapo.example.workers.dev";
export const TEAM = "https://test-team.cloudflareaccess.com";
export const AUD = "test-aud";
export const TARO = "taro@example.com";
export const HANAKO = "hanako@example.com";

const worker = (exports as unknown as { default: { fetch: typeof fetch } }).default;
const accessKeys = await generateKeyPair("RS256");
const accessJwk = { ...(await exportJWK(accessKeys.publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
export const otherKeys = await generateKeyPair("RS256");

export async function signJwt(
  claims: JWTPayload = {},
  { key = accessKeys.privateKey, expiresAt = "1h" as string | number | null } = {},
): Promise<string> {
  const jwt = new SignJWT({ email: TARO, type: "app", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuedAt()
    .setIssuer((claims.iss as string | undefined) ?? TEAM)
    .setAudience((claims.aud as string | undefined) ?? AUD);
  if (expiresAt !== null) jwt.setExpirationTime(expiresAt);
  return jwt.sign(key);
}

// --- 外部 API のモック ---

export interface TurnRequest { url: string; authorization: string | null; body: unknown }
export const external: { turnRequests: TurnRequest[]; turnStatus: number; onTurn: (() => Promise<void>) | null } = {
  turnRequests: [], turnStatus: 201, onTurn: null,
};

export function iceServersFor(n: number): IceServer[] {
  return [
    { urls: ["stun:stun.cloudflare.com:3478"] },
    { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: `turn-user-${n}`, credential: `turn-credential-${n}` },
  ];
}

const clients = new Set<TestSocket>();

beforeEach(() => {
  external.turnRequests = [];
  external.turnStatus = 201;
  external.onTurn = null;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init as RequestInit);
    if (request.url === `${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [accessJwk] });
    if (request.url.startsWith("https://rtc.live.cloudflare.com/")) {
      external.turnRequests.push({
        url: request.url, authorization: request.headers.get("Authorization"), body: await request.json(),
      });
      const n = external.turnRequests.length;
      await external.onTurn?.();
      return external.turnStatus === 201
        ? Response.json({ iceServers: iceServersFor(n) }, { status: 201 })
        : new Response(null, { status: external.turnStatus });
    }
    throw new Error(`モックにない要求: ${request.url}`);
  });
});

afterEach(async () => {
  for (const client of clients) client.close();
  clients.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await reset();
});

// --- 要求 ---

export function request(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(`${ORIGIN}${path}`, init as never) as unknown as Promise<Response>;
}

export async function viewerRequest(
  path: string, { method = "GET", body, email = TARO, origin = ORIGIN }:
  { method?: string; body?: unknown; email?: string; origin?: string | null } = {},
): Promise<Response> {
  const headers = new Headers({ "Cf-Access-Jwt-Assertion": await signJwt({ email }) });
  if (origin) headers.set("Origin", origin);
  return request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

export function pair(code: string, name = "母のスマホ", ip = crypto.randomUUID()): Promise<Response> {
  return request("/api/device/pair", {
    method: "POST", headers: { "CF-Connecting-IP": ip }, body: JSON.stringify({ code, name }),
  });
}

export async function issueCode(): Promise<string> {
  const response = await viewerRequest("/api/viewer/pairing-codes", { method: "POST" });
  expect(response.status).toBe(201);
  return (await response.json<{ code: string }>()).code;
}

export async function pairDevice(name?: string): Promise<{ deviceId: string; token: string }> {
  const response = await pair(await issueCode(), name);
  expect(response.status).toBe(201);
  return response.json();
}

// --- WebSocket ---

type Received = Message & { v: number };

export class TestSocket {
  readonly received: Received[] = [];
  closeCode: number | null = null;
  private position = 0;

  constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", ({ data }) => {
      if (data !== PONG) this.received.push(JSON.parse(data as string));
    });
    ws.addEventListener("close", ({ code }) => { this.closeCode = code; });
    ws.accept();
    clients.add(this);
  }

  send(message: Message): void {
    this.sendRaw(JSON.stringify({ v: 1, ...message }));
  }
  sendRaw(raw: string): void {
    this.ws.send(raw);
  }

  /** まだ確認していないメッセージから、指定した type の次のメッセージを待つ。 */
  async next<T extends MessageType>(type: T): Promise<MessageOf<T>> {
    return vi.waitFor(() => {
      const index = this.received.findIndex((m, i) => i >= this.position && m.type === type);
      if (index < 0) {
        throw new Error(`${type} を受信していません: ${this.received.slice(this.position).map((m) => m.type).join(", ")}`);
      }
      this.position = index + 1;
      const { v, ...message } = this.received[index]!;
      expect(v).toBe(1);
      return message as unknown as MessageOf<T>;
    }, { timeout: 2000, interval: 5 });
  }

  /** 指定した type のメッセージを、まだ確認していない範囲で受信していないことを確認する。 */
  async expectNone(type: MessageType): Promise<void> {
    await settle();
    expect(this.received.slice(this.position).filter((m) => m.type === type)).toEqual([]);
  }

  close(): void {
    try { this.ws.close(1000, "test"); } catch { /* すでに閉じている */ }
    clients.delete(this);
  }
}

/** 送信済みのメッセージが処理されるまで待つ。 */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await hub().listDevices();
    await scheduler.wait(5);
  }
}

export async function connectViewer(email = TARO): Promise<TestSocket> {
  const response = await request("/api/viewer/ws", {
    headers: { Upgrade: "websocket", Origin: ORIGIN, "Cf-Access-Jwt-Assertion": await signJwt({ email }) },
  });
  expect(response.status).toBe(101);
  return new TestSocket(response.webSocket!);
}

export async function connectDevice(token: string): Promise<TestSocket> {
  const response = await request("/api/device/ws", {
    // 接続の回数の制限が、ほかのテストに影響しないようにする。
    headers: { Upgrade: "websocket", Authorization: `Bearer ${token}`, "CF-Connecting-IP": crypto.randomUUID() },
  });
  expect(response.status).toBe(101);
  return new TestSocket(response.webSocket!);
}

export const hub = () => env.FAMILY_HUB.getByName("family");

export interface ActiveCall {
  device: TestSocket;
  viewer: TestSocket;
  callId: string;
  deviceId: string;
  token: string;
}

/** 端末の登録から通話の開始までを行う。connected が true の場合は ICE 接続完了まで進める。 */
export async function startCall({ connected = true } = {}): Promise<ActiveCall> {
  const { deviceId, token } = await pairDevice();
  const viewer = await connectViewer();
  viewer.send({ type: "viewer.standby", active: true, displayName: "太郎" });
  await settle();
  const device = await connectDevice(token);
  expect(await device.next("viewer.presence")).toMatchObject({ standby: true });
  device.send({ type: "call.start" });
  const { callId } = await device.next("call.started");
  await viewer.next("call.started");
  if (connected) {
    device.send({ type: "call.state", callId, state: "connected" });
    viewer.send({ type: "call.state", callId, state: "connected" });
    await settle();
  }
  return { device, viewer, callId, deviceId, token };
}

/** 現在時刻を進めて、期限に達した Alarm を実行する。 */
export async function advance(ms: number): Promise<void> {
  const target = Date.now() + ms;
  vi.useFakeTimers({ toFake: ["Date"], now: target });
  for (;;) {
    const alarm = await runInDurableObject(hub(), (_, state) => state.storage.getAlarm());
    if (alarm === null || alarm > target) break;
    vi.setSystemTime(alarm);
    await runDurableObjectAlarm(hub());
  }
  vi.setSystemTime(target);
}

export async function callRow(id: string): Promise<Record<string, unknown>> {
  return runInDurableObject(hub(), (_, state) => state.storage.sql.exec("SELECT * FROM calls WHERE id = ?", id).one());
}
