import type { IceServer } from "@oya-sapo/protocol";
import type { Env } from "./env.ts";

/** 通話の上限(3時間)より長くする。 */
export const TURN_TTL_SECONDS = 4 * 60 * 60;

/** TURN の認証情報を取得できない場合に使用する。直接通信だけを試みる。 */
export const STUN_ONLY: IceServer[] = [{ urls: ["stun:stun.cloudflare.com:3478"] }];

export class TurnError extends Error {
  constructor(readonly status?: number) {
    super("TURN の認証情報を取得できません");
    this.name = "TurnError";
  }
}

export async function generateIceServers(env: Env): Promise<IceServer[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) throw new TurnError();
  // AbortSignal.timeout() のタイマーは応答後も残り、Durable Object の休止を妨げるため使用しない。
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5_000);
  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
        signal: abort.signal,
      },
    );
    if (!response.ok) throw new TurnError(response.status);
    const { iceServers } = await response.json<{ iceServers?: IceServer[] }>();
    if (!Array.isArray(iceServers) || iceServers.length === 0) throw new TurnError(response.status);
    return iceServers;
  } finally {
    clearTimeout(timer);
  }
}
