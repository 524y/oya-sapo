import { describe, expect, it } from "vitest";
import { createExec, selectDevice } from "../src/adb.ts";
import { Device, parseNetwork } from "../src/device.ts";
import { filterAppLog } from "../src/log.ts";

const HEADER = "List of devices attached\n";
const SENSE = "SENSE4                 device usb:1-1 product:SH-M15 model:SH_M15 device:SH-M15 transport_id:1\n";
const OTHER = "emulator-5554          device product:sdk model:sdk_gphone device:emu transport_id:2\n";

describe("端末の指定", () => {
  it("1台だけ接続している場合は、その端末を使用する", () => expect(selectDevice(HEADER + SENSE)).toBe("SENSE4"));

  it("複数の端末を接続している場合は、指定がなければ実行しない", () => {
    expect(() => selectDevice(HEADER + SENSE + OTHER)).toThrow(/--device[\s\S]*SENSE4\(SH_M15、device\)[\s\S]*emulator-5554/);
    expect(selectDevice(HEADER + SENSE + OTHER, "emulator-5554")).toBe("emulator-5554");
  });

  it("使用できない端末を選択しない", () => {
    expect(() => selectDevice(HEADER)).toThrow("接続されていません");
    expect(() => selectDevice(HEADER + SENSE, "OTHER")).toThrow("指定した端末が接続されていません: OTHER");
    expect(() => selectDevice(`${HEADER}SENSE4 unauthorized usb:1-1 transport_id:1\n`)).toThrow("USB デバッグを許可");
    expect(() => selectDevice(`${HEADER}SENSE4 no permissions (user in plugdev group); see [http://developer.android.com/tools/device.html] usb:1-1\n`))
      .toThrow("権限がありません");
    expect(() => selectDevice(`${HEADER}SENSE4 offline transport_id:1\n`)).toThrow("offline");
  });
});

it("adb の失敗のメッセージに、入力した文字を含めない", async () => {
  await expect(createExec("false")(["shell", "input text '12345678'"])).rejects.toThrow(/^adb の実行に失敗しました: 終了コード 1$/);
});

describe("端末の状態の読み取り", () => {
  const device = (output: string) => new Device(async () => Buffer.from(output), "SENSE4");

  it("前面のウィンドウ", async () => {
    expect(await device("  mCurrentFocus=Window{af7aaf u0 app.oyasapo/app.oyasapo.MainActivity}\n").isAppInForeground()).toBe(true);
    expect(await device("  mCurrentFocus=null\n  mCurrentFocus=Window{1a u0 com.android.systemui}\n").focus()).toBe("com.android.systemui");
  });

  it("画面のロック", async () => {
    const policy = (showing: boolean) => `    mAwake=true showing=true\n    KeyguardServiceDelegate\n      showing=${showing}\n      secure=true\n`;
    expect(await device(policy(true)).isLocked()).toBe(true);
    expect(await device(policy(false)).isLocked()).toBe(false);
  });

  it("スピーカーの通話音量", async () => {
    const audio = (current: string) => `- STREAM_MUSIC:\n   Max: 15\n   Current: 2 (speaker): 9\n- STREAM_VOICE_CALL:\n   Muted: false\n   Min: 1\n   Max: 5\n   streamVolume:4\n   Current: ${current}\n`;
    expect(await device(audio("1 (earpiece): 3, 2 (speaker): 4, 40000000 (default): 5")).speakerCallVolume()).toEqual({ level: 4, max: 5 });
    expect(await device(audio("40000000 (default): 5")).speakerCallVolume()).toEqual({ level: 5, max: 5 });
  });

  it("USB 以外の接続を区別する", () => {
    const usb = (serial: string) => new Device(async () => Buffer.alloc(0), serial).isUsb;
    expect([usb("SENSE4"), usb("emulator-5554"), usb("192.168.1.5:5555"), usb("adb-SENSE4-abc._adb-tls-connect._tcp")])
      .toEqual([true, true, false, false]);
  });
});

