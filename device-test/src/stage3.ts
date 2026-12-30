import { appendFile, writeFile } from "node:fs/promises";
import type { Device } from "./device.ts";
import { checkVideo, seconds, share, waitForRecovery, type Context } from "./flow.ts";
import { manual, needsHuman, notRun, success, type Item, type Outcome } from "./item.ts";
import { sleep, waitFor } from "./wait.ts";

/** 端末の回線を変更できない場合に、その理由を返す。 */
async function networkProblem({ device, settings, reversePort }: Context): Promise<string | undefined> {
  if (!device.isUsb) return "USB で接続していないため、端末の回線を変更すると操作できなくなる";
  // エミュレーターのアプリは、adb を使用せずに、仮想の回線で PC に接続できる。
  if (reversePort && !device.isEmulator) {
    return "手元のサーバーには USB 経由で接続しているため、回線の変更の影響を確認できない。--url に実際のサーバーを指定する";
  }
  if ((await settings.read("airplane")) === "1") return "端末が機内モードになっている";
  return undefined;
}

/** Wi-Fi とモバイル回線を切り替えられない場合に、その理由を返す。 */
async function switchProblem(context: Context): Promise<string | undefined> {
  const problem = await networkProblem(context);
  if (problem) return problem;
  // 前の項目で変更した設定を戻した直後は、Wi-Fi に接続するまで時間がかかる。
  const connected = await waitForNetwork(context.device, "WIFI", 30_000, context.signal);
  return connected ? undefined : "端末が Wi-Fi でインターネットに接続していない";
}

async function waitForNetwork(device: Device, type: "WIFI" | "CELLULAR", timeout: number, signal: AbortSignal): Promise<boolean> {
  return waitFor(type, { timeout, signal }, async () => (await device.network())?.includes(type)).catch(() => {
    signal.throwIfAborted();
    return false;
  });
}

/** Wi-Fi をオフにする。モバイル回線に切り替わらない場合は false を返す。 */
async function switchToMobile({ device, settings, signal }: Context): Promise<boolean> {
  await settings.change("wifi", "0");
  return waitForNetwork(device, "CELLULAR", 30_000, signal);
}

const NO_MOBILE = "Wi-Fi をオフにしても、モバイル回線に接続しなかった。SIM とモバイルデータ通信の設定を確認する";

async function leaveWifi(context: Context): Promise<Outcome> {
  const problem = await switchProblem(context);
  if (problem) return notRun(problem);
  await share(context);
  const started = Date.now();
  if (!(await switchToMobile(context))) return notRun(NO_MOBILE);
  const elapsed = await waitForRecovery(context, started);
  const notes = [`Wi-Fi をオフにしてから${elapsed}秒で、音声の受信が再開した`, await checkVideo(context, "モバイル回線")];
  return elapsed <= 20 ? success(...notes) : needsHuman(...notes, "人が確認する内容: 復帰までの時間が、期待する10秒程度より長いことを許容できるか");
}

async function returnToWifi(context: Context): Promise<Outcome> {
  const { device, settings, signal } = context;
  const problem = await switchProblem(context);
  if (problem) return notRun(problem);
  if (!(await switchToMobile(context))) return notRun(NO_MOBILE);
  await share(context);
  const started = Date.now();
  await settings.change("wifi", "1");
  if (!(await waitForNetwork(device, "WIFI", 60_000, signal))) throw new Error("Wi-Fi をオンにしてから60秒以内に、Wi-Fi に切り替わりませんでした");
  const switched = seconds(started);
  await waitForRecovery(context, started);
  return success(`Wi-Fi をオンにしてから${switched}秒で、Wi-Fi に切り替わった`, "通話が続いた", await checkVideo(context, "Wi-Fi に戻した後"));
}

