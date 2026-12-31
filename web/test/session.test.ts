import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callWarnings } from "../src/labels.ts";
import { Session } from "../src/session.ts";

/** WebRTC の接続の代わり。ICE の状態は setConnected で変更する。 */
const rtc = vi.hoisted(() => ({ last: null as unknown }));
vi.mock("../src/rtc.ts", () => ({
  RtcCall: class {
    isConnected: boolean | null = null;
    closed = false;
    constructor(_iceServers: unknown, public microphone: FakeTrack, private readonly handlers: {
      onIceState(connected: boolean): void;
    }) {
      rtc.last = this;
    }
    setConnected(connected: boolean) {
      this.isConnected = connected;
      this.handlers.onIceState(connected);
    }
    setMicrophone(track: FakeTrack) { this.microphone = track; }
    close() { this.closed = true; }
  },
}));
interface FakeRtc { microphone: FakeTrack; closed: boolean; setConnected(connected: boolean): void }
const currentRtc = () => rtc.last as FakeRtc;

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: { type: string }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string | URL) { FakeWebSocket.instances.push(this); }
  send(data: string) {
    if (data === "ping") setTimeout(() => this.onmessage?.({ data: "pong" }), 10);
    else this.sent.push(JSON.parse(data));
  }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
  receive(message: object) { this.onmessage?.({ data: JSON.stringify({ v: 1, ...message }) }); }
}
const socket = () => FakeWebSocket.instances.at(-1)!;
/** 時間を進める。接続の試行は、回線が切断されているためすべて失敗する。 */
function advanceOffline(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 500) {
    vi.advanceTimersByTime(500);
    if (socket().readyState === 0) socket().drop();
  }
}
/** 再接続に成功するまで進める。 */
function reconnect() {
  while (socket().readyState !== 0) vi.advanceTimersByTime(500);
  socket().open();
}

class FakeTrack extends EventTarget {
  enabled = true;
  readyState = "live";
  stop() { this.readyState = "ended"; }
  /** マイクが取り外された状態にする。 */
  unplug() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}
let tracks: FakeTrack[];
let microphoneAvailable: boolean;
let mediaDevices: EventTarget;
let session: Session;

beforeEach(() => {
  vi.useFakeTimers();
  tracks = [];
  microphoneAvailable = true;
  FakeWebSocket.instances = [];
  mediaDevices = Object.assign(new EventTarget(), {
    getUserMedia: async () => {
      if (!microphoneAvailable) throw new DOMException("", "NotFoundError");
      tracks.push(new FakeTrack());
      return { getAudioTracks: () => [tracks.at(-1)!] };
    },
  });
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("location", { href: "https://example.com/" });
  vi.stubGlobal("navigator", { mediaDevices });
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
  }));
  session = new Session({ onChange() {}, onTrack() {}, onConnectFailed() {} });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function startCall({ connected = true } = {}) {
  await session.startStandby("d-1", "太郎");
  socket().open();
  socket().receive({ type: "call.started", callId: "c-1", iceServers: [], peerName: "母のスマホ" });
  if (connected) currentRtc().setConnected(true);
}

describe("接続の時間制限", () => {
  it("サーバーの通知を受信できない場合も、ICE の切断から60秒で終了し、マイクを停止する", async () => {
    await startCall();
    currentRtc().setConnected(false);
    socket().drop();
    advanceOffline(59_000);
    expect(session.current.phase).toBe("call");
    advanceOffline(1_000);
    expect(session.current).toMatchObject({ phase: "idle", notice: { type: "ended", reason: "connection_lost" } });
    expect(tracks[0]!.readyState).toBe("ended");
    expect(currentRtc().closed).toBe(true);
    // 終了後は、サーバーへの再接続も停止する。
    const attempts = FakeWebSocket.instances.length;
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(attempts);
  });

  it("通話の開始から30秒以内に接続できない場合は終了する。途中の失敗では制限時間を延長しない", async () => {
    await startCall({ connected: false });
    vi.advanceTimersByTime(20_000);
    currentRtc().setConnected(false);
    vi.advanceTimersByTime(9_999);
    expect(session.current.phase).toBe("call");
    vi.advanceTimersByTime(1);
    expect(session.current).toMatchObject({ phase: "idle", notice: { reason: "connect_timeout" } });
  });

  it("60秒以内に復帰した場合は通話を継続し、次の切断から計測し直す", async () => {
    await startCall();
    for (let i = 0; i < 2; i++) {
      currentRtc().setConnected(false);
      vi.advanceTimersByTime(50_000);
      currentRtc().setConnected(true);
      vi.advanceTimersByTime(20_000);
      expect(session.current.phase).toBe("call");
    }
  });

  it("サーバーの通知で終了した通話の制限時間を、次の通話に適用しない", async () => {
    await startCall();
    currentRtc().setConnected(false);
    vi.advanceTimersByTime(50_000);
    socket().receive({ type: "call.ended", callId: "c-1", reason: "device_restarted" });
    expect(session.current.phase).toBe("standby");
    socket().receive({ type: "call.started", callId: "c-2", iceServers: [], peerName: "母のスマホ" });
    currentRtc().setConnected(true);
    vi.advanceTimersByTime(60_000);
    expect(session.current).toMatchObject({ phase: "call", notice: null });
  });

  it("時間切れで終了した後に待機すると、前の通話には復帰せずに待機を始める", async () => {
    await startCall();
    const old = socket();
    currentRtc().setConnected(false);
    vi.advanceTimersByTime(60_000);
    // 遅れて届いた終了の通知は、次の待機に影響しない。
    old.receive({ type: "call.ended", callId: "c-1", reason: "connection_lost" });
    await session.startStandby("d-1", "太郎");
    old.receive({ type: "call.ended", callId: "c-1", reason: "connection_lost" });
    socket().open();
    expect(session.current).toMatchObject({ phase: "standby", notice: null });
    expect(socket().sent.map((message) => message.type)).toEqual(["viewer.standby"]);
  });
});

