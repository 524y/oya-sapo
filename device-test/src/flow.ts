import type { Device } from "./device.ts";
import { compareFrames } from "./frame.ts";
import type { SettingsKeeper } from "./settings.ts";
import { APP, findCallNotification, findConsentButton, findElements, type UiElement } from "./ui.ts";
import { VIEWER_NAME, type Viewer } from "./viewer.ts";
import { sleep, waitFor } from "./wait.ts";

export interface Context {
  device: Device;
  viewer: Viewer;
  settings: SettingsKeeper;
  /** Android の API レベル */
  sdk: number;
  signal: AbortSignal;
  /** 初期設定の項目を、adb で許可した。 */
  permissionsGranted: boolean;
  /** 登録済みの端末でも、「サポートする人を追加」でコードを入力する。 */
  rePair: boolean;
  /** 疑似マイクの代わりに、PC のマイクを使用する。 */
  realMic: boolean;
  /** 3-8 で共有を続ける時間 */
  minutes: number;
  /** 端末が adb 経由で接続する、手元のサーバーのポート。実際のサーバーを使用する場合は undefined。 */
  reversePort: string | undefined;
  /** 使用された映像のコーデック */
  codecs: Set<string>;
  print(message: string): void;
  /** 人が行う操作を表示する。操作の完了は、続けて端末または閲覧ページの状態で検知する。 */
  askHuman(instruction: string): void;
  /** 結果の出力先のファイル名を、絶対パスに変換する。 */
  resultPath(name: string): string;
}

/** 画面を点灯し、ロックを解除する。暗証番号などが必要な場合は、人が解除するまで待つ。 */
export async function unlock({ device, askHuman, signal }: Context): Promise<void> {
  if (!(await device.isAwake())) await device.key("WAKEUP");
  await sleep(1_000, signal);
  if (!(await device.isLocked())) return;
  await device.dismissKeyguard();
  await sleep(2_000, signal);
  if (!(await device.isLocked())) return;
  askHuman("端末の画面ロックを解除してください(5分以内)");
  await waitFor("端末の画面ロックの解除", { timeout: 300_000, interval: 2_000, signal }, async () => !(await device.isLocked()));
}

/** アプリの初期設定の案内を表示している場合は true を返す。 */
export const showsSetup = (elements: readonly UiElement[]): boolean => findElements(elements, "はじめの設定").length > 0;

/** 初期設定の案内が残っている場合は、「あとで設定する」で閉じる。adb で権限を許可した場合に使用する。 */
export async function skipSetup({ device, signal }: Context): Promise<void> {
  await device.openApp();
  await waitFor("初期設定の案内の終了", { timeout: 120_000, interval: 2_000, signal }, async () => {
    const elements = (await device.elements()).filter(({ packageName }) => packageName === APP);
    const [postpone] = findElements(elements, "あとで設定する");
    if (postpone) await device.tap(postpone);
    return !showsSetup(elements) && elements.some(({ label }) => label !== "");
  });
}

/** 通話の開始を待つ。失敗した場合は、アプリに表示されている文章を理由に含める。 */
export async function waitForCall({ device, viewer, signal }: Context, timeout = 60_000): Promise<void> {
  try {
    await viewer.waitForState("音声の接続", timeout, ({ call }) => call === "通話中");
  } catch (error) {
    signal.throwIfAborted();
    const shown = (await device.elements()).filter(({ packageName, label }) => packageName === APP && label).map(({ label }) => label);
    throw new Error(`${(error as Error).message}。アプリの表示: ${shown.join(" / ") || "なし"}`);
  }
}

/** 子が待機した状態で、アプリを開く。親のほかの操作なしで、音声がつながるまでの時間を返す。 */
export async function connect(context: Context): Promise<string> {
  const { device, viewer } = context;
  await viewer.idle();
  await device.key("HOME");
  await viewer.standby();
  const started = Date.now();
  await device.openApp();
  await waitForCall(context);
  return `アプリを開いてから${seconds(started)}秒で「通話中」になった`;
}

export const seconds = (started: number): number => Math.round((Date.now() - started) / 1000);

/** 画面共有の確認画面が表示されるまで待ち、回答する。 */
export async function answerConsent({ device }: Context, answer: "allow" | "deny"): Promise<void> {
  const button = await device.waitForElement("画面共有の確認画面のボタン", (elements) => findConsentButton(elements, answer));
  await device.tap(button);
}

export async function allowSharing(context: Context): Promise<void> {
  await answerConsent(context, "allow");
  await context.viewer.waitForState("閲覧ページでの画面の表示", 60_000, ({ call, screenOff }) => call === "通話中" && screenOff === null);
}

/** 音声をつなぎ、画面共有を始める。 */
export async function share(context: Context): Promise<string> {
  const note = await connect(context);
  await allowSharing(context);
  return note;
}

/** 親の端末からの音声が届き続けていることを確認する。音の内容は判定しない。 */
export async function checkAudio({ viewer, signal }: Context): Promise<void> {
  const before = await viewer.stats();
  await sleep(3_000, signal);
  if ((await viewer.stats()).audioPackets <= before.audioPackets) throw new Error("親の端末からの音声を受信していません");
}

/**
 * 回線を変更した後に、親の端末からの音声を10秒続けて受信するまで待つ。
 *
 * @param started 回線を変更した時刻
 * @returns 回線を変更してから、受信を再開するまでの秒数
 */
