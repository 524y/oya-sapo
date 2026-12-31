import { expect, test as base, type Page } from "@playwright/test";
import { expectAudio, expectVideo, interceptSignaling, openViewerContext, startStandby } from "../../web/e2e/helpers.ts";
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
  // 登録した端末を、待機する端末の選択肢に反映する。
  await page.goto("/");
}

async function startCall(page: Page, phone: Phone): Promise<void> {
  await pair(page, phone);
  await startStandby(page);
  phone.open();
  await phone.expectInCall();
  await expect(page.locator("#call-status")).toHaveText("通話中");
}

/** 親が送信する 440Hz の音と、Chromium の疑似マイクの音が、互いに届いていることを確認する。 */
async function expectTwoWayAudio(page: Page, phone: Phone): Promise<void> {
  await expectAudio(page, { frequency: 440 });
  await phone.expectAudio();
}

const screenStatus = (page: Page) => page.locator("#screen-status");
const requestScreen = (page: Page) => page.getByRole("button", { name: "画面共有の再開を依頼する" }).click();

/** 親が確認画面で許可し、画面が閲覧ページに表示されることを確認する。 */
async function shareScreen(page: Page, phone: Phone): Promise<void> {
  await phone.answerConsent(true);
  await phone.expectState({ name: "InCall", screen: "SHARING" });
  await expect(page.locator("#screen-off")).toBeHidden();
  await expectVideo(page);
}

/** 親がアプリを開いて待っている場合は、待機を始めるとすぐに通話の画面に切り替わる。 */
async function startStandbyWhilePhoneWaits(page: Page, name = "太郎"): Promise<void> {
  await page.getByLabel("相手の端末に表示する名前").fill(name);
  await page.getByRole("button", { name: "待機する" }).click();
}

async function setVolume(page: Page, value: number): Promise<void> {
  await page.locator("#volume").evaluate((input: HTMLInputElement, volume) => {
    input.value = String(volume);
    input.dispatchEvent(new Event("change"));
  }, value);
}

test("ペアリング → 待機 → 自動接続 → 双方向の音声と画面共有 → 子が終了 → 再び待機", async ({ page, phone }) => {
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
  await expect(screenStatus(page)).toContainText("確認画面");
  await shareScreen(page, phone);

  // 親の端末の音量を変更する。
  await setVolume(page, 40);
  await expect.poll(async () => (await phone.stats()).volume).toBe(40);

  await page.getByRole("button", { name: "終了", exact: true }).click();
  await phone.expectState({ name: "Waiting", viewerName: "太郎" });
  expect((await phone.stats()).capturing).toBe(false);
  // もう一度待機すると、親の操作なしで接続する。
  await startStandbyWhilePhoneWaits(page);
  await phone.expectInCall();
  await expectTwoWayAudio(page, phone);
});

test("親が終了すると、子の待機が解除され、もう一度待機するまで接続しない", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.end();
  await expect(page.locator("#notice")).toHaveText("相手の端末で「終了」が押されました。");
  await phone.expectState({ name: "Waiting" });
  await page.waitForTimeout(1_000);
  expect(phone.state).toMatchObject({ name: "Waiting" });
  await startStandbyWhilePhoneWaits(page);
  await phone.expectInCall();
});

test("画面共有の拒否、再開の依頼、端末での停止", async ({ page, phone }) => {
  await startCall(page, phone);
  await phone.answerConsent(false);
  await expect(screenStatus(page)).toHaveText("画面共有が許可されませんでした。");
  await expectTwoWayAudio(page, phone);

  await requestScreen(page);
  await shareScreen(page, phone);

  phone.stopScreen();
  await expect(screenStatus(page)).toHaveText("相手の端末で画面共有が停止されました。");
  await requestScreen(page);
  await shareScreen(page, phone);

  phone.end();
  await phone.expectState({ name: "Waiting" });
  expect((await phone.stats()).capturing).toBe(false);
});

test("画面のロックで共有が停止した場合は、解除後に確認画面を自動で表示する", async ({ page, phone }) => {
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.lock();
  await expect(screenStatus(page)).toHaveText("相手の端末がロックされたため、画面共有が停止しました。");
  await expectTwoWayAudio(page, phone);
  // ロック中は依頼を受けても、確認画面を表示しない。
  await requestScreen(page);
  await page.waitForTimeout(500);
  expect(phone.consentCount).toBe(1);
  phone.unlock();
  await shareScreen(page, phone);
  expect(phone.consentCount).toBe(2);
});

