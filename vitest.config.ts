import { playwright } from "@vitest/browser-playwright";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { inlineWorkerVitePlugin } from "./scripts/inline-worker-plugin.ts";
import { BASE_DIR } from "./test/browser/visual/global-setup.ts";

const report = Boolean(process.env.VISUAL_REPORT);

// The installed Chrome, whose WebGPU runs on the machine's GPU
const provider = playwright({
  launchOptions: {
    channel: "chrome",
    args: ["--enable-unsafe-webgpu"],
  },
});

export default defineConfig({
  // The package's exports point at dist/: tsconfig.json's paths load src/ instead
  resolve: { tsconfigPaths: true },
  test: {
    // Set only for the report, so that CI keeps Vitest's GitHub Actions reporter
    ...(report && {
      reporters: [
        "default",
        ["html", { outputDir: "build/visual-report", singleFile: true }],
      ],
    }),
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
          exclude: ["test/browser/visual/**"],
          // The test files share one GPU
          fileParallelism: false,
          testTimeout: 30_000,
          browser: {
            enabled: true,
            provider,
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
      {
        extends: true,
        plugins: [inlineWorkerVitePlugin()],
        resolve: {
          alias: { "radix-base": resolve(BASE_DIR, "src/index.ts") },
        },
        test: {
          name: "visual",
          include: ["test/browser/visual/**/*.test.ts"],
          globalSetup: ["test/browser/visual/global-setup.ts"],
          fileParallelism: false,
          testTimeout: 30_000,
          browser: {
            enabled: true,
            provider,
            headless: true,
            screenshotFailures: false,
            instances: [
              {
                browser: "chromium",
                name: "visual-webgpu",
                provide: { backend: "webgpu", report },
              },
              {
                browser: "chromium",
                name: "visual-webgpu-gl",
                provide: { backend: "webgpu-gl", report },
              },
            ],
          },
        },
      },
    ],
  },
});
