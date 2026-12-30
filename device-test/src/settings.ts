import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Device } from "./device.ts";
import { DATA } from "./paths.ts";
import { waitFor } from "./wait.ts";

/** 端末の設定。値は文字列で扱い、設定されていない場合は "null" とする。 */
interface Setting {
  label: string;
  read(device: Device): Promise<string>;
  write(device: Device, value: string): Promise<unknown>;
}

const stored = (label: string, namespace: "system" | "global", key: string): Setting => ({
  label: `${label}(settings の ${namespace} ${key})`,
  read: (device) => device.shell(`settings get ${namespace} ${key}`),
  write: (device, value) =>
    device.shell(value === "null" ? `settings delete ${namespace} ${key}` : `settings put ${namespace} ${key} ${value}`),
});

const SETTINGS = {
  screenTimeout: stored("自動ロックまでの時間(ミリ秒)", "system", "screen_off_timeout"),
  stayAwake: stored("充電中に画面を消さない設定", "global", "stay_on_while_plugged_in"),
  autoRotate: stored("画面の自動回転", "system", "accelerometer_rotation"),
  rotation: stored("画面の向き", "system", "user_rotation"),
  wifi: {
    label: "Wi-Fi(1 はオン、0 はオフ)",
    // 2 は、機内モード中に Wi-Fi だけをオンにした状態。3 は、機内モードによってオフになった状態。
    read: async (device) => ["1", "2"].includes(await device.shell("settings get global wifi_on")) ? "1" : "0",
    write: (device, value) => device.shell(`svc wifi ${value === "1" ? "enable" : "disable"}`),
  },
  airplane: {
    label: "機内モード(1 はオン、0 はオフ)",
    read: (device) => device.shell("settings get global airplane_mode_on"),
    write: (device, value) => device.shell(`cmd connectivity airplane-mode ${value === "1" ? "enable" : "disable"}`),
  },
} satisfies Record<string, Setting>;

type SettingKey = keyof typeof SETTINGS;
export interface Change { key: SettingKey; original: string; changed: string }

export const describeChange = ({ key, original }: Change): string => `${SETTINGS[key].label}: 元の値 ${original}`;

export const settingsFile = (serial: string): string => join(DATA, `settings-${serial.replace(/[^\w-]/g, "_")}.json`);

/** 前回の実行で戻せなかった設定を戻す。戻した設定がない場合は false を返す。 */
export async function recoverSettings(settings: SettingsKeeper): Promise<boolean> {
  const { restored, failed } = await settings.recover();
  for (const change of restored) console.log(`前回の実行で変更した設定を戻しました: ${describeChange(change)}`);
  if (failed.length > 0) {
    throw new Error(`次の設定を元に戻せませんでした。端末で変更してください。\n${failed.map(describeChange).join("\n")}`);
  }
  return restored.length > 0;
}

/**
 * 端末の設定を変更し、元の値に戻す。
 *
 * 元の値は、変更する前にファイルへ保存する。強制終了や USB の切断で戻せなかった場合は、次回の実行時に戻す。
 */
export class SettingsKeeper {
  private readonly changes: Change[] = [];
  private readonly device: Device;
  private readonly file: string;
  private readonly signal: AbortSignal | undefined;

  /** @param device 中断した後も操作できる端末(signal を指定していない Device) */
  constructor(device: Device, file: string, signal?: AbortSignal) {
    this.device = device;
    this.file = file;
    this.signal = signal;
  }

  /** この時点より後の変更だけを戻す場合に、restore に渡す。 */
  get mark(): number {
    return this.changes.length;
  }

  async read(key: SettingKey): Promise<string> {
    return SETTINGS[key].read(this.device);
  }

  async change(key: SettingKey, value: string): Promise<void> {
    this.signal?.throwIfAborted();
    const original = await SETTINGS[key].read(this.device);
    this.changes.push({ key, original, changed: value });
    await this.save();
    this.signal?.throwIfAborted();
    await this.apply(key, value, this.signal);
  }

  /** ほかの設定の変更によって変わる場合がある設定の、現在の値を記録する。 */
  async protect(key: SettingKey): Promise<void> {
    const original = await SETTINGS[key].read(this.device);
    this.changes.push({ key, original, changed: original });
    await this.save();
  }

  /** 変更と逆の順序で元の値に戻し、戻せなかった設定を返す。 */
  async restore(mark = 0): Promise<Change[]> {
    const failed: Change[] = [];
    while (this.changes.length > mark) {
      const change = this.changes.pop()!;
      if (!(await this.tryRestore(change))) failed.unshift(change);
    }
    // 戻せなかった設定は、次回の実行時に戻せるように残す。
    this.changes.push(...failed);
    await this.save();
    return failed;
  }

  /** 前回の実行で戻せなかった設定を戻す。その後に人が変更した設定は、変更しない。 */
  async recover(): Promise<{ restored: Change[]; failed: Change[] }> {
    const restored: Change[] = [];
    const failed: Change[] = [];
    if (existsSync(this.file)) {
      const saved = JSON.parse(await readFile(this.file, "utf8")) as Change[];
      for (const key of new Set(saved.map((change) => change.key).reverse())) {
        const changes = saved.filter((change) => change.key === key);
        const change = { key, original: changes[0]!.original, changed: changes.at(-1)!.changed };
        const current = await SETTINGS[key].read(this.device);
        if (current === change.original || (change.changed !== change.original && current !== change.changed)) continue;
        (await this.tryRestore(change) ? restored : failed).push(change);
      }
      await this.save(failed);
    }
    return { restored, failed };
  }

  private async tryRestore({ key, original }: Change): Promise<boolean> {
    // Ctrl+C を続けて押した場合などに、実行中の adb が終了することがある。
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.apply(key, original);
        return true;
      } catch {
        // もう一度実行する。
      }
    }
    return false;
  }

  private async apply(key: SettingKey, value: string, signal?: AbortSignal): Promise<void> {
    const setting = SETTINGS[key];
    if ((await setting.read(this.device)) === value) return;
    await setting.write(this.device, value);
    await waitFor(`設定の変更: ${setting.label}`, { timeout: 15_000, signal }, async () =>
      (await setting.read(this.device)) === value);
  }

  private async save(changes: Change[] = this.changes): Promise<void> {
    if (changes.length === 0) return rm(this.file, { force: true });
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(changes));
  }
}
