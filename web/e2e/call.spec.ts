import { expect } from "@playwright/test";
import {
  expectAudio, expectInCall, expectSilence, expectVideo, interceptSignaling, openPages, pair, pairByApi, startStandby, test,
} from "./helpers.ts";

test("待機 → 自動接続 → 音声と映像の送受信 → 終了", async ({ browser }) => {
  const { viewer, parent, errors, close } = await openPages(browser);
  await pair(viewer, parent, "母のスマホ");

  await startStandby(viewer);
  // 親の操作は「アプリを開く」と「開始」だけ。
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await expect(viewer.getByRole("heading", { name: "母のスマホ" })).toBeVisible();
  await expect(parent.getByRole("status")).toHaveText("太郎さんとつながっています");
  // 画面共有の開始前から、双方向の音声が届く。
  await Promise.all([expectAudio(viewer), expectAudio(parent)]);
  await expect(viewer.getByText("「今すぐ開始」「開始」「画面を共有」のいずれかを押すように伝えてください")).toBeVisible();

  await parent.getByRole("button", { name: "開始" }).click();
  await expectVideo(viewer);
  await expect(viewer.locator("#screen-off")).toBeHidden();
  await Promise.all([expectAudio(viewer), expectAudio(parent)]);

  // 横長のウィンドウでは、相手の画面を高さいっぱいに表示し、操作を右側にまとめる。
  await viewer.setViewportSize({ width: 1152, height: 667 });
  expect(await viewer.locator(".stage").boundingBox()).toEqual({ x: 0, y: 0, width: 912, height: 667 });
  expect(await viewer.evaluate(() => document.documentElement.scrollHeight)).toBe(667);
  // 縦長のウィンドウでは、相手の画面を幅いっぱいに表示する。
  await viewer.setViewportSize({ width: 390, height: 844 });
  expect((await viewer.locator(".stage").boundingBox())!.width).toBe(390);
  await expect(viewer.getByRole("button", { name: "終了" })).toBeInViewport({ ratio: 1 });

  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(viewer.getByText("通話を終了しました。")).toBeVisible();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  // 待機は自動で解除され、マイクも停止する。
  await expect(viewer.getByRole("button", { name: "待機する" })).toBeEnabled();
  expect(await viewer.locator("#voice").evaluate((audio: HTMLAudioElement) => audio.srcObject)).toBeNull();
  // 親のアプリが開いたままでも、子が待機するまでは再び接続しない。
  await expect(parent.getByRole("status")).toHaveText("太郎さんの準備を待っています");
  await parent.waitForTimeout(1000);
  await expect(parent.getByRole("status")).toHaveText("太郎さんの準備を待っています");
  expect(errors).toEqual([]);
  await close();
});

test("親が先にアプリを開いた場合は、待機を始めた時点で自動的に接続する", async ({ browser }) => {
  const { viewer, parent, errors, close } = await openPages(browser);
  await pairByApi(viewer, parent, "父のタブレット");
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expect(parent.getByRole("status")).toContainText("の準備を待っています");
  await startStandbyAndConnect();

  await parent.getByRole("button", { name: "終了" }).click();
  await expect(viewer.getByText("相手の端末で「終了」が押されました。")).toBeVisible();
  // 親がアプリを閉じずに待っていれば、子の操作だけで再び接続できる。
  await startStandbyAndConnect();
  await viewer.getByRole("button", { name: "終了" }).click();
  expect(errors).toEqual([]);
  await close();

  async function startStandbyAndConnect() {
    await viewer.getByLabel("相手の端末に表示する名前").fill("太郎");
    await viewer.getByRole("button", { name: "待機する" }).click();
    await expectInCall(viewer, parent);
  }
});

test("待機を解除すると接続しない", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await viewer.getByRole("button", { name: "待機を解除する" }).click();
  await expect(viewer.getByRole("button", { name: "待機する" })).toBeEnabled();
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expect(parent.getByRole("status")).toHaveText("太郎さんの準備を待っています");
  await close();
});

