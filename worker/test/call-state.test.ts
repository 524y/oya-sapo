import { describe, expect, it } from "vitest";
import { checkTime, confirmContinue, createCall, endCall, nextDeadline, reportIce, reportSockets } from "../src/call.ts";

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const T0 = 1_800_000_000_000;
const connecting = createCall("c", "d", "taro@example.com", T0);
const active = reportIce(connecting, "device", true, T0 + SEC);

const endReasonAt = (call: typeof active, now: number) => {
  const result = checkTime(call, now);
  return result.type === "end" ? result.call.endReason : null;
};

describe("状態遷移", () => {
  it("connecting から ICE 接続完了で active になる", () => {
    expect(connecting.state).toBe("connecting");
    expect(active.state).toBe("active");
  });

  it("connecting の間の切断の報告では遷移しない", () => {
    expect(reportIce(connecting, "viewer", false, T0 + SEC)).toEqual(connecting);
  });

  it("ICE 切断で reconnecting、ICE restart の成功で active になる", () => {
    const lost = reportIce(active, "device", false, T0 + MIN);
    expect(lost).toMatchObject({ state: "reconnecting", reconnectingSince: T0 + MIN });
    expect(reportIce(lost, "device", true, T0 + MIN + SEC)).toMatchObject({ state: "active", reconnectingSince: null });
  });

  it("両方が切断を報告した場合は、両方が復帰するまで reconnecting とする", () => {
    let call = reportIce(active, "device", false, T0 + MIN);
    call = reportIce(call, "viewer", false, T0 + MIN + 5 * SEC);
    expect(call.reconnectingSince).toBe(T0 + MIN);
    call = reportIce(call, "device", true, T0 + MIN + 6 * SEC);
    expect(call.state).toBe("reconnecting");
    call = reportIce(call, "viewer", true, T0 + MIN + 7 * SEC);
    expect(call.state).toBe("active");
  });

  it("ended からは遷移しない", () => {
    const ended = endCall(active, "ended_by_viewer", T0 + MIN);
    expect(reportIce(ended, "device", true, T0 + 2 * MIN)).toBe(ended);
    expect(endCall(ended, "ended_by_device", T0 + 2 * MIN)).toBe(ended);
    expect(nextDeadline(ended)).toBeNull();
    expect(checkTime(ended, T0 + 10 * HOUR)).toEqual({ type: "none" });
  });
});

describe("時間制限", () => {
  it("30秒以内に接続できない場合は終了する", () => {
    expect(nextDeadline(connecting)).toBe(T0 + 30 * SEC);
    expect(endReasonAt(connecting, T0 + 30 * SEC - 1)).toBeNull();
    expect(endReasonAt(connecting, T0 + 30 * SEC)).toBe("connect_timeout");
  });

  it("ICE の切断から60秒で終了する", () => {
    const lost = reportIce(active, "viewer", false, T0 + MIN);
    expect(nextDeadline(lost)).toBe(T0 + 2 * MIN);
    expect(endReasonAt(lost, T0 + 2 * MIN - 1)).toBeNull();
    expect(endReasonAt(lost, T0 + 2 * MIN)).toBe("connection_lost");
  });

  it("両者の WebSocket が切断されたまま60秒経過すると終了する", () => {
    const orphaned = reportSockets(active, false, T0 + MIN);
    expect(endReasonAt(orphaned, T0 + 2 * MIN)).toBe("connection_lost");
    expect(endReasonAt(reportSockets(orphaned, true, T0 + MIN + SEC), T0 + 2 * MIN)).toBeNull();
  });

  it("60分ごとに継続を確認し、1分以内に応答がなければ終了する", () => {
    expect(nextDeadline(active)).toBe(T0 + HOUR);
    const first = checkTime(active, T0 + HOUR);
    if (first.type !== "confirm") throw new Error("継続の確認が必要です");
    expect(nextDeadline(first.call)).toBe(T0 + HOUR + MIN);
    expect(endReasonAt(first.call, T0 + HOUR + MIN)).toBe("confirm_timeout");

    const continued = confirmContinue(first.call);
    expect(checkTime(continued, T0 + HOUR + MIN)).toEqual({ type: "none" });
    expect(nextDeadline(continued)).toBe(T0 + 2 * HOUR);
    expect(checkTime(continued, T0 + 2 * HOUR).type).toBe("confirm");
  });

  it("3時間で終了し、同じ時刻の継続の確認は行わない", () => {
    const call = { ...active, nextConfirmAt: T0 + 3 * HOUR };
    expect(endReasonAt(call, T0 + 3 * HOUR - 1)).toBeNull();
    expect(endReasonAt(call, T0 + 3 * HOUR)).toBe("max_duration");
  });

  it("Alarm が遅れて実行された場合は、先に期限に達した理由で終了する", () => {
    const lost = reportIce(active, "device", false, T0 + MIN);
    expect(endReasonAt(lost, T0 + 5 * HOUR)).toBe("connection_lost");
  });
});
