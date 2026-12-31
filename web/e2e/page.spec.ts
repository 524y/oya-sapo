import { expect } from "@playwright/test";
import { openPages, pair, pairByApi, startStandby, test } from "./helpers.ts";

test("端末名の変更と登録の解除", async ({ browser }) => {
  const { viewer, parent, errors, close } = await openPages(browser);
  await pair(viewer, parent, "変更前の名前");
  await viewer.getByRole("button", { name: "変更前の名前の名前を変更" }).click();
  await viewer.getByLabel("端末名", { exact: true }).fill("変更後の名前");
  await viewer.getByRole("button", { name: "変更する" }).click();
  const item = viewer.getByRole("listitem").filter({ hasText: "変更後の名前" });
  await expect(item).toBeVisible();

  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expect(parent.getByRole("status")).toContainText("準備を待っています");
  await item.getByRole("button", { name: "変更後の名前の登録を解除" }).click();
  await viewer.getByRole("button", { name: "登録を解除する" }).click();
  await expect(item).toBeHidden();
  expect(errors).toEqual([]);
  await close();
});

test("幅が 360px の画面でも、ボタンを折り返さずに1行に並べる", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser, { viewport: { width: 360, height: 740 } });
  await pairByApi(viewer, parent, "母のスマホ");
  await expect(viewer.getByRole("button", { name: "母のスマホで待機する" })).toBeVisible();
  const groups = await viewer.locator(".actions").evaluateAll((elements) =>
    elements.map((element) => [...element.children].map((child) => child.getBoundingClientRect().top)));
  expect(groups.map((tops) => tops.length)).toEqual([2, 3]);
  for (const tops of groups) expect(new Set(tops).size).toBe(1);
  expect(await viewer.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await close();
});

test("ペアリングの画面を閉じると、登録後の接続の状態を一覧に反映する", async ({ browser }) => {
  const { viewer, parent, close } = await openPages(browser);
  await viewer.goto("/");
  await parent.goto("/test-page/parent");
  const item = viewer.locator("#devices > li").filter({ hasText: "一覧の確認用の端末" });
  await viewer.getByRole("button", { name: "端末を追加" }).click();
  const code = viewer.locator("#pairing-code");
  await expect(code).toHaveText(/^\d{4} \d{4}$/);
  await parent.getByLabel("ペアリングコード").fill((await code.textContent())!);
  await parent.getByLabel("端末名").fill("一覧の確認用の端末");
  await parent.getByRole("button", { name: "登録する" }).click();
  await expect(viewer.getByText("「一覧の確認用の端末」を登録しました。")).toBeVisible();
  await expect(item).toContainText("まだ接続していません");
  await parent.getByRole("button", { name: "アプリを開く" }).click();
  await expect(parent.getByRole("status")).toContainText("準備を待っています");
  await viewer.getByRole("button", { name: "閉じる" }).click();
  await expect(item).toContainText("最後の接続");
  await close();
});

test("アプリをダウンロードする URL を、QR コードとリンクで表示する", async ({ browser }) => {
  const { viewer, errors, close } = await openPages(browser);
  await viewer.goto("/");
  await viewer.getByRole("button", { name: "アプリの QR コード" }).click();
  const dialog = viewer.getByRole("dialog", { name: "アプリのダウンロード" });
  const url = "https://github.com/524y/oya-sapo/releases/latest/download/oya-sapo.zip";
  await expect(dialog.getByRole("link", { name: url })).toHaveAttribute("href", url);
  const qr = dialog.getByRole("img", { name: "アプリをダウンロードする URL の QR コード" });
  await expect(qr.locator("path")).toHaveAttribute("d", /^(M\d+ \d+h1v1h-1z){500,}$/);
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
  await close();
});

test("別のページで待機すると、前のページの待機を解除する", async ({ browser }) => {
  const { viewer: first, parent, close } = await openPages(browser);
  await pairByApi(first, parent);
  await startStandby(first);
  const second = await first.context().newPage();
  await second.goto("/");
  await startStandby(second);
  await expect(first.getByText("別のページで待機または通話を始めたため")).toBeVisible();
  await expect(first.getByRole("button", { name: "待機する" })).toBeEnabled();
  await expect(second.getByRole("heading", { name: "待機中" })).toBeVisible();
  await close();
});

test("マイクが許可されない場合は、対処方法を表示する", async ({ browser }) => {
  const { viewer: page, parent, close } = await openPages(browser);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError"));
  });
  await pairByApi(page, parent);
  await page.getByLabel("相手の端末に表示する名前").fill("太郎");
  await page.getByRole("button", { name: "待機する" }).click();
  await expect(page.getByText("マイクが許可されていません")).toBeVisible();
  await expect(page.getByRole("button", { name: "待機する" })).toBeEnabled();
  await close();
});

test("ログインの有効期限が切れた場合は、再読み込みを案内する", async ({ page }) => {
  // Access は、セッションが切れた要求をログイン画面へリダイレクトする。
  await page.route("**/api/viewer/devices", (route) =>
    route.fulfill({ status: 302, headers: { Location: "https://team.cloudflareaccess.com/cdn-cgi/access/login" } }));
  await page.goto("/");
  await expect(page.getByText("ログインの有効期限が切れました")).toBeVisible();
  await expect(page.getByRole("button", { name: "再読み込みしてログインする" })).toBeVisible();
});

test("セキュリティヘッダーを付けて配信する", async ({ request }) => {
  const headers = (await request.get("/")).headers();
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["permissions-policy"]).toContain("microphone=(self)");
});

test("開発サーバーは、ローカルと Android エミュレーター以外のホスト名を拒否する", async ({ request }) => {
  // 許可したホスト名では、GET に対応していないため 405 を返す。
  const status = async (host: string) =>
    (await request.get("/api/device/pair", { headers: { Host: host } })).status();
  expect(await status("localhost:8787")).toBe(405);
  expect(await status("10.0.2.2:8787")).toBe(405);
  expect(await status("example.com")).toBe(403);
});