test("通話中の操作: ミュート、音量、画面共有の再開依頼、電話中の表示", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await parent.getByRole("button", { name: "開始" }).click();
  await expectVideo(viewer);

  await viewer.getByRole("button", { name: "マイクをミュート" }).click();
  await expect(parent.locator("#peer-muted")).toHaveText("ミュート");
  await viewer.getByRole("button", { name: "ミュートを解除" }).click();
  await expect(parent.locator("#peer-muted")).toHaveText("有効");

  await expect(viewer.locator("#volume-value")).toHaveText("70%");
  await viewer.getByRole("slider").fill("85");
  await expect(parent.locator("#volume")).toHaveText("85");

  await parent.getByRole("button", { name: "画面をロック" }).click();
  await expect(viewer.getByText("相手の端末がロックされたため")).toBeVisible();
  await expect(viewer.locator("#call-status")).toHaveText("通話中");
  await viewer.getByRole("button", { name: "画面共有の再開を依頼する" }).click();
  await expect(parent.getByRole("status")).toHaveText("画面共有の確認画面を表示しています");
  await parent.getByRole("button", { name: "開始" }).click();
  await expectVideo(viewer);

  await parent.getByRole("button", { name: "電話を着信" }).click();
  await expect(viewer.getByText("相手は電話の通話中です")).toBeVisible();
  await viewer.getByRole("button", { name: "終了" }).click();
  await close();
});

test("マイクをミュートすると相手に音が届かなくなり、解除すると再び届く", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await Promise.all([expectAudio(viewer), expectAudio(parent)]);

  await viewer.getByRole("button", { name: "マイクをミュート" }).click();
  await expectSilence(parent);
  await expect(expectAudio(parent, { timeout: 3_000 })).rejects.toThrow("周波数の差");
  // 相手の音は、ミュート中も聞こえる。
  await expectAudio(viewer);

  await viewer.getByRole("button", { name: "ミュートを解除" }).click();
  await expectAudio(parent);
  await viewer.getByRole("button", { name: "終了" }).click();
  await close();
});

test("音声の確認は、音量が0のマイクの音声を受信している場合に失敗する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await parent.addInitScript(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const context = new AudioContext();
      const output = context.createMediaStreamDestination();
      const microphone = context.createMediaStreamSource(await getUserMedia(constraints));
      microphone.connect(new GainNode(context, { gain: 0 })).connect(output);
      return output.stream;
    };
  });
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await expectAudio(parent);
  await expectSilence(viewer);
  await expect(expectAudio(viewer, { timeout: 3_000 })).rejects.toThrow("周波数の差");
  await close();
});

test("WebSocket が切断されても通話を継続し、復帰する。ICE restart にも応答する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await parent.getByRole("button", { name: "開始" }).click();
  await expectVideo(viewer);

  signaling.blocked = true;
  await signaling.route!.close({ code: 1011 });
  await expect(viewer.getByText("サーバーとの接続が切れました")).toBeVisible();
  await Promise.all([expectAudio(viewer), expectVideo(viewer)]);
  // 切断中の親の状態の変化と、子の操作は、復帰後に反映される。
  await parent.getByRole("button", { name: "電話を着信" }).click();
  await viewer.getByRole("slider").fill("40");
  signaling.blocked = false;
  await expect(viewer.getByText("サーバーとの接続が切れました")).toBeHidden();
  expect(signaling.sent.filter((m) => m.type === "call.resume")).toHaveLength(1);
  await expect(viewer.getByText("相手は電話の通話中です")).toBeVisible();
  await expect(parent.locator("#volume")).toHaveText("40");

  const answers = () => signaling.sent.filter((m) => m.type === "rtc.answer").length;
  const before = answers();
  await parent.getByRole("button", { name: "ICE restart" }).click();
  await expect.poll(answers).toBeGreaterThan(before);
  await expectInCall(viewer, parent);
  await Promise.all([expectAudio(viewer), expectAudio(parent), expectVideo(viewer)]);
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});

