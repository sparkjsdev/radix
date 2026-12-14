import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { inlineWorkerVitePlugin } from "./scripts/inline-worker-plugin.mjs";

export default defineConfig({
  // The package's exports point at dist/: tsconfig.json's paths load src/ instead
  resolve: { tsconfigPaths: true },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        extends: true,
        plugins: [inlineWorkerVitePlugin()],
        test: {
          name: "browser",
          include: ["test/browser/**/*.test.ts"],
          // The test files share one GPU
          fileParallelism: false,
          testTimeout: 60_000,
          browser: {
            enabled: true,
            // The installed Chrome, whose WebGPU runs on the machine's GPU
            provider: playwright({
              launchOptions: {
                channel: "chrome",
                args: ["--enable-unsafe-webgpu"],
              },
            }),
            headless: true,
            // The tests draw into render targets, so the page shows nothing
            screenshotFailures: false,
            instances: [
              {
                browser: "chromium",
                name: "webgpu",
                provide: { backend: "webgpu" },
              },
              {
                browser: "chromium",
                name: "webgpu-gl",
                provide: { backend: "webgpu-gl" },
              },
            ],
          },
        },
      },
    ],
  },
});
