import { describe, expect, it } from "vitest";
import { center, findConsentButton, findElements, findOverlay, formatElements, parseUi, type UiElement } from "../src/ui.ts";

const node = (label: string, bounds: string, { id = "", app = "com.android.systemui", type = "TextView" } = {}, children = "") =>
  `<node index="0" text="${label}" resource-id="${id}" class="android.widget.${type}" package="${app}" content-desc="" enabled="true" bounds="${bounds}">${children}</node>`;
const dump = (...nodes: string[]) =>
  parseUi(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><displays><display id="0"><window index="0" title="x" bounds="[0,0][1080,2280]"><hierarchy rotation="0">${nodes.join("")}</hierarchy></window></display></displays>`);
const labels = (elements: UiElement[]) => elements.map(({ label }) => label);

describe("要素の解析", () => {
  it("引用符の種類と、エスケープされた文字を解釈する", () => {
    const [first, second] = parseUi(
      `<node text='"終了" を押す' content-desc="" class="a.B" package="p" resource-id="" enabled="false" bounds="[0,10][20,30]" />` +
      `<node text="" content-desc="A &amp; B&#10;&lt;C&gt;" bounds="[0,0][2,2]" />`,
    );
    expect(first).toMatchObject({ label: '"終了" を押す', className: "a.B", enabled: false, bounds: { left: 0, top: 10, right: 20, bottom: 30 } });
    expect(second!.label).toBe("A & B\n<C>");
  });

  it("画面の外にある、大きさが 0 の要素を除外する", () => {
    expect(dump(node("外", "[0,2280][1080,2280]"), node("内", "[0,0][10,10]"))).toHaveLength(1);
  });
});

describe("要素の検索", () => {
  it("完全に一致する要素を、一部が一致する要素より優先する", () => {
    const elements = dump(node("設定を開く", "[0,0][10,10]"), node("設定", "[0,20][10,30]"));
    expect(labels(findElements(elements, "設定"))).toEqual(["設定"]);
    expect(labels(findElements(elements, "開く"))).toEqual(["設定を開く"]);
  });

  it("ID で検索し、重なる要素は内側だけを返す", () => {
    const elements = dump(
      node("終了", "[0,0][100,100]", { id: "app.oyasapo:id/end_call", type: "Button" }, node("終了", "[20,20][80,80]")),
    );
    expect(findElements(elements, "end_call")).toHaveLength(1);
    expect(center(findElements(elements, "終了")[0]!.bounds)).toEqual({ x: 50, y: 50 });
    expect(findElements(elements, "終了")).toHaveLength(1);
  });

  it("離れた位置の一致は、すべて返す", () => {
    expect(findElements(dump(node("OK", "[0,0][10,10]"), node("OK", "[0,50][10,60]")), "ok")).toHaveLength(2);
  });
});

describe("画面共有の確認画面", () => {
  const dialog = (title: string, allow: string, deny = "キャンセル") =>
    dump(node(title, "[0,0][900,100]"), node(deny, "[0,200][400,300]", { type: "Button" }), node(allow, "[450,200][900,300]", { type: "Button" }));

  it.each([
    ["Android 11", "oya-sapoで記録やキャストを開始しますか?", "今すぐ開始", "キャンセル"],
    ["Android 14", "oya-sapo で録画やキャストを開始しますか?", "開始", "キャンセル"],
    ["Android 16", "oya-sapo と画面を共有しますか?", "画面を共有", "キャンセル"],
    ["英語の端末(大文字の表示)", "Share your screen with oya-sapo?", "SHARE SCREEN", "CANCEL"],
  ])("ボタンを検索する: %s", (_name, title, allow, deny) => {
    const elements = dialog(title, allow, deny);
    expect(findConsentButton(elements, "allow")?.label).toBe(allow);
    expect(findConsentButton(elements, "deny")?.label).toBe(deny);
  });

  it("ほかのアプリの確認画面、未知の名前のボタン、複数の候補では、推測で選択しない", () => {
    expect(findConsentButton(dialog("別のアプリと画面を共有しますか?", "画面を共有"), "allow")).toBeUndefined();
    expect(findConsentButton(dialog("oya-sapo と画面を共有しますか?", "次へ"), "allow")).toBeUndefined();
    expect(findConsentButton(dialog("oya-sapo と画面を共有しますか?", "開始", "開始"), "allow")).toBeUndefined();
  });

  it("アプリの画面にある同じ名前のボタンを選択しない", () => {
    const app = { app: "app.oyasapo" };
    expect(findConsentButton(dump(node("oya-sapo", "[0,0][9,9]", app), node("開始", "[0,20][9,29]", app)), "allow")).toBeUndefined();
  });
});

it("画面端の「終了」ボタンと、子の名前を検索する", () => {
  const app = { app: "app.oyasapo" };
  const elements = dump(node("動作確認さん", "[900,500][1080,540]", app), node("終了", "[900,540][1080,640]", app));
  expect(findOverlay(elements)).toMatchObject({ name: "動作確認さん", end: { label: "終了" } });
  expect(findOverlay(dump(node("終了", "[0,0][10,10]")))).toBeUndefined();
});

it("要素の一覧に、ペアリングコードを出力しない", () => {
  const text = formatElements(dump(
    node("12345678", "[0,0][100,10]", { app: "app.oyasapo", type: "EditText" }), node("1234 5678", "[0,20][100,30]"), node("端末名", "[0,40][100,50]"),
  ));
  expect(text).not.toMatch(/1234/);
  expect(text.split("\n")[2]).toBe('[0,40][100,50] "端末名" - TextView com.android.systemui');
});
