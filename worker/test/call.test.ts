import type { Message } from "@oya-sapo/protocol";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import {
  advance, callRow, connectDevice, connectViewer, external, HANAKO, iceServersFor, pairDevice, room, settle,
  shareDevice, startCall, viewerRequest,
} from "./helpers.ts";

const SEC = 1000;
const MIN = 60 * SEC;
const standby = (displayName = "太郎"): Message => ({ type: "viewer.standby", active: true, displayName });

describe("待機と通話の開始", () => {
  it("子が待機中に親がアプリを開くと、通話が始まる", async () => {
    const { token } = await pairDevice("母のスマホ");
    const viewer = await connectViewer();
    viewer.send(standby());
    await settle();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toEqual({
      type: "viewer.presence", standby: true, displayName: "太郎", busy: false,
    });
    device.send({ type: "call.start" });

    const forDevice = await device.next("call.started");
    const forViewer = await viewer.next("call.started");
    expect(forDevice.peerName).toBe("太郎");
    expect(forViewer.peerName).toBe("母のスマホ");
    expect(forViewer.callId).toBe(forDevice.callId);
    expect(await callRow(forDevice.callId)).toMatchObject({ state: "connecting" });
  });

  it("親が先にアプリを開いた場合は、子が待機を始めた時点で通知する", async () => {
    const { token } = await pairDevice();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
    device.send({ type: "call.start" });
    expect(await device.next("error")).toMatchObject({ code: "viewer_unavailable" });

    const viewer = await connectViewer();
    await device.expectNone("viewer.presence");
    viewer.send(standby());
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true });
    device.send({ type: "call.start" });
    await device.next("call.started");
  });

  it("待機の解除と、閲覧ページを閉じた場合に、待機していないことを通知する", async () => {
    const { token } = await pairDevice();
    const device = await connectDevice(token);
    await device.next("viewer.presence");
    const viewer = await connectViewer();
    viewer.send(standby());
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true });
    viewer.send({ type: "viewer.standby", active: false });
    // 解除後も「○○さんの準備を待っています」と表示できるように、名前は残す。
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false, displayName: "太郎" });
    viewer.send(standby());
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true });
    viewer.close();
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false, displayName: "太郎" });
  });

  it("死活確認の応答が途絶えた子を、待機中として扱わない", async () => {
    const { token } = await pairDevice();
    const viewer = await connectViewer();
    viewer.send(standby());
    await settle();
    await advance(3 * MIN);
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
  });

  it("死活確認が途絶えた子が接続し直して待機すると、待っている親に通知する", async () => {
    const { token } = await pairDevice();
    const suspended = await connectViewer();
    suspended.send(standby());
    await settle();
    await advance(3 * MIN);
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
    // ping には Durable Object を休止したまま応答するため、再開は検知できない。ページは接続し直す必要がある。
    suspended.sendRaw("ping");
    await device.expectNone("viewer.presence");
    const viewer = await connectViewer();
    viewer.send(standby());
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
    device.send({ type: "call.start" });
    expect((await viewer.next("call.started")).callId).toBe((await device.next("call.started")).callId);
  });

  it("同じ子が別のページで待機すると、前のページの待機を解除する", async () => {
    await pairDevice();
    await shareDevice();
    const first = await connectViewer();
    first.send(standby());
    await settle();
    const other = await connectViewer(HANAKO);
    other.send(standby("花子"));
    await settle();
    const second = await connectViewer();
    second.send(standby());
    await vi.waitFor(() => expect(first.closeCode).toBe(4001));
    expect(other.closeCode).toBeNull();
  });

  it("通話中に同じ子が別のページで待機しても、終了後に自動で再び接続しない", async () => {
    const { device, viewer, callId } = await startCall();
    const second = await connectViewer();
    second.send(standby());
    await settle();
    await device.expectNone("call.ended");
    viewer.send({ type: "call.end", callId });
    await device.next("call.ended");
    await vi.waitFor(() => expect(second.closeCode).toBe(4001));
    await settle();
    expect(device.received.at(-1)).toMatchObject({ type: "viewer.presence", standby: false });
  });

  it("重複した call.start では、通話を1件だけ開始する", async () => {
    const { device } = await startCall();
    device.send({ type: "call.start" });
    await device.expectNone("call.started");
    await device.expectNone("call.ended");
  });

  it("子が選択した端末とだけ接続する", async () => {
    const [mother, father] = [await pairDevice("母のスマホ"), await pairDevice("父のタブレット")];
    const viewer = await connectViewer(undefined, father.deviceId);
    viewer.send(standby());
    await settle();
    const other = await connectDevice(mother.token);
    expect(await other.next("viewer.presence")).toMatchObject({ standby: false });
    other.send({ type: "call.start" });
    expect(await other.next("error")).toMatchObject({ code: "viewer_unavailable" });
    const device = await connectDevice(father.token);
    device.send({ type: "call.start" });
    await device.next("call.started");
    expect(await viewer.next("call.started")).toMatchObject({ peerName: "父のタブレット" });
  });

  it("別の端末の通話中でも、通話を開始できる。それぞれの通話は互いに影響しない", async () => {
    const first = await startCall();
    const { deviceId, token } = await pairDevice("父のタブレット", HANAKO);
    const viewer = await connectViewer(HANAKO, deviceId);
    viewer.send(standby("花子"));
    await settle();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true, displayName: "花子", busy: false });
    device.send({ type: "call.start" });
    const { callId } = await device.next("call.started");
    await viewer.next("call.started");
    viewer.send({ type: "call.end", callId });
    await device.next("call.ended");
    await first.device.expectNone("call.ended");
    await first.viewer.expectNone("call.ended");
    expect(await callRow(first.callId)).toMatchObject({ state: "active" });
  });

  it("端末を共有している子が同時に待機している場合は、最後に待機を始めた子と接続する", async () => {
    const { token } = await pairDevice();
    await shareDevice();
    const taro = await connectViewer();
    taro.send(standby());
    await settle();
    const hanako = await connectViewer(HANAKO);
    hanako.send(standby("花子"));
    await settle();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true, displayName: "花子" });
    device.send({ type: "call.start" });
    expect(await device.next("call.started")).toMatchObject({ peerName: "花子" });
    await hanako.next("call.started");
    await taro.expectNone("call.started");
  });
});

