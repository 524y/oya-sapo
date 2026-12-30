import { maskSecrets } from "./mask.ts";
import type { Status } from "./items.ts";

export interface Result { id: string; title: string; status: Status; notes: string[] }

/** 実行の条件を、項目名と値の順に並べた値 */
export type Conditions = [name: string, value: string][];

const cell = (text: string) => maskSecrets(text).replaceAll("|", "\\|").replaceAll("\n", "<br>");

export function formatReport(conditions: Conditions, results: readonly Result[]): string {
  return `# 実機の試験の結果

| 条件 | 値 |
|---|---|
${conditions.map(([name, value]) => `| ${name} | ${cell(value)} |`).join("\n")}

| 番号 | 操作 | 結果 | 内容 |
|---|---|---|---|
${results.map(({ id, title, status, notes }) => `| ${id} | ${title} | ${status} | ${cell(notes.join("\n"))} |`).join("\n")}

- 「成功」は、スクリプトが確認表の期待する結果を確認できたことを示す。「要確認」は、人が確認する内容が残っていることを示す。
- 番号と期待する結果は、docs/device-test.md を参照する。
- このディレクトリのファイルには、端末に表示された個人情報が含まれる場合がある。リポジトリに追加しない。
`;
}
