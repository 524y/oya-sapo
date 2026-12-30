import { maskSecrets } from "./mask.ts";
import { APP } from "./ui.ts";

/** 端末から取得するログの条件。異常終了のログにはほかのアプリの内容も含まれるため、filterAppLog で除外する。 */
export const LOG_FILTER = "-s oya-sapo:V AndroidRuntime:E DEBUG:F";

/**
 * logcat -v threadtime の出力から、アプリのログと、アプリの異常終了の内容だけを取り出す。
 *
 * @param until この時刻以降の行は含めない。続きを取得する場合に、同じ行の重複を防ぐ。
 */
export function filterAppLog(output: string, until?: string): { text: string; crashed: boolean } {
  const lines = output.split("\n").flatMap((line) => {
    const match = /^(\d\S+ \S+)\s+(\d+)\s+\d+\s+[VDIWEF]\s+(.*?)\s*: (.*)$/.exec(line);
    return match ? [{ line, time: match[1]!, pid: match[2]!, tag: match[3]!, message: match[4]! }] : [];
  }).filter(({ time }) => until === undefined || time < until);
  // Kotlin の例外は「Process: パッケージ名」、ネイティブコードの異常終了は「>>> パッケージ名 <<<」を含む。
  const crashes = new Set(
    lines
      .filter(({ tag, message }) => tag !== "oya-sapo" &&
        (message.startsWith(`Process: ${APP},`) || message.includes(`>>> ${APP} <<<`)))
      .map(({ pid }) => pid),
  );
  return {
    text: maskSecrets(
      lines.filter(({ tag, pid }) => tag === "oya-sapo" || crashes.has(pid)).map(({ line }) => line).join("\n"),
    ),
    crashed: crashes.size > 0,
  };
}
