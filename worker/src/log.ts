import type { EndReason } from "@oya-sapo/protocol";

/**
 * 出力を許可する項目を型で限定する。
 * トークン、ペアリングコード、SDP、ICE candidate、メールアドレスは項目に追加しない。
 */
interface LogFields {
  callId?: string;
  deviceId?: string;
  state?: string;
  /** コードの用途。コード自体は含めない。 */
  kind?: "pair" | "share";
  reason?: EndReason;
  status?: number;
  errorName?: string;
}

export function log(event: string, fields: LogFields = {}): void {
  console.log(JSON.stringify({ event, ...fields }));
}

/** 例外は名前だけを記録する。message には要求の内容が含まれる可能性がある。 */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
