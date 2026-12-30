import type { MissingItem } from "@oya-sapo/protocol";

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  /** 端末で不足している設定。端末が一度も報告していない場合は null。 */
  missing: MissingItem[] | null;
}

/** Access のセッションが切れている。ページを再読み込みするとログイン画面が表示される。 */
export class LoginRequiredError extends Error {}

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    // セッションが切れている場合、Access はログイン画面へのリダイレクトを返す。
    redirect: "manual",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) {
    throw new LoginRequiredError();
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

export const listDevices = async () => (await call<{ devices: Device[] }>("/api/viewer/devices")).devices;
export const issuePairingCode = () =>
  call<{ code: string; expiresAt: number }>("/api/viewer/pairing-codes", "POST");
export const renameDevice = (id: string, name: string) => call(`/api/viewer/devices/${id}`, "PATCH", { name });
export const revokeDevice = (id: string) => call(`/api/viewer/devices/${id}`, "DELETE");
