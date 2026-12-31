import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import {
  advance, connectDevice, connectViewer, HANAKO, issueCode, issueShareCode, ORIGIN, pair, pairDevice, redeemShareCode,
  registry, request, requestViewerSocket, room, settle, shareDevice, startCall, TARO, viewerRequest,
} from "./helpers.ts";

const list = async (email = TARO) =>
  (await (await viewerRequest("/api/viewer/devices", { email }))
    .json<{ devices: { id: string; name: string; sharedWith: string[] }[] }>()).devices;
const remove = (deviceId: string, email = TARO) =>
  viewerRequest(`/api/viewer/devices/${deviceId}`, { method: "DELETE", email });
const removeOther = (deviceId: string, target: unknown, email = TARO, origin = ORIGIN) =>
  viewerRequest(`/api/viewer/devices/${deviceId}/viewers/remove`, {
    method: "POST", body: { email: target }, email, origin,
  });
const standby = (displayName: string) => ({ type: "viewer.standby", active: true, displayName }) as const;

describe("端末を使用できる子の限定", () => {
  it("一覧には、自分が追加した端末だけを含める", async () => {
    const mine = await pairDevice("母のスマホ");
    const other = await pairDevice("義母のスマホ", HANAKO);
    expect(await list()).toMatchObject([{ id: mine.deviceId, name: "母のスマホ", sharedWith: [] }]);
    expect(await list(HANAKO)).toMatchObject([{ id: other.deviceId, name: "義母のスマホ", sharedWith: [] }]);
  });

  it("ほかの子の端末には、存在しない端末と同じ応答を返し、何も変更しない", async () => {
    const { deviceId, token } = await pairDevice("母のスマホ");
    const device = await connectDevice(token);
    const attempts = [deviceId, crypto.randomUUID()].map(async (id) => {
      const path = `/api/viewer/devices/${id}`;
      const responses = [
        await viewerRequest(path, { method: "PATCH", body: { name: "変更" }, email: HANAKO }),
        await viewerRequest(path, { method: "DELETE", email: HANAKO }),
        await viewerRequest(`${path}/share-codes`, { method: "POST", email: HANAKO }),
        await removeOther(id, TARO, HANAKO),
        await requestViewerSocket(HANAKO, id),
      ];
      return Promise.all(responses.map(async (response) => [response.status, await response.text()]));
    });
    const [existing, unknown] = await Promise.all(attempts);
    expect(existing).toEqual(Array(5).fill([404, '{"error":"not_found"}']));
    expect(existing).toEqual(unknown);
    expect(await list()).toMatchObject([{ id: deviceId, name: "母のスマホ" }]);
    expect(device.closeCode).toBeNull();
  });

  it("端末を指定しない WebSocket を拒否する", async () => {
    await pairDevice();
    expect((await requestViewerSocket(TARO, "")).status).toBe(404);
  });

  it("Worker が認証した結果のない要求を、CallRoom でも拒否する", async () => {
    await pairDevice();
    expect((await room().fetch("https://room.invalid/", { headers: { Upgrade: "websocket" } })).status).toBe(403);
  });
});

