/**
 * 親アプリの役割を再現するテストページ。
 * Android アプリと同じ順序でメッセージを送信する(設計書 第4章)。
 */
import {
  encodeMessage, parseMessage, PONG, type Message, type MessageFrom, type MessageOf, type MissingItem,
} from "@oya-sapo/protocol";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = byId("status");
const canvas = byId<HTMLCanvasElement>("canvas");
const voice = byId<HTMLAudioElement>("voice");
const TOKEN_KEY = "oya-sapo-test.token";
/** answer が届かない場合に offer を再送する間隔。WebSocket の切断中に失われた場合に備える。 */
const OFFER_RETRY = 5_000;

let ws: WebSocket | null = null;
let pc: RTCPeerConnection | null = null;
let videoSender: RTCRtpSender | null = null;
let microphone: MediaStreamTrack | null = null;
let callId: string | null = null;
let offerTimer = 0;
let opened = false;
let inPhoneCall = false;
let screen: Pick<MessageOf<"screen.state">, "state" | "reason"> = { state: "off", reason: "not_started" };
let volume = 70;
let remoteCandidates: RTCIceCandidateInit[] = [];

// 画面の代わりの映像。上半分を既知の色で塗り、受信側で画素を検証する。
const context = canvas.getContext("2d")!;
let frame = 0;
setInterval(() => {
  context.fillStyle = "rgb(0, 128, 255)";
  context.fillRect(0, 0, canvas.width, canvas.height / 2);
  context.fillStyle = "#fff";
  context.fillRect(0, canvas.height / 2, canvas.width, canvas.height / 2);
  context.fillStyle = "#222";
  context.font = "32px sans-serif";
  context.fillText(`テスト映像 ${++frame}`, 40, 480);
}, 66);

function setStatus(text: string): void {
  status.textContent = text;
}

function send(message: Message): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(encodeMessage(message));
}

function setButtons(): void {
  const inCall = callId !== null;
  byId<HTMLButtonElement>("open").disabled = !localStorage.getItem(TOKEN_KEY) || opened;
  for (const id of ["allow-screen", "lock-screen", "phone-call", "ice-restart", "end"]) {
    byId<HTMLButtonElement>(id).disabled = !inCall;
  }
}

function sendAudioState(): void {
  if (callId) send({ type: "audio.state", callId, muted: false, micSilenced: inPhoneCall, inPhoneCall, volume });
}

/** 端末の設定の代わりに、チェックボックスで選択した項目を送信する。 */
function sendDeviceStatus(): void {
  const checked = byId("missing").querySelectorAll<HTMLInputElement>("input:checked");
  send({ type: "device.status", missing: Array.from(checked, ({ value }) => value as MissingItem) });
}

function connect(): void {
  const url = new URL("/api/device/ws", location.href);
  url.protocol = "ws:";
  // ブラウザは Authorization ヘッダーを送信できないため、開発用の entry point が変換する。
  const socket = new WebSocket(url, ["oya-sapo-dev-auth", localStorage.getItem(TOKEN_KEY)!]);
  ws = socket;
  socket.onopen = () => {
    sendDeviceStatus();
    if (!callId) return;
    send({ type: "call.resume", callId });
    reportIce();
    send({ type: "screen.state", callId, ...screen });
    sendAudioState();
  };
  socket.onmessage = ({ data }) => {
    if (data === PONG) return;
    const parsed = parseMessage(data as string, ["server", "viewer"]);
    if (parsed.ok) void handle(parsed.message);
  };
  socket.onclose = () => {
    if (ws === socket && opened) setTimeout(connect, 500);
  };
}

async function handle(message: MessageFrom<"server" | "viewer">): Promise<void> {
  switch (message.type) {
    case "viewer.presence":
      if (callId) return;
      if (message.busy) return setStatus("別の端末がサポート中です");
      if (!message.standby) {
        return setStatus(`${message.displayName ? `${message.displayName}さん` : "ご家族"}の準備を待っています`);
      }
      setStatus("接続しています");
      return send({ type: "call.start" });
    case "call.started":
      return startCall(message);
    case "call.ended":
      if (message.callId !== callId) return;
      closeCall();
      byId("end-reason").textContent = message.reason;
      return setStatus("終了しました");
    case "rtc.answer":
      if (pc?.signalingState !== "have-local-offer") return;
      clearTimeout(offerTimer);
      await pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
      for (const candidate of remoteCandidates.splice(0)) await pc.addIceCandidate(candidate).catch(() => {});
      return;
    case "rtc.ice":
      if (!message.candidate || !pc) return;
      if (pc.remoteDescription && pc.signalingState === "stable") await pc.addIceCandidate(message.candidate).catch(() => {});
      else remoteCandidates.push(message.candidate);
      return;
    case "screen.request":
      return setStatus("画面共有の確認画面を表示しています");
    case "audio.volume":
      volume = message.volume;
      byId("volume").textContent = String(volume);
      return sendAudioState();
    case "audio.state":
      byId("peer-muted").textContent = message.muted ? "ミュート" : "有効";
      return;
    default:
      return;
  }
}