test("継続の確認に応答すると、通話を続ける", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);

  // 60分後の通知を再現する。時間の計測はサーバーの単体テストで確認する。
  const callId = signaling.sent.find((m) => m.type === "rtc.answer")!.callId;
  signaling.route!.send(JSON.stringify({ v: 1, type: "call.confirm", callId, timeoutSeconds: 60 }));
  const dialog = viewer.getByRole("dialog", { name: "通話を続けますか" });
  await expect(dialog).toBeVisible();
  await viewer.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "続ける" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => signaling.sent.filter((m) => m.type === "call.continue")).toEqual([{ v: 1, type: "call.continue", callId }]);
  await viewer.getByRole("button", { name: "終了" }).click();
  await close();
});

test("通話中に閲覧ページを開き直しても、親の操作なしで再び接続する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  viewer.on("dialog", (dialog) => void dialog.accept());
  await viewer.reload();
  await viewer.getByRole("button", { name: "待機する" }).click();
  await expectInCall(viewer, parent);
  await Promise.all([expectAudio(viewer), expectAudio(parent)]);
  await viewer.getByRole("button", { name: "終了" }).click();
  await close();
});

for (const { name, reopenWhile, serverNotices } of [
  { name: "子の WebSocket の復帰後", reopenWhile: "resumed", serverNotices: true },
  { name: "子の WebSocket の切断中", reopenWhile: "disconnected", serverNotices: true },
  { name: "子の WebSocket の切断をサーバーが検知する前", reopenWhile: "disconnected", serverNotices: false },
]) {
  test(`${name}に親がアプリを開き直しても、子の操作なしで再び接続する`, async ({ browser }) => {
    const { viewer, parent, close } = await openPages(browser);
    const signaling = await interceptSignaling(viewer);
    await pairByApi(viewer, parent);
    await startStandby(viewer);
    await parent.getByRole("button", { name: "アプリを開く" }).click();
    await expectInCall(viewer, parent);

    const banner = viewer.getByText("サーバーとの接続が切れました");
    const restore = async () => {
      signaling.blocked = false;
      await expect.poll(() => signaling.sent.filter((m) => m.type === "call.resume").length).toBe(1);
    };
    await signaling.disconnect({ serverNotices });
    await expect(banner).toBeVisible();
    if (reopenWhile === "resumed") {
      await restore();
      await expect(banner).toBeHidden();
    }
    await parent.reload();
    await parent.getByRole("button", { name: "アプリを開く" }).click();
    await expect(parent.getByRole("status")).toHaveText(
      serverNotices && reopenWhile === "disconnected" ? "太郎さんの準備を待っています" : /接続しています|つながっています/,
    );
    if (reopenWhile === "disconnected") await restore();

    await expectInCall(viewer, parent);
    await Promise.all([expectAudio(viewer), expectAudio(parent)]);
    await viewer.getByRole("button", { name: "終了" }).click();
    await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
    await close();
  });
}

test("待機中の切断をサーバーが検知する前に親がアプリを開いても、閲覧ページが再接続すると自動で接続する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await signaling.disconnect({ serverNotices: false });
  await expect(viewer.getByRole("heading", { name: "サーバーに接続しています" })).toBeVisible();
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  // 通話は、切断をサーバーが検知していない古い接続に割り当てられる。
  await expect(parent.getByRole("button", { name: "終了" })).toBeEnabled();

  signaling.blocked = false;
  await expectInCall(viewer, parent);
  // サーバーは、通話の開始後に最初に届くメッセージで、ページが動作していることを確認する。
  expect(signaling.sent.find((m) => m.callId)?.type).toBe("audio.state");
  await Promise.all([expectAudio(viewer), expectAudio(parent)]);
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});