async function loseNetwork(context: Context): Promise<Outcome> {
  const { device, viewer, settings, signal } = context;
  const problem = await networkProblem(context);
  if (problem) return notRun(problem);
  await share(context);
  // 機内モード中も Wi-Fi をオンのままにする設定の端末があるため、先に Wi-Fi をオフにする。
  await settings.change("wifi", "0");
  await settings.change("airplane", "1");
  const started = Date.now();
  await waitFor("回線の切断", { timeout: 10_000, signal }, async () => (await device.network()) === undefined);
  await waitFor("端末での通話と共有の終了", { timeout: 120_000, interval: 1_000, signal }, async () =>
    (await device.activeParts()).length === 0);
  const elapsed = seconds(started);
  await viewer.waitForState("閲覧ページでの終了の表示", 60_000, ({ notice }) => notice?.includes("接続が60秒以上切れたため") ?? false);
  const notes = [
    `機内モードにしてから${elapsed}秒で、端末の通話のサービス、画面の取得、通話中の通知が消えた`,
    "閲覧ページに、接続が切れたため終了したと表示された",
  ];
  return elapsed >= 40 && elapsed <= 90 ? success(...notes) : needsHuman(...notes, "人が確認する内容: 終了までの時間が、期待する60秒程度と異なることを許容できるか");
}

async function shareForLong(context: Context): Promise<Outcome> {
  const { device, viewer, minutes, resultPath, print, signal } = context;
  await share(context);
  const file = "3-8.csv";
  await writeFile(resultPath(file), "経過時間(分),電池の温度(℃),電池の残量(%),映像の幅,映像の高さ,1秒あたりの映像のフレーム数\n");
  print(`${minutes}分間、画面を共有します。この項目の実行中は、端末を操作できます`);
  const temperatures: number[] = [];
  const started = Date.now();
  let last = { time: started, frames: (await viewer.stats()).frames };
  for (let minute = 0; minute <= minutes; minute++) {
    await sleep(Math.max(0, started + minute * 60_000 - Date.now()), signal);
    const { call, screenOff, notice } = await viewer.state();
    if (call !== "通話中" || screenOff !== null) {
      throw new Error(`共有の開始から${minute}分の時点で、通話または画面共有が続いていません: ${[call, screenOff, notice].filter(Boolean).join(" / ")}`);
    }
    const { temperature, level } = await device.battery();
    const { width, height, frames } = await viewer.stats();
    const now = Date.now();
    const rate = minute === 0 ? "" : ((frames - last.frames) / ((now - last.time) / 1000)).toFixed(1);
    last = { time: now, frames };
    temperatures.push(temperature);
    await appendFile(resultPath(file), `${[minute, temperature.toFixed(1), level, width, height, rate].join(",")}\n`);
    if (minute % 5 === 0) print(`${minute}分経過: 電池の温度 ${temperature.toFixed(1)}℃`);
  }
  return needsHuman(
    `${minutes}分間、通話と画面共有が続いた`,
    `電池の温度: 開始時 ${temperatures[0]!.toFixed(1)}℃、最高 ${Math.max(...temperatures).toFixed(1)}℃、終了時 ${temperatures.at(-1)!.toFixed(1)}℃(${file} に1分ごとの値を記録)`,
    "温度には、USB による充電の影響が含まれる",
    "人が確認する内容: 発熱、音声の遅延、画面の遅延を許容できること",
  );
}

export const STAGE3: Item[] = [
  { id: "3-1", title: "共有中に、Wi-Fi からモバイル回線に切り替える", run: leaveWifi },
  { id: "3-2", title: "共有中に、モバイル回線から Wi-Fi に戻す", run: returnToWifi },
  { id: "3-3", title: "共有中に、機内モードにする", run: loseNetwork },
  manual("3-4", "電話の通話中に画面を共有する", "電話の声に影響せず、画面だけが表示され、閲覧ページに「相手は電話の通話中です」と表示されること"),
  manual("3-5", "3-4 の後に電話を切る", "アプリの音声通話に自動で切り替わり、双方の声が聞こえること"),
  manual("3-6", "アプリの通話中に電話を受ける", "電話の声が、アプリの音声の影響を受けずに聞こえ、閲覧ページに「相手は電話の通話中です」と表示されること"),
  manual("3-7", "3-6 の電話を切る", "アプリの音声通話に自動で切り替わり、双方の声が聞こえること"),
  { id: "3-8", title: "長時間、画面を共有する", run: shareForLong },
  manual("3-9", "60分後の継続の確認に応答しない", "閲覧ページに継続の確認が表示され、1分後に通話と共有が終了すること"),
  manual("3-10", "(任意)PC から PROJECT_MEDIA の設定を行う", "画面共有の確認画面が省略されること"),
];
