import { defineConfig } from "@playwright/test";
import { chromeOptions } from "./scripts/chrome-options.ts";

const site = Boolean(process.env.RADIX_SITE);
const external =
  process.env.RADIX_BASE ?? (site ? "http://localhost:8002" : undefined);
const base = external ?? `http://127.0.0.1:${process.env.SERVER_PORT}`;
const chrome = {
  viewport: { width: 960, height: 600 },
  launchOptions: {
    ...chromeOptions,
    args: [...chromeOptions.args, "--autoplay-policy=no-user-gesture-required"],
  },
};

export default defineConfig({
  testDir: "test/e2e",
  workers: 1,
  timeout: 240_000,
  reporter: "list",
  use: { baseURL: `${base}/${site ? "examples" : "build/examples"}/` },
  projects: [
    { name: "webgpu", use: chrome },
    { name: "webgpu-gl", use: chrome },
  ],
  webServer: external
    ? undefined
    : {
        command: `npx http-server . -a 127.0.0.1 -p ${process.env.RADIX_PORT ?? 0} --cors -c-1`,
        wait: { stdout: /http:\/\/127\.0\.0\.1:.*?(?<server_port>\d{4,})/ },
        reuseExistingServer: false,
      },
});
