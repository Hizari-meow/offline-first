import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: false,
    environment: "node",
    include: ["test/**/*.spec.ts", "test/**/*.int-spec.ts", "test/**/*.e2e-spec.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
  plugins: [
    swc.vite({
      module: { type: "es6" },
    }),
  ],
});
