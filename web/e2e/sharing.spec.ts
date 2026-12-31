import { expect, type Browser, type Page } from "@playwright/test";
import { expectInCall, newEmail, openPages, openViewerContext, pair, pairByApi, startStandby, test } from "./helpers.ts";

/** 2人目の子の閲覧ページを開く。 */
async function openSecondViewer(browser: Browser) {
  const email = newEmail("hanako");
  const context = await openViewerContext(browser, email);
  const page = await context.newPage();
  await page.goto("/");
  return { page, email, close: () => context.close() };
}

/** 1人目の閲覧ページでコードを発行し、2人目の閲覧ページに入力する。 */
async function share(from: Page, to: Page, name: string): Promise<void> {
  await from.getByRole("button", { name: `${name}を共有` }).click();
  const code = from.locator("#pairing-code");
  await expect(code).toHaveText(/^\d{4} \d{4}$/);
  await to.getByRole("button", { name: "共有コードを入力" }).click();
  await to.getByLabel("共有コード(8桁)").fill((await code.textContent())!);
  await to.getByRole("button", { name: "追加する" }).click();
  await expect(to.getByRole("dialog")).toBeHidden();
}

test("コードで共有した端末に、2人目の子も接続できる。解除すると、解除した子だけが接続できなくなる", async ({ browser }) => {
  const { viewer, parent, errors, close } = await openPages(browser);
  const second = await openSecondViewer(browser);
  await pair(viewer, parent, "母のスマホ");
  await expect(second.page.getByText("登録済みの端末はありません")).toBeVisible();
  await expect(second.page.getByRole("button", { name: "待機する" })).toHaveCount(0);

  await share(viewer, second.page, "母のスマホ");
  await expect(viewer.getByText(`${second.email} と共有しました。`)).toBeVisible();
  await viewer.getByRole("button", { name: "閉じる" }).click();
  await expect(viewer.locator("#devices")).toContainText(`共有している人: ${second.email}`);
  await expect(second.page.locator("#devices")).toContainText("共有している人: taro-");

  await startStandby(second.page, "花子");
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(second.page, parent);
  await expect(parent.getByRole("status")).toHaveText("花子さんとつながっています");

  // 1人目が解除しても、2人目の通話は続く。
  await viewer.getByRole("button", { name: "母のスマホの登録を解除" }).click();
  await expect(viewer.getByRole("dialog")).toContainText("共有しているほかの人は、引き続き接続できます。");
  await viewer.getByRole("button", { name: "登録を解除する" }).click();
  await expect(viewer.getByText("登録済みの端末はありません")).toBeVisible();
  await expect(viewer.getByRole("button", { name: "待機する" })).toHaveCount(0);
  await expectInCall(second.page, parent);
  await second.page.getByRole("button", { name: "終了" }).click();
  await expect(second.page.locator("#devices")).not.toContainText("共有している人");
  expect(errors).toEqual([]);
  await second.close();
  await close();
});

test("共有しているほかの人の共有を解除すると、その人の通話を終了し、一覧から端末を削除する", async ({ browser }) => {
  const { viewer, parent, errors, close } = await openPages(browser);
  const second = await openSecondViewer(browser);
  await pairByApi(viewer, parent, "母のスマホ");
  await share(viewer, second.page, "母のスマホ");
  await viewer.getByRole("button", { name: "閉じる" }).click();
  await startStandby(second.page, "花子");
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(second.page, parent);

  const unshare = viewer.getByRole("button", { name: `母のスマホと${second.email}の共有を解除` });
  await unshare.click();
  await expect(viewer.getByRole("dialog")).toContainText(`「${second.email}」は、「母のスマホ」と接続できなくなります。`);
  await viewer.getByRole("button", { name: "キャンセル" }).click();
  await expectInCall(second.page, parent);
  await unshare.click();
  await viewer.getByRole("button", { name: "共有を解除する" }).click();

  await expect(second.page.getByText("端末の登録が解除されたため、終了しました。")).toBeVisible();
  await expect(second.page.getByText("登録済みの端末はありません")).toBeVisible();
  await expect(viewer.locator("#devices")).not.toContainText("共有している人");
  // 解除を操作した人は、引き続き接続できる。親のアプリが開いたままのため、「待機中」の表示を待たずに通話が始まる。
  await viewer.getByLabel("相手の端末に表示する名前").fill("太郎");
  await viewer.getByRole("button", { name: "待機する" }).click();
  await expectInCall(viewer, parent);
  expect(errors).toEqual([]);
  await second.close();
  await close();
});

