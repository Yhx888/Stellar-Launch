import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ["three"],
          icons: ["lucide"]
        }
      }
    }
  },
  test: {
    environment: "node",
    // 限制同时运行的百万步航程，避免争抢处理器导致正常任务超时。
    minWorkers: 1,
    maxWorkers: 4,
    // 整段航程要连续算几秒，电脑忙时会超过默认的五秒。
    testTimeout: 30_000,
    include: ["tests/**/*.test.ts"]
  }
});
