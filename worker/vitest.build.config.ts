import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["test-build/**/*.test.ts"], testTimeout: 60_000 } });