describe("アプリのログ", () => {
  const LOG = [
    "--------- beginning of main",
    "12-30 10:00:00.000  7956  7991 I oya-sapo: WebRTC の接続の状態: CONNECTED",
    "--------- beginning of crash",
    "12-30 10:00:01.000  1111  1111 E AndroidRuntime: FATAL EXCEPTION: main",
    "12-30 10:00:01.000  1111  1111 E AndroidRuntime: Process: com.example.other, PID: 1111",
    "12-30 10:00:01.000  1111  1111 E AndroidRuntime: java.lang.IllegalStateException: ほかのアプリの内容",
    "12-30 10:00:02.000  7956  7956 E AndroidRuntime: FATAL EXCEPTION: main",
    "12-30 10:00:02.000  7956  7956 E AndroidRuntime: Process: app.oyasapo, PID: 7956",
    "12-30 10:00:03.000  8001  8001 F DEBUG   : pid: 7956, tid: 7991, name: x  >>> app.oyasapo <<<",
    "12-30 10:00:03.000  8001  8001 F DEBUG   :       #00 pc 0000000000012345  libjingle.so",
  ].join("\n");

  it("アプリのログと、アプリの異常終了だけを取り出す", () => {
    const { text, crashed } = filterAppLog(LOG);
    expect(crashed).toBe(true);
    expect(text).not.toContain("ほかのアプリ");
    expect(text.split("\n")).toHaveLength(5);
  });

  it("OS がアプリを応答なしと判断した場合は、異常終了として扱う", () => {
    const hang = (app: string) => [
      `12-30 01:04:26.876   545   560 E ActivityManager: ANR in ${app} (com.android.launcher3/.Launcher)`,
      "12-30 01:04:26.876   545   560 E ActivityManager: PID: 3921",
      "12-30 01:04:26.876   545   560 E ActivityManager: Reason: Input dispatching timed out",
      "12-30 01:04:26.876   545   560 E ActivityManager: Load: 4.7 / 3.1 / 1.8",
    ].join("\n");
    const { text, crashed } = filterAppLog(hang("app.oyasapo"));
    expect(crashed).toBe(true);
    expect(text.split("\n").map((line) => line.split("ActivityManager: ")[1]?.split(":")[0])).toEqual([
      "ANR in app.oyasapo (com.android.launcher3/.Launcher)", "Reason",
    ]);
    expect(filterAppLog(hang("com.example"))).toEqual({ text: "", crashed: false });
  });

  it("指定した時刻より前の行だけを取り出す", () => {
    expect(filterAppLog(LOG, "12-30 10:00:02.000")).toMatchObject({ crashed: false, text: expect.stringMatching(/^.*CONNECTED$/) });
  });

  it("トークン、ペアリングコード、SDP、ICE candidate を出力しない", () => {
    const secrets = ["a=ice-pwd:abc", "candidate:1 1 udp 1 192.168.1.5 5000", "Bearer abc", "q7Zk3pX9_".repeat(5), "コード 12345678"];
    const { text } = filterAppLog(secrets.map((value) => `12-30 10:00:00.000  7956  7991 I oya-sapo: ${value}`).join("\n"));
    expect(text).not.toMatch(/ice-pwd|192\.168|Bearer|q7Zk|1234/);
    expect(text.split("\n")).toHaveLength(5);
  });
});

describe("使用中の回線", () => {
  const agents = [
    "    NetworkAgentInfo{ ni{[type: WIFI[]]}  network{100}  nc{[ Transports: WIFI Capabilities: INTERNET]}",
    "    NetworkAgentInfo{network{101}  ni{MOBILE[LTE] CONNECTED}  nc{[ Transports: CELLULAR Capabilities: INTERNET]}",
  ].join("\n");

  it("インターネットの接続に使用している回線の種類を返す", () => {
    expect(parseNetwork(`Active default network: 100\n${agents}`)).toBe("WIFI");
    expect(parseNetwork(`Active default network: 101\n${agents}`)).toBe("CELLULAR");
  });

  it("接続していない場合は undefined を返す", () => {
    expect(parseNetwork(`Active default network: none\n${agents}`)).toBeUndefined();
  });
});
