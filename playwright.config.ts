import { defineConfig } from "@playwright/test";

const port = process.env.RADIX_PORT ?? "8010";
const site = Boolean(process.env.RADIX_SITE);
const external =
  process.env.RADIX_BASE ?? (site ? "http://localhost:8002" : undefined);
const base = external ?? `http://127.0.0.1:${port}`;
const chrome = {
  channel: "chrome",
  viewport: { width: 960, height: 600 },
  launchOptions: {
    args: [
      "--enable-unsafe-webgpu",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
};

export default defineConfig({
  testDir: "test/e2e",
  // The pages share one GPU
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
        command: `npx http-server . -a 127.0.0.1 -p ${port} --cors -c-1`,
        url: `${base}/build/examples/index.html`,
        reuseExistingServer: false,
      },
});
