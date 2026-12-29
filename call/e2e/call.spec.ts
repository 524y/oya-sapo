import { expect, test as base, type Page } from "@playwright/test";
import { startStandby } from "../../web/e2e/helpers.ts";
import { Phone } from "./phone.ts";

const test = base.extend<{ phone: Phone }>({
  phone: async ({ baseURL, request }, use) => {
    const phone = new Phone(Number(new URL(baseURL!).port));
    await phone.start();
    await use(phone);
    phone.expectNoSecretsInLog();
    await phone.stop();
    // 次のテストのために、登録を解除して通話を終了する。
    const { devices } = (await (await request.get("/api/viewer/devices")).json()) as { devices: { id: string }[] };
    for (const { id } of devices) {
      const response = await request.delete(`/api/viewer/devices/${id}`, { headers: { Origin: baseURL! } });
      expect(response.ok()).toBe(true);
    }
  },
});

/** 閲覧ページを開き、API で端末を登録する。画面での登録は、最初のテストで確認する。 */
async function pair(page: Page, phone: Phone): Promise<void> {
  await page.goto("/");
  const code = await page.evaluate(async () =>
    ((await (await fetch("/api/viewer/pairing-codes", { method: "POST" })).json()) as { code: string }).code);
  expect(await phone.pair(code, "母のスマホ")).toMatchObject({ type: "paired" });
}

async function startCall(page: Page, phone: Phone): Promise<void> {
  await pair(page, phone);
  await startStandby(page);
  phone.open();
  await phone.expectInCall();
  await expect(page.locator("#call-status")).toHaveText("通話中");
}

/** 閲覧ページで再生している音の、最も強い周波数(Hz)。無音の場合は 0。 */
function dominantFrequency(page: Page): Promise<number> {
  return page.locator("#voice").evaluate(async (audio: HTMLAudioElement) => {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    context.createMediaStreamSource(audio.srcObject as MediaStream).connect(analyser);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const levels = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(levels);
    const max = Math.max(...levels);
    const { sampleRate } = context;
    await context.close();
    return max < -60 ? 0 : (levels.indexOf(max) * sampleRate) / analyser.fftSize;
  });
}

/** 親が送信する 440Hz の音と、Chromium の疑似マイクの音が、互いに届いていることを確認する。 */
async function expectTwoWayAudio(page: Page, phone: Phone): Promise<void> {
  await expect.poll(async () => Math.abs((await dominantFrequency(page)) - 440), { message: "子が受信した音の周波数" })
    .toBeLessThan(10);
  expect(await page.locator("#voice").evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(false);
  await phone.expectAudio();
}

/** 親がアプリを開いて待っている場合は、待機を始めるとすぐに通話の画面に切り替わる。 */
async function startStandbyWhilePhoneWaits(page: Page): Promise<void> {
  await page.getByLabel("相手の端末に表示する名前").fill("太郎");
  await page.getByRole("button", { name: "待機する" }).click();
}

async function setVolume(page: Page, value: number): Promise<void> {
  await page.locator("#volume").evaluate((input: HTMLInputElement, volume) => {
    input.value = String(volume);
    input.dispatchEvent(new Event("change"));
  }, value);
}

test("ペアリング → 待機 → 自動接続 → 双方向の音声 → 子が終了 → 再び待機", async ({ page, phone }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "端末を追加" }).click();
  const code = page.locator("#pairing-code");
  await expect(code).toHaveText(/^\d{4} \d{4}$/);
  const digits = (await code.textContent())!.replace(" ", "");
  const wrong = digits.replace(/^./, (digit) => String((Number(digit) + 1) % 10));
  expect(await phone.pair(wrong, "母のスマホ")).toMatchObject({ type: "pairing_failed", reason: "INVALID_CODE" });
  expect(await phone.pair(digits, "母のスマホ")).toMatchObject({ type: "paired" });
  await expect(page.getByText("「母のスマホ」を登録しました。")).toBeVisible();
  await page.getByRole("button", { name: "閉じる" }).click();

  phone.open();
  await phone.expectState({ name: "Waiting" });
  await startStandbyWhilePhoneWaits(page);
  await phone.expectInCall();
  await expect(page.locator("#peer-name")).toContainText("母のスマホ");
  await expect(page.locator("#call-status")).toHaveText("通話中");
  await expectTwoWayAudio(page, phone);

  // 親の端末の音量を変更する。
  await setVolume(page, 40);
  await expect.poll(async () => (await phone.stats()).volume).toBe(40);

  await page.getByRole("button", { name: "終了", exact: true }).click();
  await phone.expectState({ name: "Waiting", viewerName: "太郎" });
  // もう一度待機すると、親の操作なしで接続する。
  await startStandbyWhilePhoneWaits(page);
  await phone.expectInCall();
  await expectTwoWayAudio(page, phone);
});

