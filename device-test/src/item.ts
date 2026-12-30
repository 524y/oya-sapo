import type { Context } from "./flow.ts";

export type Status = "成功" | "失敗" | "要確認" | "未実行";
/** 失敗した場合は、例外を発生させる。 */
export interface Outcome { status: Exclude<Status, "失敗">; notes: string[] }

/** 確認表(docs/device-test.md)の1項目 */
export interface Item {
  id: string;
  title: string;
  run(context: Context): Promise<Outcome>;
}

export const success = (...notes: string[]): Outcome => ({ status: "成功", notes });
export const needsHuman = (...notes: string[]): Outcome => ({ status: "要確認", notes });
export const notRun = (...notes: string[]): Outcome => ({ status: "未実行", notes });

/** スクリプトが操作も判定も行わない項目 */
export const manual = (id: string, title: string, instruction: string): Item => ({
  id, title, run: async () => needsHuman("スクリプトは操作していない", `人が確認する内容: ${instruction}`),
});
