import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

/** 並列に実行するテストの数。テストごとに専用のサーバーを使用する(e2e/helpers.ts を参照)。 */
const WORKERS = 3;
const FIRST_PORT = 8787;
// クラウドの開発環境にインストール済みの Chromium。ない場合は Playwright の既定のブラウザを使用する。
const preinstalled = "/opt/pw-browsers/chromium";

export default defineConfig({
  testDir: "e2e",
  workers: WORKERS,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  timeout: 45_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    trace: "off",
    launchOptions: {
      ...(existsSync(preinstalled) ? { executablePath: preinstalled } : {}),
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    },
  },
  webServer: Array.from({ length: WORKERS }, (_, i) => {
    const port = FIRST_PORT + i;
    const data = `.wrangler/e2e-${i}`;
    return {
      // 毎回、空のデータベースから開始する。
      command:
        `rm -rf ${data} && npx wrangler dev --config wrangler.dev.jsonc` +
        ` --persist-to ${data} --port ${port} --inspector-port ${9330 + i}`,
      cwd: "../worker",
      url: `http://localhost:${port}/`,
      reuseExistingServer: false,
      stdout: "ignore" as const,
      stderr: "ignore" as const,
      env: { WRANGLER_SEND_METRICS: "false" },
    };
  }),
});
