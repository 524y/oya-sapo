import { CLOSE_REPLACED, encodeMessage, parseMessage, PING, PONG, type Message, type MessageFrom } from "@oya-sapo/protocol";

const PING_INTERVAL = 30_000;
const PONG_TIMEOUT = 10_000;
const OPEN_TIMEOUT = 15_000;
const MAX_RETRY_DELAY = 10_000;

export type Incoming = MessageFrom<"server" | "device">;

interface Handlers {
  onOpen(): void;
  onMessage(message: Incoming): void;
  /** 切断された場合に呼び出す。opened は、接続に成功した後の切断かどうかを示す。 */
  onDown(opened: boolean): void;
  /** 別のページに置き換えられた場合に呼び出す。再接続しない。 */
  onReplaced(): void;
}

/** 自動で再接続する WebSocket。 */
export class Signaling {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private retryTimer = 0;
  private pingTimer = 0;
  private watchdog = 0;

  constructor(private readonly url: string, private readonly handlers: Handlers) {
    window.addEventListener("online", this.reconnectNow);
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
    clearTimeout(this.retryTimer);
    this.release();
  }

  private readonly reconnectNow = () => {
    if (this.stopped || this.ws) return;
    clearTimeout(this.retryTimer);
    this.connect();
  };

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
      this.pingTimer = window.setInterval(() => {
        ws.send(PING);
        clearTimeout(this.watchdog);
        this.watchdog = window.setTimeout(down, PONG_TIMEOUT);
      }, PING_INTERVAL);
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
      if (code !== CLOSE_REPLACED) return down();
      this.stop();
      this.handlers.onReplaced();
    };
  }

  private release(): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.watchdog);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    }
  }
}
