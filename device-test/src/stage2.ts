import {
  allowSharing, answerConsent, checkAudio, checkVideo, connect, seconds, share, unlock, waitForCall, type Context,
} from "./flow.ts";
import { manual, needsHuman, notRun, success, type Item, type Outcome } from "./item.ts";
import { APP, findConsentButton } from "./ui.ts";
import { sleep, waitFor } from "./wait.ts";

async function route({ viewer }: Context): Promise<string | undefined> {
  return (await viewer.stats()).route;
}

/** 待機から画面の表示までを行い、映像と接続の経路を確認する。 */
async function startSupport(context: Context): Promise<string[]> {
  const notes = [await share(context)];
  await checkAudio(context);
  notes.push(await checkVideo(context, "ホーム画面"));
  const used = await route(context);
  return [...notes, `接続の経路: ${used === "relay" ? "TURN 経由" : `直接通信(${used})`}`];
}

async function openFromIcon(context: Context): Promise<Outcome> {
  return success("アプリを開く操作と、確認画面での許可だけで、音声と画面がつながった", ...await startSupport(context));
}

async function useRelayOnly(context: Context): Promise<Outcome> {
  const { viewer, signal } = context;
  await viewer.useRelay(true);
  let notes: string[];
  try {
    notes = await startSupport(context);
  } catch (error) {
    signal.throwIfAborted();
    // TURN を使用しない設定では、このページから接続できない。
    if (await viewer.hasTurn()) throw error;
    return notRun("TURN を使用しない設定のため対象外。TURN を追加した場合に確認する");
  }
  if ((await route(context)) !== "relay") throw new Error(`TURN 経由で接続していません: ${await route(context)}`);
  return success(...notes);
}

/** 通話中の消灯の有無を確認する時間 */
const IDLE = 120_000;

async function keepScreenOn(context: Context): Promise<Outcome> {
  const { device, viewer, settings, signal } = context;
  await share(context);
  await settings.change("stayAwake", "0");
  await settings.change("screenTimeout", "15000");
  const notes = ["自動ロックまでの時間を15秒に設定した"];
  for (const [place, open] of [["ホーム画面", () => device.key("HOME")], ["設定アプリ", () => device.openSettings()]] as const) {
    await open();
    const started = Date.now();
    while (Date.now() - started < IDLE) {
      if (!(await device.isAwake())) throw new Error(`${place}: 操作しない状態が${seconds(started)}秒続いた時点で、画面が消えた`);
      await sleep(3_000, signal);
    }
    await viewer.waitForState("通話と画面共有の継続", 5_000, ({ call, screenOff }) => call === "通話中" && screenOff === null);
    notes.push(`${place}: 操作しない状態が${seconds(started)}秒続いても、画面が消えなかった`);
  }
  await viewer.end();
  const ended = Date.now();
  await waitFor("通話の終了後の、画面の消灯", { timeout: 60_000, signal }, async () => !(await device.isAwake()));
  const elapsed = seconds(ended);
  // 端末がロックされると、次の項目の前に人の操作が必要になるため、すぐに点灯する。
  await device.key("WAKEUP");
  return success(...notes, `通話の終了から${elapsed}秒で、画面が消えた`);
}

async function lockAndUnlock(context: Context): Promise<Outcome> {
  const { device, viewer, sdk, signal } = context;
  await share(context);
  await device.key("POWER");
  await waitFor("電源ボタンによる画面の消灯", { timeout: 15_000, signal }, async () => !(await device.isAwake()));
  if (!(await waitFor("端末のロック", { timeout: 15_000, signal }, () => device.isLocked()).catch(() => false))) {
    signal.throwIfAborted();
    await device.key("WAKEUP");
    return needsHuman("画面を消しても、端末がロックされなかった", "人が確認する内容: 端末に画面ロックを設定してから、もう一度実行する");
  }
  // OS が共有を止める場合は、ロックの直後に止まる。
  await sleep(5_000, signal);
  const { screenOff } = await viewer.state();
  if (screenOff !== null && !screenOff.includes("ロックされたため")) throw new Error(`ロック中の閲覧ページの表示が異なります: ${screenOff}`);
  const stopped = screenOff !== null;
  // Android 15(API 35)は、更新の状態によって動作が異なる。
  if (stopped && sdk < 35) throw new Error("ロックによって画面共有が止まりました。Android 14 以前では継続する必要があります");
  if (!stopped && sdk > 35) throw new Error("ロックしても画面共有が止まりません。Android 16 以降では OS が停止します");
  await checkAudio(context);
  const notes = [`ロック中: 音声は継続し、画面共有は${stopped ? "停止した" : "継続した"}`];

  await unlock(context);
  if (stopped) {
    const button = await device.waitForElement("ロックの解除後の、画面共有の確認画面", (elements) => findConsentButton(elements, "allow"));
    notes.push(`ロックの解除後に、確認画面が自動で表示された(ボタンの名前: ${button.label})`);
    await allowSharing(context);
  }
  await checkAudio(context);
  return success(...notes, await checkVideo(context, "ロックの解除後"));
}

