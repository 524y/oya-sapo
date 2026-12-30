import type { Item } from "./item.ts";
import { STAGE1 } from "./stage1.ts";
import { STAGE2 } from "./stage2.ts";
import { STAGE3 } from "./stage3.ts";

const ITEMS: readonly Item[] = [...STAGE1, ...STAGE2, ...STAGE3];

/** 番号(1-2 など)または段階(1 など)で指定した項目を、確認表の順序で返す。 */
export function selectItems(ids: readonly string[]): Item[] {
  const unknown = ids.filter((id) => !ITEMS.some((item) => item.id === id || item.id.startsWith(`${id}-`)));
  if (ids.length === 0 || unknown.length > 0) {
    throw new Error(
      `${ids.length === 0 ? "実行する番号を指定してください" : `番号が正しくありません: ${unknown.join("、")}`}\n` +
      ITEMS.map(({ id, title }) => `  ${id}  ${title}`).join("\n"),
    );
  }
  return ITEMS.filter((item) => ids.some((id) => item.id === id || item.id.startsWith(`${id}-`)));
}
