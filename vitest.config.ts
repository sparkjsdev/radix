import { playwright } from "@vitest/browser-playwright";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { chromeOptions } from "./scripts/chrome-options.ts";
import { inlineWorkerVitePlugin } from "./scripts/inline-worker-plugin.ts";
import { BASE_DIR } from "./scripts/visual-global-setup.ts";

const report = Boolean(process.env.VISUAL_REPORT);

const provider = playwright({ launchOptions: chromeOptions });

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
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
          testTimeout: 30_000,
          provide: { lodProtocol: process.env.LOD_PROTOCOL ?? "" },
        },
      },
      {
        extends: true,
        test: {
          name: "cli",
          include: ["test/cli/**/*.test.ts"],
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
          globalSetup: ["scripts/visual-global-setup.ts"],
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