describe("TURN の認証情報", () => {
  it("親用と子用に1回ずつ、有効期間4時間で取得する", async () => {
    const { token } = await pairDevice();
    const viewer = await connectViewer();
    viewer.send(standby());
    await settle();
    const device = await connectDevice(token);
    device.send({ type: "call.start" });
    const servers = [
      (await device.next("call.started")).iceServers, (await viewer.next("call.started")).iceServers,
    ];
    expect(servers).toEqual([iceServersFor(1), iceServersFor(2)]);
    expect(external.turnRequests).toEqual(Array(2).fill({
      url: "https://rtc.live.cloudflare.com/v1/turn/keys/test-turn-key/credentials/generate-ice-servers",
      authorization: "Bearer test-turn-api-token",
      body: { ttl: 14_400 },
    }));
    expect(JSON.stringify([device.received, viewer.received])).not.toContain("test-turn-api-token");
  });

  it("取得できない場合は STUN だけで通話を開始し、子に通知する", async () => {
    external.turnStatus = 500;
    const { device, viewer } = await startCall({ connected: false });
    const started = device.received.find((m) => m.type === "call.started");
    expect(started).toMatchObject({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] });
    expect(await viewer.next("error")).toMatchObject({ code: "turn_unavailable" });
    await device.expectNone("error");
  });

  it("取得中に子がいなくなった場合に、終了した通話の開始を通知しない", async () => {
    const { token } = await pairDevice();
    const viewer = await connectViewer();
    viewer.send(standby());
    await settle();
    const device = await connectDevice(token);
    let release = () => {};
    external.onTurn = () => new Promise((resolve) => { release = resolve; });
    device.send({ type: "call.start" });
    await vi.waitFor(() => expect(external.turnRequests).toHaveLength(2));
    const id = await runInDurableObject(room(), (_, state) =>
      state.storage.sql.exec<{ id: string }>("SELECT id FROM calls").one().id);
    device.send({ type: "call.end", callId: id });
    await device.next("call.ended");
    release();
    await device.expectNone("call.started");
    await viewer.expectNone("call.started");
  });
});

