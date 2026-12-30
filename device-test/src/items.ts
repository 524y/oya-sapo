import { checkAudio, checkEnding, checkVideo, connect, share, showsSetup, type Context } from "./flow.ts";
import { APP, findConsentButton, findElements, findOverlay, type UiElement } from "./ui.ts";
import { VIEWER_NAME } from "./viewer.ts";
import { sleep, waitFor } from "./wait.ts";

export type Status = "成功" | "失敗" | "要確認" | "未実行";
/** 失敗した場合は、例外を発生させる。 */
export interface Outcome { status: Exclude<Status, "失敗">; notes: string[] }

/** 確認表(docs/device-test.md)の1項目 */
export interface Item {
  id: string;
  title: string;
  run(context: Context): Promise<Outcome>;
}

const success = (...notes: string[]): Outcome => ({ status: "成功", notes });
const needsHuman = (...notes: string[]): Outcome => ({ status: "要確認", notes });
const notRun = (...notes: string[]): Outcome => ({ status: "未実行", notes });

const isEditText = ({ className }: UiElement) => className.endsWith("EditText");

async function openAppAndRead({ device, signal }: Context): Promise<UiElement[]> {
  await device.openApp();
  await waitFor("アプリの表示", { timeout: 30_000, signal }, () => device.isAppInForeground());
  await sleep(2_000, signal);
  return (await device.elements()).filter(({ packageName }) => packageName === APP);
}

async function runSetup(context: Context): Promise<Outcome> {
  const { device, sdk, signal, askHuman } = context;
  if (context.permissionsGranted) {
    return notRun("--grant-permissions によって adb で許可したため、案内と設定画面の操作は確認していない。人が確認する");
  }
  const shown = showsSetup(await openAppAndRead(context));
  if (shown) {
    askHuman("端末で「はじめの設定」の案内に沿って設定し、「端末の登録」の画面まで進めてください(20分以内)。案内の文言と、設定画面の項目名が一致するかを確認してください");
    await waitFor("初期設定の完了", { timeout: 1_200_000, interval: 5_000, signal }, async () =>
      // 設定画面を操作している間は、操作の妨げにならないように、画面の要素を取得しない。
      (await device.isAppInForeground()) && !showsSetup(await device.elements()));
  }
  const states = await device.permissions(sdk);
  return needsHuman(
    shown ? "案内が完了した" : "案内は完了済みのため、表示されなかった",
    `設定の状態: ${states.map(({ name, granted }) => `${name} ${granted ? "許可済み" : "不足"}`).join("、")}`,
    "人が確認する内容: 案内の文言と、実際の設定画面の項目名が一致すること",
  );
}

async function pair(context: Context): Promise<Outcome> {
  const { device, viewer, signal } = context;
  await viewer.idle();
  const elements = await openAppAndRead(context);
  if (showsSetup(elements)) throw new Error("「はじめの設定」が完了していません。先に 1-1 を行ってください");
  if (!elements.some(isEditText)) {
    if (!context.rePair) {
      return notRun("端末は登録済みである。現在の登録を上書きして確認する場合は、--re-pair を指定する");
    }
    // 状態の表示を長押しすると、設定が開く。
    const status = elements.filter(({ label }) => label).sort((a, b) => b.label.length - a.label.length)[0];
    if (!status) throw new Error("アプリの状態の表示が見つかりません");
    await device.longPress(status);
    await device.tap(await device.waitForElement("「登録し直す」", (found) => findElements(found, "登録し直す")[0], 20_000));
  }
  // 上から順に、ペアリングコードと端末名の入力欄
  const fields = async () => {
    const found = (await device.elements()).filter((element) => element.packageName === APP && isEditText(element))
      .sort((a, b) => a.bounds.top - b.bounds.top);
    return found.length === 2 && { code: found[0]!, name: found[1]! };
  };
  const input = () => waitFor("ペアリングコードと端末名の入力欄", { timeout: 20_000, signal }, fields);

  const code = await viewer.issuePairingCode();
  await device.tap((await input()).code);
  await device.type(code);
  await device.hideKeyboard();
  await device.tap((await input()).name);
  const typed = (await device.info()).name.replace(/[^A-Za-z0-9]+/g, "-");
  await device.type(typed);
  await device.hideKeyboard();
  const entered = await input();
  if (entered.code.label.replace(/\D/g, "") !== code) throw new Error("ペアリングコードを正しく入力できませんでした");
  // 日本語のキーボードでは、入力した文字がかなに変換される場合があるため、表示された文字を端末名とする。
  const name = entered.name.label.trim();
  if (!name) throw new Error("端末名を入力できませんでした");
  await device.tap(await device.waitForElement("「登録する」", (found) =>
    findElements(found, "登録する").find(({ enabled }) => enabled), 20_000));
  const { message, devices } = await viewer.waitForPairing();
  if (!message.includes(`「${name}」`) || !devices.includes(name)) {
    throw new Error(`閲覧ページに、入力した端末名が表示されません: 入力 ${name}、表示 ${message}`);
  }
  await waitFor("アプリの登録の画面が閉じること", { timeout: 20_000, signal }, async () => !(await device.elements()).some(isEditText));
  return success(
    `閲覧ページの一覧に「${name}」が表示された`,
    ...(name === typed ? [] : [`端末名は、adb で入力した「${typed}」と異なる。端末のキーボードによる変換、または入力の遅れが考えられる`]),
  );
}

async function connectAutomatically(context: Context): Promise<Outcome> {
  const { device, viewer } = context;
  const note = await connect(context);
  await checkAudio(context);
  await viewer.waitForState("確認画面の表示の通知", 30_000, ({ screenOff }) => screenOff?.includes("確認画面を表示しています") ?? false);
  const button = await device.waitForElement("画面共有の確認画面", (elements) => findConsentButton(elements, "allow"));
  return success(note, `確認画面が表示された(ボタンの名前: ${button.label})`);
}