test("相手の端末で不足している設定を、通話中の画面と端末の一覧に表示する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await viewer.reload();
  const list = viewer.locator("#devices");
  await expect(list).toContainText("まだ接続していません");
  await expect(list).not.toContainText("設定が不足しています");

  await parent.getByLabel("重ねて表示").check();
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  const warnings = viewer.locator("#warnings li");
  await expect(warnings).toHaveText([/確認画面を自動で表示できません.*許可してください/]);

  // 通話中に設定を変更すると、表示に反映する。子の WebSocket の切断中の変更も、復帰後に反映する。
  await parent.getByLabel("マイク").check();
  await expect(warnings).toHaveText([/相手の声が聞こえません/, /確認画面を自動で表示できません/]);
  await signaling.disconnect();
  await expect(viewer.getByText("サーバーとの接続が切れました")).toBeVisible();
  await parent.getByLabel("マイク").uncheck();
  await parent.getByLabel("重ねて表示").uncheck();
  await parent.getByLabel("使用していないアプリの制限").check();
  signaling.blocked = false;
  await expect(warnings).toHaveText([/数か月使用しないと/]);

  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(list).toContainText("最後に接続した時点で次の設定が不足しています");
  await expect(list.getByRole("listitem").filter({ hasText: "数か月使用しないと" }).last()).toBeVisible();
  await parent.getByLabel("使用していないアプリの制限").uncheck();
  await expect(async () => {
    await viewer.reload();
    await expect(list).toContainText("最後の接続", { timeout: 1000 });
    await expect(list).not.toContainText("設定が不足しています", { timeout: 1000 });
  }).toPass();
  await close();
});

test("ページの処理が長時間停止した後に再開しても、待機と通話を継続する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await viewer.clock.install();
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  // スマートフォンでほかのアプリに切り替えた場合などの、処理の停止を再現する。
  await viewer.clock.fastForward("05:00");
  await expect.poll(() => signaling.connections).toBe(2);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await parent.getByRole("button", { name: "開始" }).click();
  await expectVideo(viewer);

  await viewer.clock.fastForward("02:00");
  await expect.poll(() => signaling.sent.filter((m) => m.type === "call.resume").length).toBe(1);
  await expect(viewer.getByText("サーバーとの接続が切れました")).toBeHidden();
  await expectInCall(viewer, parent);
  await Promise.all([expectAudio(viewer), expectAudio(parent), expectVideo(viewer)]);
  await expect(parent.locator("#end-reason")).toHaveText("なし");
  // 復帰後も、相手への依頼が届く。
  await parent.getByRole("button", { name: "画面をロック" }).click();
  await viewer.getByRole("button", { name: "画面共有の再開を依頼する" }).click();
  await expect(parent.getByRole("status")).toHaveText("画面共有の確認画面を表示しています");
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});

test("子の回線が60秒間切断されると、マイクを停止して終了し、待機すると再び接続する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await viewer.clock.install();
  await viewer.addInitScript(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints);
      Object.assign(window, { microphone: stream.getAudioTracks()[0] });
      return stream;
    };
  });
  const microphone = () =>
    viewer.evaluate(() => (window as unknown as { microphone: MediaStreamTrack }).microphone.readyState);
  await parent.addInitScript(() => {
    const Original = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Original {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        Object.assign(window, { peerConnection: this });
      }
    };
  });
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);

  // WebRTC と WebSocket の両方を切断する。サーバーと親は切断を検知しない。
  await signaling.disconnect({ serverNotices: false });
  await parent.evaluate(() => (window as unknown as { peerConnection: RTCPeerConnection }).peerConnection.close());
  await expect(viewer.getByText("接続が切れました。自動で再接続しています。")).toBeVisible();
  expect(await microphone()).toBe("live");
  await viewer.clock.fastForward("01:00");
  await expect(viewer.getByText("接続が60秒以上切れたため、終了しました。")).toBeVisible();
  expect(await microphone()).toBe("ended");

  // サーバー側の古い接続が切断されると、待機した子と自動で接続する。
  signaling.blocked = false;
  await viewer.getByRole("button", { name: "待機する" }).click();
  await signaling.staleServer!.close({ code: 1000 });
  await expectInCall(viewer, parent);
  await Promise.all([expectAudio(viewer), expectAudio(parent)]);
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});

