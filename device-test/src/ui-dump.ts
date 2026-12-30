import { execFile } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const APK = join(ROOT, "device-test/ui-dump/build/outputs/apk/debug/ui-dump-debug.apk");

let building: Promise<string> | undefined;

/** 画面の要素を取得するプログラム(device-test/ui-dump/)をビルドし、ファイルのパスを返す。ビルドは1回だけ行う。 */
export function buildUiDump(): Promise<string> {
  return building ??= new Promise((resolve, reject) => {
    execFile(join(ROOT, "gradlew"), ["-q", ":device-test:ui-dump:assembleDebug"], { cwd: ROOT, timeout: 600_000 }, (error, _stdout, stderr) => {
      if (!error) return resolve(APK);
      reject(new Error(`画面の要素を取得するプログラムをビルドできませんでした。JDK 21 と Android SDK の設定を確認してください。\n${stderr.trim().slice(0, 500) || error.message}`));
    });
  });
}