describe("端末の登録の解除", () => {
  it("待機中に解除されると、待機を終了してマイクを停止し、再接続しない", async () => {
    await session.startStandby("d-1", "太郎");
    expect(String(socket().url)).toBe("wss://example.com/api/viewer/ws?device=d-1");
    socket().open();
    socket().drop(4403);
    expect(session.current).toMatchObject({ phase: "idle", notice: { type: "revoked" } });
    expect(tracks[0]!.readyState).toBe("ended");
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("切断中に解除を確認した場合は終了する。別の端末の確認の結果は無視する", async () => {
    await startCall();
    socket().drop();
    session.handleRevoked("d-2");
    expect(session.current.phase).toBe("call");
    session.handleRevoked("d-1");
    expect(session.current).toMatchObject({ phase: "idle", notice: { type: "revoked" } });
    expect(currentRtc().closed).toBe(true);
  });
});

describe("継続の確認", () => {
  const confirm = (timeoutSeconds: number) =>
    socket().receive({ type: "call.confirm", callId: "c-1", timeoutSeconds });

  it("WebSocket の切断中に応答した場合は、再送された確認を表示せずに応答する", async () => {
    await startCall();
    confirm(60);
    socket().drop();
    session.continueCall();
    reconnect();
    confirm(58);
    expect(session.current.call!.confirmUntil).toBeNull();
    expect(socket().sent.map((message) => message.type)).toContain("call.continue");
  });

  it("サーバーに届かなかった応答を、確認の再送を受信したときにもう一度送信する", async () => {
    await startCall();
    confirm(60);
    session.continueCall();
    socket().drop();
    reconnect();
    const answers = () => socket().sent.filter((message) => message.type === "call.continue").length;
    expect(answers()).toBe(0);
    confirm(55);
    expect(answers()).toBe(1);
    expect(session.current.call!.confirmUntil).toBeNull();
  });

  it("応答していない確認の再送と、次の確認は表示する", async () => {
    await startCall();
    confirm(60);
    socket().drop();
    reconnect();
    confirm(55);
    expect(session.current.call!.confirmUntil).not.toBeNull();
    session.continueCall();
    vi.advanceTimersByTime(60 * 60_000);
    confirm(60);
    expect(session.current.call!.confirmUntil).not.toBeNull();
  });
});

describe("マイクの取り外し", () => {
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const micWarning = expect.stringContaining("相手に声が届きません");

  it("別のマイクを取得できた場合は、ミュートの状態を維持して切り替える", async () => {
    await startCall();
    session.setMuted(true);
    tracks[0]!.unplug();
    await settle();
    expect(tracks).toHaveLength(2);
    expect(currentRtc().microphone).toBe(tracks[1]);
    expect(tracks[1]!.enabled).toBe(false);
    expect(callWarnings(session.current)).toEqual([]);
  });

  it("マイクを取得できない場合は警告し、接続された時点で再開する", async () => {
    await startCall();
    microphoneAvailable = false;
    tracks[0]!.unplug();
    await settle();
    expect(session.current.phase).toBe("call");
    expect(callWarnings(session.current)).toEqual([micWarning]);
    microphoneAvailable = true;
    mediaDevices.dispatchEvent(new Event("devicechange"));
    await settle();
    expect(currentRtc().microphone).toBe(tracks[1]);
    expect(callWarnings(session.current)).toEqual([]);
  });

  it("使用中のマイクが動作している場合は、機器の変更があってもマイクを取得し直さない", async () => {
    await startCall();
    mediaDevices.dispatchEvent(new Event("devicechange"));
    await settle();
    expect(tracks).toHaveLength(1);
  });

  it("取得中に通話が終了した場合は、取得したマイクを停止する", async () => {
    await startCall();
    tracks[0]!.unplug();
    socket().receive({ type: "call.ended", callId: "c-1", reason: "ended_by_device" });
    await settle();
    expect(tracks[1]!.readyState).toBe("ended");
    expect(session.current).toMatchObject({ phase: "idle", micLost: false });
  });
});
