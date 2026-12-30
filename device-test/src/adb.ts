import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { maskSecrets } from "./mask.ts";

const ROOT = join(import.meta.dirname, "../..");

/** adb を実行し、標準出力を返す。失敗した場合は、標準エラー出力の内容で例外を発生させる。 */
export type Exec = (args: string[], timeout?: number) => Promise<Buffer>;

export function createExec(adb: string): Exec {
  return (args, timeout = 60_000) =>
    new Promise((resolve, reject) => {
      execFile(adb, args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout },
        (error, stdout, stderr) => {
          if (!error) return resolve(stdout);
          // error.message は、入力した文字を含むコマンド全体を含むため、使用しない。
          const reason = error.killed ? `${timeout / 1000}秒以内に応答がありません`
            : stderr.toString().trim() || stdout.toString().trim() || `終了コード ${error.code}`;
          reject(new Error(`adb の実行に失敗しました: ${maskSecrets(reason).slice(0, 300)}`));
        });
    });
}

/** PATH、local.properties の sdk.dir、環境変数の順に adb を探す。 */
export async function findAdb(): Promise<string> {
  if (await createExec("adb")(["version"]).then(() => true, () => false)) return "adb";
  const properties = join(ROOT, "local.properties");
  const sdk = existsSync(properties) ? /^sdk\.dir=(.+)$/m.exec(readFileSync(properties, "utf8"))?.[1]?.trim() : undefined;
  for (const directory of [sdk, process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (!directory) continue;
    const adb = join(directory, "platform-tools", "adb");
    if (existsSync(adb)) return adb;
  }
  throw new Error("adb が見つかりません。Android SDK の platform-tools を PATH に追加するか、local.properties の sdk.dir を設定してください。");
}

/** `adb devices -l` の出力から、操作する端末を決定する。複数の端末がある場合に、推測で選択しない。 */
export function selectDevice(output: string, requested?: string): string {
  const devices = output.split("\n").slice(1).flatMap((line) => {
    const match = /^(\S+)\s+(\S+)(.*)$/.exec(line.trim());
    if (!match || line.startsWith("*")) return [];
    return [{ serial: match[1]!, state: match[2]!, model: /model:(\S+)/.exec(match[3]!)?.[1] ?? "機種不明" }];
  });
  const list = devices.map(({ serial, state, model }) => `  ${serial}(${model}、${state})`).join("\n");
  if (devices.length === 0) throw new Error("端末が接続されていません。USB ケーブルと、端末の USB デバッグの設定を確認してください。");
  const candidates = requested === undefined ? devices : devices.filter(({ serial }) => serial === requested);
  if (candidates.length === 0) throw new Error(`指定した端末が接続されていません: ${requested}\n接続中の端末:\n${list}`);
  if (candidates.length > 1) throw new Error(`複数の端末が接続されています。--device で対象を指定してください。\n${list}`);
  const [{ serial, state }] = candidates as [(typeof devices)[number]];
  if (state === "unauthorized") {
    throw new Error("端末に「USB デバッグを許可しますか?」と表示されています。端末で許可してから、もう一度実行してください。");
  }
  // Linux で udev の規則がない場合は「no permissions」と表示される。
  if (state === "no") {
    throw new Error("PC に、USB で接続した端末を操作する権限がありません。docs/device-test.md の「スクリプトによる試験」の準備を確認してください。");
  }
  if (state !== "device") throw new Error(`端末を操作できる状態ではありません: ${state}`);
  return serial;
}