describe("子どうしの共有", () => {
  it("コードを入力した子が、同じ端末を使用できる", async () => {
    const { deviceId, token } = await pairDevice("母のスマホ");
    const response = await redeemShareCode(await issueShareCode());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: deviceId, name: "母のスマホ" });
    expect(await list()).toMatchObject([{ id: deviceId, sharedWith: [HANAKO] }]);
    expect(await list(HANAKO)).toMatchObject([{ id: deviceId, sharedWith: [TARO] }]);

    const viewer = await connectViewer(HANAKO);
    viewer.send(standby("花子"));
    await settle();
    const device = await connectDevice(token);
    device.send({ type: "call.start" });
    expect(await device.next("call.started")).toMatchObject({ peerName: "花子" });
  });

  it("共有した端末だけを使用でき、ほかの端末は使用できない", async () => {
    const shared = await pairDevice("母のスマホ");
    const other = await pairDevice("父のスマホ");
    await shareDevice();
    expect((await list(HANAKO)).map(({ id }) => id)).toEqual([shared.deviceId]);
    expect((await requestViewerSocket(HANAKO, other.deviceId)).status).toBe(404);
  });

  it("名前の変更は、共有している全員に反映される", async () => {
    const { deviceId } = await pairDevice();
    await shareDevice();
    const path = `/api/viewer/devices/${deviceId}`;
    expect((await viewerRequest(path, { method: "PATCH", body: { name: "新しい名前" }, email: HANAKO })).status).toBe(200);
    expect(await list()).toMatchObject([{ name: "新しい名前" }]);
  });

  it("コードは1回だけ、10分以内に使用できる", async () => {
    await pairDevice();
    const used = await issueShareCode();
    expect((await redeemShareCode(used)).status).toBe(201);
    expect((await redeemShareCode(used, "jiro@example.com")).status).toBe(400);
    const expired = await issueShareCode();
    await advance(10 * 60_000 + 1);
    expect((await redeemShareCode(expired, "jiro@example.com")).status).toBe(400);
  });

  it("用途の異なるコードを受け付けない", async () => {
    await pairDevice();
    const [shareCode, pairingCode] = [await issueShareCode(), await issueCode()];
    expect((await pair(shareCode)).status).toBe(403);
    expect((await redeemShareCode(pairingCode)).status).toBe(400);
    expect(await list(HANAKO)).toEqual([]);
    // 誤った用途で入力しても、正しい用途では使用できる。
    expect((await redeemShareCode(shareCode)).status).toBe(201);
    expect((await pair(pairingCode)).status).toBe(201);
  });

  it("認証していない親アプリの経路での総当たりは、共有のコードに影響しない", async () => {
    await pairDevice();
    const code = await issueShareCode();
    for (let i = 0; i < 6; i++) await pair("00000000");
    expect((await redeemShareCode(code)).status).toBe(201);
  });

  it("5回の失敗で失効する", async () => {
    await pairDevice();
    const code = await issueShareCode();
    const wrong = String((Number(code) + 1) % 100_000_000).padStart(8, "0");
    for (let i = 0; i < 5; i++) expect((await redeemShareCode(wrong)).status).toBe(400);
    expect((await redeemShareCode(code)).status).toBe(400);
  });

  it("コードを発行した子が登録を解除すると、コードも無効になる", async () => {
    const { deviceId } = await pairDevice();
    await shareDevice();
    const code = await issueShareCode();
    expect((await remove(deviceId)).status).toBe(200);
    expect((await redeemShareCode(code, "jiro@example.com")).status).toBe(400);
  });

  it("同じ子の試行の回数を制限する", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await redeemShareCode("00000000", "limited@example.com")).status);
    expect(statuses).toEqual([...Array(10).fill(400), 429]);
  });

  it("別サイトからの要求を拒否する", async () => {
    const { deviceId } = await pairDevice();
    const origin = "https://evil.example.com";
    expect((await viewerRequest(`/api/viewer/devices/${deviceId}/share-codes`, { method: "POST", origin })).status).toBe(403);
    expect((await viewerRequest("/api/viewer/devices", { method: "POST", origin, body: { code: "12345678" } })).status).toBe(403);
  });
});

