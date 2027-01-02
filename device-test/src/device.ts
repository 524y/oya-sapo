import type { Exec } from "./adb.ts";
import { filterAppLog, LOG_FILTER } from "./log.ts";
import { APP, center, parseUi, type UiElement } from "./ui.ts";
import { buildUiDump } from "./ui-dump.ts";
import { sleep, waitFor } from "./wait.ts";

/** dumpsys connectivity の出力から、使用中の回線の種類を取得する。VPN の使用中は「WIFI|VPN」などになる。 */
export function parseNetwork(output: string): string | undefined {
  const id = /Active default network: (\d+)/.exec(output)?.[1];
  if (!id) return undefined;
  const agent = output.split("\n").find((line) => line.includes("NetworkAgentInfo{") && line.includes(`network{${id}}`));
  return / Transports: (\S+)/.exec(agent ?? "")?.[1] ?? "不明";
}

/** 端末の状態の確認と操作。固定の座標を使用せず、画面の要素を検索して操作する。 */
export class Device {
  readonly serial: string;
  private readonly exec: Exec;
  /** 中断した後に、端末の操作を続けないようにする。設定の復元に使用する場合は指定しない。 */
  private readonly signal: AbortSignal | undefined;

  constructor(exec: Exec, serial: string, signal?: AbortSignal) {
    this.exec = exec;
    this.serial = serial;
    this.signal = signal;
  }

  /** Wi-Fi 経由の adb では、回線を切断すると端末を操作できなくなり、設定を元に戻せない。 */
  get isUsb(): boolean {
    return !/:\d+$|_adb-tls-connect/.test(this.serial);
  }

  get isEmulator(): boolean {
    return this.serial.startsWith("emulator-");
  }

  private async adb(args: string[], timeout?: number): Promise<Buffer> {
    this.signal?.throwIfAborted();
    return this.exec(["-s", this.serial, ...args], timeout);
  }

  async shell(command: string, timeout?: number): Promise<string> {
    return (await this.adb(["shell", command], timeout)).toString("utf8").trim();
  }

  // --- 端末の情報 ---

  async info(): Promise<{ name: string; android: string; sdk: number }> {
    const [manufacturer, model, android, sdk] = (await this.shell(
      "getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk",
    )).split("\n");
    return { name: `${manufacturer} ${model}`, android: android!, sdk: Number(sdk) };
  }

  /** インストールされているアプリのバージョン。インストールされていない場合は undefined。 */
  async appVersion(): Promise<string | undefined> {
    const output = await this.shell(`dumpsys package ${APP}`);
    const version = /versionName=(\S+)/.exec(output)?.[1];
    return version && `${version}(${/flags=\[[^\]]*DEBUGGABLE/.test(output) ? "デバッグ版" : "配布版"})`;
  }

  async battery(): Promise<{ temperature: number; level: number }> {
    const output = await this.shell("dumpsys battery");
    const read = (name: string) => Number(new RegExp(`^\\s*${name}: (-?\\d+)`, "m").exec(output)?.[1]);
    return { temperature: read("temperature") / 10, level: read("level") };
  }

  /** 端末の localhost への接続を、PC の開発サーバーに転送する。 */
  async reverse(port: string): Promise<void> {
    await this.adb(["reverse", `tcp:${port}`, `tcp:${port}`]);
  }

  // --- 画面 ---

  /** 表示中のすべてのウィンドウの要素。画面の変化が止まってから取得する。変化が続く場合は、待たずに取得する。 */
  async elements(): Promise<UiElement[]> {
    const file = "/data/local/tmp/oya-sapo-ui.xml";
    // 画面が動いている間は失敗する場合がある。
    let output = "";
    for (let attempt = 1; attempt <= 3; attempt++) {
      output = await this.shell(
        `rm -f ${file}; uiautomator dump --windows ${file} 2>&1; cat ${file} 2>/dev/null; rm -f ${file}`,
        180_000,
      );
      if (output.includes("<hierarchy")) return parseUi(output);
      if (output.includes("could not get idle state")) return this.elementsNow();
      await sleep(1_000, this.signal);
    }
    throw new Error(`端末の画面の要素を取得できませんでした: ${output.split("\n")[0]?.slice(0, 200)}`);
  }

