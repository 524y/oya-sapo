/** 8桁の数字を偏りなく生成する。 */
export function generatePairingCode(): string {
  const range = 100_000_000;
  const limit = Math.floor(2 ** 32 / range) * range;
  for (;;) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0]!;
    if (value < limit) return String(value % range).padStart(8, "0");
  }
}

/** 256bit の乱数を base64url で表す(43文字)。 */
export function generateDeviceToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function readDeviceToken(request: Request): string | null {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? null;
}