describe("登録済みの端末からの、子の追加", () => {
  it("同じ端末とトークンのまま、使用できる子を増やす。端末名は変更しない", async () => {
    const { deviceId, token } = await pairDevice("母のスマホ");
    const response = await pair(await issueCode(HANAKO), "別の名前", { token });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ deviceId, token });
    expect(await list()).toMatchObject([{ id: deviceId, name: "母のスマホ", sharedWith: [HANAKO] }]);
    expect(await list(HANAKO)).toMatchObject([{ id: deviceId, sharedWith: [TARO] }]);
  });

  it("通話中に追加しても、通話を継続する", async () => {
    const { device, viewer, token } = await startCall();
    expect((await pair(await issueCode(HANAKO), "母のスマホ", { token })).status).toBe(201);
    await device.expectNone("call.ended");
    await viewer.expectNone("call.ended");
    expect(device.closeCode).toBeNull();
  });

  it("すでに使用できる子のコードを入力すると、端末を増やさずに、追加の時刻を更新する", async () => {
    const { token } = await pairDevice();
    const [before] = await registry().listDevices(TARO);
    await advance(1000);
    expect((await pair(await issueCode(), "母のスマホ", { token })).status).toBe(201);
    const after = await registry().listDevices(TARO);
    expect(after).toHaveLength(1);
    expect(after[0]!.addedAt).toBeGreaterThan(before!.addedAt);
  });

  it("登録を削除した端末のトークンを送信した場合は、新しい端末として登録する", async () => {
    const { deviceId, token } = await pairDevice();
    await remove(deviceId);
    const paired = await (await pair(await issueCode(), "母のスマホ", { token })).json<{ deviceId: string; token: string }>();
    expect(paired.deviceId).not.toBe(deviceId);
    expect(paired.token).not.toBe(token);
    await connectDevice(paired.token);
  });
});

