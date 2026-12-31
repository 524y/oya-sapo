import { MISSING_ITEMS, type EndReason, type MissingItem, type ScreenReason } from "@oya-sapo/protocol";
import type { CallView, Notice, SessionState } from "./session.ts";

const END_LABELS: Record<EndReason, string> = {
  ended_by_viewer: "通話を終了しました。",
  ended_by_device: "相手の端末で「終了」が押されました。",
  connect_timeout: "30秒以内に接続できなかったため、終了しました。もう一度「待機する」を押してください。",
  connection_lost: "接続が60秒以上切れたため、終了しました。もう一度「待機する」を押してください。",
  confirm_timeout: "継続の確認に応答がなかったため、終了しました。",
  max_duration: "上限の3時間に達したため、終了しました。",
  device_revoked: "端末の登録が解除されたため、終了しました。",
  device_restarted: "相手の端末でアプリが開き直されました。",
  viewer_restarted: "別のページで待機を始めたため、このページの通話を終了しました。",
  not_found: "通話はすでに終了しています。",
};

const SCREEN_LABELS: Record<ScreenReason, string> = {
  not_started: "画面共有はまだ始まっていません。",
  // 確認画面のボタンの名前は、Android のバージョンによって異なる。
  requesting:
    "相手の端末に確認画面を表示しています。\n「今すぐ開始」「開始」「画面を共有」のいずれかを押すように伝えてください。\n確認画面が見えない場合は、アプリを開くように伝えてください。",
  denied: "画面共有が許可されませんでした。",
  stopped_by_device: "相手の端末で画面共有が停止されました。",
  screen_locked: "相手の端末がロックされたため、画面共有が停止しました。",
  stopped_by_system: "相手の端末の OS が画面共有を停止しました。",
};

/** 不足している設定、使用できない機能、対処方法の順に記載する。 */
const MISSING_LABELS: Record<MissingItem, string> = {
  microphone:
    "マイクが許可されていないため、相手の声が聞こえません。相手の端末の「設定」で、このアプリのマイクを許可してください。",
  notifications:
    "通知が許可されていないため、通話を終了するボタンが相手の端末の通知に表示されません。相手の端末の「設定」で、このアプリの通知を許可してください。",
  overlay:
    "「他のアプリの上に重ねて表示」が許可されていないため、相手がほかのアプリを使用している間は、画面共有の確認画面を自動で表示できません。相手の端末の「設定」で許可してください。許可を選択できない場合は、アプリ情報の画面で「制限付き設定を許可」を先に選択してください。",
  unused_app_restrictions:
    "「使用していないアプリ」の制限が有効なため、数か月使用しないとマイクなどの許可が自動で取り消されます。相手の端末のアプリ情報の画面で、この制限を無効にしてください。",
};

/** 相手の端末で不足している設定の警告。重要な順に並べる。 */
export function missingWarnings(missing: readonly MissingItem[]): string[] {
  return MISSING_ITEMS.filter((item) => missing.includes(item)).map((item) => MISSING_LABELS[item]);
}

export function noticeLabel(notice: Notice): string {
  if (notice.type === "ended") return END_LABELS[notice.reason];
  if (notice.type === "replaced") return "別のページで待機または通話を始めたため、このページの待機を解除しました。";
  if (notice.type === "revoked") return "端末の登録が解除されたため、待機を終了しました。";
  if (notice.name === "NotAllowedError") {
    return "マイクが許可されていません。ブラウザの設定でこのページのマイクを許可してから、もう一度「待機する」を押してください。";
  }
  if (notice.name === "NotFoundError") return "マイクが見つかりません。マイクを接続してから、もう一度「待機する」を押してください。";
  return "マイクを使用できません。ほかのアプリがマイクを使用していないか確認してください。";
}

export const MIC_LOST_WARNING =
  "マイクを使用できないため、相手に声が届きません。マイクを接続すると、自動で再開します。";

export function screenLabel({ screen }: CallView): string {
  return screen.state === "sharing" ? "画面を受信しています。" : SCREEN_LABELS[screen.reason ?? "not_started"];
}

/** 通話中の注意事項。重要な順に並べる。 */
export function callWarnings(state: SessionState): string[] {
  const { call, online } = state;
  if (!call) return [];
  const warnings: string[] = [];
  if (call.connected === false) warnings.push("接続が切れました。自動で再接続しています。60秒以内に復帰しない場合は終了します。");
  else if (!online && call.connected) warnings.push("サーバーとの接続が切れました。通話を続けたまま、自動で再接続しています。");
  if (state.micLost) warnings.push(MIC_LOST_WARNING);
  if (call.peerAudio.inPhoneCall) warnings.push("相手は電話の通話中です。画面を確認できたら電話を切ってください。アプリの音声通話に切り替わります。");
  else if (call.peerAudio.micSilenced && !call.missing.includes("microphone")) warnings.push("相手の端末がマイクを無音にしています。電話の着信などが考えられます。");
  else if (call.peerAudio.muted) warnings.push("相手のマイクがミュートされています。");
  if (call.relayUnavailable && !call.connected) warnings.push("中継サーバーを使用できません。回線によっては接続できない場合があります。");
  return [...warnings, ...missingWarnings(call.missing)];
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const rest = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}
