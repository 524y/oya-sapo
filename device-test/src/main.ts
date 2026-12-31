import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createExec, findAdb, selectDevice } from "./adb.ts";
import { Device } from "./device.ts";
import { selectItems } from "./items.ts";
import { maskSecrets } from "./mask.ts";
import { RESULTS, timestamp } from "./paths.ts";
import { run } from "./run.ts";
import { saveScreenshot } from "./screenshot.ts";
import { recoverSettings, SettingsKeeper, settingsFile } from "./settings.ts";
import { findElements, formatElements } from "./ui.ts";
import { sleep } from "./wait.ts";

const USAGE = `使い方: npm run test:device -- <コマンド> [オプション]

  run <番号>...         確認表(docs/device-test.md)の項目を実行する。1 のように指定すると、段階1のすべての項目を実行する。
                        2-8 は端末を再起動し、3-1 から 3-3 は端末の Wi-Fi と機内モードを切り替える
  ui                    端末の画面の要素を一覧表示する
  tap <文字または ID>   画面の要素をタップする
  screenshot            端末のスクリーンショットを保存する
  log                   アプリのログ(異常終了の内容を含む)を表示する
  restore               前回の実行で戻せなかった端末の設定を戻す

すべてのコマンドのオプション
  --device <番号>       操作する端末(adb devices に表示される番号)。複数の端末を接続している場合は必須

run のオプション
  --url <URL>           閲覧ページの URL。既定は http://localhost:8787
  --browser <パス>      使用するブラウザの実行ファイル。既定はインストール済みの Chrome
  --headless            ブラウザの画面を表示しない
  --real-mic            疑似マイクの代わりに、PC のマイクを使用する
  --grant-permissions   アプリの初期設定の項目を、設定画面を使用せずに adb で許可する(1-1 は未実行になる)
  --device-name <名前>  閲覧ページで待機する端末の名前。閲覧ページに複数の端末を登録していて、1-2 を実行しない場合は必須
  --re-pair             登録済みの端末でも 1-2 を実行し、「サポートする人を追加」でコードを入力する
  --minutes <分>        3-8 で共有を続ける時間(1〜55)。既定は 30`;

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

async function main(): Promise<void> {
  const { values: options, positionals: [command, ...rest] } = parseArgs({
    allowPositionals: true,
    options: {
      device: { type: "string" },
      url: { type: "string", default: "http://localhost:8787" },
      browser: { type: "string" },
      headless: { type: "boolean", default: false },
      "real-mic": { type: "boolean", default: false },
      "grant-permissions": { type: "boolean", default: false },
      "device-name": { type: "string" },
      "re-pair": { type: "boolean", default: false },
      minutes: { type: "string", default: "30" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (options.help || !command) return console.log(USAGE);
  if (!["run", "ui", "tap", "screenshot", "log", "restore"].includes(command)) {
    throw new Error(`コマンドが正しくありません: ${command}\n\n${USAGE}`);
  }
  if (command !== "run" && rest.length !== (command === "tap" ? 1 : 0)) throw new Error(`引数が正しくありません。\n\n${USAGE}`);
  const minutes = Number(options.minutes);
  // 60分が経過すると、閲覧ページに継続の確認が表示される。
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 55) throw new Error("--minutes には、1 から 55 までの整数を指定してください。");
  const items = command === "run" ? selectItems(rest) : [];

  const exec = createExec(await findAdb());
  const serial = selectDevice((await exec(["devices", "-l"])).toString(), options.device);
  const device = new Device(exec, serial);
  switch (command) {
    case "run": {
      const succeeded = await run(exec, serial, items, {
        url: options.url, browser: options.browser, headless: options.headless, realMic: options["real-mic"],
        grantPermissions: options["grant-permissions"], rePair: options["re-pair"], minutes,
        deviceName: options["device-name"],
      });
      if (!succeeded) process.exitCode = 1;
      return;
    }
    case "ui":
      return console.log(formatElements(await device.elements()));
    case "tap":
      return tap(device, rest[0]!);
    case "screenshot": {
      await mkdir(RESULTS, { recursive: true });
      const path = join(RESULTS, `screenshot-${timestamp()}.png`);
      await saveScreenshot(device, path);
      return console.log(`保存しました: ${path}`);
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
