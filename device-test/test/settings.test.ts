import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Device } from "../src/device.ts";
import { describeChange, SettingsKeeper } from "../src/settings.ts";
import { FakeDevice } from "./fake-device.ts";

const ORIGINAL = {
  "system/screen_off_timeout": "60000", "system/accelerometer_rotation": "1", "global/wifi_on": "1", "global/airplane_mode_on": "0",
};

let directory: string;
let file: string;
let fake: FakeDevice;
let keeper: SettingsKeeper;
const newKeeper = (signal?: AbortSignal) => new SettingsKeeper(new Device(fake.exec, "TEST"), file, signal);

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "oya-sapo-settings-"));
  file = join(directory, "data", "settings.json");
  fake = new FakeDevice(ORIGINAL);
  keeper = newKeeper();
});
afterEach(() => rm(directory, { recursive: true }));

it("変更した設定を元の値に戻し、設定されていなかった項目は削除する", async () => {
  await keeper.change("screenTimeout", "15000");
  await keeper.change("rotation", "1");
  expect(Object.fromEntries(fake.settings)).toMatchObject({ "system/screen_off_timeout": "15000", "system/user_rotation": "1" });
  expect(await keeper.restore()).toEqual([]);
  expect(Object.fromEntries(fake.settings)).toEqual(ORIGINAL);
  expect(existsSync(file)).toBe(false);
});

it("同じ設定を2回変更した場合に、項目ごとの復元と、全体の復元で、それぞれの前の値に戻す", async () => {
  await keeper.change("stayAwake", "7");
  const { mark } = keeper;
  await keeper.change("stayAwake", "0");
  await keeper.restore(mark);
  expect(fake.settings.get("global/stay_on_while_plugged_in")).toBe("7");
  await keeper.restore();
  expect(fake.settings.has("global/stay_on_while_plugged_in")).toBe(false);
});

it("機内モードを戻した後に、Wi-Fi をオンに戻す", async () => {
  await keeper.protect("wifi");
  await keeper.change("airplane", "1");
  await keeper.restore();
  expect(fake.settings.get("global/airplane_mode_on")).toBe("0");
  expect(fake.settings.get("global/wifi_on")).toBe("1");
});

it("戻せない場合は、項目と元の値を返し、次回の実行時に戻す", async () => {
  await keeper.change("screenTimeout", "15000");
  await keeper.change("autoRotate", "0");
  fake.failing = /screen_off_timeout/;
  const failed = await keeper.restore();
  expect(failed.map(describeChange)).toEqual(["自動ロックまでの時間(ミリ秒)(settings の system screen_off_timeout): 元の値 60000"]);
  expect(fake.settings.get("system/accelerometer_rotation")).toBe("1");

  fake.failing = undefined;
  expect((await newKeeper().recover()).restored).toHaveLength(1);
  expect(Object.fromEntries(fake.settings)).toEqual(ORIGINAL);
  expect(await newKeeper().recover()).toEqual({ restored: [], failed: [] });
});

it("強制終了の後に、機内モードと Wi-Fi を最初の値に戻す", async () => {
  await keeper.protect("wifi");
  await keeper.change("airplane", "1");
  await newKeeper().recover();
  expect(Object.fromEntries(fake.settings)).toEqual(ORIGINAL);
});

it("強制終了の後に人が変更した設定は、変更しない", async () => {
  await keeper.change("screenTimeout", "15000");
  fake.settings.set("system/screen_off_timeout", "30000");
  expect(await newKeeper().recover()).toEqual({ restored: [], failed: [] });
  expect(fake.settings.get("system/screen_off_timeout")).toBe("30000");
});

it("中断した後は、設定を変更せず、復元だけを行う", async () => {
  const controller = new AbortController();
  keeper = newKeeper(controller.signal);
  await keeper.change("screenTimeout", "15000");
  controller.abort(new Error("中断"));
  await expect(keeper.change("autoRotate", "0")).rejects.toThrow("中断");
  expect(await keeper.restore()).toEqual([]);
  expect(Object.fromEntries(fake.settings)).toEqual(ORIGINAL);
});
