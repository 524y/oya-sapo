import { describe, expect, it } from "vitest";
import testdata from "../testdata/messages.json" with { type: "json" };
import {
  encodeMessage,
  MAX_MESSAGE_LENGTH,
  MESSAGE_TYPES,
  parseMessage,
  type Author,
} from "../src/index.ts";

interface ValidCase { name: string; author: Author; json: object; expected?: object }
interface InvalidCase { name: string; author: Author; json?: object; raw?: string; code: string }
const valid = testdata.valid as ValidCase[];
const invalid = testdata.invalid as InvalidCase[];

describe("共通のテストデータ", () => {
  it.each(valid)("解析できる: $name", ({ author, json, expected }) => {
    const result = parseMessage(JSON.stringify(json), [author]);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(JSON.parse(encodeMessage(result.message))).toEqual(expected ?? json);
  });

  it.each(invalid)("拒否する: $name", ({ author, json, raw, code }) => {
    expect(parseMessage(raw ?? JSON.stringify(json), [author])).toMatchObject({ ok: false, code });
  });

  it("すべての type に正常なデータがある", () => {
    const covered = new Set(valid.map((c) => (c.json as { type: string }).type));
    expect(MESSAGE_TYPES.filter((type) => !covered.has(type))).toEqual([]);
  });
});

describe("parseMessage", () => {
  it("上限を超える長さのメッセージを拒否する", () => {
    expect(parseMessage(" ".repeat(MAX_MESSAGE_LENGTH + 1), ["device"])).toMatchObject({ ok: false });
  });

  it("エラーの詳細に受信した値を含めない", () => {
    const secret = "candidate-secret";
    const raw = JSON.stringify({
      v: 1, type: "rtc.ice", callId: "c", candidate: { candidate: [secret], sdpMid: secret, sdpMLineIndex: secret },
    });
    const result = parseMessage(raw, ["device"]);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