describe("登録の解除", () => {
  it("共有している場合は、解除した子だけが使用できなくなる", async () => {
    const { deviceId, token } = await pairDevice();
    await shareDevice();
    const [taro, hanako] = [await connectViewer(), await connectViewer(HANAKO)];
    taro.send(standby("太郎"));
    await settle();
    hanako.send(standby("花子"));
    await settle();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ displayName: "花子" });

    expect((await remove(deviceId, HANAKO)).status).toBe(200);
    await vi.waitFor(() => expect(hanako.closeCode).toBe(4403));
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true, displayName: "太郎" });
    expect((await requestViewerSocket(HANAKO)).status).toBe(404);
    expect(await list(HANAKO)).toEqual([]);
    expect(await list()).toMatchObject([{ id: deviceId, sharedWith: [] }]);
    device.send({ type: "call.start" });
    await taro.next("call.started");
    expect(device.closeCode).toBeNull();
  });

  it("通話中の子が解除すると通話を終了し、ほかの子の通話は継続する", async () => {
    const { device, viewer, deviceId, callId } = await startCall();
    await shareDevice();
    expect((await remove(deviceId, HANAKO)).status).toBe(200);
    await viewer.expectNone("call.ended");
    await shareDevice();
    expect((await remove(deviceId)).status).toBe(200);
    expect(await viewer.next("call.ended")).toMatchObject({ callId, reason: "device_revoked" });
    await vi.waitFor(() => expect(viewer.closeCode).toBe(4403));
    expect(await device.next("call.ended")).toMatchObject({ callId });
    // 解除した子の名前を、端末に表示しない。
    await vi.waitFor(() => expect(device.received.at(-1)).toMatchObject({ standby: false, displayName: null }));
    expect(device.closeCode).toBeNull();
  });

  it("最後の子が解除すると、端末の登録と、通話の記録を削除する", async () => {
    const { device, viewer, deviceId, token } = await startCall();
    device.send({ type: "device.status", missing: ["overlay"] });
    await settle();
    expect((await remove(deviceId)).status).toBe(200);
    await vi.waitFor(() => expect([device.closeCode, viewer.closeCode]).toEqual([4403, 4403]));
    const response = await request("/api/device/ws", {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${token}`, "CF-Connecting-IP": crypto.randomUUID() },
    });
    expect(response.status).toBe(401);
    const rows = await runInDurableObject(room(), (_, { storage }) => [
      storage.sql.exec("SELECT * FROM viewers").toArray(), storage.sql.exec("SELECT * FROM calls").toArray(),
      [...storage.kv.list()],
    ]);
    expect(rows).toEqual([[], [], []]);
    const remaining = await runInDurableObject(registry(), (_, { storage }) =>
      ["devices", "device_viewers", "codes"].flatMap((table) => storage.sql.exec(`SELECT * FROM ${table}`).toArray()));
    expect(remaining).toEqual([]);
  });

  it("共有しているほかの子の、待機と通話を終了し、使用できないようにする", async () => {
    const { deviceId, token } = await pairDevice();
    await shareDevice();
    const [taro, hanako] = [await connectViewer(), await connectViewer(HANAKO)];
    taro.send(standby("太郎"));
    await settle();
    hanako.send(standby("花子"));
    await settle();
    const device = await connectDevice(token);
    await device.next("viewer.presence");
    device.send({ type: "call.start" });
    const { callId } = await hanako.next("call.started");
    const code = await issueShareCode(HANAKO);

    expect((await removeOther(deviceId, HANAKO)).status).toBe(200);
    expect(await hanako.next("call.ended")).toMatchObject({ callId, reason: "device_revoked" });
    expect(await device.next("call.ended")).toMatchObject({ callId, reason: "device_revoked" });
    await vi.waitFor(() => expect(hanako.closeCode).toBe(4403));
    expect((await requestViewerSocket(HANAKO)).status).toBe(404);
    expect(await list(HANAKO)).toEqual([]);
    expect(await list()).toMatchObject([{ id: deviceId, sharedWith: [] }]);
    // 解除する前に発行したコードも使用できない。
    expect((await redeemShareCode(code)).status).toBe(400);

    // 解除を操作した子と、端末の接続は維持する。
    expect([taro.closeCode, device.closeCode]).toEqual([null, null]);
    device.send({ type: "call.start" });
    await taro.next("call.started");
    // もう一度共有できる。
    await shareDevice();
    expect(await list(HANAKO)).toMatchObject([{ id: deviceId }]);
  });

  it("ほかの子の解除では、端末を共有していない子の指定と、形式の誤り、別サイトからの要求を拒否する", async () => {
    const { deviceId } = await pairDevice();
    await shareDevice();
    expect((await removeOther(deviceId, "jiro@example.com")).status).toBe(404);
    expect((await removeOther(deviceId, undefined)).status).toBe(400);
    expect((await removeOther(deviceId, HANAKO, TARO, "https://evil.example.com")).status).toBe(403);
    expect((await viewerRequest(`/api/viewer/devices/${deviceId}/viewers/remove`)).status).toBe(405);
    expect(await list()).toMatchObject([{ id: deviceId, sharedWith: [HANAKO] }]);
  });

  it("解除と接続が同時に行われ、解除した子の接続が残った場合も、通話を開始しない", async () => {
    const { deviceId, token } = await pairDevice();
    await shareDevice();
    const viewer = await connectViewer(HANAKO);
    viewer.send(standby("花子"));
    await settle();
    const device = await connectDevice(token);
    // Worker が CallRoom に解除を通知する前の状態
    await registry().removeViewer(HANAKO, deviceId, HANAKO);
    device.send({ type: "call.start" });
    expect(await device.next("call.ended")).toMatchObject({ reason: "device_revoked" });
    await vi.waitFor(() => expect(viewer.closeCode).toBe(4403));
    await viewer.expectNone("call.started");
    await device.expectNone("call.started");
  });
});

it("共有のコードをログに出力しない", async () => {
  const output: unknown[] = [];
  vi.spyOn(console, "log").mockImplementation((...args) => { output.push(...args); });
  await pairDevice();
  const code = await issueShareCode();
  await redeemShareCode(code);
  const text = output.map(String).join("\n");
  expect(text).toContain("viewer_added");
  for (const secret of [code, TARO, HANAKO, ORIGIN]) expect(text).not.toContain(secret);
});
