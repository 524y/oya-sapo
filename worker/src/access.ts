import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Env } from "./env.ts";
import { errorName, log } from "./log.ts";

export interface Viewer {
  email: string;
  /** ログインの有効期限(Unix 時間、ミリ秒) */
  expiresAt: number;
}

export type AuthResult =
  | { ok: true; viewer: Viewer }
  | { ok: false; status: 403 | 503; error: "access_denied" | "access_not_configured" | "access_unavailable" };

const denied = { ok: false, status: 403, error: "access_denied" } as const;

// 公開鍵は同じ isolate の要求で共有する。取得と更新の間隔は jose が管理する。
let keySet: { teamDomain: string; getKey: JWTVerifyGetKey } | undefined;

function getKeySet(teamDomain: string): JWTVerifyGetKey {
  if (keySet?.teamDomain !== teamDomain) {
    keySet = {
      teamDomain,
      getKey: createRemoteJWKSet(new URL("/cdn-cgi/access/certs", teamDomain)),
    };
  }
  return keySet.getKey;
}

/** Cloudflare Access が付加する JWT の署名、iss、aud、有効期限を検証する。 */
export async function authenticateWithAccess(request: Request, env: Env): Promise<AuthResult> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    // 設定が不足している場合は、認証を省略せずに拒否する。
    log("access_not_configured");
    return { ok: false, status: 503, error: "access_not_configured" };
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return denied;
  try {
    const teamDomain = new URL(env.ACCESS_TEAM_DOMAIN).origin;
    const { payload } = await jwtVerify(token, getKeySet(teamDomain), {
      issuer: teamDomain,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    if (typeof payload.email !== "string" || payload.email === "") return denied;
    return { ok: true, viewer: { email: payload.email.toLowerCase(), expiresAt: payload.exp! * 1000 } };
  } catch (error) {
    log("access_verification_failed", { errorName: errorName(error) });
    const isTokenError =
      error instanceof errors.JOSEError &&
      !(error instanceof errors.JWKSTimeout) &&
      error.code !== "ERR_JOSE_GENERIC";
    return isTokenError ? denied : { ok: false, status: 503, error: "access_unavailable" };
  }
}