test("親が終了すると、子の待機が解除され、自動で再接続しない", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.end();
  await expect(page.locator("#notice")).toHaveText("相手の端末で「終了」が押されました。");
  await phone.expectState({ name: "Waiting" });
  await page.waitForTimeout(1_000);
  expect(phone.state).toMatchObject({ name: "Waiting" });
});

test("マイクの許可がない間は発信せず、許可すると発信する。不足している設定は子に表示する", async ({ page, phone }) => {
  await pair(page, phone);
  phone.setMissing("microphone", "notifications");
  phone.open();
  await phone.expectState({ name: "Waiting" });
  await startStandby(page);
  await page.waitForTimeout(1_000);
  expect(phone.state).toMatchObject({ name: "Waiting" });

  phone.setMissing("notifications");
  await phone.expectInCall();
  await expect(page.locator("#warnings")).toContainText("通知");
  phone.setMissing();
  await expect(page.locator("#warnings")).not.toContainText("通知");
});

test("通話中に WebSocket が切断されても、音声を続けたまま同じ通話に復帰する", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.clearHistory();
  phone.network.disconnect();
  await expectTwoWayAudio(page, phone);
  await setVolume(page, 25);
  phone.network.reconnect();
  // 復帰後は、子からの操作が届く。
  await expect.poll(async () => {
    await setVolume(page, 30);
    return (await phone.stats()).volume;
  }).toBe(30);
  expect(phone.history).toEqual([]);
});

test("サーバーが切断を検知する前にアプリのプロセスが再起動しても、子の操作なしで接続する", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.network.disconnect({ serverNotices: false });
  await phone.relaunch();
  phone.open();
  await phone.expectState({ name: "Offline" });
  phone.network.reconnect();
  await phone.expectInCall();
  await expect(page.locator("#call-status")).toHaveText("通話中");
  await expectTwoWayAudio(page, phone);
});

test("背面での切断中に子がページを再読み込みしても、親の操作なしで接続し直す", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.hide();
  phone.network.disconnect();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await startStandby(page);
  phone.clearHistory();
  phone.network.reconnect();
  await expect(page.locator("#call-status")).toHaveText("通話中");
  await phone.expectInCall();
  await expectTwoWayAudio(page, phone);
  // フォアグラウンドサービスは背面から開始できないため、通話が続いている状態を維持する。
  expect(phone.history).toEqual(["Starting", "InCall"]);
});

test("切断中に親が終了すると、復帰後に終了を伝え、接続し直さない", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.network.disconnect();
  phone.end();
  await phone.expectState({ name: "Ending" });
  phone.network.reconnect();
  await expect(page.locator("#notice")).toHaveText("相手の端末で「終了」が押されました。");
  await phone.expectState({ name: "Waiting" });
  await page.waitForTimeout(1_000);
  expect(phone.state).toMatchObject({ name: "Waiting" });
});

test("登録を解除すると停止し、開き直しても接続しない", async ({ page, phone, request, baseURL }) => {
  await startCall(page, phone);
  const { devices } = (await (await request.get("/api/viewer/devices")).json()) as { devices: { id: string }[] };
  await request.delete(`/api/viewer/devices/${devices[0]!.id}`, { headers: { Origin: baseURL! } });
  await phone.expectState({ name: "Stopped", reason: "REVOKED" });

  await phone.relaunch();
  phone.open();
  await phone.expectState({ name: "Stopped", reason: "REVOKED" });
});
