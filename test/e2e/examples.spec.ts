// Checks in headless Chrome that each built example page and Spark port draws
//
//   npm run build
//   npm run test:e2e [-- options]
//   --project <name>      webgpu | webgpu-gl (default both)
//   --grep <regex>        the pages whose path and query match, such as "hello-world|scenes" (default all)
//   --timeout <ms>        the time each page has, from loading to its last check (default 240000)
//   --reporter=list,html  also an HTML report, with the canvas each test attaches (npx playwright show-report)
//   RADIX_BASE=<url>      the server (default one of its own)
//   RADIX_SITE=1          the static site, served by npm run preview (RADIX_BASE defaults to http://localhost:8002)
//   RADIX_PORT=<port>     its own server's port on 127.0.0.1 (default 8010)
//   RADIX_SINGLE=1        the single-file builds (npm run build:single-file) instead, without Spark ports
//   RADIX_LCC=<url>       the LCC pages' samples folder, LCC2 ones from its lcc2/ sibling (default the hosted one)
//   RADIX_SPZ=<url>       the SPZ page's samples folder (default the hosted one)
import { test as base, expect } from "@playwright/test";
import { EXAMPLES, pagesOf } from "../../examples/spark/js/examples.ts";

interface ExamplePage {
  path: string;
  query: string;
  ready: string;
  wait?: number;
  webgpuOnly?: boolean;
  check?: string;
}

const { RADIX_LCC: lccRoot, RADIX_SPZ: spzRoot } = process.env;

async function lumaSpread(b64: string) {
  const image = new Image();
  image.src = `data:image/png;base64,${b64}`;
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), {
    width: image.width,
    height: image.height,
  });
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  let sum = 0;
  let sumSquares = 0;
  const n = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += y;
    sumSquares += y * y;
  }
  return Math.sqrt(Math.max(0, sumSquares / n - (sum / n) ** 2));
}

const SPARK_READY = "window.example?.ready || window.example?.error";
const sparkPages: ExamplePage[] = EXAMPLES.filter(
  (example) => example.status === "ported" || example.status === "partial",
).flatMap((example) =>
  pagesOf(example).map((page) => ({
    path: `spark/${page}`,
    query: example.smoke?.replace(/^\?/, "") ?? "",
    ready: SPARK_READY,
    wait: example.smokeWait,
  })),
);
const radixPages: ExamplePage[] = [
  {
    path: "splats/index.html",
    query: "",
    ready: "window.radixSplats?.arrays()",
  },
  ...["seashell-v4", "sparkling-v4", "backpack-v2", "scarf-v3"].map(
    (sample) => ({
      path: "spz/index.html",
      query: `sample=${sample}${spzRoot ? `&spz=${spzRoot}` : ""}`,
      ready: "window.radixSpz?.arrays()",
    }),
  ),
  ...[
    "multi",
    "views",
    "modifiers",
    "subset",
    "offline",
    "projection",
    "gbuffer",
  ].map((scene) => ({
    path: "scenes/index.html",
    query: `scene=${scene}`,
    ready: "window.radixScenes",
  })),
  // The primer's lessons with parts, per-object data and a G-buffer pass, and a remix with a varying
  ...["module=3", "module=4", "module=6", "module=8", "remix=slice"].map(
    (query) => ({
      path: "projection-primer/index.html",
      query: `${query}&sound=0`,
      ready: "window.radixProjectionPrimer?.ready",
    }),
  ),
  {
    path: "xr/index.html",
    query: "",
    ready: "window.radixXr?.build",
  },
  {
    path: "mpm/index.html",
    query: "",
    ready: "window.radixMpm?.ready",
    webgpuOnly: true,
  },
  ...["golden-hour-bulb", "ember-flame", "halvorsen-bloom", "sakura"].map(
    (preset) => ({
      path: "fractals/index.html",
      query: `preset=${preset}&splats=500000`,
      ready: "window.radixFractals?.ready",
    }),
  ),
  {
    path: "fxedit/index.html",
    query: "",
    ready: "window.radixFxedit?.ready",
  },
  {
    path: "doom/index.html",
    query: "warp=1,1&nosound",
    ready: "window.radixDoom?.ready || window.radixDoom?.error",
  },
  {
    path: "quake/index.html",
    query: "map=start&nosound",
    ready: "window.radixQuake?.ready || window.radixQuake?.error",
  },
  // LCC scenes (hosted samples): a Portable one with 3 cells and a Quality one
  // (SH); XGRIDS' LCC2 street (.sog), a converted LCC2 scene (.spz, SH); and
  // walking on the temple's collision mesh
  ...["unreal", "sutro", "street", "sutro-spz"].map((scene) => ({
    path: "lcc/index.html",
    query: `scene=${scene}${lccRoot ? `&lcc=${lccRoot}` : ""}`,
    ready: "window.radixLcc?.ready || window.radixLcc?.error",
  })),
  {
    path: "lcc/index.html",
    query: `scene=unreal&camera=walk${lccRoot ? `&lcc=${lccRoot}` : ""}`,
    ready: "window.radixLcc?.ready || window.radixLcc?.error",
    check: "window.radixLcc.checkWalk()",
  },
];
const pages = process.env.RADIX_SINGLE
  ? radixPages.map((page) => ({
      ...page,
      path: page.path.replace(/^([^/]+)\/index\.html$/, "$1/$1.html"),
    }))
  : [...sparkPages, ...radixPages];

const test = base.extend<{ errors: void }>({
  errors: [
    async ({ page }, use, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) =>
        errors.push(`page error: ${error.message}`),
      );
      page.on(
        "console",
        (message) =>
          message.type() === "error" &&
          errors.push(`console: ${message.text().slice(0, 300)}`),
      );
      await use();
      if (errors.length > 0) {
        await testInfo.attach("errors", { body: errors.join("\n") });
      }
    },
    { auto: true },
  ],
});

for (const { path, query: search, ready, wait, webgpuOnly, check } of pages) {
  test(`${path}${search ? `?${search}` : ""}`, async ({ page }, testInfo) => {
    const gpu = testInfo.project.name;
    test.skip(webgpuOnly === true && gpu !== "webgpu", "WebGPU only");
    const query = new URLSearchParams(search);
    query.set("gpu", gpu);
    await page.goto(`${path}?${query}`);
    await page.waitForFunction(ready);
    expect(await page.evaluate("window.example?.error")).toBeFalsy();
    // WebGL2's CPU sort and reveals that start blank take a few more frames
    await page.waitForTimeout(wait ?? 1500);
    await page.evaluate(() =>
      document
        .querySelectorAll<HTMLElement>("body > :not(canvas)")
        .forEach((element) => (element.style.visibility = "hidden")),
    );
    const png = await page.locator("canvas").first().screenshot();
    await testInfo.attach("canvas", { body: png, contentType: "image/png" });
    const spread = await page.evaluate(lumaSpread, png.toString("base64"));
    expect(spread, "the canvas's luma spread").toBeGreaterThan(2);
    if (check) {
      const result = await page.evaluate<{ ok: boolean; reason: string }>(
        check,
      );
      expect(result.ok, result.reason).toBe(true);
    }
  });
}
