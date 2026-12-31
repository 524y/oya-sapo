import { listDevices, LoginRequiredError, type Device } from "./api.ts";
import { initDevices, refreshDevices, updateStandbyButtons } from "./devices.ts";
import { byId, setText } from "./dom.ts";
import { initDownload } from "./download.ts";
import { callWarnings, formatDuration, MIC_LOST_WARNING, noticeLabel, screenLabel } from "./labels.ts";
import { Session, type SessionState } from "./session.ts";

const NAME_KEY = "oya-sapo.displayName";

const home = byId("home");
const callView = byId("call");
const notice = byId("notice");
const loginRequired = byId("login-required");
const nameInput = byId<HTMLInputElement>("display-name");
const video = byId<HTMLVideoElement>("screen");
const voice = byId<HTMLAudioElement>("voice");
const muteButton = byId("mute");
const volume = byId<HTMLInputElement>("volume");
const volumeValue = byId<HTMLOutputElement>("volume-value");
const requestScreen = byId<HTMLButtonElement>("request-screen");
const confirmDialog = byId<HTMLDialogElement>("confirm-dialog");

const showLoginRequired = () => { loginRequired.hidden = false; };

const session = new Session({
  onChange: render,
  onTrack: (track) => {
    const element = track.kind === "audio" ? voice : video;
    element.srcObject = new MediaStream([track]);
    void element.play().catch(() => {});
  },
  onConnectFailed: (deviceId) => {
    listDevices().then(
      (devices) => {
        if (!devices.some(({ id }) => id === deviceId)) session.handleRevoked(deviceId);
      },
      (error: unknown) => {
        if (error instanceof LoginRequiredError) showLoginRequired();
      },
    );
  },
});

let previousPhase: SessionState["phase"] = "idle";
let previousOnline = false;
/** 最後に「待機する」を押した端末 */
let standbyDeviceId = "";
let ticker = 0;
/** 音量の操作中は、端末から届いた値を反映しない。 */
let adjustingVolume = false;
let volumeTimer = 0;

function render(state: SessionState): void {
  const { phase, call } = state;
  const inCall = phase === "call" || phase === "ending";
  home.hidden = inCall;
  callView.hidden = !inCall;
  byId("ready").hidden = phase === "standby";
  byId("standby").hidden = phase !== "standby";
  updateStandbyButtons(phase === "idle", phase === "starting" ? standbyDeviceId : null);
  setText(byId("standby-status"), state.online ? "待機中" : "サーバーに接続しています");
  byId("standby-warning").hidden = !state.micLost;
  // サーバーに再接続できた場合は、別のページなどでログインが完了している。
  if (state.online && !previousOnline) loginRequired.hidden = true;
  previousOnline = state.online;
  setText(
    byId("login-message"),
    phase === "call"
      ? "ログインの有効期限が切れました。通話は続いていますが、再読み込みすると終了します。"
      : "ログインの有効期限が切れました。",
  );
  notice.hidden = !state.notice;
  if (state.notice) setText(notice, noticeLabel(state.notice));

  if (call) renderCall(state, call);
  if (!call?.confirmUntil && confirmDialog.open) confirmDialog.close();
  if (call?.confirmUntil && !confirmDialog.open) confirmDialog.showModal();

  if (phase !== previousPhase) {
    clearInterval(ticker);
    if (phase === "call") ticker = window.setInterval(tick, 500);
    if (!inCall) video.srcObject = voice.srcObject = null;
    if (phase === "idle" && previousPhase !== "starting") void refreshDevices();
    document.title =
      phase === "standby" ? "待機中 - oya-sapo" : inCall && call ? `${call.peerName}と通話中 - oya-sapo` : "oya-sapo";
    // 一覧の下の方で「待機する」を押した場合も、結果が見えるようにする。
    if (phase === "standby") byId("standby").scrollIntoView({ block: "nearest" });
    else if (phase === "idle" && state.notice) notice.scrollIntoView({ block: "nearest" });
    previousPhase = phase;
  }
  tick();
}

