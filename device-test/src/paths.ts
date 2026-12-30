import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/** 結果の出力先。画面に表示された個人情報を含む場合があるため、Git の対象外とする(.gitignore を参照)。 */
export const RESULTS = join(ROOT, "test-results");

/** 変更した設定の元の値と、ブラウザのログインの状態の保存先。Git の対象外とする。 */
export const DATA = join(ROOT, "build");

/** 出力するファイルの名前に使用する、現在の日時(例: 20270105093000) */
export const timestamp = (): string => new Date().toLocaleString("sv-SE").replace(/\D/g, "");
