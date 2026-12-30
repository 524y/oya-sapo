import { writeFile } from "node:fs/promises";
import type { Device } from "./device.ts";
import { containsPairingCode } from "./mask.ts";
import { APP } from "./ui.ts";

/** 端末のスクリーンショットを保存する。ペアリングコードを表示している場合は保存しない。 */
export async function saveScreenshot(device: Device, path: string): Promise<void> {
  const elements = await device.elements().catch(() => undefined);
  const mayShowCode = elements
    ? elements.some(({ packageName, label }) => packageName === APP && containsPairingCode(label))
    : await device.isAppInForeground();
  if (mayShowCode) throw new Error("ペアリングコードが表示されている可能性がある");
  await writeFile(path, await device.screenshot());
}
