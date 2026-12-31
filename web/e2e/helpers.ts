import { expect, test as base, type Browser, type BrowserContext, type Page, type WebSocketRoute } from "@playwright/test";

/** 並列に実行するテストごとに、別のサーバーへ接続する。 */
export const test = base.extend({
  baseURL: async ({}, use, { parallelIndex }) => use(`http://localhost:${8787 + parallelIndex}`),
});

/** 指定したメールアドレスの子として操作するブラウザコンテキストを開く(worker/dev/index.ts を参照)。 */
export async function openViewerContext(browser: Browser, email: string, options = {}): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  await context.addCookies([{ name: "oya-sapo-dev-viewer", value: email, domain: "localhost", path: "/" }]);
  return context;
}

/** テストごとに異なる子のメールアドレス。ほかのテストの端末を、一覧に含めないために使用する。 */
export const newEmail = (name = "taro") => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;

/** 子と親は別の端末のため、別のブラウザコンテキストで開く。 */
export async function openPages(browser: Browser, viewerOptions = {}) {
  const viewerContext = await openViewerContext(browser, newEmail(), viewerOptions);
  const parentContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  const parent = await parentContext.newPage();
  const errors: string[] = [];
  for (const page of [viewer, parent]) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  }
  return {
    viewer, parent, errors,
    close: () => Promise.all([viewerContext, parentContext].map((c: BrowserContext) => c.close())),
  };
}

/** API だけで端末を登録する。画面での登録は pair で確認する。 */
export async function pairByApi(viewer: Page, parent: Page, name = "端末"): Promise<void> {
  await viewer.goto("/");
  await parent.goto("/test-page/parent");
  const code = await viewer.evaluate(async () =>
    (await (await fetch("/api/viewer/pairing-codes", { method: "POST" })).json()).code as string);
  await parent.getByLabel("ペアリングコード").fill(code);
  await parent.getByLabel("端末名").fill(name);
  await parent.getByRole("button", { name: "登録する" }).click();
  await expect(parent.getByRole("status")).toHaveText("登録しました");
  // 登録した端末を、待機する端末の選択肢に反映する。
  await viewer.goto("/");
}

export async function pair(viewer: Page, parent: Page, name: string): Promise<void> {
  await viewer.goto("/");
  await parent.goto("/test-page/parent");
  await viewer.getByRole("button", { name: "端末を追加" }).click();
  const code = viewer.locator("#pairing-code");
  await expect(code).toHaveText(/^\d{4} \d{4}$/);
  await parent.getByLabel("ペアリングコード").fill((await code.textContent())!);
  await parent.getByLabel("端末名").fill(name);
  await parent.getByRole("button", { name: "登録する" }).click();
  await expect(parent.getByRole("status")).toHaveText("登録しました");
  await expect(viewer.getByText(`「${name}」を登録しました。`)).toBeVisible();
  await viewer.getByRole("button", { name: "閉じる" }).click();
}

export async function startStandby(viewer: Page, name = "太郎"): Promise<void> {
  await viewer.getByLabel("相手の端末に表示する名前").fill(name);
  await viewer.getByRole("button", { name: "待機する" }).click();
  await expect(viewer.getByRole("heading", { name: "待機中" })).toBeVisible();
}

export async function expectInCall(viewer: Page, parent: Page): Promise<void> {
  await expect(viewer.locator("#call-status")).toHaveText("通話中");
  await expect(parent.getByRole("status")).toContainText("つながっています");
}

/** Chromium の疑似マイクが0.5秒ごとに出す音の周波数(Hz) */
const FAKE_MICROPHONE_FREQUENCY = 400;

/**
 * ページで再生している受信音声の、最も強い周波数(Hz)。無音の場合は 0、再生していない場合は null を返す。
 *
 * getStats() の totalAudioEnergy は、相手が無音を送信していてもわずかに増えるため、音の有無の
 * 判定には使用しない。
 */
