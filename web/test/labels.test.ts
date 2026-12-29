import { END_REASONS, SCREEN_REASONS } from "@oya-sapo/protocol";
import { describe, expect, it } from "vitest";
import { callWarnings, formatDuration, noticeLabel, screenLabel } from "../src/labels.ts";
import type { CallView, SessionState } from "../src/session.ts";

const call: CallView = {
  peerName: "母のスマホ", startedAt: 0, connected: true, screen: { state: "sharing", reason: null },
  peerAudio: { muted: false, micSilenced: false, inPhoneCall: false }, volume: 70, confirmUntil: null, relayUnavailable: false,
};
const state = (patch: Partial<CallView> = {}, online = true): SessionState => ({
  phase: "call", online, notice: null, muted: false, call: { ...call, ...patch },
});

it("通話時間を表示する", () => {
  expect(formatDuration(0)).toBe("00:00");
  expect(formatDuration(65_999)).toBe("01:05");
  expect(formatDuration(3 * 3600_000)).toBe("3:00:00");
});

it("すべての理由に表示文がある", () => {
  for (const reason of END_REASONS) expect(noticeLabel({ type: "ended", reason })).toMatch(/。$/);
  for (const reason of SCREEN_REASONS) expect(screenLabel({ ...call, screen: { state: "off", reason } })).toMatch(/。$/);
});

describe("通話中の注意事項", () => {
  it("正常な通話では表示しない", () => expect(callWarnings(state())).toEqual([]));
  it("通話の切断を、サーバーとの切断より優先する", () => {
    expect(callWarnings(state({ connected: false }, false))).toEqual([expect.stringContaining("60秒以内")]);
    expect(callWarnings(state({}, false))).toEqual([expect.stringContaining("サーバーとの接続")]);
  });
  it("電話中は、マイク無音ではなく電話中と表示する", () => {
    const peerAudio = { muted: false, micSilenced: true, inPhoneCall: true };
    expect(callWarnings(state({ peerAudio }))).toEqual([expect.stringContaining("電話の通話中")]);
  });
  it("接続が完了した後は、中継サーバーの警告を表示しない", () => {
    expect(callWarnings(state({ relayUnavailable: true, connected: null }))).toHaveLength(1);
    expect(callWarnings(state({ relayUnavailable: true }))).toEqual([]);
  });
});