  /**
   * 画面の変化が止まるのを待たずに、表示中のすべてのウィンドウの要素を取得する。通話の経過時間のように毎秒更新される
   * 表示がある画面で使用する。移動中の要素の位置を返す場合があるため、タップする前に、位置が変わらないことを確認する。
   */
  async elementsNow(): Promise<UiElement[]> {
    const file = "/data/local/tmp/oya-sapo-ui-dump.apk";
    await this.adb(["push", await buildUiDump(), file]);
    const output = await this.shell(
      `CLASSPATH=${file}:/system/framework/uiautomator.jar app_process / app.oyasapo.uidump.Main 2>&1; rm -f ${file}`,
      180_000,
    );
    if (!output.includes("<hierarchy")) {
      throw new Error(`端末の画面の要素を取得できませんでした: ${output.split("\n")[0]?.slice(0, 200)}`);
    }
    return parseUi(output);
  }

  async waitForElement(
    target: string, find: (elements: UiElement[]) => UiElement | undefined, timeout = 60_000,
  ): Promise<UiElement> {
    return waitFor(target, { timeout, signal: this.signal }, async () => find(await this.elements()));
  }

  async tap({ bounds }: UiElement): Promise<void> {
    const { x, y } = center(bounds);
    await this.shell(`input tap ${x} ${y}`);
  }

  /** 端末の設定で、長押しと判定する時間を1.5秒まで延長できるため、それより長く押す。 */
  async longPress({ bounds }: UiElement): Promise<void> {
    const { x, y } = center(bounds);
    await this.shell(`input swipe ${x} ${y} ${x} ${y} 3000`);
  }

  /** 入力できる文字は、半角の英数字とハイフンだけである。 */
  async type(text: string): Promise<void> {
    await this.shell(`input text '${text.replace(/[^\w-]/g, "")}'`);
  }

  async key(name: "HOME" | "BACK" | "POWER" | "WAKEUP"): Promise<void> {
    await this.shell(`input keyevent KEYCODE_${name}`);
  }

  /** 文字の入力用のキーボードを表示している場合は閉じる。 */
  async hideKeyboard(): Promise<void> {
    if (!/mInputShown=true/.test(await this.shell("dumpsys input_method"))) return;
    await this.key("BACK");
    await sleep(1_000, this.signal);
  }

  async screenshot(): Promise<Buffer> {
    const output = await this.adb(["exec-out", "screencap", "-p"], 90_000);
    // 複数の画面がある端末では、画像の前に警告が出力される場合がある。
    const start = output.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (start < 0) throw new Error("端末のスクリーンショットを取得できませんでした");
    return output.subarray(start);
  }

