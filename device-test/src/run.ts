import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "./adb.ts";
import { Device } from "./device.ts";
import { cleanUp, skipSetup, unlock, type Context } from "./flow.ts";
import type { Item } from "./item.ts";
import { maskSecrets } from "./mask.ts";
import { DATA, RESULTS, timestamp } from "./paths.ts";
import { formatReport, type Conditions, type Result } from "./report.ts";
import { saveScreenshot } from "./screenshot.ts";
import { describeChange, recoverSettings, SettingsKeeper, settingsFile } from "./settings.ts";
import { formatElements } from "./ui.ts";
import { buildUiDump } from "./ui-dump.ts";
import { Viewer } from "./viewer.ts";
import { sleep } from "./wait.ts";

export interface RunOptions {
  url: string;
  browser: string | undefined;
  headless: boolean;
  realMic: boolean;
  grantPermissions: boolean;
  rePair: boolean;
  deviceName: string | undefined;
  minutes: number;
}

const print = (message: string) =>
  console.log(`[${new Date().toLocaleTimeString("sv-SE")}] ${maskSecrets(message)}`);

/** 項目を順番に実行し、結果を保存する。失敗がなく、端末の設定をすべて戻せた場合は true を返す。 */
export async function run(exec: Exec, serial: string, items: readonly Item[], options: RunOptions): Promise<boolean> {
  const controller = new AbortController();
  const { signal } = controller;
  const interrupt = () => {
    if (signal.aborted) return;
    print("中断します。端末の設定を元に戻しています");
    controller.abort(new Error("中断した"));
  };
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, interrupt);
  // npm は、SIGTERM を受信すると、このプロセスに通知せずに終了する。
  const parent = process.ppid;
  if (process.env.npm_lifecycle_event) setInterval(() => process.ppid !== parent && interrupt(), 1_000).unref();

  // 中断した後の復元には、signal を指定していない端末を使用する。
  const restorer = new Device(exec, serial);
  const device = new Device(exec, serial, signal);
  const settings = new SettingsKeeper(restorer, settingsFile(serial), signal);
  await recoverSettings(settings);

  const { name, android, sdk } = await device.info();
  const appVersion = await device.appVersion();
  if (!appVersion) throw new Error("アプリがインストールされていません。docs/device-test.md の準備に沿ってインストールしてください。");
  await buildUiDump();
  const url = new URL(options.url);
  const reversePort = url.hostname === "localhost" ? url.port || "80" : undefined;
  if (reversePort) await device.reverse(reversePort);

  const volume = await device.speakerCallVolume().catch(() => undefined);

  const directory = join(RESULTS, timestamp());
  await mkdir(directory, { recursive: true });
  const results: Result[] = [];
  const codecs = new Set<string>();
  const log = new AppLog(restorer, join(directory, "app.log"), await device.time());
  const viewer = await Viewer.launch({ ...options, profile: join(DATA, "browser") }, signal);
  const context: Context = {
    device, viewer, settings, sdk, signal, codecs, print,
    permissionsGranted: options.grantPermissions, rePair: options.rePair, realMic: options.realMic,
    minutes: options.minutes, reversePort,
    askHuman: (instruction) => print(`【人の操作】${instruction}`),
    resultPath: (file) => join(directory, file),
  };
  const conditions = (): Conditions => [
    ["開始日時", started.toLocaleString("ja-JP")],
    ["端末", `${name}、Android ${android}(API ${sdk})`],
    ["アプリ", appVersion],
    ["接続先", options.url],
    ["ブラウザ", viewer.version],
    ["映像のコーデック", [...codecs].join("、") || "映像を受信していない"],
    ["子のマイク", options.realMic ? "PC のマイク" : "疑似マイク(0.5秒ごとに音が鳴る)"],
    ["初期設定", options.grantPermissions ? "adb で許可した(--grant-permissions)。設定画面の操作は確認していない" : "端末の設定画面で許可した状態"],
  ];
  const started = new Date();

  let restored = false;
  try {
    await untilInterrupted(signal, prepare(context, options));
    for (const item of items) {
      print(`${item.id} ${item.title}`);
      const result = await runItem(context, item);
      await cleanUp({ device: restorer, viewer }).catch((error: Error) => print(`通話を終了できませんでした: ${error.message}`));
      if (await log.collect(item.id)) {
        result.status = "失敗";
        result.notes.push("アプリが異常終了したか、応答しない状態になった(app.log を参照)");
      }
      results.push(result);
      print(`${item.id} ${result.status}\n${result.notes.map((note) => `    ${note}`).join("\n")}`);
      await writeFile(join(directory, "result.md"), formatReport(conditions(), results));
      if (signal.aborted) break;
    }
  } finally {
    await viewer.close().catch(() => {});
    const failed = (await settings.restore()).map(describeChange);
    if (failed.length > 0) {
      print(`次の設定を元に戻せませんでした。端末を接続して npm run test:device -- restore を実行するか、端末で変更してください。\n${failed.join("\n")}`);
    }
    // 通話音量は、アプリが通話の終了時に戻す。アプリが停止した場合などは、通話中の音量のままになる。
    const { level } = await restorer.speakerCallVolume().catch(() => undefined) ?? volume ?? {};
    if (level !== volume?.level) print(`端末の通話音量(スピーカー)が、実行前と異なります。端末で変更してください: 元の値 ${volume?.level}、現在の値 ${level}(最大 ${volume?.max})`);
    restored = failed.length === 0 && level === volume?.level;
  }
  print(`結果: ${join(directory, "result.md")}`);
  return restored && !signal.aborted && results.every(({ status }) => status !== "失敗");
}

