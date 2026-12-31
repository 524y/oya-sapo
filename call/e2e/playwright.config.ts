import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

/** 閲覧ページのテスト(8787〜)と同時に実行できるように、別のポートとデータの保存先を使用する。 */
const PORT = 8887;
const DATA = "../call/build/e2e/wrangler";
// クラウドの開発環境にインストール済みの Chromium。ない場合は Playwright の既定のブラウザを使用する。
const preinstalled = "/opt/pw-browsers/chromium";

export default defineConfig({
  testDir: ".",
  // 1つのサーバーと、固定の子のメールアドレスを使用するため、順番に実行する。
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: "../build/e2e/test-results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    launchOptions: {
      ...(existsSync(preinstalled) ? { executablePath: preinstalled } : {}),
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    },
  },
  webServer: {
    command:
      `rm -rf ${DATA} && npx wrangler dev --config wrangler.dev.jsonc --assets ../call/build/e2e/web` +
      ` --persist-to ${DATA} --port ${PORT} --inspector-port 9430`,
    cwd: "../../worker",
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "ignore",
    env: { WRANGLER_SEND_METRICS: "false" },
  },
});
