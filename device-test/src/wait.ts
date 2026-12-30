import { setTimeout } from "node:timers/promises";

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> => setTimeout(ms, undefined, { signal });

interface Options {
  /** 制限時間(ミリ秒) */
  timeout: number;
  interval?: number;
  signal?: AbortSignal;
}

/** probe が値を返すまで繰り返す。制限時間を過ぎた場合は失敗とする。 */
export async function waitFor<T>(
  target: string, { timeout, interval = 500, signal }: Options, probe: () => Promise<T | null | undefined | false>,
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    signal?.throwIfAborted();
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`${Math.round(timeout / 1000)}秒以内に確認できませんでした: ${target}`);
    await sleep(interval, signal);
  }
}
