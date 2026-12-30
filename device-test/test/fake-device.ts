import type { Exec } from "../src/adb.ts";

/** 設定の読み書きだけに応答する端末。 */
export class FakeDevice {
  readonly settings = new Map<string, string>();
  readonly commands: string[] = [];
  /** 一致するコマンドを失敗させる。 */
  failing: RegExp | undefined;

  constructor(settings: Record<string, string>) {
    for (const [key, value] of Object.entries(settings)) this.settings.set(key, value);
  }

  readonly exec: Exec = async (args) => {
    const command = args.at(-1)!;
    this.commands.push(command);
    if (this.failing?.test(command)) throw new Error("device offline");
    return Buffer.from(`${this.run(command)}\n`);
  };

  private run(command: string): string {
    const [name, action, namespace, key, value] = command.split(" ");
    if (name === "settings") {
      const id = `${namespace}/${key}`;
      if (action === "get") return this.settings.get(id) ?? "null";
      if (action === "put") this.settings.set(id, value!);
      else this.settings.delete(id);
    } else if (command.startsWith("svc wifi")) {
      this.settings.set("global/wifi_on", namespace === "enable" ? "1" : "0");
    } else if (command.startsWith("cmd connectivity airplane-mode")) {
      const on = key === "enable";
      this.settings.set("global/airplane_mode_on", on ? "1" : "0");
      if (on) this.settings.set("global/wifi_on", "3");
    }
    return "";
  }
}
