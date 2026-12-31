import type { CallRoom } from "./call-room.ts";
import type { Registry } from "./registry.ts";

/** Registry は、全体で1つだけ生成する。 */
export const REGISTRY_NAME = "registry";

export interface Env {
  REGISTRY: DurableObjectNamespace<Registry>;
  /** 名前は端末の ID とする。 */
  CALL_ROOM: DurableObjectNamespace<CallRoom>;
  PAIR_RATE_LIMITER: RateLimit;
  DEVICE_RATE_LIMITER: RateLimit;
  /** 例: https://<チーム名>.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Access の application の Application Audience (AUD) Tag */
  ACCESS_AUD?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}