export async function waitForRecovery({ viewer, signal }: Context, started: number): Promise<number> {
  let resumed: number | undefined;
  let { audioPackets } = await viewer.stats();
  for (;;) {
    await sleep(1_000, signal);
    const { call, notice } = await viewer.state();
    if (call === null) throw new Error(`回線を変更してから${seconds(started)}秒で、通話が終了した。閲覧ページの表示: ${notice ?? "なし"}`);
    const now = await viewer.stats();
    if (now.audioPackets <= audioPackets) resumed = undefined;
    else if (Date.now() - (resumed ??= Date.now()) >= 10_000) return Math.round((resumed - started) / 1000);
    audioPackets = now.audioPackets;
    if (Date.now() - started > 120_000) throw new Error("回線を変更してから120秒以内に、音声の受信が再開しませんでした");
  }
}

/** 閲覧ページの映像が更新され続け、端末の画面の全体と一致することを確認する。 */
export async function checkVideo({ device, viewer, codecs, signal }: Context, place: string): Promise<string> {
  let result = { matches: false, difference: 0, missing: 0 };
  let updated = false;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const before = await viewer.stats();
    const screen = await device.screenshot();
    // 画面が静止している間、アプリは同じ画像を1秒ごとに送信する。
    await sleep(2_500, signal);
    const { codec, width, height, frames } = await viewer.stats();
    if (codec) codecs.add(codec);
    result = compareFrames(await viewer.grid(screen), await viewer.grid());
    updated = frames > before.frames;
    if (result.matches && updated) return `${place}: ${width}x${height}、${codec}、端末の画面との明るさの差 ${result.difference.toFixed(1)}(0〜255)`;
  }
  if (!updated) {
    const { call, screenOff, notice } = await viewer.state();
    throw new Error(`閲覧ページの映像が更新されていません: ${place}。閲覧ページの表示: ${[call, screenOff, notice].filter(Boolean).join(" / ") || "なし"}`);
  }
  throw new Error(
    `閲覧ページの映像が、端末の画面と一致しません: ${place}(明るさの差 ${result.difference.toFixed(1)}、黒い部分 ${(result.missing * 100).toFixed(1)}%)`,
  );
}

/** 通知の一覧を開き、通話中の通知の終了ボタンが表示されるまで待つ。 */
export async function findEndButton({ device, signal }: Context): Promise<{ end: UiElement; labels: string[] }> {
  await device.openNotifications();
  let expanded = false;
  let previous: string | undefined;
  return waitFor("通話中の通知の終了ボタン", { timeout: 60_000, signal }, async () => {
    // 通知に表示される通話の経過時間が毎秒更新されるため、画面の変化が止まるのを待たない。
    const notification = findCallNotification(await device.elementsNow(), `${VIEWER_NAME}さん`);
    // 一覧を開く動作と通知を展開する動作が終わり、位置が変わらなくなるまで待つ。
    const button = notification?.end ?? notification?.expand;
    const position = button && JSON.stringify(button);
    const moving = position !== previous;
    previous = position;
    if (!notification || moving) return undefined;
    if (notification.end) return { end: notification.end, labels: notification.labels };
    if (notification.expand && !expanded) {
      expanded = true;
      await device.tap(notification.expand);
    }
    return undefined;
  });
}

/** 通知の終了ボタンを押し、閲覧ページと端末で通話が終了したことを確認する。 */
export async function endFromNotification(context: Context): Promise<string> {
  await context.device.tap((await findEndButton(context)).end);
  return confirmEnded(context, "相手の端末で「終了」が押されました");
}

/**
 * 通話の終了後に、端末に残っているものがないことを確認する。
 *
 * @param notice 閲覧ページに表示される文章
 */
export async function confirmEnded({ device, viewer, signal }: Context, notice: string): Promise<string> {
  await viewer.waitForState(`閲覧ページの表示「${notice}」`, 30_000, (state) => state.notice?.includes(notice) ?? false);
  let remaining: string[] = [];
  await waitFor("終了の処理", { timeout: 20_000, signal }, async () => (remaining = await device.activeParts()).length === 0)
    .catch((error: Error) => {
      signal.throwIfAborted();
      throw new Error(`${error.message}。残っているもの: ${remaining.join("、")}`);
    });
  return "終了後に、通話のサービス、画面の取得、通話中の通知が残っていない";
}

/** 画面共有を始め、end で終了した後に、通話音量が元の値に戻ることを確認する。 */
export async function checkEnding(context: Context, end: () => Promise<string>): Promise<string[]> {
  const { device, viewer, signal } = context;
  const before = await device.speakerCallVolume();
  await share(context);
  // 通話中の音量を通話の前と異なる値にし、終了時に元の値へ戻ることを確認できるようにする。
  const percent = before.level / before.max > 0.5 ? 30 : 80;
  const during = Math.round((before.max * percent) / 100);
  await viewer.setVolume(percent);
  await waitFor(`端末の通話音量の変更(${percent}%)`, { timeout: 15_000, signal }, async () =>
    (await device.speakerCallVolume()).level === during);
  const note = await end();
  const after = await device.speakerCallVolume();
  if (after.level !== before.level) throw new Error(`通話音量が元の値に戻りません: 通話の前 ${before.level}、終了後 ${after.level}`);
  return [note, `通話音量: 通話の前 ${before.level}、通話中 ${during}、終了後 ${after.level}(最大 ${after.max})`];
}

/** 通話を終了し、ホーム画面に戻す。通話が残っている場合は、マイクと画面の取得を続けないようにアプリを停止する。 */
export async function cleanUp({ device, viewer }: Pick<Context, "device" | "viewer">): Promise<void> {
  await viewer.closePairing().catch(() => {});
  await viewer.idle().catch(() => {});
  await viewer.useRelay(false).catch(() => {});
  const ended = await waitFor("通話の終了", { timeout: 10_000 }, async () => (await device.activeParts()).length === 0)
    .catch(() => false);
  if (!ended) await device.forceStopApp();
  await device.closeNotifications();
  await device.key("HOME");
}
