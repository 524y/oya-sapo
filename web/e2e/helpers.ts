import { expect, test as base, type Browser, type BrowserContext, type Page, type WebSocketRoute } from "@playwright/test";

/** サーバーは1家族(1通話)だけを扱うため、並列に実行するテストごとに別のサーバーへ接続する。 */
export const test = base.extend({
  baseURL: async ({}, use, { parallelIndex }) => use(`http://localhost:${8787 + parallelIndex}`),
});

/** RTCPeerConnection の統計を取得できるように、生成した接続を記録する。 */
function recordPeerConnections(): void {
  const connections: RTCPeerConnection[] = [];
  const Original = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Original {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      connections.push(this);
    }
  };
  Object.assign(window, { peerConnections: connections });
}

/** 子と親は別の端末のため、別のブラウザコンテキストで開く。 */
export async function openPages(browser: Browser, viewerOptions = {}) {
  const viewerContext = await browser.newContext(viewerOptions);
  const parentContext = await browser.newContext();
  for (const context of [viewerContext, parentContext]) await context.addInitScript(recordPeerConnections);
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

/** 最新の接続で受信した音声の量。無音の場合は totalAudioEnergy が増えない。 */
async function receivedAudio(page: Page): Promise<{ energy: number; packets: number }> {
  return page.evaluate(async () => {
    const pc = (window as unknown as { peerConnections: RTCPeerConnection[] }).peerConnections.at(-1)!;
    let result = { energy: 0, packets: 0 };
    for (const report of (await pc.getStats()).values()) {
      if (report.type === "inbound-rtp" && report.kind === "audio") {
        result = { energy: report.totalAudioEnergy ?? 0, packets: report.packetsReceived ?? 0 };
      }
    }
    return result;
  });
}

/** 疑似マイクの音が届き、再生されていることを確認する。 */
export async function expectAudio(page: Page): Promise<void> {
  const before = await receivedAudio(page);
  await expect.poll(async () => (await receivedAudio(page)).energy, { message: "受信した音声" }).toBeGreaterThan(before.energy);
  expect(await page.locator("#voice").evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(false);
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
    },
    server: null as WebSocketRoute | null,
  };
  await viewer.routeWebSocket("**/api/viewer/ws", (route) => {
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
