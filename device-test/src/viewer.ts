import { join } from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { Grid } from "./frame.ts";
import { waitFor } from "./wait.ts";

/** 親の端末に表示する子の名前 */
export const VIEWER_NAME = "動作確認";

/** 画像を比較するときの、縦横の分割数 */
const GRID = 24;

declare global {
  interface Window { deviceTestConnections: RTCPeerConnection[] }
}

export interface ViewerOptions {
  url: string;
  /** ブラウザの実行ファイル。省略した場合は、インストール済みの Chrome を使用する。 */
  browser: string | undefined;
  headless: boolean;
  /** 疑似マイクの代わりに、PC のマイクを使用する。 */
  realMic: boolean;
  /** 待機する端末の名前。省略した場合は、1-2 で登録した端末、または登録済みの唯一の端末で待機する。 */
  deviceName: string | undefined;
  /** ログインの状態などを保存するディレクトリ */
  profile: string;
}

/** 閲覧ページに表示している内容。表示していない項目は null。 */
export interface ViewerState {
  /** 通話の状態(「通話中」など) */
  call: string | null;
  /** 画面を受信していない理由 */
  screenOff: string | null;
  notice: string | null;
  warnings: string[];
}

export interface Stats {
  codec: string | undefined;
  width: number;
  height: number;
  frames: number;
  audioPackets: number;
  /** 直接通信の場合は host、srflx、prflx の組み合わせ。TURN 経由の場合は relay。 */
  route: string | undefined;
}

/** 子の閲覧ページ。人が使用するときと同じ画面を、Playwright で操作する。 */
export class Viewer {
  private readonly context: BrowserContext;
  private readonly page: Page;
  private readonly options: ViewerOptions;
  private readonly signal: AbortSignal;
  private relay = false;
  private deviceName: string | undefined;

  private constructor(context: BrowserContext, page: Page, options: ViewerOptions, signal: AbortSignal) {
    this.context = context;
    this.page = page;
    this.options = options;
    this.signal = signal;
    this.deviceName = options.deviceName;
  }

  static async launch(options: ViewerOptions, signal: AbortSignal): Promise<Viewer> {
    const context = await chromium.launchPersistentContext(join(options.profile, options.browser ? "custom" : "chrome"), {
      ...(options.browser ? { executablePath: options.browser } : { channel: "chrome" }),
      headless: options.headless,
      // Linux の root ユーザーでは、サンドボックスを使用できない。
      chromiumSandbox: process.getuid?.() !== 0,
      // 端末の設定を戻してから終了するため、Ctrl+C の処理は run.ts で行う。
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      args: [
        "--use-fake-ui-for-media-stream",
        ...(options.realMic ? [] : ["--use-fake-device-for-media-stream"]),
      ],
    }).catch((error: Error) => {
      throw new Error(
        "ブラウザを起動できませんでした。Chrome がインストールされていることを確認するか、--browser で別のブラウザを指定してください。" +
        `画面を表示できない環境では、--headless を指定してください。\n${error.message.split("\n")[0]}`,
      );
    });
    // 映像のコーデックなどを取得するために、ページが作成した接続を記録する。
    await context.addInitScript(() => {
      const Original = window.RTCPeerConnection;
      window.deviceTestConnections = [];
      window.RTCPeerConnection = class extends Original {
        constructor(configuration?: RTCConfiguration) {
          super(configuration);
          window.deviceTestConnections.push(this);
        }
      };
    });
    const page = context.pages()[0] ?? await context.newPage();
    // 通話中のページを再読み込みするときの確認
    page.on("dialog", (dialog) => void dialog.accept().catch(() => {}));
    return new Viewer(context, page, options, signal);
  }

  get version(): string {
    return `${this.options.browser ? "指定したブラウザ" : "Chrome"} ${this.context.browser()?.version() ?? ""}`.trim();
  }

