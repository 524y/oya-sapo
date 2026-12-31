import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Signaling } from "../src/signaling.ts";

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) { FakeWebSocket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
}
const sockets = FakeWebSocket.instances;
const handlers = { onOpen: vi.fn(), onMessage: vi.fn(), onDown: vi.fn(), onReplaced: vi.fn(), onRevoked: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWebSocket);
  const target = new EventTarget();
  vi.stubGlobal("window", Object.assign(target, {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
  }));
});
afterEach(() => {
  sockets.length = 0;
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("切断後に、間隔を延ばしながら再接続する", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  sockets[0]!.drop();
  expect(handlers.onDown).toHaveBeenLastCalledWith(true);
  vi.advanceTimersByTime(700);
  expect(sockets).toHaveLength(2);
  sockets[1]!.drop();
  expect(handlers.onDown).toHaveBeenLastCalledWith(false);
  vi.advanceTimersByTime(700);
  expect(sockets).toHaveLength(2);
  vi.advanceTimersByTime(700);
  expect(sockets).toHaveLength(3);
  signaling.stop();
});

it("30秒ごとに ping を送信し、10秒以内に応答がなければ接続し直す", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  vi.advanceTimersByTime(30_000);
  expect(sockets[0]!.sent).toEqual(["ping"]);
  sockets[0]!.onmessage!({ data: "pong" });
  vi.advanceTimersByTime(15_000);
  expect(handlers.onDown).not.toHaveBeenCalled();
  vi.advanceTimersByTime(25_000);
  expect(handlers.onDown).toHaveBeenCalledOnce();
  expect(handlers.onMessage).not.toHaveBeenCalled();
  signaling.stop();
});

it("ページの処理が90秒以上停止していた場合は、ping を再開せずに接続し直す", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  vi.advanceTimersByTime(30_000);
  sockets[0]!.onmessage!({ data: "pong" });
  // 停止中は、時刻だけが進み、タイマーは実行されない。
  vi.setSystemTime(Date.now() + 90_000);
  vi.advanceTimersByTime(30_000);
  expect(sockets[0]!.sent).toEqual(["ping"]);
  expect(handlers.onDown).toHaveBeenCalledWith(true);
  vi.advanceTimersByTime(700);
  expect(sockets).toHaveLength(2);
  signaling.stop();
});

it("停止していたページを再び表示した場合は、次の ping を待たずに接続し直す", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  vi.setSystemTime(Date.now() + 200_000);
  window.dispatchEvent(new Event("visibilitychange"));
  expect(handlers.onDown).toHaveBeenCalledWith(true);
  signaling.stop();
  window.dispatchEvent(new Event("visibilitychange"));
  expect(handlers.onDown).toHaveBeenCalledOnce();
});

it("背面のページのタイマーが1分間隔に制限されても、接続を維持する", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  for (let i = 0; i < 5; i++) {
    vi.setSystemTime(Date.now() + 30_000);
    vi.advanceTimersByTime(30_000);
    sockets[0]!.onmessage!({ data: "pong" });
  }
  expect(handlers.onDown).not.toHaveBeenCalled();
  expect(sockets[0]!.sent).toHaveLength(5);
  signaling.stop();
});

it("停止した後は再接続しない", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  signaling.stop();
  vi.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(1);
  expect(signaling.send({ type: "viewer.standby", active: false })).toBe(false);
});

it("別のページに置き換えられた場合は再接続しない", () => {
  new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  sockets[0]!.drop(4001);
  vi.advanceTimersByTime(60_000);
  expect(handlers.onReplaced).toHaveBeenCalledOnce();
  expect(handlers.onDown).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(1);
});

it("端末の登録が解除された場合は再接続しない", () => {
  new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  sockets[0]!.drop(4403);
  vi.advanceTimersByTime(60_000);
  expect(handlers.onRevoked).toHaveBeenCalledOnce();
  expect(handlers.onReplaced).not.toHaveBeenCalled();
  expect(handlers.onDown).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(1);
});

it("ログインの有効期限が切れた場合は、ログインを確認するために再接続する", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  sockets[0]!.drop(4401);
  expect(handlers.onDown).toHaveBeenLastCalledWith(true);
  vi.advanceTimersByTime(1_000);
  expect(sockets).toHaveLength(2);
  // ログインしていないため、Access が接続を拒否する。
  sockets[1]!.drop(1006);
  expect(handlers.onDown).toHaveBeenLastCalledWith(false);
  signaling.stop();
});

it("定義にないメッセージを無視する", () => {
  const signaling = new Signaling("wss://example.com", handlers);
  sockets[0]!.open();
  sockets[0]!.onmessage!({ data: '{"v":1,"type":"future.message"}' });
  sockets[0]!.onmessage!({ data: "{" });
  expect(handlers.onMessage).not.toHaveBeenCalled();
  sockets[0]!.onmessage!({ data: '{"v":1,"type":"error","code":"busy"}' });
  expect(handlers.onMessage).toHaveBeenCalledWith({ type: "error", code: "busy" });
  signaling.stop();
});