describe("中継", () => {
  it("SDP と ICE candidate を相手だけに転送する", async () => {
    const { device, viewer, callId } = await startCall({ connected: false });
    await shareDevice();
    const bystander = await connectViewer(HANAKO);
    device.send({ type: "rtc.offer", callId, sdp: "offer-sdp" });
    expect(await viewer.next("rtc.offer")).toEqual({ type: "rtc.offer", callId, sdp: "offer-sdp" });
    viewer.send({ type: "rtc.answer", callId, sdp: "answer-sdp" });
    expect(await device.next("rtc.answer")).toEqual({ type: "rtc.answer", callId, sdp: "answer-sdp" });
    const candidate = { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 };
    device.send({ type: "rtc.ice", callId, candidate });
    expect(await viewer.next("rtc.ice")).toMatchObject({ candidate });
    viewer.send({ type: "rtc.ice", callId, candidate: null });
    expect(await device.next("rtc.ice")).toMatchObject({ candidate: null });
    expect(bystander.received).toEqual([]);
  });

  it("画面、音声、音量のメッセージを転送する", async () => {
    const { device, viewer, callId } = await startCall();
    viewer.send({ type: "screen.request", callId });
    await device.next("screen.request");
    device.send({ type: "screen.state", callId, state: "sharing", reason: null });
    expect(await viewer.next("screen.state")).toMatchObject({ state: "sharing" });
    viewer.send({ type: "audio.volume", callId, volume: 80 });
    expect(await device.next("audio.volume")).toMatchObject({ volume: 80 });
    device.send({ type: "audio.state", callId, muted: false, micSilenced: true, inPhoneCall: true, volume: 80 });
    expect(await viewer.next("audio.state")).toMatchObject({ micSilenced: true, volume: 80 });
  });

  it("画面共有の停止は、通話の状態に影響しない", async () => {
    const { device, viewer, callId } = await startCall();
    device.send({ type: "screen.state", callId, state: "off", reason: "screen_locked" });
    await viewer.next("screen.state");
    expect(await callRow(callId)).toMatchObject({ state: "active" });
  });

  it("通話に参加していない接続からのメッセージを拒否する", async () => {
    const { device, viewer, callId } = await startCall();
    await shareDevice();
    const other = await connectViewer(HANAKO);
    other.send({ type: "call.end", callId });
    expect(await other.next("error")).toMatchObject({ code: "not_in_call" });
    other.send({ type: "call.resume", callId });
    expect(await other.next("call.ended")).toMatchObject({ reason: "not_found" });
    other.send({ type: "audio.volume", callId, volume: 0 });
    await device.expectNone("audio.volume");
    await viewer.expectNone("call.ended");
  });

  it("形式が誤っているメッセージはエラーを返し、転送しない", async () => {
    const { device, viewer, callId } = await startCall();
    device.sendRaw("{");
    expect(await device.next("error")).toEqual({ type: "error", code: "bad_message" });
    device.sendRaw(JSON.stringify({ v: 2, type: "call.end", callId }));
    expect(await device.next("error")).toEqual({ type: "error", code: "unsupported_version" });
    device.send({ type: "call.continue", callId });
    expect(await device.next("error")).toEqual({ type: "error", code: "bad_message" });
    await viewer.expectNone("call.ended");
  });
});

