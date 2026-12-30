import { END_REASONS, MISSING_ITEMS, SCREEN_REASONS } from "@oya-sapo/protocol";
import { describe, expect, it } from "vitest";
import { callWarnings, formatDuration, missingWarnings, noticeLabel, screenLabel } from "../src/labels.ts";
import type { CallView, SessionState } from "../src/session.ts";

const call: CallView = {
  peerName: "母のスマホ", startedAt: 0, connected: true, screen: { state: "sharing", reason: null },
  peerAudio: { muted: false, micSilenced: false, inPhoneCall: false }, volume: 70, confirmUntil: null, relayUnavailable: false,
  missing: [],
};
const state = (patch: Partial<CallView> = {}, online = true): SessionState => ({
  phase: "call", online, notice: null, muted: false, micLost: false, call: { ...call, ...patch },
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

it("すべての不足項目に、使用できない機能と対処方法の表示文がある", () => {
  const warnings = missingWarnings(MISSING_ITEMS);
  expect(warnings).toHaveLength(MISSING_ITEMS.length);
  for (const warning of warnings) expect(warning).toMatch(/^.+ため、.+。相手の端末の.+してください。$/);
  expect(missingWarnings([])).toEqual([]);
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
  it("不足している設定を、通話の注意事項の後に重要な順で表示する", () => {
    expect(callWarnings(state({ connected: false, missing: ["overlay", "microphone"] }))).toEqual([
      expect.stringContaining("60秒以内"), expect.stringContaining("相手の声が聞こえません"),
      expect.stringContaining("重ねて表示"),
    ]);
  });
  it("マイクが許可されていない場合は、電話の着信を原因とする表示をしない", () => {
    const peerAudio = { muted: false, micSilenced: true, inPhoneCall: false };
    expect(callWarnings(state({ peerAudio }))).toEqual([expect.stringContaining("電話の着信")]);
    expect(callWarnings(state({ peerAudio, missing: ["microphone"] }))).toEqual(missingWarnings(["microphone"]));
  });
  it("接続が完了した後は、中継サーバーの警告を表示しない", () => {
    expect(callWarnings(state({ relayUnavailable: true, connected: null }))).toHaveLength(1);
    expect(callWarnings(state({ relayUnavailable: true }))).toEqual([]);
  });
});
