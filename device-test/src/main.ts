import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createExec, findAdb, selectDevice, type Exec } from "./adb.ts";
import { Device } from "./device.ts";
import { containsPairingCode, maskSecrets } from "./mask.ts";
import { describeChange, SettingsKeeper } from "./settings.ts";
import { APP, findElements, formatElements } from "./ui.ts";
import { sleep } from "./wait.ts";

const ROOT = join(import.meta.dirname, "..");
/** スクリーンショットなどの出力先。個人情報を含む場合があるため、Git の対象外とする(.gitignore を参照)。 */
const RESULTS = join(ROOT, "test-results");
/** 変更した設定の元の値の保存先。Git の対象外とする。 */
const DATA = join(ROOT, "build");

const USAGE = `使い方: npm run test:device -- <コマンド> [オプション]

  ui                    端末の画面の要素を一覧表示する
  tap <文字または ID>   画面の要素をタップする
  screenshot            端末のスクリーンショットを保存する
  log                   アプリのログ(異常終了の内容を含む)を表示する
  restore               前回の実行で戻せなかった端末の設定を戻す

オプション
  --device <番号>       操作する端末(adb devices に表示される番号)。複数の端末を接続している場合は必須`;

/** 端末のスクリーンショットを保存する。ペアリングコードを表示している場合は保存しない。 */
async function saveScreenshot(device: Device, path: string): Promise<string> {
  const elements = await device.elements().catch(() => undefined);
  const mayShowCode = elements
    ? elements.some(({ packageName, label }) => packageName === APP && containsPairingCode(label))
    : await device.isAppInForeground();
  if (mayShowCode) throw new Error("ペアリングコードが表示されている可能性があるため、スクリーンショットを保存しませんでした");
  await writeFile(path, await device.screenshot());
  return path;
}

async function tap(device: Device, query: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const elements = await device.elements();
    const found = findElements(elements, query);
    if (found.length === 1) {
      await device.tap(found[0]!);
      console.log(`タップしました: ${formatElements(found)}`);
      return;
    }
    if (found.length > 1) {
      throw new Error(`一致する要素が複数あるため、タップしませんでした。文字の全体または ID を指定してください。\n${formatElements(found)}`);
    }
    if (attempt === 3) throw new Error(`要素が見つかりません: ${query}\n${formatElements(elements)}`);
    await sleep(1_000);
  }
}

const settingsFile = (serial: string) => join(DATA, `settings-${serial.replace(/[^\w-]/g, "_")}.json`);

/** 前回の実行で戻せなかった設定を戻す。 */
async function recoverSettings(settings: SettingsKeeper): Promise<boolean> {
  const { restored, failed } = await settings.recover();
  for (const change of restored) console.log(`前回の実行で変更した設定を戻しました: ${describeChange(change)}`);
  if (failed.length > 0) {
    throw new Error(`次の設定を元に戻せませんでした。端末で変更してください。\n${failed.map(describeChange).join("\n")}`);
  }
  return restored.length > 0;
}

async function connect(requested: string | undefined): Promise<{ exec: Exec; serial: string }> {
  const exec = createExec(await findAdb());
  return { exec, serial: selectDevice((await exec(["devices", "-l"])).toString(), requested) };
}

async function main(): Promise<void> {
  const { values: options, positionals: [command, ...rest] } = parseArgs({
    allowPositionals: true,
    options: { device: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (options.help || !command) return console.log(USAGE);
  if (!["ui", "tap", "screenshot", "log", "restore"].includes(command)) throw new Error(`コマンドが正しくありません: ${command}\n\n${USAGE}`);
  if (command === "tap" ? rest.length !== 1 : rest.length > 0) throw new Error(`引数が正しくありません。\n\n${USAGE}`);

  const { exec, serial } = await connect(options.device);
  const device = new Device(exec, serial);
  switch (command) {
    case "ui":
      return console.log(formatElements(await device.elements()));
    case "tap":
      return tap(device, rest[0]!);
    case "screenshot": {
      await mkdir(RESULTS, { recursive: true });
      const time = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
      return console.log(`保存しました: ${await saveScreenshot(device, join(RESULTS, `screenshot-${time}.png`))}`);
    }
    case "log": {
      const { text } = await device.appLog();
      return console.log(text || "アプリのログはありません");
    }
    case "restore":
      if (!(await recoverSettings(new SettingsKeeper(device, settingsFile(serial))))) console.log("戻す必要がある設定はありません");
  }
}

try {
  await main();
} catch (error) {
  console.error(maskSecrets(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
