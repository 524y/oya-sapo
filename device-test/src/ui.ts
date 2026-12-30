import { maskSecrets } from "./mask.ts";

export interface Bounds { left: number; top: number; right: number; bottom: number }

/** 端末の画面の要素。uiautomator が出力する XML の1要素に対応する。 */
export interface UiElement {
  /** 表示している文字。文字がない場合は、読み上げ用の説明。 */
  label: string;
  id: string;
  className: string;
  packageName: string;
  enabled: boolean;
  bounds: Bounds;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

const decode = (text: string): string =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (entity, hex?: string, decimal?: string, name?: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16))
      : decimal ? String.fromCodePoint(Number(decimal))
        : ENTITIES[name!] ?? entity);

/** uiautomator dump が出力した XML を解析する。値の引用符には " と ' の両方が使用される。 */
export function parseUi(xml: string): UiElement[] {
  const elements: UiElement[] = [];
  for (const [, source] of xml.matchAll(/<node((?:\s+[\w-]+=(?:"[^"]*"|'[^']*'))*)\s*\/?>/g)) {
    const attributes: Record<string, string> = {};
    for (const [, name, double, single] of source!.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)) {
      attributes[name!] = decode(double ?? single ?? "");
    }
    const [left = 0, top = 0, right = 0, bottom = 0] = (attributes.bounds?.match(/-?\d+/g) ?? []).map(Number);
    // 画面の外にある要素
    if (right <= left || bottom <= top) continue;
    elements.push({
      label: attributes.text || attributes["content-desc"] || "",
      id: attributes["resource-id"] ?? "",
      className: attributes.class ?? "",
      packageName: attributes.package ?? "",
      enabled: attributes.enabled !== "false",
      bounds: { left, top, right, bottom },
    });
  }
  return elements;
}

export const center = ({ left, top, right, bottom }: Bounds) => ({
  x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2),
});

const contains = (outer: Bounds, inner: Bounds): boolean =>
  outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom;

/**
 * 文字、説明、リソース ID のどれかが一致する要素を返す。完全に一致する要素がない場合だけ、文字の一部が
 * 一致する要素を返す。ボタンとその中の文字のように重なる要素は、内側だけを返す。
 */
export function findElements(elements: readonly UiElement[], query: string): UiElement[] {
  const key = query.toLowerCase();
  const exact = elements.filter(({ label, id }) =>
    label.toLowerCase() === key || (id !== "" && (id.toLowerCase() === key || id.split("/")[1]?.toLowerCase() === key)));
  const matches = exact.length > 0 ? exact : elements.filter(({ label }) => label.toLowerCase().includes(key));
  return matches.filter((element, index) =>
    !matches.some((other, i) => i > index && contains(element.bounds, other.bounds)));
}

export const APP = "app.oyasapo";
const APP_NAME = "oya-sapo";

/** 画面共有の確認画面のボタンの名前。Android のバージョンによって異なる。文字は大文字で表示される場合がある。 */
const CONSENT_BUTTONS = {
  allow: ["今すぐ開始", "開始", "画面を共有", "Start now", "Start", "Share screen"],
  deny: ["キャンセル", "Cancel"],
};

/** 画面共有の確認画面のボタンを返す。確認画面と判断できない場合や、候補が複数ある場合は undefined を返す。 */
export function findConsentButton(
  elements: readonly UiElement[], answer: keyof typeof CONSENT_BUTTONS,
): UiElement | undefined {
  const dialog = elements.filter(({ packageName }) => packageName !== APP);
  const names = CONSENT_BUTTONS[answer].map((name) => name.toLowerCase());
  const buttons = dialog.filter(({ label, packageName }) =>
    names.includes(label.toLowerCase()) &&
    dialog.some((other) => other.packageName === packageName && other.label.includes(APP_NAME)));
  return buttons.length === 1 ? buttons[0] : undefined;
}

/** アプリが背面にある間に、画面の右端に表示する「終了」ボタンと子の名前 */
export function findOverlay(elements: readonly UiElement[]): { end: UiElement; name: string } | undefined {
  const app = elements.filter(({ packageName }) => packageName === APP);
  const end = app.find(({ label }) => label === "終了");
  const name = app.find(({ label }) => label.endsWith("さん"));
  return end && name ? { end, name: name.label } : undefined;
}

/** 文字または ID のある要素を、1行に1件ずつ表示する。 */
export function formatElements(elements: readonly UiElement[]): string {
  return maskSecrets(
    elements
      .filter(({ label, id }) => label || id)
      .map(({ label, id, className, packageName, enabled, bounds: b }) =>
        [
          `[${b.left},${b.top}][${b.right},${b.bottom}]`, JSON.stringify(label), id || "-",
          className.split(".").at(-1), packageName, enabled ? "" : "(無効)",
        ].join(" ").trimEnd())
      .join("\n"),
  );
}