test("WebSocket の切断中も画面共有を続け、切断中に停止した場合は復帰後に子へ通知する", async ({ page, phone }) => {
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.network.disconnect();
  await expectVideo(page);
  phone.stopScreen();
  phone.network.reconnect();
  await expect(screenStatus(page)).toHaveText("相手の端末で画面共有が停止されました。");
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
  await shareScreen(page, phone);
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
  // 画面共有の許可は通話ごとに必要なため、確認画面をもう一度表示する。
  await shareScreen(page, phone);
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

test("端末が60秒間圏外になると、背面での画面共有と通話を親側だけで終了し、復帰後は子の待機で接続する", async ({ page, phone }) => {
  test.setTimeout(150_000);
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.hide();
  phone.clearHistory();
  phone.goOffline();
  await expect(page.locator("#warnings")).toContainText("接続が切れました。");
  await page.waitForTimeout(45_000);
  expect((await phone.stats()).capturing).toBe(true);
  await expect.poll(() => phone.history, { timeout: 30_000 }).toEqual(["InCall", "Closed"]);
  expect((await phone.stats()).capturing).toBe(false);
  await expect(page.locator("#notice")).toContainText("接続が60秒以上切れたため、終了しました。");

  phone.goOnline();
  phone.open();
  await phone.expectState({ name: "Waiting" });
  await startStandbyWhilePhoneWaits(page);
  await phone.expectInCall();
  await expectTwoWayAudio(page, phone);
});

test("子が圏外になり、サーバーが切断を検知しないままページを開き直すと、親の操作なしで接続し直す", async ({ page, context, phone }) => {
  test.setTimeout(150_000);
  const signaling = await interceptSignaling(page);
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.hide();
  phone.clearHistory();
  await signaling.disconnect({ serverNotices: false });
  phone.disconnectMedia();

  // ブラウザは、ページを閉じるとサーバーに切断を通知する。通知されない状態を再現するため、元のページは閉じない。
  const reopened = await context.newPage();
  await reopened.goto("/");
  await startStandby(reopened);
  await phone.expectState({ name: "InCall", connected: false });
  // 前の通話が60秒で終了するまでは、新しいページに接続しない。
  await expect.poll(() => phone.history, { timeout: 90_000 }).toEqual(["InCall", "Starting", "InCall"]);
  expect((await phone.stats()).capturing).toBe(false);
  phone.reconnectMedia();
  await phone.expectInCall();
  await expect(reopened.locator("#call-status")).toHaveText("通話中");
  await expectTwoWayAudio(reopened, phone);
  await shareScreen(reopened, phone);
  expect(phone.history).toEqual(["InCall", "Starting", "InCall"]);
});

test("1回目の ICE restart が失敗しても、60秒以内に通信できるようになると、同じ通話と画面共有に復帰する", async ({ page, phone }) => {
  test.setTimeout(150_000);
  const offers = new Set<string>();
  page.on("websocket", (ws) => ws.on("framereceived", ({ payload }) => {
    // ICE restart を行うたびに ice-ufrag が変わる。同じ offer の再送は数えない。
    const ufrag = /"rtc\.offer".*?a=ice-ufrag:(.+?)\\r/.exec(String(payload));
    if (ufrag) offers.add(ufrag[1]!);
  }));
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.clearHistory();
  expect(offers.size).toBe(1);

  phone.disconnectMedia();
  await expect.poll(() => offers.size, { message: "2回目の ICE restart", timeout: 55_000 }).toBe(3);
  await phone.expectState({ name: "InCall", connected: false });
  phone.reconnectMedia();
  await phone.expectInCall();
  await expect(page.locator("#call-status")).toHaveText("通話中");
  await expectTwoWayAudio(page, phone);
  await expectVideo(page);
  expect(phone.history).toEqual(["InCall"]);
  expect(phone.consentCount).toBe(0);
});

test("短時間の圏外の場合は、復帰すると同じ通話と画面共有を続ける", async ({ page, phone }) => {
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.clearHistory();
  phone.goOffline();
  await phone.expectState({ name: "InCall", connected: false });
  phone.goOnline();
  await phone.expectInCall();
  await expect(page.locator("#call-status")).toHaveText("通話中");
  await expectTwoWayAudio(page, phone);
  await expectVideo(page);
  expect(phone.history).toEqual(["InCall"]);
  expect(phone.consentCount).toBe(0);
});

test("回線が切り替わると、切断の検知を待たずに、同じ通話と画面共有に復帰する", async ({ page, phone }) => {
  await startCall(page, phone);
  await shareScreen(page, phone);
  phone.clearHistory();
  // 短時間に連続して切り替わる場合を含む。
  phone.changeNetwork();
  phone.changeNetwork();
  const changedAt = Date.now();
  // 切り替え前に受信した音声の再生が終わるまで待つ。
  await page.waitForTimeout(500);
  await expectTwoWayAudio(page, phone);
  // ICE の失敗の検知を待つ場合は、15秒以上かかる。
  expect(Date.now() - changedAt).toBeLessThan(10_000);
  await expectVideo(page);
  await expect(page.locator("#call-status")).toHaveText("通話中");
  // 復帰後は、子からの操作が届く。
  await setVolume(page, 35);
  await expect.poll(async () => (await phone.stats()).volume).toBe(35);
  expect(phone.history.filter((name) => name !== "InCall")).toEqual([]);
  expect(phone.consentCount).toBe(0);
});

test("電話の通話中であることを子に表示し、電話が終了すると表示を消す", async ({ page, phone }) => {
  await startCall(page, phone);
  phone.startPhoneCall();
  await expect(page.locator("#warnings")).toContainText("相手は電話の通話中です。");
  phone.endPhoneCall();
  await expect(page.locator("#warnings")).not.toContainText("電話");
});

test("登録済みの端末で2人目のコードを入力すると、同じトークンのまま、2人目の子とも接続できる", async ({ page, browser, phone }) => {
  await pair(page, phone);
  phone.open();
  await phone.expectState({ name: "Waiting" });
  phone.clearHistory();

  const context = await openViewerContext(browser, "hanako@example.com");
  const second = await context.newPage();
  await second.goto("/");
  await second.getByRole("button", { name: "端末を追加" }).click();
  const code = second.locator("#pairing-code");
  await expect(code).toHaveText(/^\d{4} \d{4}$/);
  expect(await phone.pair((await code.textContent())!.replace(" ", ""), "母のスマホ")).toMatchObject({ type: "paired", sameToken: true });
  await expect(second.getByText("「母のスマホ」を登録しました。")).toBeVisible();
  await second.getByRole("button", { name: "閉じる" }).click();
  expect(phone.history).toEqual([]);

  await startStandbyWhilePhoneWaits(second, "花子");
  await phone.expectState({ name: "InCall", peerName: "花子", connected: true });
  await expectTwoWayAudio(second, phone);
  await second.getByRole("button", { name: "終了", exact: true }).click();
  await phone.expectState({ name: "Waiting" });
  await startStandbyWhilePhoneWaits(page);
  await phone.expectState({ name: "InCall", peerName: "太郎", connected: true });
  await expectTwoWayAudio(page, phone);

  // 2人目の子が解除しても、1人目の子の通話は続く。
  await second.getByRole("button", { name: "母のスマホの登録を解除" }).click();
  await second.getByRole("button", { name: "登録を解除する" }).click();
  await expect(second.getByText("登録済みの端末はありません")).toBeVisible();
  await expectTwoWayAudio(page, phone);
  await context.close();
});

test("登録を解除すると停止し、開き直しても接続しない", async ({ page, phone, request, baseURL }) => {
  await startCall(page, phone);
  const { devices } = (await (await request.get("/api/viewer/devices")).json()) as { devices: { id: string }[] };
  await request.delete(`/api/viewer/devices/${devices[0]!.id}`, { headers: { Origin: baseURL! } });
  await phone.expectState({ name: "Stopped", reason: "REVOKED" });

  await phone.relaunch();
  phone.open();
  await phone.expectState({ name: "Stopped", reason: "REVOKED" });

  // 同じ操作で、新しい端末として登録できる。
  await page.goto("/");
  await expect(page.getByText("登録済みの端末はありません")).toBeVisible();
  await pair(page, phone);
  await phone.relaunch();
  await startStandby(page);
  phone.open();
  await phone.expectInCall();
});
