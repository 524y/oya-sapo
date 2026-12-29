import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { generateDeviceToken, generatePairingCode } from "../src/credentials.ts";
import { advance, connectDevice, hub, issueCode, pair, pairDevice, viewerRequest } from "./helpers.ts";

const wrong = (code: string) => String((Number(code) + 1) % 100_000_000).padStart(8, "0");

describe("ペアリング", () => {
  it("コードで端末を登録し、発行したトークンで接続できる", async () => {
    const code = await issueCode();
    expect(code).toMatch(/^\d{8}$/);
    const response = await pair(code, " 母のスマホ ");
    expect(response.status).toBe(201);
    const { deviceId, token } = await response.json<{ deviceId: string; token: string }>();
    await connectDevice(token);
    const { devices } = await (await viewerRequest("/api/viewer/devices")).json<{ devices: object[] }>();
    expect(devices).toEqual([
      { id: deviceId, name: "母のスマホ", createdAt: expect.any(Number), lastSeenAt: expect.any(Number) },
    ]);
  });

  it("コードは1回だけ使用できる", async () => {
    const code = await issueCode();
    expect((await pair(code)).status).toBe(201);
    expect((await pair(code)).status).toBe(403);
  });

  it("新しいコードを発行すると、前のコードは無効になる", async () => {
    const first = await issueCode();
    const second = await issueCode();
    expect((await pair(first)).status).toBe(403);
    expect((await pair(second)).status).toBe(201);
  });

  it("10分で失効する", async () => {
    const code = await issueCode();
    await advance(10 * 60_000 + 1);
    expect((await pair(code)).status).toBe(403);
  });

  it("期限の直前までは使用できる", async () => {
    const code = await issueCode();
    await advance(10 * 60_000 - 5_000);
    expect((await pair(code)).status).toBe(201);
  });

  it("4回の失敗までは使用でき、5回の失敗で失効する", async () => {
    const first = await issueCode();
    for (let i = 0; i < 4; i++) expect((await pair(wrong(first))).status).toBe(403);
    expect((await pair(first)).status).toBe(201);

    const second = await issueCode();
    for (let i = 0; i < 5; i++) expect((await pair(wrong(second))).status).toBe(403);
    expect((await pair(second)).status).toBe(403);
  });

  it("同じ接続元からの試行回数を制限する", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await pair("00000000", "端末", "192.0.2.1")).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(403));
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it.each([
    ["桁数の不足", "1234567", "端末"], ["数字以外", "1234567a", "端末"],
    ["空の端末名", "12345678", " "], ["長すぎる端末名", "12345678", "あ".repeat(41)],
  ])("%sを拒否する", async (_, code, name) => {
    expect((await pair(code, name)).status).toBe(400);
  });

  it("トークンとコードは、ハッシュだけを保存する", async () => {
    const { token } = await pairDevice();
    const code = await issueCode();
    const stored = await runInDurableObject(hub(), (_, state) =>
      JSON.stringify([
        state.storage.sql.exec("SELECT * FROM devices").toArray(),
        state.storage.sql.exec("SELECT * FROM pairing_codes").toArray(),
      ]));
    expect(stored).not.toContain(token);
    expect(stored).not.toContain(code);
  });
});

describe("端末の管理", () => {
  it("端末名を変更できる", async () => {
    const { deviceId } = await pairDevice();
    const path = `/api/viewer/devices/${deviceId}`;
    expect((await viewerRequest(path, { method: "PATCH", body: { name: "父のタブレット" } })).status).toBe(200);
    expect((await viewerRequest(path, { method: "PATCH", body: { name: "" } })).status).toBe(400);
    const { devices } = await (await viewerRequest("/api/viewer/devices")).json<{ devices: { name: string }[] }>();
    expect(devices.map((d) => d.name)).toEqual(["父のタブレット"]);
  });

  it("失効した端末は一覧に表示されず、変更もできない", async () => {
    const { deviceId } = await pairDevice();
    const path = `/api/viewer/devices/${deviceId}`;
    expect((await viewerRequest(path, { method: "DELETE" })).status).toBe(200);
    expect(await (await viewerRequest("/api/viewer/devices")).json()).toEqual({ devices: [] });
    expect((await viewerRequest(path, { method: "DELETE" })).status).toBe(404);
    expect((await viewerRequest(path, { method: "PATCH", body: { name: "端末" } })).status).toBe(404);
  });
});

describe("認証情報の生成", () => {
  it("ペアリングコードは8桁、トークンは 256bit とする", () => {
    for (let i = 0; i < 100; i++) expect(generatePairingCode()).toMatch(/^\d{8}$/);
    const token = generateDeviceToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(atob(token.replaceAll("-", "+").replaceAll("_", "/"))).toHaveLength(32);
  });
});