test("誤った共有コードの場合は、入力画面を閉じずに理由を表示する", async ({ browser }) => {
  const second = await openSecondViewer(browser);
  await second.page.getByRole("button", { name: "共有コードを入力" }).click();
  const input = second.page.getByLabel("共有コード(8桁)");
  for (const code of ["1234", "0000 0000"]) {
    await input.fill(code);
    await second.page.getByRole("button", { name: "追加する" }).click();
    await expect(second.page.getByRole("alert").filter({ hasText: "コードが正しくないか、期限が切れています" })).toBeVisible();
  }
  await expect(input).toHaveValue("0000 0000");
  await second.close();
});

test("登録済みの端末でコードを入力すると、2人目の子を追加し、同じ端末として使用できる", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const second = await openSecondViewer(browser);
  await pair(viewer, parent, "母のスマホ");
  await second.page.getByRole("button", { name: "端末を追加" }).click();
  const code = second.page.locator("#pairing-code");
  await expect(code).toHaveText(/^\d{4} \d{4}$/);
  await parent.getByLabel("ペアリングコード").fill((await code.textContent())!);
  await parent.getByRole("button", { name: "登録する" }).click();
  await expect(second.page.getByText("「母のスマホ」を登録しました。")).toBeVisible();
  await second.page.getByRole("button", { name: "閉じる" }).click();

  // どちらの子とも、親の操作なしで接続できる。
  await startStandby(second.page, "花子");
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(second.page, parent);
  await second.page.getByRole("button", { name: "終了" }).click();
  await viewer.getByLabel("相手の端末に表示する名前").fill("太郎");
  await viewer.getByRole("button", { name: "待機する" }).click();
  await expectInCall(viewer, parent);
  await expect(parent.getByRole("status")).toHaveText("太郎さんとつながっています");
  await second.close();
  await close();
});

test("端末ごとの「待機する」で、押した端末とだけ接続する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  const otherParent = await (await browser.newContext()).newPage();
  await pairByApi(viewer, parent, "母のスマホ");
  await pair(viewer, otherParent, "父のタブレット");
  const standby = viewer.getByRole("button", { name: "母のスマホで待機する" });
  const otherStandby = viewer.getByRole("button", { name: "父のタブレットで待機する" });

  // 名前が未入力の場合は、待機を始めずに入力欄へ移動する。
  const name = viewer.getByLabel("相手の端末に表示する名前");
  await name.fill(" ");
  await standby.click();
  await expect(name).toBeFocused();
  await expect(standby).toBeEnabled();

  await name.fill("太郎");
  await standby.click();
  await expect(viewer.locator("#standby")).toContainText("「母のスマホ」でアプリを開くと");
  await expect(standby).toBeDisabled();
  await expect(otherStandby).toBeDisabled();

  // 待機していない端末とは接続しない。
  await otherParent.getByRole("button", { name: "アプリを開く" }).click();
  await expect(otherParent.getByRole("status")).toHaveText("ご家族の準備を待っています");
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expectInCall(viewer, parent);
  await viewer.getByRole("button", { name: "終了" }).click();

  // 名前は保存されているため、次に開いたときは「待機する」だけで始められる。
  await viewer.reload();
  await otherStandby.click();
  await expectInCall(viewer, otherParent);
  await otherParent.context().close();
  await close();
});

test("待機中に別のページで登録を解除すると、待機を終了して理由を表示する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await pairByApi(viewer, parent, "母のスマホ");
  await startStandby(viewer);
  const other = await viewer.context().newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "母のスマホの登録を解除" }).click();
  await other.getByRole("button", { name: "登録を解除する" }).click();
  await expect(viewer.getByText("端末の登録が解除されたため、待機を終了しました。")).toBeVisible();
  await expect(viewer.getByRole("button", { name: "待機する" })).toHaveCount(0);
  await close();
});