  /** 前面のウィンドウの名前(パッケージ名/Activity 名など) */
  async focus(): Promise<string> {
    return /mCurrentFocus=Window\{\S+ \S+ ([^}]+)\}/.exec(await this.shell("dumpsys window displays"))?.[1] ?? "";
  }

  async isAppInForeground(): Promise<boolean> {
    return (await this.focus()).startsWith(`${APP}/`);
  }

  async isLandscape(): Promise<boolean> {
    const [, width, height] = / cur=(\d+)x(\d+)/.exec(await this.shell("dumpsys window displays")) ?? [];
    return Number(width) > Number(height);
  }

  async isAwake(): Promise<boolean> {
    return /mWakefulness=Awake/.test(await this.shell("dumpsys power"));
  }

  async isLocked(): Promise<boolean> {
    const policy = await this.shell("dumpsys window policy");
    return /KeyguardServiceDelegate[\s\S]*?\bshowing=(true|false)/.exec(policy)?.[1] === "true";
  }

  /** ロック画面を閉じる。暗証番号などが必要な場合は、入力の画面を表示する。 */
  async dismissKeyguard(): Promise<void> {
    await this.shell("wm dismiss-keyguard");
  }

  // --- アプリ ---

  /** アイコンのタップと同じ Intent でアプリを開く。 */
  async openApp(): Promise<void> {
    const output = await this.shell(
      `am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${APP}/.MainActivity 2>&1`,
    );
    if (/^Error/m.test(output)) throw new Error("アプリを開けませんでした。インストールされていることを確認してください。");
  }

  async openSettings(): Promise<void> {
    await this.shell("am start -a android.settings.SETTINGS");
  }

  async forceStopApp(): Promise<void> {
    await this.shell(`am force-stop ${APP}`);
  }

  /** 通話のサービス、画面の取得、通話中の通知のうち、残っているもの */
  async activeParts(): Promise<string[]> {
    const parts: string[] = [];
    if (/ServiceRecord\{[^}]*CallService/.test(await this.shell(`dumpsys activity services ${APP}`))) parts.push("通話のサービス");
    if ((await this.shell("dumpsys media_projection")).includes(APP)) parts.push("画面の取得");
    if (await this.hasCallNotification()) parts.push("通話中の通知");
    return parts;
  }

  /** 通知の一覧を開く。 */
  async openNotifications(): Promise<void> {
    await this.shell("cmd statusbar expand-notifications");
  }

  async closeNotifications(): Promise<void> {
    await this.shell("cmd statusbar collapse");
  }

  async hasCallNotification(): Promise<boolean> {
    // ほかのアプリの通知の内容を取得しない。
    const output = await this.shell(`dumpsys notification | grep 'NotificationRecord(.*pkg=${APP} ' || true`);
    return / id=1 /.test(output);
  }

  /** スピーカーの通話音量。一度も変更していない端末では、既定の値を返す。 */
  async speakerCallVolume(): Promise<{ level: number; max: number }> {
    const output = await this.shell("dumpsys audio");
    const stream = output.slice(output.indexOf("- STREAM_VOICE_CALL:"));
    const levels = /^\s*Current: (.*)$/m.exec(stream)?.[1] ?? "";
    const level = /\(speaker\): (\d+)/.exec(levels) ?? /\(default\): (\d+)/.exec(levels);
    const max = /^\s*Max: (\d+)/m.exec(stream);
    if (!level || !max) throw new Error("端末の通話音量を取得できませんでした");
    return { level: Number(level[1]), max: Number(max[1]) };
  }

  /** 初期設定の4項目の状態 */
  async permissions(sdk: number): Promise<{ name: string; granted: boolean }[]> {
    const output = await this.shell(`dumpsys package ${APP}`);
    const granted = (name: string) => output.includes(`android.permission.${name}: granted=true`);
    const mode = async (op: string) => this.shell(`cmd appops get ${APP} ${op} 2>&1 || true`);
    return [
      { name: "マイク", granted: granted("RECORD_AUDIO") },
      ...(sdk >= 33 ? [{ name: "通知", granted: granted("POST_NOTIFICATIONS") }] : []),
      // Android 9 以前では、許可がなくても背面から確認画面を表示できる。
      ...(sdk >= 29
        ? [{ name: "他のアプリの上に重ねて表示", granted: /: allow/.test(await mode("SYSTEM_ALERT_WINDOW")) }]
        : []),
      ...(sdk >= 30
        ? [{ name: "使用していないときの制限の解除", granted: /: ignore/.test(await mode("AUTO_REVOKE_PERMISSIONS_IF_UNUSED")) }]
        : []),
    ];
  }

  /** 初期設定の4項目を、設定画面を使用せずに許可する。 */
  async grantPermissions(sdk: number): Promise<void> {
    await this.shell(`pm grant ${APP} android.permission.RECORD_AUDIO`);
    if (sdk >= 33) await this.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
    await this.shell(`cmd appops set ${APP} SYSTEM_ALERT_WINDOW allow`);
    if (sdk >= 30) await this.shell(`cmd appops set ${APP} AUTO_REVOKE_PERMISSIONS_IF_UNUSED ignore`);
  }

  // --- 回線 ---

  /** インターネットの接続に使用している回線の種類(WIFI、CELLULAR など)。接続していない場合は undefined。 */
  async network(): Promise<string | undefined> {
    return parseNetwork(await this.shell("dumpsys connectivity"));
  }

  // --- 再起動 ---

  async reboot(): Promise<void> {
    await this.adb(["reboot"]);
    const booted = () => this.shell("getprop sys.boot_completed", 10_000).then((value) => value === "1", () => false);
    // 再起動の要求の直後は、端末がまだ動作している。
    await waitFor("端末の再起動の開始", { timeout: 60_000, signal: this.signal }, async () => !(await booted()));
    await waitFor("端末の再起動の完了", { timeout: 1_200_000, interval: 2_000, signal: this.signal }, booted);
  }

  // --- ログ ---

  async time(): Promise<string> {
    return this.shell("date '+%m-%d %H:%M:%S.000'");
  }

  /** 端末に残っているアプリのログを取得する。端末のログは消去しない。 */
  async appLog(range?: { since: string; until: string }): Promise<{ text: string; crashed: boolean }> {
    const since = range ? `-T '${range.since}'` : "";
    return filterAppLog(await this.shell(`logcat -d -v threadtime ${since} ${LOG_FILTER}`), range?.until);
  }
}