  /** 閲覧ページを開く。Cloudflare Access のログインが必要な場合は、人がログインするまで待つ。 */
  async open(askHuman: (instruction: string) => void): Promise<void> {
    await this.page.goto(this.options.url, { waitUntil: "domcontentloaded" }).catch(() => {
      throw new Error(`閲覧ページを開けませんでした。手元のサーバーを使用する場合は、先に npm run dev を実行してください: ${this.options.url}`);
    });
    const ready = () => this.isReady();
    if (await waitFor("閲覧ページ", { timeout: 10_000, signal: this.signal }, ready).catch(() => false)) return;
    this.signal.throwIfAborted();
    if (this.options.headless) throw new Error("閲覧ページが表示されません。ログインが必要な場合は、--headless を指定せずに実行してください。");
    askHuman("表示されたブラウザで Cloudflare Access にログインし、閲覧ページを表示してください(10分以内)");
    await waitFor("閲覧ページへのログイン", { timeout: 600_000, signal: this.signal }, ready);
  }

  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor("閲覧ページの再読み込み", { timeout: 30_000, signal: this.signal }, () => this.isReady());
  }

  /** TURN 経由だけで接続するページ(?relay=1)と、通常のページを切り替える。 */
  async useRelay(relay: boolean): Promise<void> {
    if (relay === this.relay) return;
    const url = new URL(this.options.url);
    if (relay) url.searchParams.set("relay", "1");
    await this.page.goto(url.href, { waitUntil: "domcontentloaded" });
    this.relay = relay;
    await waitFor("閲覧ページ", { timeout: 30_000, signal: this.signal }, () => this.isReady());
  }

  private async isReady(): Promise<boolean> {
    if (new URL(this.page.url()).origin !== new URL(this.options.url).origin) return false;
    // ログインの途中は、ページの移動によって失敗する場合がある。
    return this.page.evaluate(() => {
      const loginRequired = document.querySelector<HTMLElement>("#login-required");
      const devices = document.querySelector("#devices");
      const status = document.querySelector("#devices-status");
      return loginRequired?.hidden === true &&
        ((devices?.childElementCount ?? 0) > 0 || !!status?.textContent?.startsWith("登録済みの端末はありません"));
    }).catch(() => false);
  }

  async state(): Promise<ViewerState> {
    return this.page.evaluate(() => {
      const visible = (id: string) => {
        const element = document.getElementById(id);
        return element && element.offsetParent !== null ? element.textContent : null;
      };
      return {
        call: visible("call-status"),
        screenOff: visible("screen-status"),
        notice: visible("notice"),
        warnings: [...document.querySelectorAll("#warnings li")].map((item) => item.textContent ?? ""),
      };
    });
  }

  async waitForState(target: string, timeout: number, matches: (state: ViewerState) => boolean): Promise<void> {
    let last: ViewerState | undefined;
    await waitFor(target, { timeout, signal: this.signal }, async () => matches(last = await this.state())).catch((error: Error) => {
      this.signal.throwIfAborted();
      const shown = [last?.call, last?.screenOff, last?.notice, ...(last?.warnings ?? [])].filter(Boolean).join(" / ");
      throw new Error(`${error.message}。閲覧ページの表示: ${shown || "なし"}`);
    });
  }

  async standby(): Promise<void> {
    const start = await this.standbyButton();
    await this.page.locator("#display-name").fill(VIEWER_NAME);
    await start.click();
    // 端末でアプリを開いている場合は、すぐに通話が始まり、待機中の表示が消える。
    const waiting = this.page.locator("#standby-status", { hasText: "待機中" });
    await waitFor("待機の開始", { timeout: 30_000, signal: this.signal }, async () =>
      (await waiting.isVisible()) || (await this.state()).call !== null);
  }

  /** 待機する端末の「待機する」ボタン */
  private async standbyButton(): Promise<Locator> {
    const names = await this.page.locator("#devices strong").allTextContents();
    const name = this.deviceName ?? (names.length === 1 ? names[0] : undefined);
    const index = names.findIndex((other) => other === name);
    if (index < 0 || names.lastIndexOf(names[index]!) !== index) {
      throw new Error(names.length === 0
        ? "閲覧ページに端末が登録されていません。先に 1-2 を実行してください"
        : `閲覧ページで待機する端末を特定できません。--device-name で、重複しない端末名を指定してください: ${names.join("、")}`);
    }
    return this.page.locator("#devices .start-standby").nth(index);
  }

  /** 通話中の場合は終了し、待機中の場合は解除する。 */
  async idle(): Promise<void> {
    const end = this.page.locator("#end");
    const stop = this.page.locator("#stop-standby");
    if (await end.isVisible()) await end.click({ timeout: 5_000 });
    else if (await stop.isVisible()) await stop.click({ timeout: 5_000 });
    await this.page.locator("#display-name").waitFor({ timeout: 15_000 });
  }

  async end(): Promise<void> {
    await this.page.locator("#end").click();
  }

  /** 画面共有の再開を依頼する。 */
  async requestScreen(): Promise<void> {
    await this.page.locator("#request-screen").click();
  }

  /** 親の端末の音量を変更する。5% 単位で指定する。 */
  async setVolume(percent: number): Promise<void> {
    await this.page.locator("#volume").fill(String(percent));
  }

  async issuePairingCode(): Promise<string> {
    await this.page.locator("#add-device").click();
    const code = this.page.locator("#pairing-code", { hasText: /^\d{4} \d{4}$/ });
    await code.waitFor({ timeout: 15_000 });
    return (await code.textContent())!.replace(/\D/g, "");
  }

  /** 登録の完了を待ち、完了の表示と、一覧に表示された端末名を返す。 */
  async waitForPairing(): Promise<{ message: string; devices: string[] }> {
    const done = this.page.locator("#pairing-done");
    await done.waitFor({ timeout: 30_000 });
    const message = (await done.textContent()) ?? "";
    this.deviceName = /「(.+)」/.exec(message)?.[1] ?? this.deviceName;
    await this.closePairing();
    return { message, devices: await this.page.locator("#devices strong").allTextContents() };
  }

  async closePairing(): Promise<void> {
    const close = this.page.locator("#pairing-close");
    if (await close.isVisible()) await close.click();
  }

  async stats(): Promise<Stats> {
    return this.page.evaluate(async () => {
      const connection = window.deviceTestConnections.at(-1);
      // DOM の型定義には、統計の種類ごとの項目が含まれない。
      const report = new Map<string, any>();
      (await connection?.getStats())?.forEach((entry, id) => report.set(id, entry));
      const all = [...report.values()];
      const inbound = (kind: string) => all.find((entry) => entry.type === "inbound-rtp" && entry.kind === kind);
      const [audio, video] = [inbound("audio"), inbound("video")];
      const pair = report.get(all.find((entry) => entry.type === "transport")?.selectedCandidatePairId);
      const types = [report.get(pair?.localCandidateId)?.candidateType, report.get(pair?.remoteCandidateId)?.candidateType];
      return {
        codec: report.get(video?.codecId)?.mimeType?.replace("video/", ""),
        width: video?.frameWidth ?? 0,
        height: video?.frameHeight ?? 0,
        frames: video?.framesDecoded ?? 0,
        audioPackets: audio?.packetsReceived ?? 0,
        route: pair ? (types.includes("relay") ? "relay" : types.join("-")) : undefined,
      };
    });
  }

  /** 直前の通話で、サーバーから TURN の情報を受信した場合は true を返す。通話を開始していない場合も true を返す。 */
  async hasTurn(): Promise<boolean> {
    return this.page.evaluate(() => {
      const servers = window.deviceTestConnections.at(-1)?.getConfiguration().iceServers;
      return servers?.some(({ urls }) => [urls].flat().some((url) => /^turns?:/.test(url))) ?? true;
    });
  }

  /** 受信中の映像、または端末のスクリーンショット(PNG)を分割し、区画ごとの平均の色を返す。 */
  async grid(png?: Buffer): Promise<Grid> {
    return this.page.evaluate(async ({ png, size }) => {
      const video = document.querySelector<HTMLVideoElement>("#screen")!;
      const image = png === undefined ? undefined
        : await createImageBitmap(new Blob([Uint8Array.from(atob(png), (character) => character.charCodeAt(0))]));
      const [width, height] = image ? [image.width, image.height] : [video.videoWidth, video.videoHeight];
      const sums = new Array<number>(size * size * 3).fill(0);
      if (width === 0) return sums;
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const context = canvas.getContext("2d")!;
      context.drawImage(image ?? video, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);
      const counts = new Array<number>(size * size).fill(0);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const cell = Math.floor((y * size) / height) * size + Math.floor((x * size) / width);
          counts[cell]!++;
          for (let channel = 0; channel < 3; channel++) sums[cell * 3 + channel]! += data[(y * width + x) * 4 + channel]!;
        }
      }
      return sums.map((sum, i) => sum / counts[Math.floor(i / 3)]!);
    }, { png: png?.toString("base64"), size: GRID });
  }

  /** ペアリングコードを隠して、閲覧ページのスクリーンショットを保存する。 */
  async screenshot(path: string): Promise<void> {
    await this.page.screenshot({ path, mask: [this.page.locator("#pairing-code")], timeout: 10_000 });
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}