async function denyAndRequest(context: Context): Promise<Outcome> {
  const { viewer } = context;
  await connect(context);
  await answerConsent(context, "deny");
  await viewer.waitForState("拒否の表示", 30_000, ({ screenOff }) => screenOff?.includes("許可されませんでした") ?? false);
  await checkAudio(context);
  await viewer.requestScreen();
  await viewer.waitForState("確認画面の表示の通知", 30_000, ({ screenOff }) => screenOff?.includes("確認画面を表示しています") ?? false);
  await allowSharing(context);
  return success(
    "確認画面で拒否した後も、音声が続いた",
    "閲覧ページからの依頼で、確認画面がもう一度表示された",
    await checkVideo(context, "許可した後"),
  );
}

async function reloadViewer(context: Context): Promise<Outcome> {
  const { viewer } = context;
  await share(context);
  await viewer.reload();
  await viewer.standby();
  const started = Date.now();
  // 前の通話の終了をサーバーが検知するまで、最大で60秒かかる。
  await waitForCall(context, 90_000);
  const note = `「待機する」を押してから${seconds(started)}秒で、アプリを開き直さずに「通話中」になった`;
  await allowSharing(context);
  await checkAudio(context);
  return success(note, "確認画面が表示され、許可すると画面共有が始まった", await checkVideo(context, "再読み込みの後"));
}

async function restartDevice(context: Context): Promise<Outcome> {
  const { device, viewer, reversePort, print, signal } = context;
  if (!device.isUsb) return notRun("USB で接続していないため、再起動の後に端末を操作できない");
  await viewer.idle();
  print("端末を再起動します。USB デバッグの確認画面が表示された場合は、許可してください");
  await device.reboot();
  // 起動の完了の直後は、ロック画面が表示されていない場合がある。
  await sleep(10_000, signal);
  if (reversePort) await device.reverse(reversePort);
  await unlock(context);
  return success("再起動の後も、登録し直さずに接続できた", ...await startSupport(context));
}

async function waitForViewer(context: Context): Promise<Outcome> {
  const { device, viewer } = context;
  await viewer.idle();
  await device.key("HOME");
  await device.openApp();
  const status = await device.waitForElement("「準備を待っています」の表示", (elements) =>
    elements.find(({ packageName, label }) => packageName === APP && label.endsWith("の準備を待っています")), 30_000);
  await viewer.standby();
  const started = Date.now();
  await waitForCall(context);
  return success(`アプリに「${status.label}」と表示された`, `「待機する」を押してから${seconds(started)}秒で「通話中」になった`);
}

export const STAGE2: Item[] = [
  { id: "2-1", title: "待機中に、アイコンからアプリを開く", run: openFromIcon },
  manual("2-2", "親は Wi-Fi、子はモバイル回線で通話する", "子の PC またはスマートフォンをモバイル回線で接続した状態で、音声と画面がつながること"),
  { id: "2-3", title: "TURN 経由だけで通話する", run: useRelayOnly },
  { id: "2-4", title: "共有中に操作せずに待つ", run: keepScreenOn },
  { id: "2-5", title: "共有中に電源ボタンでロックし、解除する", run: lockAndUnlock },
  { id: "2-6", title: "確認画面で拒否し、再開を依頼する", run: denyAndRequest },
  { id: "2-7", title: "通話中に閲覧ページを再読み込みする", run: reloadViewer },
  { id: "2-8", title: "端末を再起動した後に接続する", run: restartDevice },
  manual("2-9", "APK を更新した後に接続する", "versionCode を増やした APK で更新した後も、登録と設定が維持されること。更新した後に 2-1 を実行する"),
  { id: "2-10", title: "待機していない状態でアプリを開く", run: waitForViewer },
];
