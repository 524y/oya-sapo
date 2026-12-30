import type { FamilyHub } from "./family-hub.ts";

export interface Env {
  FAMILY_HUB: DurableObjectNamespace<FamilyHub>;
  PAIR_RATE_LIMITER: RateLimit;
  DEVICE_RATE_LIMITER: RateLimit;
  /** 例: https://<チーム名>.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Access の application の Application Audience (AUD) Tag */
  ACCESS_AUD?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}