function renderCall(state: SessionState, call: NonNullable<SessionState["call"]>): void {
  const ending = state.phase === "ending";
  setText(byId("peer-name"), call.peerName);
  setText(
    byId("call-status"),
    ending ? "終了しています" : call.connected === null ? "接続しています" : call.connected ? "通話中" : "再接続しています",
  );
  const warnings = ending ? [] : callWarnings(state);
  const list = byId("warnings");
  if ([...list.children].map((item) => item.textContent).join("\n") !== warnings.join("\n")) {
    list.replaceChildren(...warnings.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
  }
  byId("screen-off").hidden = call.screen.state === "sharing" && !ending;
  setText(byId("screen-status"), screenLabel(call));
  requestScreen.hidden =
    ending || call.screen.state === "sharing" || call.screen.reason === "requesting" || call.connected === null;
  muteButton.setAttribute("aria-pressed", String(state.muted));
  setText(muteButton, state.muted ? "ミュートを解除" : "マイクをミュート");
  if (!adjustingVolume) {
    if (call.volume !== null) volume.value = String(call.volume);
    setText(volumeValue, call.volume === null ? "" : `${call.volume}%`);
  }
  for (const id of ["mute", "volume", "end"]) byId<HTMLButtonElement>(id).disabled = ending;
}

function tick(): void {
  const call = session.current.call;
  if (!call) return;
  setText(byId("duration"), formatDuration(performance.now() - call.startedAt));
  if (call.confirmUntil) {
    setText(byId("confirm-remaining"), String(Math.max(0, Math.ceil((call.confirmUntil - performance.now()) / 1000))));
  }
}

function startStandby({ id, name }: Device): void {
  nameInput.value = nameInput.value.trim();
  // 未入力の場合は、ブラウザが入力欄に移動して入力を促す。
  if (!nameInput.reportValidity()) return;
  localStorage.setItem(NAME_KEY, nameInput.value);
  standbyDeviceId = id;
  setText(byId("standby-device-name"), name);
  void session.startStandby(id, nameInput.value);
}

/** 一覧を作り直した後に、待機の状態と、変更された端末名を反映する。 */
function handleDevicesChange(devices: readonly Device[]): void {
  const device = devices.find(({ id }) => id === standbyDeviceId);
  if (device) setText(byId("standby-device-name"), device.name);
  render(session.current);
}

nameInput.value = localStorage.getItem(NAME_KEY) ?? "";
byId("stop-standby").addEventListener("click", () => session.stopStandby());
byId("end").addEventListener("click", () => session.endCall());
muteButton.addEventListener("click", () => session.setMuted(!session.current.muted));
volume.addEventListener("input", () => {
  adjustingVolume = true;
  clearTimeout(volumeTimer);
  setText(volumeValue, `${volume.value}%`);
});
volume.addEventListener("change", () => session.setVolume(Number(volume.value)));
// 元の値に戻して操作を終えた場合は、change が発生しないブラウザがある。
for (const type of ["change", "pointerup", "pointercancel", "blur"]) {
  volume.addEventListener(type, () => {
    clearTimeout(volumeTimer);
    // 矢印キーを続けて押した場合に、前の操作に対する応答で値が戻らないようにする。
    volumeTimer = window.setTimeout(() => {
      adjustingVolume = false;
      render(session.current);
    }, 500);
  });
}
requestScreen.addEventListener("click", () => session.requestScreen());
byId("confirm-continue").addEventListener("click", () => session.continueCall());
byId("confirm-end").addEventListener("click", () => session.endCall());
// Esc キーで閉じると応答したと誤解するため、ボタンだけで閉じる。
confirmDialog.addEventListener("cancel", (event) => event.preventDefault());
byId("reload").addEventListener("click", () => location.reload());
window.addEventListener("beforeunload", (event) => {
  if (session.current.phase === "call") event.preventDefault();
});

setText(byId("standby-warning"), MIC_LOST_WARNING);
initDevices({
  onLoginRequired: showLoginRequired,
  onChange: handleDevicesChange,
  onStandby: startStandby,
});
initDownload();
