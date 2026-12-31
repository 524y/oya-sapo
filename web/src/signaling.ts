import {
  CLOSE_REPLACED, CLOSE_REVOKED, encodeMessage, parseMessage, PING, PONG, type Message, type MessageFrom,
} from "@oya-sapo/protocol";

const PING_INTERVAL = 30_000;
const PONG_TIMEOUT = 10_000;
const OPEN_TIMEOUT = 15_000;
/**
 * 前回の ping からこの時間が経過した場合は、ページの処理が停止していたとみなし、接続し直す。
 * サーバーは、ping が150秒途絶えた子を待機中とみなさない。ping には休止したまま自動で応答するため、
 * 再開したことを検知できない。背面のページではタイマーが1分間隔に制限されるため、それより長くする。
 */
const SUSPENDED_AFTER = 90_000;
const MAX_RETRY_DELAY = 10_000;

export type Incoming = MessageFrom<"server" | "device">;

interface Handlers {
  onOpen(): void;
  onMessage(message: Incoming): void;
  /** 切断された場合に呼び出す。opened は、接続に成功した後の切断かどうかを示す。 */
  onDown(opened: boolean): void;
  /** 別のページに置き換えられた場合に呼び出す。再接続しない。 */
  onReplaced(): void;
  /** 端末の登録が解除された場合に呼び出す。再接続しない。 */
  onRevoked(): void;
}

/** 自動で再接続する WebSocket。 */
export class Signaling {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private retryTimer = 0;
  private pingTimer = 0;
  private watchdog = 0;
  /** 死活確認を行う。接続中だけ設定する。 */
  private beat: (() => void) | null = null;

  constructor(private readonly url: string, private readonly handlers: Handlers) {
    window.addEventListener("online", this.reconnectNow);
    window.addEventListener("visibilitychange", this.handleVisibility);
    this.connect();
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(message: Message): boolean {
    if (!this.isOpen) return false;
    this.ws!.send(encodeMessage(message));
    return true;
  }

  stop(): void {
    this.stopped = true;
    window.removeEventListener("online", this.reconnectNow);
    window.removeEventListener("visibilitychange", this.handleVisibility);
    clearTimeout(this.retryTimer);
    this.release();
  }

  private readonly reconnectNow = () => {
    if (this.stopped || this.ws) return;
    clearTimeout(this.retryTimer);
    this.connect();
  };

  /** 停止していたページが再び表示された場合に、次の ping を待たずに接続を確認する。 */
  private readonly handleVisibility = () => this.beat?.();

  private connect(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    let opened = false;
    const down = () => {
      if (this.ws !== ws) return;
      this.release();
      this.handlers.onDown(opened);
      if (this.stopped) return;
      const delay = Math.min(500 * 2 ** this.attempts++, MAX_RETRY_DELAY);
      this.retryTimer = window.setTimeout(() => this.connect(), delay * (0.75 + Math.random() / 2));
    };
    this.watchdog = window.setTimeout(down, OPEN_TIMEOUT);
    ws.onopen = () => {
      opened = true;
      this.attempts = 0;
      clearTimeout(this.watchdog);
      let lastPing = Date.now();
      this.beat = () => {
        if (Date.now() - lastPing >= SUSPENDED_AFTER) return down();
        lastPing = Date.now();
        ws.send(PING);
        clearTimeout(this.watchdog);
        this.watchdog = window.setTimeout(down, PONG_TIMEOUT);
      };
      this.pingTimer = window.setInterval(this.beat, PING_INTERVAL);
      this.handlers.onOpen();
    };
    ws.onmessage = ({ data }) => {
      clearTimeout(this.watchdog);
      if (typeof data !== "string" || data === PONG) return;
      const parsed = parseMessage(data, ["server", "device"]);
      // 新しい版のサーバーが追加したメッセージは無視する。
      if (parsed.ok) this.handlers.onMessage(parsed.message);
    };
    ws.onclose = ({ code }) => {
      if (code !== CLOSE_REPLACED && code !== CLOSE_REVOKED) return down();
      this.stop();
      if (code === CLOSE_REPLACED) this.handlers.onReplaced();
      else this.handlers.onRevoked();
    };
  }

  private release(): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.watchdog);
    this.beat = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    }
  }
}
