import {
  keepsStandby, type EndReason, type Message, type MessageOf, type MissingItem,
} from "@oya-sapo/protocol";
import { RtcCall } from "./rtc.ts";
import { Signaling, type Incoming } from "./signaling.ts";

export type Phase = "idle" | "starting" | "standby" | "call" | "ending";
export type Notice =
  | { type: "mic_error"; name: string }
  | { type: "replaced" }
  | { type: "revoked" }
  | { type: "ended"; reason: EndReason };

export interface SessionState {
  phase: Phase;
  /** サーバーとの WebSocket が接続中かどうか */
  online: boolean;
  notice: Notice | null;
  muted: boolean;
  /** マイクが取り外され、別のマイクも取得できない。 */
  micLost: boolean;
  call: CallView | null;
}
export interface CallView {
  peerName: string;
  startedAt: number;
  /** null は最初の接続の途中、false は再接続中 */
  connected: boolean | null;
  screen: Pick<MessageOf<"screen.state">, "state" | "reason">;
  peerAudio: Pick<MessageOf<"audio.state">, "muted" | "micSilenced" | "inPhoneCall">;
  volume: number | null;
  /** 継続の確認の期限(performance.now() の値) */
  confirmUntil: number | null;
  relayUnavailable: boolean;
  /** 相手の端末で不足している設定 */
  missing: MissingItem[];
}

interface Handlers {
  onChange(state: SessionState): void;
  onTrack(track: MediaStreamTrack): void;
  /** WebSocket に接続できない場合に、ログインの有効期限と、端末の登録が解除されていないかを確認する。 */
  onConnectFailed(deviceId: string): void;
}

const INITIAL: SessionState = {
  phase: "idle", online: false, notice: null, muted: false, micLost: false, call: null,
};
const END_TIMEOUT = 10_000;
/** 通話の開始から最初の接続までの制限時間。サーバーと親アプリと同じ値とする。 */
const CONNECT_TIMEOUT = 30_000;
/** ICE の切断から復帰までの制限時間。サーバーと親アプリと同じ値とする。 */
const RECONNECT_TIMEOUT = 60_000;

/** 待機から通話の終了までの状態を管理する。画面の要素は扱わない。 */
export class Session {
  private state = INITIAL;
  private signaling: Signaling | null = null;
  private microphone: MediaStreamTrack | null = null;
  private rtc: RtcCall | null = null;
  private callId: string | null = null;
  private displayName = "";
  private deviceId = "";
  private endTimer = 0;
  /**
   * サーバーも同じ時間制限で通話を終了するが、回線が切断されている間は、終了の通知を受信できない。
   * マイクを使用し続けないように、ページでも時間を計測する。
   */
  private connectionTimer = 0;
  /** 応答した継続の確認の期限(performance.now() の値)。この時刻までに届く確認は、応答済みの確認の再送である。 */
  private answeredConfirmUntil = 0;
  /** WebSocket の切断中に作成したメッセージ。通話への復帰後に送信する。 */
  private queue: Message[] = [];

  constructor(private readonly handlers: Handlers) {}

  get current(): SessionState {
    return this.state;
  }