describe("状態遷移と終了", () => {
  it("ICE の報告に応じて状態を保存する", async () => {
    const { device, callId } = await startCall();
    expect(await callRow(callId)).toMatchObject({ state: "active" });
    device.send({ type: "call.state", callId, state: "disconnected" });
    await settle();
    expect(await callRow(callId)).toMatchObject({ state: "reconnecting" });
    device.send({ type: "call.state", callId, state: "connected" });
    await settle();
    expect(await callRow(callId)).toMatchObject({ state: "active" });
  });

  it("子が終了すると、両者に通知して待機を解除する", async () => {
    const { device, viewer, callId } = await startCall();
    viewer.send({ type: "call.end", callId });
    for (const socket of [device, viewer]) {
      expect(await socket.next("call.ended")).toEqual({ type: "call.ended", callId, reason: "ended_by_viewer" });
    }
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false, busy: false });
    expect(await callRow(callId)).toMatchObject({ state: "ended", end_reason: "ended_by_viewer" });
    device.send({ type: "call.start" });
    expect(await device.next("error")).toMatchObject({ code: "viewer_unavailable" });
  });

  it("親が終了した場合も、待機を解除する", async () => {
    const { device, viewer, callId } = await startCall();
    device.send({ type: "call.end", callId });
    expect(await viewer.next("call.ended")).toMatchObject({ reason: "ended_by_device" });
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
  });

  it("終了済みの通話へのメッセージには、終了の理由を返す", async () => {
    const { device, viewer, callId } = await startCall();
    viewer.send({ type: "call.end", callId });
    await device.next("call.ended");
    device.send({ type: "call.state", callId, state: "disconnected" });
    expect(await device.next("call.ended")).toMatchObject({ reason: "ended_by_viewer" });
  });

  it("通話中の端末を失効させると、通話を終了する", async () => {
    const { device, viewer, deviceId } = await startCall();
    await viewerRequest(`/api/viewer/devices/${deviceId}`, { method: "DELETE" });
    expect(await viewer.next("call.ended")).toMatchObject({ reason: "device_revoked" });
    await vi.waitFor(() => expect(device.closeCode).toBe(4403));
  });
});

describe("時間制限(Alarm)", () => {
  it("30秒以内に接続できない場合は終了する", async () => {
    const { device, viewer } = await startCall({ connected: false });
    await advance(29 * SEC);
    await device.expectNone("call.ended");
    await advance(2 * SEC);
    expect(await device.next("call.ended")).toMatchObject({ reason: "connect_timeout" });
    expect(await viewer.next("call.ended")).toMatchObject({ reason: "connect_timeout" });
  });

  it("ICE の切断から60秒で終了する", async () => {
    const { device, viewer, callId } = await startCall();
    device.send({ type: "call.state", callId, state: "disconnected" });
    await settle();
    await advance(58 * SEC);
    await viewer.expectNone("call.ended");
    await advance(3 * SEC);
    expect(await viewer.next("call.ended")).toMatchObject({ reason: "connection_lost" });
  });

  it("60秒以内に復帰した場合は継続する", async () => {
    const { device, viewer, callId } = await startCall();
    device.send({ type: "call.state", callId, state: "disconnected" });
    await settle();
    await advance(50 * SEC);
    device.send({ type: "call.state", callId, state: "connected" });
    await settle();
    await advance(5 * MIN);
    await viewer.expectNone("call.ended");
  });

  it("60分後に子だけに継続を確認し、応答がなければ1分後に終了する", async () => {
    const { device, viewer, callId } = await startCall();
    await advance(60 * MIN);
    expect(await viewer.next("call.confirm")).toEqual({ type: "call.confirm", callId, timeoutSeconds: 60 });
    await device.expectNone("call.confirm");
    await advance(MIN);
    expect(await device.next("call.ended")).toMatchObject({ reason: "confirm_timeout" });
  });

  it("応答すると継続し、60分後に再び確認する。3時間で終了する", async () => {
    const { device, viewer, callId } = await startCall();
    for (let i = 0; i < 2; i++) {
      await advance(60 * MIN);
      await viewer.next("call.confirm");
      viewer.send({ type: "call.continue", callId });
      await settle();
    }
    await advance(59 * MIN);
    await device.expectNone("call.ended");
    await advance(2 * MIN);
    expect(await device.next("call.ended")).toMatchObject({ reason: "max_duration" });
    await viewer.expectNone("call.confirm");
  });

  it("通話の終了後は、子のログインの有効期限の Alarm だけを残す", async () => {
    const getAlarm = () => runInDurableObject(room(), (_, state) => state.storage.getAlarm());
    const { device, viewer, callId } = await startCall();
    expect(await getAlarm()).toBeLessThanOrEqual(Date.now() + 60 * MIN);
    viewer.send({ type: "call.end", callId });
    await device.next("call.ended");
    expect(await getAlarm()).toBeGreaterThan(Date.now() + 23 * 60 * MIN);
    viewer.close();
    await settle();
    await advance(24 * 60 * MIN);
    expect(await getAlarm()).toBeNull();
  });
});

