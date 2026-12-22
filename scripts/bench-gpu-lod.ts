// The lod matrices of npm run bench:gpu: loads the spark-lod ports (examples/spark/), and Spark's
// own streaming example when given a checkout, and times each while it streams, at rest and
// after the camera turned around
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";

export interface LodRun {
  name: string;
  url: string;
  // Spark's own example, served from a checkout
  spark?: boolean;
}

// Frame times in milliseconds: median, 95th percentile and longest
type Frames = [number, number, number];

// One load of a page
interface LodLoad {
  // Seconds from the navigation to the first frame with splats, and to the
  // last .rad response before the network went quiet
  firstDraw: number;
  settled: number;
  megabytes: number;
  requests: number;
  streaming: Frames;
  still: Frames;
  // After the camera turned around
  turnSettled: number;
  turnMegabytes: number;
  turning: Frames;
  // The port's own counts (examples/spark/js/lod.ts)
  port?: {
    selected: number;
    cuts: number;
    cutMs: number;
    landMs: number;
    placed: number;
    placeMs: number;
    retired: number;
    failures: number;
  };
}

export interface LodResult {
  name: string;
  loads: LodLoad[];
  error?: string;
}

declare global {
  interface Window {
    lodFrames: number[];
    radixSparkLod?: {
      goTo(i: number): void;
      stats(): {
        selected: number;
        cuts: number;
        cutMs: number;
        totalLandMs: number;
        pages?: {
          placed: number;
          placeMs: number;
          retired: number;
          failures: number;
        };
      };
    };
    // What the Spark example is given to expose
    sparkBench: {
      camera: {
        quaternion: {
          multiply(q: unknown): void;
          clone(): { setFromAxisAngle(axis: object, angle: number): unknown };
        };
      };
    };
  }
}

export function lodRuns(
  matrix: "lod" | "lod-tune",
  server: string,
  gpus: string[],
  spark?: string,
): LodRun[] {
  const ports = `${server}/build/examples/spark`;
  const runs: LodRun[] = [];
  if (matrix === "lod") {
    for (const gpu of gpus) {
      // Spark's pool of 256 pages, and its budget for the device
      for (const world of ["spaceship", "coit"]) {
        runs.push({
          name: `${world}-${gpu}`,
          url: `${ports}/streaming-lod/index.html?world=${world}&pages=256&gpu=${gpu}`,
        });
      }
      runs.push({
        name: `multi-${gpu}`,
        url: `${ports}/multi-lod/index.html?gpu=${gpu}`,
      });
    }
    if (spark) {
      for (const [name, world] of [
        ["spaceship", "Cozy Spaceship"],
        ["coit", "Coit Tower, SF"],
      ]) {
        runs.push({
          name: `spark-${name}`,
          url: `http://spark.bench/examples/streaming-lod/index.html?world=${encodeURIComponent(world)}`,
          spark: true,
        });
      }
    }
    return runs;
  }
  const world = `${ports}/streaming-lod/index.html?world=coit&pages=256&gpu=${gpus[0]}`;
  runs.push({ name: "defaults", url: world });
  for (const [key, settings] of [
    ["reserve", [2, 32]],
    ["window", [3, 12]],
    ["placeLimit", [2, 16]],
  ] as const) {
    for (const value of settings) {
      runs.push({ name: `${key}-${value}`, url: `${world}&${key}=${value}` });
    }
  }
  return runs;
}

const quantiles = (values: number[]): Frames => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return [at(0.5), at(0.95), sorted.at(-1) ?? 0];
};

