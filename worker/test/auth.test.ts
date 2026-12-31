import { describe, expect, it, vi } from "vitest";
import { createFetchHandler } from "../src/app.ts";
import { authenticateWithAccess } from "../src/access.ts";
import {
  connectDevice, env, issueCode, ORIGIN, otherKeys, pairDevice, request, settle, signJwt, TARO, TEAM, TestSocket,
  viewerRequest,
} from "./helpers.ts";

const withJwt = (jwt: string, extra: Record<string, string> = {}) =>
  request("/api/viewer/devices", { headers: { "Cf-Access-Jwt-Assertion": jwt, ...extra } });

describe("子の認証(Access の JWT)", () => {
  it("有効な JWT を受け入れる", async () => {
    const response = await withJwt(await signJwt());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ devices: [] });
  });

  it("JWT がない要求を拒否する", async () => {
    expect((await request("/api/viewer/devices")).status).toBe(403);
  });

  it("Cookie だけの JWT を受け入れない", async () => {
    const response = await request("/api/viewer/devices", { headers: { Cookie: `CF_Authorization=${await signJwt()}` } });
    expect(response.status).toBe(403);
  });

  it.each([
    ["別の鍵による署名", () => signJwt({}, { key: otherKeys.privateKey })],
    ["別の application の aud", () => signJwt({ aud: "other-aud" })],
    ["別のチームの iss", () => signJwt({ iss: "https://other.cloudflareaccess.com" })],
    ["有効期限切れ", () => signJwt({}, { expiresAt: Math.floor(Date.now() / 1000) - 60 })],
    ["有効期限がない", () => signJwt({}, { expiresAt: null })],
    ["メールアドレスがない(service token)", () => signJwt({ email: undefined })],
    ["JWT ではない文字列", async () => "invalid"],
    ["署名なし(alg: none)", async () => {
      const encode = (value: object) => btoa(JSON.stringify(value)).replaceAll("=", "");
      const exp = Math.floor(Date.now() / 1000) + 3600;
      return `${encode({ alg: "none" })}.${encode({ iss: TEAM, aud: "test-aud", email: TARO, exp })}.`;
    }],
  ])("%sの JWT を拒否する", async (_, create) => {
    expect((await withJwt(await create())).status).toBe(403);
  });

  it("公開鍵を取得できない場合は拒否する", async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 500 }));
    const handle = createFetchHandler(authenticateWithAccess);
    const response = await handle(
      new Request(`${ORIGIN}/api/viewer/devices`, { headers: { "Cf-Access-Jwt-Assertion": await signJwt() } }),
      { ...env, ACCESS_TEAM_DOMAIN: "https://unreachable.cloudflareaccess.com" },
    );
    expect(response.status).toBe(503);
  });
});

describe("認証の省略が本番で有効にならないこと", () => {
  const handle = createFetchHandler(authenticateWithAccess);

  it.each(["ACCESS_TEAM_DOMAIN", "ACCESS_AUD"] as const)("%s が未設定の場合は拒否する", async (name) => {
    const response = await handle(
      new Request(`${ORIGIN}/api/viewer/devices`, { headers: { "Cf-Access-Jwt-Assertion": await signJwt() } }),
      { ...env, [name]: undefined },
    );
    expect(response.status).toBe(503);
  });

  it("開発用と推測される変数やヘッダーがあっても JWT を要求する", async () => {
    const devEnv = { ...env, DEV: "true", DEV_AUTH: "true", ENVIRONMENT: "development", NODE_ENV: "development" };
    for (const host of [ORIGIN, "http://localhost:8787", "http://127.0.0.1:8787"]) {
      const response = await handle(
        new Request(`${host}/api/viewer/devices`, {
          headers: { "X-Oya-Sapo-Viewer": TARO, "Cf-Access-Authenticated-User-Email": TARO },
        }),
        devEnv,
      );
      expect(response.status).toBe(403);
    }
  });
});

describe("Origin の検証", () => {
  const connect = async (origin: string | null) => {
    const headers = new Headers({ Upgrade: "websocket", "Cf-Access-Jwt-Assertion": await signJwt() });
    if (origin) headers.set("Origin", origin);
    const { deviceId } = await pairDevice();
    return request(`/api/viewer/ws?device=${deviceId}`, { headers });
  };

  it("同じ Origin の WebSocket を受け入れる", async () => {
    const response = await connect(ORIGIN);
    expect(response.status).toBe(101);
    response.webSocket!.accept();
    response.webSocket!.close();
  });

  it.each([["別サイト", "https://evil.example.com"], ["Origin なし", null], ["null", "null"]])(
    "%sの WebSocket を拒否する", async (_, origin) => {
      expect((await connect(origin)).status).toBe(403);
    });

  it("別サイトからの変更要求を拒否する", async () => {
    const response = await viewerRequest("/api/viewer/pairing-codes", { method: "POST", origin: "https://evil.example.com" });
    expect(response.status).toBe(403);
  });
});