async function talk(context: Context, instruction: string): Promise<Outcome> {
  if (!context.realMic) {
    return needsHuman(`人が確認する内容: ${instruction}`, "通話は開始していない。--real-mic を指定するか、通常の Chrome で閲覧ページを開いて確認する");
  }
  await share(context);
  context.askHuman(`2分間、次の内容を確認してください: ${instruction}`);
  await sleep(120_000, context.signal);
  await checkAudio(context);
  return needsHuman(`人が確認する内容: ${instruction}`, "PC のマイクを使用して、2分間通話した");
}

async function allowScreen(context: Context): Promise<Outcome> {
  const { device } = context;
  await share(context);
  await waitFor("アプリの背面への移動", { timeout: 20_000, signal: context.signal }, async () => !(await device.isAppInForeground()));
  const overlay = findOverlay(await device.elements());
  if (!overlay) throw new Error("画面端の「終了」ボタンが表示されていません");
  if (overlay.name !== `${VIEWER_NAME}さん`) throw new Error(`画面端に表示された名前が異なります: ${overlay.name}`);
  return success("アプリが背面に移動した", `画面端に「${overlay.name}」と「終了」が表示された`, await checkVideo(context, "ホーム画面"));
}

async function browseScreens(context: Context): Promise<Outcome> {
  const { device, viewer, resultPath } = context;
  await share(context);
  const notes: string[] = [];
  const files: string[] = [];
  const check = async (place: string, file: string) => {
    notes.push(await checkVideo(context, place));
    await viewer.screenshot(resultPath(file));
    files.push(file);
  };
  await device.key("HOME");
  await check("ホーム画面", "1-7-home.png");
  await device.openSettings();
  await check("設定アプリ", "1-7-settings.png");
  if (!(await device.hasCallNotification())) throw new Error("設定アプリの表示中に、通話中の通知がありません");
  notes.push(`設定アプリの表示中の「終了」ボタン: ${findOverlay(await device.elements()) ? "表示されている" : "OS が隠している"}。通知は表示されている`);
  return needsHuman(
    ...notes,
    `人が確認する内容: 閲覧ページの画面(${files.join("、")})で文字を読めること。ブラウザなど、ほかのアプリの表示(スクリプトは操作しない)`,
  );
}

async function rotate(context: Context): Promise<Outcome> {
  const { device, viewer, settings, signal } = context;
  await share(context);
  // ホーム画面は横向きに対応しない場合があるため、設定アプリを使用する。
  await device.openSettings();
  await settings.change("autoRotate", "0");
  const notes: string[] = [];
  for (const [rotation, landscape, name] of [["0", false, "縦向き"], ["1", true, "横向き"], ["0", false, "縦向きに戻した後"]] as const) {
    await settings.change("rotation", rotation);
    await waitFor(`端末の画面の回転(${name})`, { timeout: 15_000, signal }, async () => (await device.isLandscape()) === landscape);
    await waitFor(`閲覧ページの映像の回転(${name})`, { timeout: 20_000, signal }, async () => {
      const { width, height } = await viewer.stats();
      return width > 0 && width > height === landscape;
    });
    notes.push(await checkVideo(context, name));
  }
  return success(...notes);
}

async function endFromDevice(context: Context): Promise<Outcome> {
  const { device } = context;
  return success(...await checkEnding(context, "相手の端末で「終了」が押されました", async () =>
    device.tap(await device.waitForElement("画面端の「終了」ボタン", (elements) => findOverlay(elements)?.end, 20_000))));
}

async function endFromViewer(context: Context): Promise<Outcome> {
  return success(...await checkEnding(context, "通話を終了しました", () => context.viewer.end()));
}

export const ITEMS: Item[] = [
  { id: "1-1", title: "アプリの初期設定を行う", run: runSetup },
  { id: "1-2", title: "ペアリングコードと端末名を入力する", run: pair },
  { id: "1-3", title: "待機中にアプリを開く", run: connectAutomatically },
  { id: "1-4", title: "双方で話す", run: (context) => talk(context, "双方の声が聞こえること。親の端末のスピーカーから音が出ること") },
  { id: "1-5", title: "子の側で話し続ける", run: (context) => talk(context, "子の声が、親の端末のマイクを経由して反響しないこと") },
  { id: "1-6", title: "画面共有の確認画面で許可する", run: allowScreen },
  { id: "1-7", title: "ホーム画面、ブラウザ、設定アプリを操作する", run: browseScreens },
  { id: "1-8", title: "端末を横向き、縦向きに回転する", run: rotate },
  { id: "1-9", title: "画面端の「終了」を押す", run: endFromDevice },
  { id: "1-10", title: "閲覧ページの「終了」を押す", run: endFromViewer },
];

/** 番号(1-2 など)または段階(1 など)で指定した項目を、確認表の順序で返す。 */
export function selectItems(ids: readonly string[], items: readonly Item[] = ITEMS): Item[] {
  const unknown = ids.filter((id) => !items.some((item) => item.id === id || item.id.startsWith(`${id}-`)));
  if (ids.length === 0 || unknown.length > 0) {
    throw new Error(
      `${ids.length === 0 ? "実行する番号を指定してください" : `番号が正しくありません: ${unknown.join("、")}`}\n` +
      items.map(({ id, title }) => `  ${id}  ${title}`).join("\n"),
    );
  }
  return items.filter((item) => ids.some((id) => item.id === id || item.id.startsWith(`${id}-`)));
}
