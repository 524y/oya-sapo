import { describe, expect, it, vi } from "vitest";
import { connectDevice, external, issueCode, pair, settle, startCall, TARO } from "./helpers.ts";

describe("ログ", () => {
  it("トークン、ペアリングコード、SDP、ICE candidate、認証情報を出力しない", async () => {
    const output: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => { output.push(...args); });
    }
    const code = await issueCode();
    await pair("00000000");
    await pair(code, "秘密の端末名");
    external.turnStatus = 403;
    const { device, viewer, callId, token } = await startCall();
    device.send({ type: "rtc.offer", callId, sdp: "SECRET-OFFER" });
    viewer.send({ type: "rtc.answer", callId, sdp: "SECRET-ANSWER" });
    device.send({ type: "rtc.ice", callId, candidate: { candidate: "SECRET-CANDIDATE", sdpMid: null, sdpMLineIndex: null } });
    device.sendRaw(`{"v":1,"type":"rtc.offer","callId":"${callId}","sdp":["SECRET-MALFORMED"]}`);
    viewer.sendRaw("SECRET-NOT-JSON");
    viewer.send({ type: "call.end", callId });
    await settle();
    await connectDevice(token);

    const text = output.map(String).join("\n");
    expect(text).toContain("call_started");
    expect(text).toContain("turn_unavailable");
    for (const secret of [code, token, "SECRET", TARO, "秘密の端末名", "test-turn-api-token", "eyJ"]) {
      expect(text).not.toContain(secret);
    }
  });
});