async function startCall({ callId: id, iceServers, peerName }: MessageOf<"call.started">): Promise<void> {
  callId = id;
  const connection = new RTCPeerConnection({ iceServers });
  pc = connection;
  connection.onicecandidate = ({ candidate }) => {
    if (callId !== id) return;
    send({
      type: "rtc.ice", callId: id,
      candidate: candidate && candidate.candidate !== ""
        ? { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex }
        : null,
    });
  };
  connection.ontrack = ({ track }) => {
    voice.srcObject = new MediaStream([track]);
    void voice.play();
  };
  connection.oniceconnectionstatechange = () => {
    reportIce();
    if (connection.iceConnectionState === "connected") setStatus(`${peerName}さんとつながっています`);
    if (connection.iceConnectionState === "failed") void offer(true);
  };
  // 最初の offer に音声と映像の両方を含め、画面共有の開始時の再ネゴシエーションを不要にする。
  connection.addTransceiver(microphone!, { direction: "sendrecv" });
  videoSender = connection.addTransceiver("video", { direction: "sendonly" }).sender;
  setButtons();
  await offer(false);
  sendAudioState();
  screen = { state: "off", reason: "requesting" };
  send({ type: "screen.state", callId: id, ...screen });
}

async function offer(iceRestart: boolean): Promise<void> {
  if (!pc || !callId) return;
  clearTimeout(offerTimer);
  await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
  send({ type: "rtc.offer", callId, sdp: pc.localDescription!.sdp });
  offerTimer = window.setTimeout(() => void offer(iceRestart), OFFER_RETRY);
}

function reportIce(): void {
  if (!callId || !pc) return;
  const state = pc.iceConnectionState;
  if (state === "connected" || state === "completed") send({ type: "call.state", callId, state: "connected" });
  if (state === "disconnected" || state === "failed") send({ type: "call.state", callId, state: "disconnected" });
}

function closeCall(): void {
  clearTimeout(offerTimer);
  pc?.close();
  pc = null;
  callId = null;
  remoteCandidates = [];
  voice.srcObject = null;
  setButtons();
}

async function setScreen(sharing: boolean): Promise<void> {
  await videoSender!.replaceTrack(sharing ? canvas.captureStream(15).getVideoTracks()[0]! : null);
  screen = sharing ? { state: "sharing", reason: null } : { state: "off", reason: "screen_locked" };
  send({ type: "screen.state", callId: callId!, ...screen });
}

byId("pair-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  // 登録済みの場合はトークンを送信し、この端末を使用できる子を追加する。
  const token = localStorage.getItem(TOKEN_KEY);
  const response = await fetch("/api/device/pair", {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: JSON.stringify({
      code: byId<HTMLInputElement>("code").value.replaceAll(/\D/g, ""),
      name: byId<HTMLInputElement>("name").value,
    }),
  });
  if (!response.ok) return setStatus("登録できませんでした");
  localStorage.setItem(TOKEN_KEY, ((await response.json()) as { token: string }).token);
  setStatus("登録しました");
  setButtons();
});
byId("open").addEventListener("click", async () => {
  opened = true;
  setButtons();
  microphone ??= (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0]!;
  connect();
});
byId("missing").addEventListener("change", sendDeviceStatus);
byId("allow-screen").addEventListener("click", () => void setScreen(true));
byId("lock-screen").addEventListener("click", () => void setScreen(false));
byId("phone-call").addEventListener("click", () => {
  inPhoneCall = !inPhoneCall;
  sendAudioState();
});
byId("ice-restart").addEventListener("click", () => void offer(true));
byId("end").addEventListener("click", () => callId && send({ type: "call.end", callId }));
setButtons();
