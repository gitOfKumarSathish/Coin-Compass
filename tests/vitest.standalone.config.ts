import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/standalone/**/*.spec.ts"],
    globalSetup: ["src/harness/globalSetup.ts"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    reporters: ["default"],
  },
});