// The luma spread of a PNG, decoded on a page of its own
async function lumaSpread(helper: Page, png: Buffer) {
  return helper.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${b64}`)).blob(),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < data.length; i += 4) {
      const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sum += y;
      squares += y * y;
    }
    const n = data.length / 4;
    return Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2));
  }, png.toString("base64"));
}

// Spark's example as it is, with its camera exposed, and its vendor folder
// served from the checkout's node_modules
async function routeSpark(context: BrowserContext, checkout: string) {
  const root = path.resolve(checkout);
  await context.route("http://spark.bench/**", async (route) => {
    const url = new URL(route.request().url());
    const file = decodeURIComponent(url.pathname)
      .replace(/^\/examples\/js\/vendor\//, "/node_modules/")
      .replace(/^\//, "");
    if (file !== "examples/streaming-lod/index.html") {
      await route.fulfill({ path: path.join(root, file) });
      return;
    }
    const html = await readFile(path.join(root, file), "utf8");
    await route.fulfill({
      contentType: "text/html",
      body: html
        .replace(
          /const initialWorld = "[^"]*";/,
          `const initialWorld = ${JSON.stringify(url.searchParams.get("world"))};`,
        )
        .replace(
          /(\n\s*<\/script>\s*<\/body>)/,
          "\n    Object.assign(window, { sparkBench: { camera, spark } });$1",
        ),
    });
  });
}

async function load(
  browser: Browser,
  helper: Page,
  run: LodRun,
  shot: string,
  spark?: string,
): Promise<LodLoad> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const page = await context.newPage();
  page.on("pageerror", (error) =>
    console.log(`  page error: ${error.message}`),
  );
  if (run.spark && spark) {
    await routeSpark(context, spark);
  }

  // The .rad requests of the page and its workers
  const net = { inflight: 0, last: 0, count: 0, bytes: 0 };
  const isRad = (url: string) => /\.radc?([?#]|$)/.test(url);
  context.on("request", (request) => {
    if (isRad(request.url())) {
      net.inflight += 1;
      net.count += 1;
    }
  });
  const ended = (request: { url(): string }) => {
    if (isRad(request.url())) {
      net.inflight -= 1;
      net.last = Date.now();
    }
  };
  context.on("requestfailed", ended);
  context.on("requestfinished", (request) => {
    ended(request);
    if (isRad(request.url())) {
      void request
        .sizes()
        .then((sizes) => (net.bytes += sizes.responseBodySize))
        .catch(() => {});
    }
  });
  await page.addInitScript(() => {
    const frames: number[] = [];
    let last = 0;
    const tick = (time: number) => {
      if (last) {
        frames.push(time - last);
      }
      last = time;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.lodFrames = frames;
  });
  const frameCount = () => page.evaluate(() => window.lodFrames.length);
  const framesFrom = (from: number, to: number) =>
    page.evaluate(([a, b]) => window.lodFrames.slice(a, b), [from, to]);
  const quiet = async (since: number, timeoutMs = 240_000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await page.waitForTimeout(100);
      const idle = Date.now() - Math.max(net.last, since);
      if (net.inflight === 0 && idle > 2000) {
        return;
      }
    }
    throw new Error(`${run.name}: the network did not go quiet`);
  };

  try {
    const start = Date.now();
    await page.goto(run.url);
    await page.addStyleTag({
      content: "body > :not(canvas) { visibility: hidden !important; }",
    });
    let firstDraw = 0;
    while (!firstDraw) {
      if (Date.now() - start > 180_000) {
        throw new Error(`${run.name}: nothing drawn in 3 minutes`);
      }
      const png = await page.locator("canvas").first().screenshot();
      if ((await lumaSpread(helper, png)) > 4) {
        firstDraw = Date.now() - start;
      } else {
        await page.waitForTimeout(50);
      }
    }
    const drawn = await frameCount();
    await quiet(start);
    const settled = net.last - start;
    const loaded = await frameCount();
    const megabytes = net.bytes / 2 ** 20;
    const requests = net.count;
    await page.waitForTimeout(1500);
    const rested = await frameCount();

    const turnStart = Date.now();
    if (run.spark) {
      await page.evaluate(() => {
        const { quaternion } = window.sparkBench.camera;
        quaternion.multiply(
          quaternion.clone().setFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI),
        );
      });
    } else {
      await page.evaluate(() => window.radixSparkLod!.goTo(1));
    }
    await quiet(turnStart);
    const turned = await frameCount();
    const port = run.spark
      ? undefined
      : await page.evaluate(() => {
          const s = window.radixSparkLod!.stats();
          const placed = s.pages?.placed ?? 0;
          return {
            selected: s.selected,
            cuts: s.cuts,
            cutMs: s.cutMs,
            landMs: s.totalLandMs / Math.max(1, s.cuts),
            placed,
            placeMs: (s.pages?.placeMs ?? 0) / Math.max(1, placed),
            retired: s.pages?.retired ?? 0,
            failures: s.pages?.failures ?? 0,
          };
        });
    await page.screenshot({ path: shot });
    return {
      firstDraw: firstDraw / 1000,
      settled: settled / 1000,
      megabytes,
      requests,
      streaming: quantiles(await framesFrom(drawn, loaded)),
      still: quantiles(await framesFrom(loaded, rested)),
      turnSettled: Math.max(0, net.last - turnStart) / 1000,
      turnMegabytes: net.bytes / 2 ** 20 - megabytes,
      turning: quantiles(await framesFrom(rested, turned)),
      port,
    };
  } finally {
    await context.close();
  }
}

const fmt = (value: number | undefined, digits = 2) =>
  value === undefined || Number.isNaN(value) ? "" : value.toFixed(digits);

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = (sorted.length - 1) / 2;
  return (sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2;
};

// Each page is loaded anew every round, the pages taking turns
export async function timeLod(
  browser: Browser,
  runs: LodRun[],
  { rounds, shots, spark }: { rounds: number; shots: string; spark?: string },
) {
  const results: LodResult[] = runs.map(({ name }) => ({ name, loads: [] }));
  const helper = await browser.newPage();
  for (let round = 0; round < rounds; round += 1) {
    for (const [i, run] of runs.entries()) {
      const result = results[i];
      if (result.error) {
        continue;
      }
      process.stdout.write(`${run.name} (${round + 1} of ${rounds}) ... `);
      try {
        const loaded = await load(
          browser,
          helper,
          run,
          path.join(shots, `${run.name}.png`),
          spark,
        );
        result.loads.push(loaded);
        console.log(
          `first draw ${fmt(loaded.firstDraw)} s, settled ${fmt(loaded.settled)} s`,
        );
      } catch (error) {
        result.error = (error as Error).message.split("\n")[0];
        console.log(`FAILED: ${result.error}`);
      }
    }
  }
  return results;
}

export function lodReport(results: LodResult[]) {
  const lines = [
    "Each value is the median of a page's loads, and a range is the least and the most of them.",
    "",
    "| run | loads | first draw s (range) | settled s (range) | fetched MB (requests) | frame ms streaming: median / p95 / longest | at rest | turned: settled s (range) | fetched MB | frame ms | cuts | cut ms | objects ms / cut | upload ms / chunk | chunks placed (retired) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const { name, loads, error } of results) {
    if (loads.length === 0) {
      lines.push(
        `| ${name} | 0 | FAILED: ${error?.slice(0, 80)} | | | | | | | | | | | | |`,
      );
      continue;
    }
    const mid = (value: (load: LodLoad) => number | undefined, digits = 2) =>
      fmt(median(loads.map((each) => value(each) ?? NaN)), digits);
    const range = (value: (load: LodLoad) => number) => {
      const values = loads.map(value);
      return `${fmt(median(values))} (${fmt(Math.min(...values))} to ${fmt(Math.max(...values))})`;
    };
    const frames = (value: (load: LodLoad) => Frames) =>
      [0, 1, 2].map((i) => mid((each) => value(each)[i], 1)).join(" / ");
    const port = loads[0].port !== undefined;
    lines.push(
      `| ${name} | ${loads.length}${error ? ", then failed" : ""} | ${range((l) => l.firstDraw)} | ${range((l) => l.settled)} | ${mid((l) => l.megabytes, 0)} (${mid((l) => l.requests, 0)}) | ${frames((l) => l.streaming)} | ${frames((l) => l.still)} | ${range((l) => l.turnSettled)} | ${mid((l) => l.turnMegabytes, 0)} | ${frames((l) => l.turning)} | ${port ? mid((l) => l.port?.cuts, 0) : ""} | ${mid((l) => l.port?.cutMs, 1)} | ${mid((l) => l.port?.landMs)} | ${mid((l) => l.port?.placeMs)} | ${port ? `${mid((l) => l.port?.placed, 0)} (${mid((l) => l.port?.retired, 0)})` : ""} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
