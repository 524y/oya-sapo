import type { EndReason } from "@oya-sapo/protocol";

/** 時間制限(ミリ秒)。設計書の第4章と第6章で定めた値。 */
export const LIMITS = {
  /** 接続の開始から ICE 接続完了まで */
  connect: 30_000,
  /** ICE の切断から復帰まで。両者の WebSocket が切断された場合にも適用する。 */
  reconnect: 60_000,
  /** 継続を確認する間隔 */
  confirmInterval: 60 * 60_000,
  /** 継続の確認に対する応答 */
  confirmResponse: 60_000,
  /** 通話の上限 */
  max: 3 * 60 * 60_000,
} as const;

export type Party = "device" | "viewer";
export type CallState = "connecting" | "active" | "reconnecting" | "ended";

/** 時刻はすべて Unix 時間(ミリ秒)。 */
export interface Call {
  id: string;
  deviceId: string;
  viewerEmail: string;
  state: CallState;
  startedAt: number;
  endedAt: number | null;
  endReason: EndReason | null;
  /** ICE の切断を報告した側。両方が復帰するまで reconnecting とする。 */
  deviceIceLost: boolean;
  viewerIceLost: boolean;
  reconnectingSince: number | null;
  /** 親と子の両方の WebSocket が切断された時刻 */
  orphanedSince: number | null;
  nextConfirmAt: number;
  /** 継続の確認中の場合は、応答の期限 */
  confirmDeadline: number | null;
}

export function createCall(id: string, deviceId: string, viewerEmail: string, now: number): Call {
  return {
    id,
    deviceId,
    viewerEmail,
    state: "connecting",
    startedAt: now,
    endedAt: null,
    endReason: null,
    deviceIceLost: false,
    viewerIceLost: false,
    reconnectingSince: null,
    orphanedSince: null,
    nextConfirmAt: now + LIMITS.confirmInterval,
    confirmDeadline: null,
  };
}

/** ICE の接続状態の報告を反映する。 */
export function reportIce(call: Call, party: Party, connected: boolean, now: number): Call {
  if (call.state === "ended") return call;
  const next = { ...call, [party === "device" ? "deviceIceLost" : "viewerIceLost"]: !connected };
  if (call.state === "connecting") {
    // 最初の接続が完了するまでは、切断の報告があっても30秒の制限を適用し続ける。
    return connected ? { ...next, state: "active", deviceIceLost: false, viewerIceLost: false } : call;
  }
  if (next.deviceIceLost || next.viewerIceLost) {
    return { ...next, state: "reconnecting", reconnectingSince: call.reconnectingSince ?? now };
  }
  return { ...next, state: "active", reconnectingSince: null };
}

/** 参加者の WebSocket の接続状況を反映する。片方だけの切断では通話を継続する。 */
export function reportSockets(call: Call, anyConnected: boolean, now: number): Call {
  if (call.state === "ended") return call;
  return { ...call, orphanedSince: anyConnected ? null : (call.orphanedSince ?? now) };
}

export function confirmContinue(call: Call): Call {
  return { ...call, confirmDeadline: null };
}

export function endCall(call: Call, reason: EndReason, now: number): Call {
  return call.state === "ended" ? call : { ...call, state: "ended", endedAt: now, endReason: reason };
}

function endConditions(call: Call): { at: number; reason: EndReason }[] {
  const conditions: { at: number; reason: EndReason }[] = [
    { at: call.startedAt + LIMITS.max, reason: "max_duration" },
  ];
  if (call.state === "connecting") {
    conditions.push({ at: call.startedAt + LIMITS.connect, reason: "connect_timeout" });
  }
  if (call.reconnectingSince !== null) {
    conditions.push({ at: call.reconnectingSince + LIMITS.reconnect, reason: "connection_lost" });
  }
  if (call.orphanedSince !== null) {
    conditions.push({ at: call.orphanedSince + LIMITS.reconnect, reason: "connection_lost" });
  }
  if (call.confirmDeadline !== null) {
    conditions.push({ at: call.confirmDeadline, reason: "confirm_timeout" });
  }
  return conditions;
}

/** 次に時間制限を確認する時刻。Alarm に設定する。 */
export function nextDeadline(call: Call): number | null {
  if (call.state === "ended") return null;
  return Math.min(call.nextConfirmAt, ...endConditions(call).map(({ at }) => at));
}

export type TimeCheck =
  | { type: "none" }
  | { type: "confirm"; call: Call }
  | { type: "end"; call: Call };

/** 期限に達した時間制限を適用する。 */
export function checkTime(call: Call, now: number): TimeCheck {
  if (call.state === "ended") return { type: "none" };
  const expired = endConditions(call)
    .filter(({ at }) => at <= now)
    .sort((a, b) => a.at - b.at)[0];
  if (expired) return { type: "end", call: endCall(call, expired.reason, now) };
  if (call.nextConfirmAt <= now) {
    return {
      type: "confirm",
      call: {
        ...call,
        nextConfirmAt: call.nextConfirmAt + LIMITS.confirmInterval,
        confirmDeadline: now + LIMITS.confirmResponse,
      },
    };
  }
  return { type: "none" };
}