/** 中断した場合は、実行中の操作が終わるまで待つ。設定を戻した後に、再び変更されることを防ぐ。 */
async function untilInterrupted<T>(signal: AbortSignal, running: Promise<T>): Promise<T> {
  const interrupted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason as Error);
    signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
  });
  try {
    return await Promise.race([interrupted, running]);
  } catch (error) {
    if (signal.aborted) await Promise.race([running.catch(() => {}), sleep(5_000)]);
    throw error;
  }
}

async function prepare(context: Context, options: RunOptions): Promise<void> {
  const { device, viewer, settings, sdk, askHuman } = context;
  await viewer.open(askHuman);
  // 項目と項目の間に、画面がロックされないようにする。
  await settings.change("stayAwake", "7");
  // uiautomator は、終了時に画面の向きの設定を書き込む。
  await settings.protect("rotation");
  await unlock(context);
  if (options.grantPermissions) {
    await device.grantPermissions(sdk);
    await skipSetup(context);
  }
}

async function runItem(context: Context, item: Item): Promise<Result> {
  const { settings, signal } = context;
  const { id, title } = item;
  const { mark } = settings;
  try {
    return { id, title, ...await untilInterrupted(signal, unlock(context).then(() => item.run(context))) };
  } catch (error) {
    if (signal.aborted) return { id, title, status: "未実行", notes: ["中断した"] };
    return { id, title, status: "失敗", notes: [errorMessage(error), ...await saveEvidence(context, id)] };
  } finally {
    const unrestored = await settings.restore(signal.aborted ? 0 : mark);
    if (unrestored.length > 0) context.print(`設定を元に戻せませんでした: ${unrestored.map(describeChange).join("、")}`);
  }
}

/** Playwright の例外から、装飾の制御文字と、操作の経過を除外する。 */
const errorMessage = (error: unknown): string =>
  (error as Error).message.split("\nCall log:")[0]!.replace(/\u001b\[\d+m/g, "");

/** 失敗した時点の、端末と閲覧ページの画面を保存する。 */
async function saveEvidence({ device, viewer, resultPath }: Context, id: string): Promise<string[]> {
  const steps: [name: string, save: (path: string) => Promise<unknown>][] = [
    [`${id}-ui.txt`, async (path) => writeFile(path, formatElements(await device.elements()))],
    [`${id}-device.png`, (path) => saveScreenshot(device, path)],
    [`${id}-viewer.png`, (path) => viewer.screenshot(path)],
  ];
  const saved: string[] = [];
  const errors: string[] = [];
  for (const [file, save] of steps) {
    await save(resultPath(file)).then(() => saved.push(file), (error: Error) => errors.push(`${file} を保存できない: ${errorMessage(error)}`));
  }
  return [`失敗した時点の画面: ${saved.join("、") || "なし"}`, ...errors];
}

/** アプリのログを、項目ごとに区切って保存する。端末に残るログは短時間で上書きされるため、項目が終わるたびに取得する。 */
class AppLog {
  private readonly device: Device;
  private readonly file: string;
  private since: string;
  private text = "";

  constructor(device: Device, file: string, since: string) {
    this.device = device;
    this.file = file;
    this.since = since;
  }

  /** アプリが異常終了していた場合は true を返す。 */
  async collect(id: string): Promise<boolean> {
    try {
      const until = await this.device.time();
      const { text, crashed } = await this.device.appLog({ since: this.since, until });
      this.since = until;
      this.text += `## ${id}\n${text}\n\n`;
      await writeFile(this.file, this.text);
      return crashed;
    } catch (error) {
      print(`アプリのログを取得できませんでした: ${(error as Error).message}`);
      return false;
    }
  }
}