describe("子のログインの有効期限", () => {
  it("待機中に期限が切れると、接続を閉じて、待機していないことを親に通知する", async () => {
    const { token, deviceId } = await pairDevice();
    const viewer = await connectViewer(undefined, deviceId, { loginDuration: MIN });
    viewer.send(standby());
    await settle();
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true });
    await advance(50 * SEC);
    expect(viewer.closeCode).toBeNull();
    await advance(10 * SEC);
    await vi.waitFor(() => expect(viewer.closeCode).toBe(4401));
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
  });

  it("Alarm の実行が遅れた場合も、期限が切れた子とは通話を開始しない", async () => {
    const { token, deviceId } = await pairDevice();
    const viewer = await connectViewer(undefined, deviceId, { loginDuration: MIN });
    viewer.send(standby());
    await settle();
    const device = await connectDevice(token);
    await device.next("viewer.presence");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + MIN });
    device.send({ type: "call.start" });
    expect(await device.next("error")).toMatchObject({ code: "viewer_unavailable" });
    // 期限が切れた接続からは、待機を始められない。
    viewer.send(standby());
    await vi.waitFor(() => expect(viewer.closeCode).toBe(4401));
    await viewer.expectNone("call.started");
  });

  it("通話中に期限が切れた場合は通話を継続し、次の通話は開始しない", async () => {
    const { device, viewer, callId, token } = await startCall({ loginDuration: MIN });
    await advance(2 * MIN);
    viewer.send({ type: "screen.request", callId });
    await device.next("screen.request");
    expect(viewer.closeCode).toBeNull();
    // 親がアプリを開き直した。
    device.close();
    const restarted = await connectDevice(token);
    restarted.send({ type: "call.start" });
    expect(await viewer.next("call.ended")).toMatchObject({ callId, reason: "device_restarted" });
    await vi.waitFor(() => expect(viewer.closeCode).toBe(4401));
    expect(await restarted.next("error")).toMatchObject({ code: "viewer_unavailable" });
    // ログインし直した子とは、通話を開始できる。
    const relogin = await connectViewer();
    relogin.send(standby());
    await vi.waitFor(() => expect(restarted.received.at(-1)).toMatchObject({ type: "viewer.presence", standby: true }));
    restarted.send({ type: "call.start" });
    await relogin.next("call.started");
  });

  it("期限を保存していない以前の版の接続は、親の端末が接続した時点で閉じる", async () => {
    const { token } = await pairDevice();
    const viewer = await connectViewer();
    viewer.send(standby());
    await settle();
    await runInDurableObject(room(), (_, state) => {
      const [ws] = state.getWebSockets("viewer");
      const { expiresAt, ...info } = ws!.deserializeAttachment();
      expect(expiresAt).toBeGreaterThan(Date.now());
      ws!.serializeAttachment(info);
    });
    const device = await connectDevice(token);
    expect(await device.next("viewer.presence")).toMatchObject({ standby: false });
    await vi.waitFor(() => expect(viewer.closeCode).toBe(4401));
  });
});

