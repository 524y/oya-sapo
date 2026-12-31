import type { MissingItem } from "@oya-sapo/protocol";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { generateDeviceToken, generatePairingCode } from "../src/credentials.ts";
import {
  advance, callRow, connectDevice, connectViewer, HANAKO, issueCode, pair, pairDevice, registry, room, settle,
  shareDevice, startCall, viewerRequest,
} from "./helpers.ts";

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
      { id: deviceId, name: "母のスマホ", addedAt: expect.any(Number), lastSeenAt: expect.any(Number), missing: null,
        sharedWith: [] },
    ]);
  });

  it("コードは1回だけ使用できる", async () => {
    const code = await issueCode();
    expect((await pair(code)).status).toBe(201);
    expect((await pair(code)).status).toBe(403);
  });

  it("ほかの子が新しいコードを発行しても、前のコードを使用できる", async () => {
    const code = await issueCode();
    await issueCode(HANAKO);
    expect((await pair(code)).status).toBe(201);
  });

  it("新しいコードを発行すると、同じ子の前のコードは無効になる", async () => {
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

  it("誤ったコードの失敗は、有効なコードすべてに記録する", async () => {
    const [first, second] = [await issueCode(), await issueCode(HANAKO)];
    for (let i = 0; i < 5; i++) expect((await pair(wrong(first))).status).toBe(403);
    expect((await pair(first)).status).toBe(403);
    expect((await pair(second)).status).toBe(403);
  });

  it("同じ接続元からの試行回数を制限する", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await pair("00000000", "端末", { ip: "192.0.2.1" })).status);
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
    const stored = await runInDurableObject(registry(), (_, state) =>
      JSON.stringify([
        state.storage.sql.exec("SELECT * FROM devices").toArray(),
        state.storage.sql.exec("SELECT * FROM codes").toArray(),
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

describe("端末の権限の不足", () => {
  const listMissing = async () => {
    const { devices } = await (await viewerRequest("/api/viewer/devices"))
      .json<{ devices: { id: string; missing: MissingItem[] | null }[] }>();
    return Object.fromEntries(devices.map(({ id, missing }) => [id, missing]));
  };

  it("端末ごとに保存し、一覧に含める。休止からの復帰後も維持する", async () => {
    const [first, second] = [await pairDevice("母のスマホ"), await pairDevice("父のタブレット")];
    const device = await connectDevice(first.token);
    device.send({ type: "device.status", missing: ["overlay", "microphone"] });
    await settle();
    expect(await listMissing()).toEqual({ [first.deviceId]: ["overlay", "microphone"], [second.deviceId]: null });
    await evictDurableObject(registry());
    await evictDurableObject(room());
    expect(await listMissing()).toMatchObject({ [first.deviceId]: ["overlay", "microphone"] });
    device.send({ type: "device.status", missing: [] });
    await settle();
    expect(await listMissing()).toEqual({ [first.deviceId]: [], [second.deviceId]: null });
    await device.expectNone("error");
  });

  it("形式が誤っている場合は、保存した内容を変更しない", async () => {
    const { deviceId, token } = await pairDevice();
    const device = await connectDevice(token);
    device.send({ type: "device.status", missing: ["notifications"] });
    device.sendRaw(JSON.stringify({ v: 1, type: "device.status", missing: ["camera"] }));
    expect(await device.next("error")).toMatchObject({ code: "bad_message" });
    expect(await listMissing()).toEqual({ [deviceId]: ["notifications"] });
  });

  it("通話の開始時と、通話中に変わった場合に、通話中の子だけに通知する", async () => {
    const { token } = await pairDevice();
    const viewer = await connectViewer();
    viewer.send({ type: "viewer.standby", active: true, displayName: "太郎" });
    await settle();
    const device = await connectDevice(token);
    device.send({ type: "device.status", missing: ["overlay"] });
    await viewer.expectNone("device.status");
    device.send({ type: "call.start" });
    await viewer.next("call.started");
    expect(await viewer.next("device.status")).toEqual({ type: "device.status", missing: ["overlay"] });

    await shareDevice();
    const bystander = await connectViewer(HANAKO);
    device.send({ type: "device.status", missing: [] });
    expect(await viewer.next("device.status")).toEqual({ type: "device.status", missing: [] });
    // 別の端末の状態は、通話中の子に通知しない。
    const other = await connectDevice((await pairDevice("父のタブレット")).token);
    other.send({ type: "device.status", missing: ["microphone"] });
    await viewer.expectNone("device.status");
    await bystander.expectNone("device.status");
  });

  it("一度も受信していない端末との通話では、通知しない", async () => {
    const { viewer } = await startCall();
    await viewer.expectNone("device.status");
  });

  it("通話中に再接続した親と子の、両方の最新の状態を子に通知する", async () => {
    const { viewer, callId, token } = await startCall();
    // 親は、再接続後の call.resume より先に送信する。
    const device = await connectDevice(token);
    device.send({ type: "device.status", missing: ["microphone"] });
    device.send({ type: "call.resume", callId });
    expect(await viewer.next("device.status")).toMatchObject({ missing: ["microphone"] });
    viewer.close();
    await settle();
    device.send({ type: "device.status", missing: ["notifications"] });
    await settle();
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    expect(await resumed.next("device.status")).toMatchObject({ missing: ["notifications"] });
    expect(await callRow(callId)).toMatchObject({ state: "active" });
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
