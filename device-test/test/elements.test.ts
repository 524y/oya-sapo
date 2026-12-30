import { beforeEach, describe, expect, it, vi } from "vitest";
import { Device } from "../src/device.ts";
import { findEndButton, type Context } from "../src/flow.ts";

vi.mock("../src/ui-dump.ts", () => ({ buildUiDump: async () => "/pc/ui-dump.apk" }));

const IDLE_ERROR = "ERROR: could not get idle state.";
const node = (label: string, bounds: string, id = "", type = "TextView") =>
  `<node text="${label}" resource-id="${id}" class="android.widget.${type}" package="com.android.systemui" content-desc="" enabled="true" bounds="${bounds}"></node>`;
const notification = (top: number, { expanded = true, time = "00:01" } = {}) => `<hierarchy>${[
  node("", `[0,${top}][1080,${top + 300}]`, "android:id/status_bar_latest_event_content", "FrameLayout"),
  node("動作確認さん", `[40,${top + 50}][500,${top + 100}]`),
  node(time, `[600,${top + 50}][700,${top + 100}]`, "android:id/chronometer", "Chronometer"),
  node("", `[950,${top + 50}][1000,${top + 100}]`, "android:id/expand_button", "Button"),
  ...(expanded ? [node("通話終了", `[40,${top + 200}][300,${top + 280}]`, "", "Button")] : []),
].join("")}</hierarchy>`;

/** 通話の経過時間が毎秒更新され、uiautomator dump が失敗する端末 */
class TickingDevice {
  readonly commands: string[] = [];
  private readonly screens: string[];

  /** @param screens 取得するたびに順番に返す画面。最後の画面は、繰り返して返す。 */
  constructor(...screens: string[]) {
    this.screens = screens;
  }

  readonly device = new Device(async (args) => {
    const command = args.slice(2).join(" ");
    this.commands.push(command);
    if (command.includes("uiautomator dump")) return Buffer.from(IDLE_ERROR);
    if (!command.includes("app_process")) return Buffer.alloc(0);
    return Buffer.from(this.screens.length > 1 ? this.screens.shift()! : this.screens[0]!);
  }, "SENSE4");

  count(text: string): number {
    return this.commands.filter((command) => command.includes(text)).length;
  }
}

describe("毎秒更新される表示がある画面", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 });
    return () => vi.useRealTimers();
  });
  const find = ({ device }: TickingDevice) => findEndButton({ device, signal: new AbortController().signal } as Context);

  it("uiautomator dump がアイドル状態を検出できない場合は、待たずに取得する", async () => {
    const ticking = new TickingDevice(notification(100));
    expect((await ticking.device.elements()).map(({ label }) => label)).toContain("通話終了");
    expect(ticking.count("uiautomator dump")).toBe(1);
    expect(ticking.count("push /pc/ui-dump.apk")).toBe(1);
  });

  it("取得に失敗した場合は、端末の出力を理由に含める", async () => {
    await expect(new TickingDevice("java.lang.ClassNotFoundException: x\n  at y").device.elementsNow())
      .rejects.toThrow("端末の画面の要素を取得できませんでした: java.lang.ClassNotFoundException: x");
  });

  it("通知の一覧が開き終わり、位置が変わらなくなってから、終了ボタンを返す", async () => {
    const ticking = new TickingDevice(notification(20), notification(300), notification(500), notification(500, { time: "00:02" }));
    expect((await find(ticking)).end.bounds.top).toBe(700);
    expect(ticking.count("app_process")).toBe(4);
    expect(ticking.count("uiautomator dump")).toBe(0);
  });

  it("折りたたまれた通知を1回だけ展開し、終了ボタンを返す", async () => {
    const collapsed = notification(100, { expanded: false });
    const ticking = new TickingDevice(collapsed, collapsed, collapsed, notification(100));
    expect((await find(ticking)).end.label).toBe("通話終了");
    expect(ticking.count("input tap")).toBe(1);
  });
});