export function dominantFrequency(page: Page): Promise<number | null> {
  return page.locator("#voice").evaluate(async (audio: HTMLAudioElement) => {
    const stream = audio.srcObject as MediaStream | null;
    if (!stream || audio.paused || audio.muted || audio.volume === 0) return null;
    const context = new AudioContext();
    // 解析する長さ(約0.7秒)を疑似マイクの音の間隔より長くし、1回の解析に必ず音が含まれるようにする。
    const analyser = new AnalyserNode(context, { fftSize: 32768 });
    context.createMediaStreamSource(stream).connect(analyser);
    const { sampleRate } = context;
    const deadline = performance.now() + 5_000;
    while (context.currentTime < analyser.fftSize / sampleRate + 0.1) {
      if (performance.now() > deadline) throw new Error(`音を解析できません: ${context.state}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const levels = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(levels);
    await context.close();
    const max = Math.max(...levels);
    // 疑似マイクの音は約 -50dB、無音は -140dB 以下になる。
    return max < -80 ? 0 : (levels.indexOf(max) * sampleRate) / analyser.fftSize;
  });
}

/** 相手が送信した音(既定は疑似マイクの音)が届き、再生されていることを確認する。 */
export async function expectAudio(
  page: Page, { frequency = FAKE_MICROPHONE_FREQUENCY, timeout = 15_000 } = {},
): Promise<void> {
  await expect
    .poll(async () => Math.abs(((await dominantFrequency(page)) ?? 0) - frequency), {
      message: "受信した音と送信した音の周波数の差", timeout,
    })
    .toBeLessThan(30);
}

/** 音声の再生を続けたまま、相手の音が届いていないことを確認する。 */
export async function expectSilence(page: Page): Promise<void> {
  await expect.poll(() => dominantFrequency(page), { message: "受信した音の周波数(無音は 0)" }).toBe(0);
}

/** 受信した映像の画素を調べる。親役のテストページは、上半分を rgb(0, 128, 255) で塗る。 */
export async function expectVideo(viewer: Page): Promise<void> {
  const read = () =>
    viewer.locator("#screen").evaluate((video: HTMLVideoElement) => {
      if (video.videoWidth === 0) return null;
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(video, 0, 0);
      const [r, g, b] = context.getImageData(canvas.width / 2, canvas.height / 4, 1, 1).data;
      return { isBlue: r! < 60 && Math.abs(g! - 128) < 40 && b! > 200, portrait: canvas.height > canvas.width };
    });
  await expect.poll(read, { message: "受信した映像" }).toEqual({ isBlue: true, portrait: true });
  const time = await viewer.locator("#screen").evaluate((video: HTMLVideoElement) => video.currentTime);
  await expect
    .poll(() => viewer.locator("#screen").evaluate((video: HTMLVideoElement) => video.currentTime), { message: "映像の更新" })
    .toBeGreaterThan(time);
}

/** 閲覧ページの WebSocket を中継し、切断とメッセージの挿入を可能にする。 */
export async function interceptSignaling(viewer: Page) {
  const sent: { type: string; callId?: string }[] = [];
  const control = {
    route: null as WebSocketRoute | null, blocked: false, sent, connections: 0,
    /** 閲覧ページの接続を切断する。serverNotices が false の場合は、サーバー側の接続を残す。 */
    async disconnect({ serverNotices = true } = {}) {
      control.blocked = true;
      control.route!.onClose(() => {});
      await control.route!.close({ code: 1011 });
      if (serverNotices) await control.server!.close({ code: 1000 });
      else control.staleServer = control.server;
    },
    server: null as WebSocketRoute | null,
    /** disconnect で残した、サーバー側の古い接続 */
    staleServer: null as WebSocketRoute | null,
  };
  await viewer.routeWebSocket("**/api/viewer/ws?*", (route) => {
    if (control.blocked) {
      void route.close({ code: 1011 });
      return;
    }
    control.connections++;
    control.route = route;
    const server = route.connectToServer();
    control.server = server;
    route.onMessage((message) => {
      if (message !== "ping") sent.push(JSON.parse(String(message)));
      server.send(message);
    });
  });
  return control;
}
