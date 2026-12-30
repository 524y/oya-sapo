import { describe, expect, it } from "vitest";
import { center, findCallChip, findCallNotification, findConsentButton, findElements, formatElements, parseUi, type UiElement } from "../src/ui.ts";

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

describe("通話中の通知", () => {
  const row = (title: string, top: number, button = "通話終了") => [
    node("", `[0,${top}][1080,${top + 300}]`, { id: "android:id/status_bar_latest_event_content", type: "FrameLayout" }),
    node(title, `[40,${top + 50}][900,${top + 100}]`),
    node("", `[950,${top + 50}][1000,${top + 100}]`, { id: "android:id/expand_button", type: "Button" }),
    node(button, `[40,${top + 200}][300,${top + 280}]`, { type: "Button" }),
  ];
  const find = (...nodes: string[]) => findCallNotification(dump(...nodes), "動作確認さん");

  it("ほかのアプリの通知に同じ名前のボタンがあっても、子の名前がある通知のボタンを返す", () => {
    expect(find(...row("タイマー", 100), ...row("動作確認さん", 500))?.end?.bounds.top).toBe(700);
    expect(find(...row("タイマー", 100))).toBeUndefined();
    expect(find(...row("動作確認さんからのメッセージ", 100))).toBeUndefined();
  });

  it("Android 11 の実際の通知の一覧から、終了ボタンを返す", () => {
    // エミュレーターで uiautomator から取得した要素のうち、通知の検索に関係する要素
    const notification = findCallNotification(dump(
      node("", "[6,261][534,479]", { id: "com.android.systemui:id/expanded", type: "FrameLayout" }),
      node("", "[6,261][534,479]", { id: "android:id/status_bar_latest_event_content", type: "FrameLayout" }),
      node("oya-sapo", "[67,286][140,311]", { id: "android:id/app_name_text" }),
      node("04:59", "[158,286][202,311]", { id: "android:id/chronometer", type: "Chronometer" }),
      node("Collapse", "[457,262][529,334]", { id: "android:id/expand_button", type: "Button" }),
      node("動作確認さん", "[30,330][510,359]", { id: "android:id/title" }),
      node("画面が見えています", "[30,360][510,389]", { id: "android:id/text" }),
      node("HANG UP", "[12,398][139,470]", { id: "android:id/action0", type: "Button" }),
      node("", "[6,558][534,716]", { id: "com.android.systemui:id/expanded", type: "FrameLayout" }),
      node("", "[6,558][534,716]", { id: "android:id/status_bar_latest_event_content", type: "FrameLayout" }),
      node("Android System", "[67,583][194,608]", { id: "android:id/app_name_text" }),
      node("Configure physical keyboard", "[30,627][510,656]", { id: "android:id/title" }),
      node("Clear all", "[418,961][528,1033]", { id: "com.android.systemui:id/dismiss_text", type: "Button" }),
    ), "動作確認さん");
    expect(notification?.end).toMatchObject({ label: "HANG UP", bounds: { left: 12, top: 398, right: 139, bottom: 470 } });
    expect(notification?.labels).toEqual(["oya-sapo", "04:59", "Collapse", "動作確認さん", "画面が見えています", "HANG UP"]);
  });

  it("Android 16 の実際の通知から、表示されない文字を含む終了ボタンを返す", () => {
    // moto g66j 5G で device-test/ui-dump/ から取得した要素のうち、通知の検索に関係する要素
    const expanded = [
      node("", "[39,527][1041,873]", { id: "android:id/status_bar_latest_event_content", type: "FrameLayout" }),
      node("動作確認さん", "[234,576][468,634]", { id: "android:id/conversation_text" }),
      node("画面が見えています", "[234,649][904,698]", { id: "android:id/text" }),
      node("折りたたむ", "[904,527][1041,664]", { id: "android:id/expand_button", type: "Button" }),
    ];
    const end = node("\u2066\ufffd\u00a0\u2068通話終了\u2069\u2069", "[68,732][1012,849]", { id: "android:id/action0", type: "Button" });
    expect(find(...expanded, end)?.end).toMatchObject({ label: "通話終了", bounds: { left: 68, top: 732, right: 1012, bottom: 849 } });
    // 終了ボタンを検出できない場合も、展開されている通知を折りたたまない。
    expect(find(...expanded)).toMatchObject({ end: undefined, expand: undefined });
  });

  it("題名が一致する通知が2件ある場合は、どちらのボタンも返さない", () => {
    expect(find(...row("動作確認さん", 100), ...row("動作確認さん", 500))).toBeUndefined();
  });

  it("ステータスバーに表示される、通話の経過時間を返す", () => {
    const chip = node("", "[800,0][1000,80]", { id: "com.android.systemui:id/ongoing_call_chip", type: "LinearLayout" });
    expect(findCallChip(dump(node("10:00", "[0,0][100,80]"), chip, node("01:23", "[840,10][960,70]")))).toBe("01:23");
    expect(findCallChip(dump(node("10:00", "[0,0][100,80]")))).toBeUndefined();
  });

  it("折りたたまれている場合は、展開のボタンを返す", () => {
    expect(find(...row("動作確認さん", 100).slice(0, 3))).toMatchObject({ end: undefined, expand: { id: "android:id/expand_button" } });
  });
});

it("要素の一覧に、ペアリングコードを出力しない", () => {
  const text = formatElements(dump(
    node("12345678", "[0,0][100,10]", { app: "app.oyasapo", type: "EditText" }), node("1234 5678", "[0,20][100,30]"), node("端末名", "[0,40][100,50]"),
  ));
  expect(text).not.toMatch(/1234/);
  expect(text.split("\n")[2]).toBe('[0,40][100,50] "端末名" - TextView com.android.systemui');
});
