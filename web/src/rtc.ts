import type { IceServer, MessageOf } from "@oya-sapo/protocol";

type Candidate = MessageOf<"rtc.ice">["candidate"];

interface Handlers {
  onAnswer(sdp: string): void;
  onCandidate(candidate: Candidate): void;
  onIceState(connected: boolean): void;
  onTrack(track: MediaStreamTrack): void;
}

/** 子の WebRTC 接続。offer は常に親が作成するため、ここでは answer だけを作成する。 */
export class RtcCall {
  private readonly pc: RTCPeerConnection;
  private queue: Promise<void> = Promise.resolve();
  private pendingCandidates: RTCIceCandidateInit[] = [];
  /** 最後に確定した ICE の状態。接続の試行中は変更しない。 */
  private connected: boolean | null = null;

  constructor(
    iceServers: IceServer[],
    private microphone: MediaStreamTrack,
    private readonly handlers: Handlers,
  ) {
    // ?relay=1 を付けて開くと TURN 経由を強制する(設計書 第11章の実機の確認項目2)。
    const relayOnly = new URLSearchParams(location.search).get("relay") === "1";
    this.pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: relayOnly ? "relay" : "all" });
    this.pc.onicecandidate = ({ candidate }) => {
      handlers.onCandidate(
        candidate && candidate.candidate !== ""
          ? { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex }
          : null,
      );
    };
    this.pc.ontrack = ({ track }) => handlers.onTrack(track);
    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc.iceConnectionState;
      if (state === "connected" || state === "completed") this.report(true);
      else if (state === "disconnected" || state === "failed") this.report(false);
    };
  }

  get isConnected(): boolean | null {
    return this.connected;
  }

  acceptOffer(sdp: string): void {
    this.enqueue(async () => {
      await this.pc.setRemoteDescription({ type: "offer", sdp });
      const audio = this.audioTransceiver();
      if (audio) {
        audio.direction = "sendrecv";
        await audio.sender.replaceTrack(this.microphone);
      }
      await this.pc.setLocalDescription();
      this.handlers.onAnswer(this.pc.localDescription!.sdp);
      const pending = this.pendingCandidates;
      this.pendingCandidates = [];
      for (const candidate of pending) await this.addCandidate(candidate);
    });
  }

  acceptCandidate(candidate: Candidate): void {
    if (!candidate) return;
    this.enqueue(async () => {
      if (this.pc.remoteDescription) await this.addCandidate(candidate);
      else this.pendingCandidates.push(candidate);
    });
  }

  /** 送信する音声を、新しく取得したマイクに切り替える。再ネゴシエーションは行わない。 */
  setMicrophone(microphone: MediaStreamTrack): void {
    this.microphone = microphone;
    this.enqueue(async () => { await this.audioTransceiver()?.sender.replaceTrack(microphone); });
  }

  close(): void {
    this.pc.onicecandidate = this.pc.ontrack = this.pc.oniceconnectionstatechange = null;
    this.pc.close();
  }

  /** offer を適用する前は undefined。 */
  private audioTransceiver(): RTCRtpTransceiver | undefined {
    return this.pc.getTransceivers().find((t) => t.receiver.track.kind === "audio");
  }

  private async addCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      // ICE restart より前の古い candidate。接続には影響しない。
    }
  }

  private report(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    this.handlers.onIceState(connected);
  }

  /** SDP と candidate の処理が並行しないように、順番に実行する。 */
  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(async () => {
      if (this.pc.signalingState === "closed") return;
      try {
        await task();
      } catch (error) {
        if ((this.pc.signalingState as string) !== "closed") {
          console.error("WebRTC の処理に失敗しました", error instanceof Error ? error.name : "unknown");
        }
      }
    });
  }
}