describe("端末トークンの認証", () => {
  const connect = (headers: Record<string, string>) =>
    request("/api/device/ws", { headers: { Upgrade: "websocket", ...headers } });

  it("有効なトークンを受け入れる", async () => {
    const { token } = await pairDevice();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toEqual({
      type: "viewer.presence", standby: false, displayName: null, busy: false,
    });
  });

  it("トークンがない場合と一致しない場合は拒否する", async () => {
    await pairDevice();
    expect((await connect({})).status).toBe(401);
    expect((await connect({ Authorization: "Bearer x" })).status).toBe(401);
    expect((await connect({ Authorization: `Bearer ${"A".repeat(43)}` })).status).toBe(401);
  });

  it("子のメールアドレスのヘッダーを送信しても、子として接続できない", async () => {
    expect((await connect({ "X-Oya-Sapo-Viewer": TARO })).status).toBe(401);
  });

  it("端末と子のヘッダーを付けて送信しても、認証した端末としてだけ接続する", async () => {
    const [mine, other] = [await pairDevice("母のスマホ"), await pairDevice("父のタブレット")];
    const response = await connect({
      Authorization: `Bearer ${mine.token}`, "X-Oya-Sapo-Viewer": TARO, "X-Oya-Sapo-Device": other.deviceId,
    });
    const device = new TestSocket(response.webSocket!);
    // 端末だけが受信するメッセージ
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
    device.send({ type: "device.status", missing: ["overlay"] });
    await settle();
    const { devices } = await (await viewerRequest("/api/viewer/devices")).json<{ devices: object[] }>();
    expect(devices).toMatchObject([{ id: mine.deviceId, missing: ["overlay"] }, { id: other.deviceId, missing: null }]);
  });

  it("失効した端末を拒否し、接続中の WebSocket を閉じる", async () => {
    const { deviceId, token } = await pairDevice();
    const device = await connectDevice(token);
    const response = await viewerRequest(`/api/viewer/devices/${deviceId}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(device.closeCode).toBe(4403));
    expect((await connect({ Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it("同じ接続元からの接続の回数を制限する", async () => {
    const { token } = await pairDevice();
    const from = (ip: string, value: string) => connect({ "CF-Connecting-IP": ip, Authorization: `Bearer ${value}` });
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) statuses.push((await from("192.0.2.1", "A".repeat(43))).status);
    expect(statuses.slice(0, 60)).toEqual(Array(60).fill(401));
    expect(statuses.slice(60)).toEqual([429, 429]);
    // 別の接続元の端末には影響しない。
    const response = await from("192.0.2.2", token);
    expect(response.status).toBe(101);
    response.webSocket!.accept();
    response.webSocket!.close();
  });

  it("WebSocket ではない要求と、トークンの形式が誤っている要求を、Durable Object に転送しない", async () => {
    const getByName = vi.fn(() => { throw new Error("Durable Object に転送しました"); });
    const handle = createFetchHandler(authenticateWithAccess);
    const send = (headers: Record<string, string>) =>
      handle(new Request(`${ORIGIN}/api/device/ws`, { headers }), { ...env, REGISTRY: { getByName }, CALL_ROOM: { getByName } } as never);
    const valid = { Upgrade: "websocket", Authorization: `Bearer ${"A".repeat(43)}`, "CF-Connecting-IP": "192.0.2.3" };
    expect((await send({ Authorization: valid.Authorization })).status).toBe(426);
    expect((await send({ Upgrade: "websocket" })).status).toBe(401);
    expect((await send({ ...valid, Authorization: "Bearer x" })).status).toBe(401);
    expect(getByName).not.toHaveBeenCalled();
    // 形式が正しい要求は転送する。
    expect((await send(valid)).status).toBe(500);
    expect(getByName).toHaveBeenCalledOnce();
  });
});

describe("API の経路", () => {
  it("未定義のパスは 404 を返す", async () => {
    expect((await request("/api/unknown")).status).toBe(404);
    expect((await request("/api/device/unknown")).status).toBe(404);
    expect((await viewerRequest("/api/viewer/unknown")).status).toBe(404);
  });

  it("対応していないメソッドは 405 を返す", async () => {
    expect((await viewerRequest("/api/viewer/pairing-codes")).status).toBe(405);
    expect((await request("/api/device/pair")).status).toBe(405);
  });

  it("WebSocket ではない要求は 426 を返す", async () => {
    expect((await viewerRequest("/api/viewer/ws")).status).toBe(426);
  });

  it("本文が上限を超えた時点で、Content-Length がない場合も受信を中止する", async () => {
    const send = (text: string, chunks = 1) => {
      let sent = 0;
      const body = new ReadableStream({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode(sent === 0 ? text : " ".repeat(1024)));
          if (++sent === chunks) controller.close();
        },
      });
      return request("/api/device/pair", {
        method: "POST", body, headers: { "CF-Connecting-IP": crypto.randomUUID() },
      }).then(async (response) => ({ sent, status: response.status, body: await response.json() }));
    };
    const text = JSON.stringify({ code: "12345678", name: "母のスマホ" });
    // 上限以内の本文は、分割して届いた場合も受け付ける。
    expect(await send(text, 3)).toEqual({ sent: 3, status: 403, body: { error: "invalid_code" } });
    const rejected = await send(text, 1000);
    expect(rejected).toMatchObject({ status: 400, body: { error: "invalid_name" } });
    expect(rejected.sent).toBeLessThan(20);
  });

  it("応答をキャッシュさせない", async () => {
    await issueCode();
    expect((await viewerRequest("/api/viewer/devices")).headers.get("Cache-Control")).toBe("no-store");
  });
});