describe("WebSocket の再接続", () => {
  it("子の WebSocket が切断されても通話を継続し、callId で復帰する", async () => {
    const { device, viewer, callId } = await startCall();
    device.send({ type: "screen.state", callId, state: "sharing", reason: null });
    await viewer.next("screen.state");
    viewer.close();
    await device.expectNone("call.ended");
    // 切断中の状態の変化を、復帰時に再送する。
    device.send({ type: "screen.state", callId, state: "off", reason: "denied" });
    await settle();

    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    expect(await resumed.next("screen.state")).toMatchObject({ state: "off", reason: "denied" });
    resumed.send({ type: "audio.volume", callId, volume: 50 });
    expect(await device.next("audio.volume")).toMatchObject({ volume: 50 });
    resumed.send({ type: "call.end", callId });
    expect(await device.next("call.ended")).toMatchObject({ reason: "ended_by_viewer" });
  });

  it("親は同じ端末トークンで復帰し、古い接続を閉じる", async () => {
    const { device, viewer, callId, token } = await startCall();
    const resumed = await connectDevice(token);
    await vi.waitFor(() => expect(device.closeCode).toBe(4001));
    resumed.send({ type: "call.resume", callId });
    await settle();
    resumed.send({ type: "rtc.offer", callId, sdp: "restart" });
    expect(await viewer.next("rtc.offer")).toMatchObject({ sdp: "restart" });
    await viewer.expectNone("call.ended");
  });

  it("両者が60秒以上切断した場合は終了し、復帰の要求に理由を返す", async () => {
    const { device, viewer, callId } = await startCall();
    device.close();
    viewer.close();
    await settle();
    await advance(61 * SEC);
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    expect(await resumed.next("call.ended")).toMatchObject({ reason: "connection_lost" });
  });

  it("継続の確認中に復帰した子へ、残り時間を再送する", async () => {
    const { viewer, callId } = await startCall();
    viewer.close();
    await settle();
    await advance(60 * MIN + 20 * SEC);
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    expect((await resumed.next("call.confirm")).timeoutSeconds).toBeLessThanOrEqual(40);
  });

  it("親がアプリを開き直すと、子の操作なしで新しい通話を開始する", async () => {
    const { viewer, callId, token } = await startCall();
    const reopened = await connectDevice(token);
    expect(await reopened.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
    reopened.send({ type: "call.start" });
    expect(await viewer.next("call.ended")).toMatchObject({ callId, reason: "device_restarted" });
    const { callId: newId } = await reopened.next("call.started");
    expect((await viewer.next("call.started")).callId).toBe(newId);
    expect(newId).not.toBe(callId);
  });

  it("子が復帰した後に親がアプリを開き直しても、新しい通話を開始する", async () => {
    const { viewer, callId, token } = await startCall();
    viewer.close();
    await settle();
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    await settle();
    const reopened = await connectDevice(token);
    expect(await reopened.next("viewer.presence")).toMatchObject({ standby: true });
    reopened.send({ type: "call.start" });
    expect(await resumed.next("call.ended")).toMatchObject({ callId, reason: "device_restarted" });
    expect((await resumed.next("call.started")).callId).toBe((await reopened.next("call.started")).callId);
  });

  it("子の切断中に親がアプリを開き直した場合は、子の復帰を通知する", async () => {
    const { viewer, callId, token } = await startCall();
    viewer.close();
    await settle();
    const reopened = await connectDevice(token);
    expect(await reopened.next("viewer.presence")).toMatchObject({ standby: false });
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    expect(await reopened.next("viewer.presence")).toMatchObject({ standby: true });
    reopened.send({ type: "call.start" });
    expect(await resumed.next("call.ended")).toMatchObject({ callId, reason: "device_restarted" });
    await resumed.next("call.started");
  });

  it("終了した通話への復帰を親が要求しても、子の接続を維持する", async () => {
    const { viewer, callId, token } = await startCall();
    const reopened = await connectDevice(token);
    reopened.send({ type: "call.start" });
    await reopened.next("call.started");
    reopened.send({ type: "call.resume", callId });
    expect(await reopened.next("call.ended")).toMatchObject({ callId, reason: "device_restarted" });
    await settle();
    expect(viewer.closeCode).toBeNull();
  });

  it("子の切断を検知する前に親がアプリを開き直した場合は、復帰した子との通話に置き換える", async () => {
    const { viewer: stale, callId, token } = await startCall();
    const reopened = await connectDevice(token);
    reopened.send({ type: "call.start" });
    const { callId: lostId } = await reopened.next("call.started");
    // 子は call.ended と call.started を受信していないため、前の通話への復帰を要求する。
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    expect(await resumed.next("call.ended")).toMatchObject({ callId, reason: "device_restarted" });
    await vi.waitFor(() => expect(stale.closeCode).toBe(4001));
    resumed.send(standby());
    expect(await reopened.next("call.ended")).toMatchObject({ callId: lostId, reason: "viewer_restarted" });
    expect(await reopened.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
    reopened.send({ type: "call.start" });
    expect((await resumed.next("call.started")).callId).toBe((await reopened.next("call.started")).callId);
  });

  /** 切断をサーバーが検知していない子の接続に、通話が割り当てられた状態にする。 */
  async function startStaleCall() {
    const { token } = await pairDevice();
    const stale = await connectViewer();
    stale.send(standby());
    await settle();
    const device = await connectDevice(token);
    await device.next("viewer.presence");
    device.send({ type: "call.start" });
    const { callId } = await device.next("call.started");
    return { token, stale, device, callId };
  }

  it("子の古い接続に通話が割り当てられた場合は、新しい接続で待機した子との通話に置き換える", async () => {
    const { token, stale, device, callId: lostId } = await startStaleCall();
    const viewer = await connectViewer();
    viewer.send(standby());
    expect(await device.next("call.ended")).toMatchObject({ callId: lostId, reason: "viewer_restarted" });
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
    await vi.waitFor(() => expect(stale.closeCode).toBe(4001));
    device.send({ type: "call.start" });
    const { callId } = await device.next("call.started");
    expect((await viewer.next("call.started")).callId).toBe(callId);

    // 古い接続の close イベントが遅れて届いても、新しい通話と待機に影響しない。
    stale.close();
    await settle();
    device.send({ type: "call.state", callId, state: "connected" });
    await settle();
    await advance(2 * MIN);
    await device.expectNone("call.ended");
    expect(viewer.closeCode).toBeNull();
    expect(await callRow(callId)).toMatchObject({ state: "active" });
    const reopened = await connectDevice(token);
    expect(await reopened.next("viewer.presence")).toMatchObject({ standby: true });
  });

  it("子の古い接続が残ったまま親がアプリを開き直した場合も、新しい接続で待機した子との通話に置き換える", async () => {
    const { token, stale } = await startStaleCall();
    const reopened = await connectDevice(token);
    reopened.send({ type: "call.start" });
    const { callId: lostId } = await reopened.next("call.started");
    const viewer = await connectViewer();
    viewer.send(standby());
    expect(await reopened.next("call.ended")).toMatchObject({ callId: lostId, reason: "viewer_restarted" });
    await vi.waitFor(() => expect(stale.closeCode).toBe(4001));
    reopened.send({ type: "call.start" });
    expect((await viewer.next("call.started")).callId).toBe((await reopened.next("call.started")).callId);
  });

  it("接続の途中のページが応答している場合は、同じ子が別のページで待機しても通話を継続する", async () => {
    const { device, viewer, callId } = await startCall({ connected: false });
    viewer.send({ type: "audio.state", callId, muted: false, micSilenced: false, inPhoneCall: false });
    await device.next("audio.state");
    const second = await connectViewer();
    second.send(standby());
    await device.expectNone("call.ended");
    expect(await callRow(callId)).toMatchObject({ state: "connecting" });
    expect(viewer.closeCode).toBeNull();
  });

  it("通話中のページの WebSocket が切断されても、別のページの待機に置き換えずに復帰できる", async () => {
    const { device, viewer, callId } = await startCall();
    const second = await connectViewer();
    second.send(standby());
    await settle();
    viewer.close();
    await device.expectNone("call.ended");
    const resumed = await connectViewer();
    resumed.send({ type: "call.resume", callId });
    await settle();
    second.send(standby());
    await device.expectNone("call.ended");
    resumed.send({ type: "screen.request", callId });
    await device.next("screen.request");
  });

  it("通話に参加している接続から待機の開始を受信しても、通話を継続する", async () => {
    const { viewer, token } = await startCall();
    const reopened = await connectDevice(token);
    reopened.send({ type: "call.start" });
    await reopened.next("call.started");
    // 閲覧ページは、前の通話の call.ended を受信すると待機の開始を送信する。
    viewer.send(standby());
    await reopened.expectNone("call.ended");
    expect(viewer.closeCode).toBeNull();
  });

  it.each([
    { name: "接続の途中", connected: false, reason: "connect_timeout", seconds: 31 },
    { name: "通話中", connected: true, reason: "connection_lost", seconds: 61 },
  ])("$name: 子の回線が切断され、別のページで待機した場合は、時間切れの後も待機を維持する",
    async ({ connected, reason, seconds }) => {
      const { device, viewer: stale, callId } = await startCall({ connected });
      stale.send({ type: "audio.state", callId, muted: false, micSilenced: false, inPhoneCall: false });
      await device.next("audio.state");
      const reloaded = await connectViewer();
      reloaded.send(standby());
      device.send({ type: "call.state", callId, state: "disconnected" });
      await settle();
      await advance(seconds * SEC);
      expect(await device.next("call.ended")).toMatchObject({ callId, reason });
      expect(await device.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
      expect(reloaded.closeCode).toBeNull();
      device.send({ type: "call.start" });
      expect((await reloaded.next("call.started")).callId).toBe((await device.next("call.started")).callId);
    });

  it("親の切断中に子が閲覧ページを開き直した場合は、親の復帰後に待機中の子を通知する", async () => {
    const { device, viewer, callId, token } = await startCall();
    device.close();
    viewer.close();
    await settle();
    const reloaded = await connectViewer();
    reloaded.send(standby());
    await settle();
    const resumed = await connectDevice(token);
    resumed.send({ type: "call.resume", callId });
    expect(await resumed.next("call.ended")).toMatchObject({ callId, reason: "viewer_restarted" });
    // 親アプリは通話中に受信した viewer.presence を処理しないため、終了の通知の後にもう一度必要になる。
    expect(await resumed.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
    resumed.send({ type: "call.start" });
    expect((await reloaded.next("call.started")).callId).toBe((await resumed.next("call.started")).callId);
  });

  it("子が閲覧ページを再読み込みして待機すると、親の操作なしで新しい通話を開始できる", async () => {
    const { device, viewer, callId } = await startCall();
    viewer.close();
    await device.next("viewer.presence");
    const reloaded = await connectViewer();
    reloaded.send(standby());
    expect(await device.next("call.ended")).toMatchObject({ callId, reason: "viewer_restarted" });
    expect(await device.next("viewer.presence")).toMatchObject({ standby: true, busy: false });
    device.send({ type: "call.start" });
    expect((await reloaded.next("call.started")).callId).not.toBe(callId);
  });
});

describe("Durable Object の休止", () => {
  it("休止から復帰しても、待機と通話の状態を維持する", async () => {
    const { device, viewer, callId } = await startCall();
    await evictDurableObject(room());
    viewer.send({ type: "screen.request", callId });
    await device.next("screen.request");
    expect(await callRow(callId)).toMatchObject({ state: "active" });
    await evictDurableObject(room());
    await advance(60 * MIN);
    await viewer.next("call.confirm");
  });

  it("ping には、保存した状態を変更せずに pong を返す", async () => {
    await pairDevice();
    const viewer = await connectViewer();
    const pongs: unknown[] = [];
    const raw = (viewer as unknown as { ws: WebSocket }).ws;
    raw.addEventListener("message", ({ data }) => { pongs.push(data); }, { once: true });
    viewer.sendRaw("ping");
    await vi.waitFor(() => expect(pongs).toEqual(["pong"]));
  });
});
