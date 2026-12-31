import type { MissingItem } from "@oya-sapo/protocol";

export interface Device {
  id: string;
  name: string;
  /** この端末を使用できるようになった時刻。もう一度追加すると更新される。 */
  addedAt: number;
  lastSeenAt: number | null;
  /** 端末で不足している設定。端末が一度も報告していない場合は null。 */
  missing: MissingItem[] | null;
  /** この端末を使用できる、ほかの人のメールアドレス */
  sharedWith: string[];
}

export interface IssuedCode {
  code: string;
  expiresAt: number;
}

/** Access のセッションが切れている。ページを再読み込みするとログイン画面が表示される。 */
export class LoginRequiredError extends Error {}

export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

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
  if (!response.ok) throw new HttpError(response.status);
  return response.json() as Promise<T>;
}

export const listDevices = async () => (await call<{ devices: Device[] }>("/api/viewer/devices")).devices;
export const issuePairingCode = () => call<IssuedCode>("/api/viewer/pairing-codes", "POST");
export const issueShareCode = (id: string) => call<IssuedCode>(`/api/viewer/devices/${id}/share-codes`, "POST");
export const redeemShareCode = (code: string) =>
  call<{ id: string; name: string }>("/api/viewer/devices", "POST", { code });
export const renameDevice = (id: string, name: string) => call(`/api/viewer/devices/${id}`, "PATCH", { name });
/** 端末を共有しているほかの人が、端末を使用できないようにする。 */
export const removeViewer = (id: string, email: string) =>
  call(`/api/viewer/devices/${id}/viewers/remove`, "POST", { email });
export const revokeDevice = (id: string) => call(`/api/viewer/devices/${id}`, "DELETE");
