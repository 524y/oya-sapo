import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const workerDir = join(import.meta.dirname, "..");
const outdirs: string[] = [];

/** デプロイせずに、デプロイ時と同じ成果物を生成する。 */
function bundle(config: string): string {
  const outdir = mkdtempSync(join(tmpdir(), "oya-sapo-bundle-"));
  outdirs.push(outdir);
  execFileSync(
    "npx", ["wrangler", "deploy", "--dry-run", "--outdir", outdir, "--config", config],
    { cwd: workerDir, stdio: "pipe", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
  );
  return readdirSync(outdir).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(outdir, f), "utf8")).join("\n");
}

afterAll(() => {
  for (const dir of outdirs) rmSync(dir, { recursive: true, force: true });
});

describe("本番の成果物", () => {
  let production: string;
  let development: string;
  beforeAll(() => {
    production = bundle("wrangler.jsonc");
    development = bundle("wrangler.dev.jsonc");
  });

  it("開発用の認証の省略を含まない", () => {
    // 開発用の成果物で検出できることを確認してから、本番の成果物を検査する。
    for (const marker of ["oya-sapo-dev-auth", "oya-sapo-dev-viewer", "taro@example.com"]) {
      expect(development).toContain(marker);
      expect(production).not.toContain(marker);
    }
  });

  it("Access の JWT を検証する処理を含む", () => {
    expect(production).toContain("Cf-Access-Jwt-Assertion");
    expect(production).toContain("/cdn-cgi/access/certs");
  });

  it("本番の設定は開発用の entry point を参照しない", () => {
    const config = readFileSync(join(workerDir, "wrangler.jsonc"), "utf8");
    expect(config).toContain('"main": "src/index.ts"');
    const pkg = JSON.parse(readFileSync(join(workerDir, "package.json"), "utf8"));
    expect(pkg.scripts.deploy).toBe("wrangler deploy");
  });

  it("本番の閲覧ページに、親役のテストページを含まない", () => {
    const files = readdirSync(join(workerDir, "../web/dist"), { recursive: true }).map(String);
    expect(files).toContain("index.html");
    expect(files.filter((f) => f.includes("parent"))).toEqual([]);
  });
});