  async startStandby(deviceId: string, displayName: string): Promise<void> {
    if (this.state.phase !== "idle") return;
    this.deviceId = deviceId;
    this.displayName = displayName;
    this.update({ phase: "starting", notice: null, muted: false });
    try {
      this.microphone = await this.openMicrophone();
      navigator.mediaDevices.addEventListener("devicechange", this.recoverMicrophone);
    } catch (error) {
      this.update({ phase: "idle", notice: { type: "mic_error", name: error instanceof Error ? error.name : "" } });
      return;
    }
    this.update({ phase: "standby" });
    const url = new URL("/api/viewer/ws", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("device", deviceId);
    this.signaling = new Signaling(url.href, {
      onOpen: () => this.handleOpen(),
      onMessage: (message) => this.handleMessage(message),
      onDown: (opened) => {
        this.update({ online: false });
        if (!opened) this.handlers.onConnectFailed(deviceId);
      },
      onReplaced: () => this.reset({ type: "replaced" }),
      onRevoked: () => this.reset({ type: "revoked" }),
    });
  }

  stopStandby(): void {
    if (this.state.phase !== "standby") return;
    this.signaling?.send({ type: "viewer.standby", active: false });
    this.reset(null);
  }

  /** WebSocket の切断中に、端末の登録が解除されたことを確認した場合に呼び出す。 */
  handleRevoked(deviceId: string): void {
    if (this.signaling && this.deviceId === deviceId) this.reset({ type: "revoked" });
  }

  endCall(): void {
    if (this.state.phase !== "call") return;
    this.sendInCall({ type: "call.end", callId: this.callId! });
    // サーバーの応答を待たずに、音声と映像を停止する。
    this.closeMedia();
    this.update({ phase: "ending" });
    this.endTimer = window.setTimeout(() => this.reset({ type: "ended", reason: "ended_by_viewer" }), END_TIMEOUT);
  }

  setMuted(muted: boolean): void {
    if (this.microphone) this.microphone.enabled = !muted;
    this.update({ muted });
    if (this.callId) this.sendInCall(this.audioState());
  }

  setVolume(volume: number): void {
    if (this.callId) this.sendInCall({ type: "audio.volume", callId: this.callId, volume });
  }

  requestScreen(): void {
    if (this.callId) this.sendInCall({ type: "screen.request", callId: this.callId });
  }

  continueCall(): void {
    if (!this.callId) return;
    this.sendInCall({ type: "call.continue", callId: this.callId });
    this.answeredConfirmUntil = this.state.call?.confirmUntil ?? 0;
    this.updateCall({ confirmUntil: null });
  }

  private handleOpen(): void {
    this.update({ online: true });
    if (!this.callId) {
      this.signaling!.send({ type: "viewer.standby", active: true, displayName: this.displayName });
      return;
    }
    this.signaling!.send({ type: "call.resume", callId: this.callId });
    const queue = this.queue;
    this.queue = [];
    for (const message of queue) this.signaling!.send(message);
    this.reportState();
  }

  private handleMessage(message: Incoming): void {
    if (message.type === "call.started") return this.startCall(message);
    if (message.type === "device.status") return this.updateCall({ missing: message.missing });
    if (!("callId" in message) || !this.callId || message.callId !== this.callId) return;
    switch (message.type) {
      case "call.ended":
        return this.handleEnded(message.reason);
      case "call.confirm":
        // 切断中の応答はサーバーに届いていない場合があるため、表示せずにもう一度応答する。
        if (performance.now() < this.answeredConfirmUntil) {
          return this.sendInCall({ type: "call.continue", callId: this.callId });
        }
        return this.updateCall({ confirmUntil: performance.now() + message.timeoutSeconds * 1000 });
      case "rtc.offer":
        return this.rtc?.acceptOffer(message.sdp);
      case "rtc.ice":
        return this.rtc?.acceptCandidate(message.candidate);
      case "screen.state":
        return this.updateCall({ screen: { state: message.state, reason: message.reason } });
      case "audio.state":
        return this.updateCall({
          peerAudio: { muted: message.muted, micSilenced: message.micSilenced, inPhoneCall: message.inPhoneCall },
          ...(message.volume === undefined ? {} : { volume: message.volume }),
        });
      case "error":
        if (message.code === "turn_unavailable") this.updateCall({ relayUnavailable: true });
        return;
      default:
        return;
    }
  }

  private startCall({ callId, iceServers, peerName }: MessageOf<"call.started">): void {
    if (this.state.phase !== "standby" || !this.microphone) return;
    this.callId = callId;
    this.answeredConfirmUntil = 0;
    this.startConnectionTimer(CONNECT_TIMEOUT, "connect_timeout");
    let wasConnected = false;
    this.rtc = new RtcCall(iceServers, this.microphone, {
      onAnswer: (sdp) => this.sendInCall({ type: "rtc.answer", callId, sdp }),
      onCandidate: (candidate) => this.sendInCall({ type: "rtc.ice", callId, candidate }),
      onIceState: (connected) => {
        if (connected) clearTimeout(this.connectionTimer);
        // 最初の接続が完了するまでは、途中で失敗しても、通話の開始からの制限時間を適用し続ける。
        else if (wasConnected) this.startConnectionTimer(RECONNECT_TIMEOUT, "connection_lost");
        wasConnected ||= connected;
        this.updateCall({ connected });
        // 切断中は送信を保留せず、復帰時に最新の状態だけを送信する。
        this.signaling?.send({ type: "call.state", callId, state: connected ? "connected" : "disconnected" });
      },
      onTrack: (track) => this.handlers.onTrack(track),
    });
    this.update({
      phase: "call",
      notice: null,
      call: {
        peerName,
        startedAt: performance.now(),
        connected: null,
        screen: { state: "off", reason: "not_started" },
        peerAudio: { muted: false, micSilenced: false, inPhoneCall: false },
        volume: null,
        confirmUntil: null,
        relayUnavailable: false,
        missing: [],
      },
    });
    // ページが call.started を受信したことを、サーバーが確認するためにも使用する。
    this.sendInCall(this.audioState());
  }

  private handleEnded(reason: EndReason): void {
    if (this.state.phase === "call" && keepsStandby(reason)) {
      // 親がアプリを開き直した。マイクを維持したまま、次の通話の開始を待つ。
      this.closeRtc();
      this.callId = null;
      this.queue = [];
      this.update({ phase: "standby", call: null });
      // WebSocket の切断中に通話が終了した場合は、サーバーに待機の状態が残っていない。
      this.signaling!.send({ type: "viewer.standby", active: true, displayName: this.displayName });
      return;
    }
    this.reset({ type: "ended", reason });
  }

  private reportState(): void {
    if (!this.callId || !this.rtc) return;
    if (this.rtc.isConnected !== null) {
      this.signaling?.send({
        type: "call.state", callId: this.callId, state: this.rtc.isConnected ? "connected" : "disconnected",
      });
    }
    this.signaling?.send(this.audioState());
  }

  private audioState(): Message {
    return {
      type: "audio.state", callId: this.callId!, muted: this.state.muted, micSilenced: false, inPhoneCall: false,
    };
  }

  private sendInCall(message: Message): void {
    if (!this.signaling?.send(message)) this.queue.push(message);
  }

  private startConnectionTimer(timeout: number, reason: EndReason): void {
    clearTimeout(this.connectionTimer);
    this.connectionTimer = window.setTimeout(() => this.reset({ type: "ended", reason }), timeout);
  }

  private async openMicrophone(): Promise<MediaStreamTrack> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const track = stream.getAudioTracks()[0]!;
    track.addEventListener("ended", this.recoverMicrophone);
    return track;
  }

