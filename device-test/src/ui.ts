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

/**
 * 表示されない文字を除去する。Android 16 の通話用の通知では、ボタンの名前に、アイコンの代わりの文字と、文字の方向の
 * 制御文字が含まれる。
 */
const visibleText = (text = ""): string => text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufffc\ufffd]/g, "").trim();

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
      label: visibleText(attributes.text) || visibleText(attributes["content-desc"]),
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
/** 端末に表示されるアプリの名前。strings.xml の app_name と一致させる。 */
const APP_NAME = "おやサポ";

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

/** 1件の通知の内容の全体を示す ID。標準の通知のレイアウトで使用される。 */
const NOTIFICATION = "android:id/status_bar_latest_event_content";

/** 通話用の通知(CallStyle)の、終了ボタンの名前。OS が決める。 */
const END_BUTTONS = ["通話終了", "電話を切る", "Hang up"];

/** 展開されている通知の、矢印のボタンの名前。押すと折りたたまれ、終了ボタンが表示されなくなる。 */
const COLLAPSE_BUTTONS = ["折りたたむ", "Collapse"];

/**
 * 通知の一覧から、アプリの通話中の通知のボタンを返す。題名が一致する通知が1件に決まらない場合は、
 * ほかのアプリの通知を操作しないように、undefined を返す。
 *
 * @param title 通知の題名
 * @returns end は終了のボタン。通知が折りたたまれているために表示されていない場合は、expand で展開できる。
 */
export function findCallNotification(
  elements: readonly UiElement[], title: string,
): { end: UiElement | undefined; expand: UiElement | undefined; labels: string[] } | undefined {
  const [row, ...others] = elements
    .filter(({ id }) => id === NOTIFICATION)
    .map(({ bounds }) => elements.filter((element) => contains(bounds, element.bounds)))
    .filter((notification) => notification.some(({ label }) => label === title));
  if (!row || others.length > 0) return undefined;
  const names = END_BUTTONS.map((label) => label.toLowerCase());
  const buttons = row.filter(({ label, className }) => className.endsWith("Button") && names.includes(label.toLowerCase()));
  return {
    end: buttons.length === 1 ? buttons[0] : undefined,
    expand: row.find(({ id, label }) => id === "android:id/expand_button" && !COLLAPSE_BUTTONS.includes(label)),
    labels: row.map(({ label }) => label).filter(Boolean),
  };
}

/** Android 12 以降のステータスバーに表示される、通話の経過時間。Android 16 では、画面共有の表示が優先される。 */
export function findCallChip(elements: readonly UiElement[]): string | undefined {
  const chip = elements.find(({ id }) => /:id\/ongoing_(call|activity)_chip/.test(id));
  return chip && elements.find(({ label, bounds }) => label && contains(chip.bounds, bounds))?.label;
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
