import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const dev = mode === "dev";
  return {
    build: {
      // 親役のテストページは開発用の成果物だけに含める。本番の dist には出力しない。
      outDir: dev ? "dist-dev" : "dist",
      emptyOutDir: true,
      target: "es2022",
      // 成果物に含めたライブラリの著作権表示を、一緒に配信する。
      license: { fileName: "licenses.md" },
      rolldownOptions: { input: dev ? ["index.html", "test-page/parent.html"] : ["index.html"] },
    },
  };
});