test("音量の操作中は端末の値を反映せず、操作の後は実際の音量を表示する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  const { callId } = signaling.sent.find((m) => m.callId)!;
  /** 端末の音量ボタンなどで、音量が変更された場合の通知 */
  const notify = (volume: number) =>
    signaling.route!.send(JSON.stringify({
      v: 1, type: "audio.state", callId, muted: false, micSilenced: false, inPhoneCall: false, volume,
    }));
  const value = viewer.locator("#volume-value");
  const slider = viewer.getByRole("slider");
  await expect(value).toHaveText("70%");

  // 操作の後も、スライダーにはフォーカスが残る。
  await slider.focus();
  for (let i = 0; i < 3; i++) await viewer.keyboard.press("ArrowRight");
  await expect(parent.locator("#volume")).toHaveText("85");
  await expect(value).toHaveText("85%");
  await viewer.waitForTimeout(600);
  notify(43);
  await expect(value).toHaveText("43%");

  // ドラッグ中は、操作している値を表示し続ける。
  const box = (await slider.boundingBox())!;
  const [y, left, right] = [box.y + box.height / 2, box.x + box.width * 0.2, box.x + box.width * 0.6];
  await viewer.mouse.move(left, y);
  await viewer.mouse.down();
  await viewer.mouse.move(right, y);
  const dragged = await value.textContent();
  expect(dragged).not.toBe("43%");
  notify(30);
  await viewer.waitForTimeout(700);
  await expect(value).toHaveText(dragged!);
  await viewer.mouse.up();
  await expect(parent.locator("#volume")).toHaveText(dragged!.replace("%", ""));
  await viewer.waitForTimeout(600);
  notify(57);
  await expect(value).toHaveText("57%");
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});

test("マイクが取り外されると警告し、別のマイクが接続されると再開する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await viewer.addInitScript(() => {
    const { mediaDevices } = navigator;
    const getUserMedia = mediaDevices.getUserMedia.bind(mediaDevices);
    let microphone: MediaStreamTrack;
    let available = true;
    mediaDevices.getUserMedia = async (constraints) => {
      if (!available) throw new DOMException("", "NotFoundError");
      const stream = await getUserMedia(constraints);
      microphone = stream.getAudioTracks()[0]!;
      return stream;
    };
    Object.assign(window, {
      unplug: () => {
        available = false;
        microphone.stop();
        microphone.dispatchEvent(new Event("ended"));
      },
      plug: () => {
        available = true;
        mediaDevices.dispatchEvent(new Event("devicechange"));
      },
    });
  });
  const change = (action: "plug" | "unplug") =>
    viewer.evaluate((name) => (window as unknown as Record<string, () => void>)[name]!(), action);
  const warning = viewer.getByText("マイクを使用できないため、相手に声が届きません。").filter({ visible: true });
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await change("unplug");
  await expect(warning).toBeVisible();
  await change("plug");
  await expect(warning).toBeHidden();

  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await expectAudio(parent);
  await change("unplug");
  await expect(warning).toBeVisible();
  await expectSilence(parent);
  await expectAudio(viewer);
  await change("plug");
  await expect(warning).toBeHidden();
  await expectAudio(parent);
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});

test("通話中にログインの有効期限が切れた場合も案内を表示し、再接続できると消す", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const signaling = await interceptSignaling(viewer);
  await pairByApi(viewer, parent);
  await startStandby(viewer);
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await parent.getByRole("button", { name: "開始" }).click();
  await expectVideo(viewer);

  await viewer.route("**/api/viewer/devices", (route) =>
    route.fulfill({ status: 302, headers: { Location: "https://team.cloudflareaccess.com/cdn-cgi/access/login" } }));
  await signaling.disconnect();
  const message = viewer.getByText("ログインの有効期限が切れました。通話は続いていますが、再読み込みすると終了します。");
  await expect(message).toBeInViewport();
  await expect(viewer.getByRole("button", { name: "終了" })).toBeInViewport({ ratio: 1 });
  await Promise.all([expectAudio(viewer), expectVideo(viewer)]);
  await viewer.unroute("**/api/viewer/devices");
  signaling.blocked = false;
  await expect(message).toBeHidden();
  await viewer.getByRole("button", { name: "終了" }).click();
  await expect(parent.locator("#end-reason")).toHaveText("ended_by_viewer");
  await close();
});