  /** 使用中のマイクが取り外された場合に、別のマイクに切り替える。ない場合は、機器が接続されるまで待つ。 */
  private readonly recoverMicrophone = async (): Promise<void> => {
    const lost = this.microphone;
    if (lost?.readyState !== "ended") return;
    const track = await this.openMicrophone().catch(() => null);
    // 取得中に、通話が終了したか、別のイベントで取得が完了した。
    if (this.microphone !== lost) return track?.stop();
    if (track) {
      track.enabled = !this.state.muted;
      this.microphone = track;
      this.rtc?.setMicrophone(track);
    }
    this.update({ micLost: !track });
  };

  private closeRtc(): void {
    clearTimeout(this.connectionTimer);
    this.rtc?.close();
    this.rtc = null;
  }

  private closeMedia(): void {
    this.closeRtc();
    navigator.mediaDevices.removeEventListener("devicechange", this.recoverMicrophone);
    this.microphone?.stop();
    this.microphone = null;
  }

  private reset(notice: Notice | null): void {
    clearTimeout(this.endTimer);
    this.closeMedia();
    this.signaling?.stop();
    this.signaling = null;
    this.callId = null;
    this.queue = [];
    this.update({ ...INITIAL, notice });
  }

  private updateCall(patch: Partial<CallView>): void {
    if (this.state.call) this.update({ call: { ...this.state.call, ...patch } });
  }

  private update(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    this.handlers.onChange(this.state);
  }
}
