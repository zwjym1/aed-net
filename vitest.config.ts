import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 限制全校路网求解并发，避免多个计算密集型套件争抢 CPU 导致超时。
    maxWorkers: 2,
    include: ["tests/**/*.spec.ts"],
    exclude: ["tests/e2e/**", "node_modules/**", "dist/**"],
  },
});
