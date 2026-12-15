// Times the benchmark page (test/bench/) in headless Chrome, with WebGPU
// developer features on so that GPU timestamps are not quantized
//
//   npm run bench:gpu [-- options]
//   --label <name>      the results' name in recordings/bench/ (default <matrix>-<date and time>)
//   --matrix <name>     baseline (default) | quick | default | methods |
//                       overdraw | guard | project | debugdraw | minpx | ratio
//   --only <regex>      the runs whose names match (default all)
//   --frames <n>        frames per run (default 180)
//   --compare <label>   each screenshot's PSNR and largest channel difference against that run's
//   --headed            a visible browser
//   --help              these options
//   --matrix sort       the GPU sort alone, with
//     --counts <n,...>  splat counts (default the page's)
//     --valid <f>       the fraction of valid keys (default 0.9)
//   --matrix sh         the cost of SH per encoding, with
//     --gpu <name>      webgpu (default) | webgpu-gl
//     --frames <n>      frames per variant (default 60)
//     --rounds <n>      passes over all variants (default 3)
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright-core";
import { buildBench } from "../../scripts/build-bench.ts";
import { RADIX_DATA_URL, radixUrl } from "../../scripts/hosted-data.ts";

// What this script reads of the page's radixBench (test/bench/main.ts)
interface Part {
  wallMs: number;
  gpu: Record<string, number>;
  sorts?: number;
  readMs?: number;
  sortMs?: number;
  uploadMs?: number;
  latencyFrames?: number;
}

interface RunResult {
  splats: number;
  load: { loadMs: number };
  parts: Part[];
  overdraw?: { perPixel: number; perCoveredPixel: number };
}

interface SortOptions {
  counts?: number[];
  valid: number;
}

interface SortResult {
  backend: string;
  timestamps: boolean;
  rows: {
    count: number;
    bits: number;
    wallMs: number;
    gpu: Record<string, number>;
  }[];
}

interface ShOptions {
  url: string;
  frames: number;
  rounds: number;
}

interface ShResult {
  splats: number;
  degree: number;
  backend: string;
  timestamps: boolean;
  rows: { name: string; project: number; draw: number; wallMs: number }[];
}

declare global {
  interface Window {
    radixBench: {
      run(config: RunConfig): Promise<RunResult>;
      sortBench(options: SortOptions): Promise<SortResult>;
      shBench(options: ShOptions): Promise<ShResult>;
    };
  }
}

interface Preset {
  url: string;
  kind: "object" | "scene";
  up?: number[];
  view?: { position: number[]; target: number[] };
}

interface Config {
  mode: "gpu" | "cpu";
  method?: string;
  bits?: number;
  layout?: string;
  ratio?: number;
  size?: [number, number];
  frames?: number;
  overdraw?: boolean;
  params?: Record<string, number>;
  debugDraw?: string;
  tag?: string;
}

type RunConfig = Preset & Config;

interface FrameRun {
  name: string;
  backend: string;
  config: RunConfig;
}

interface Compare {
  psnr: number;
  maxDiff: number;
}

interface Success extends RunResult {
  name: string;
  backend: string;
  screenshot: string;
  compare?: Compare;
}

interface Failure {
  name: string;
  backend: string;
  config: RunConfig;
  error: string;
}

function readOptions() {
  try {
    return parseArgs({
      options: {
        label: { type: "string" },
        matrix: { type: "string", default: "baseline" },
        only: { type: "string" },
        frames: { type: "string" },
        compare: { type: "string" },
        headed: { type: "boolean", default: false },
        help: { type: "boolean", default: false },
        counts: { type: "string" },
        valid: { type: "string", default: "0.9" },
        gpu: { type: "string", default: "webgpu" },
        rounds: { type: "string", default: "3" },
      },
    }).values;
  } catch (error) {
    console.error(`${(error as Error).message}. --help lists the options.`);
    process.exit(1);
  }
}

const options = readOptions();
if (options.help) {
  const source = readFileSync(import.meta.filename, "utf8");
  console.log(source.match(/^(\/\/.*\n)+/)?.[0].replace(/^\/\/ ?/gm, ""));
  process.exit(0);
}

const number = (name: "frames" | "valid" | "rounds") => {
  const value = Number(options[name]);
  if (!Number.isFinite(value)) {
    throw new Error(`--${name} takes a number, not ${options[name]}`);
  }
  return value;
};
const root = path.resolve(import.meta.dirname, "../..");
const only = options.only ? new RegExp(options.only) : undefined;
const label =
  options.label ??
  `${options.matrix}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
const frames = options.frames === undefined ? undefined : number("frames");
const outDir = path.resolve("recordings/bench");

// Still views are in world space, after the flip. An "object" path orbits the
// target, a "scene" path looks all around from the camera.
const FILES: Record<string, Preset> = {
  butterfly: { url: "butterfly-ai.rdx", kind: "object" },
  // In the middle of the cave, looking along it
  ceramic: {
    url: "ceramic.rdx",
    kind: "scene",
    view: { position: [0, 0.6, -2.4], target: [0, 0.5, -5] },
  },
  // At the tower's foot; the bike by the bench, orbited as it was captured
  sutro: {
    url: "sutro-2m.rdx",
    kind: "scene",
    view: { position: [0, 1.5, -1.2], target: [0, 1.5, 0] },
  },
  bicycle: {
    url: "bicycle.rdx",
    kind: "object",
    up: [-0.015, 0.97, 0.244],
    view: { position: [-3.5, 0.9, 0], target: [0, -0.7, 0] },
  },
  // In the middle of the nave, about 2.5 above the floor, looking along it
  grace: {
    url: "grace-interior-10m.rdx",
    kind: "scene",
    view: { position: [-14, 8, -3], target: [-4, 8, -3] },
  },
};
const files = Object.keys(FILES);

const sampleUrl = (server: string, name: string) =>
  existsSync(path.join(root, "splats", name))
    ? `${server}/splats/${name}`
    : `${RADIX_DATA_URL}rdx/${name}`;

type Add = (file: string, backend: string, config: Config) => void;

// The matrices that time frames along the camera path
const FRAME_MATRICES: Partial<Record<string, (add: Add) => void>> = {
  baseline: (add) => {
    for (const file of files) {
      for (const bits of [16, 24, 32]) {
        add(file, "webgpu", { mode: "gpu", bits });
        add(file, "webgpu-gl", { mode: "cpu", bits });
      }
      for (const method of ["3dgut", "htgs", "raygs"]) {
        add(file, "webgpu", { mode: "gpu", method });
        add(file, "webgpu-gl", { mode: "cpu", method });
      }
      add(file, "webgpu", { mode: "gpu", layout: "packedSplats" });
      add(file, "webgpu", { mode: "gpu", layout: "covSplats" });
      add(file, "webgpu", { mode: "cpu" });
    }
  },
  quick: (add) => {
    for (const file of ["butterfly", "ceramic"]) {
      add(file, "webgpu", { mode: "gpu" });
      add(file, "webgpu-gl", { mode: "cpu" });
    }
  },
  default: (add) => {
    for (const file of files) {
      add(file, "webgpu", { mode: "gpu" });
      add(file, "webgpu-gl", { mode: "cpu" });
    }
  },
  methods: (add) => {
    for (const file of files) {
      for (const method of ["ewa", "3dgut", "htgs", "raygs"]) {
        add(file, "webgpu", { mode: "gpu", method });
      }
    }
  },
  overdraw: (add) => {
    for (const file of files) {
      for (const method of ["ewa", "3dgut", "htgs", "raygs"]) {
        add(file, "webgpu", {
          mode: "gpu",
          method,
          overdraw: true,
          frames: 15,
        });
      }
    }
  },
  guard: (add) => {
    for (const file of files) {
      for (const sortGuard of [0, 0.5, 0.25]) {
        add(file, "webgpu-gl", {
          mode: "cpu",
          params: { sortGuard },
          tag: `guard${sortGuard}`,
        });
      }
    }
  },
  project: (add) => {
    for (const file of ["ceramic", "bicycle", "grace"]) {
      for (const layout of ["extSplats", "packedSplats", "covSplats"]) {
        for (const method of ["ewa", "3dgut"]) {
          add(file, "webgpu", { mode: "gpu", layout, method, frames: 30 });
        }
      }
    }
  },
  debugdraw: (add) => {
    for (const file of files) {
      for (const debugDraw of [undefined, "flat", "empty"]) {
        add(file, "webgpu", {
          mode: "gpu",
          ...(debugDraw ? { debugDraw, tag: debugDraw } : {}),
        });
      }
    }
  },
  minpx: (add) => {
    for (const file of files) {
      for (const minPixelRadius of [0, 0.35, 0.5, 1]) {
        add(file, "webgpu", {
          mode: "gpu",
          params: { minPixelRadius },
          tag: `minpx${minPixelRadius}`,
        });
      }
    }
  },
  ratio: (add) => {
    for (const file of files) {
      for (const ratio of [1, 2]) {
        add(file, "webgpu", { mode: "gpu", ratio, size: [1280, 720] });
      }
    }
  },
};

// The matrices that call the page once and report what it returns
const CALLS: Partial<
  Record<
    string,
    { backend: string; time(page: Page): Promise<[object, string]> }
  >
> = {
  sort: {
    backend: "webgpu",
    async time(page) {
      const result = await page.evaluate(
        (sort) => window.radixBench.sortBench(sort),
        {
          counts: options.counts?.split(",").map(Number),
          valid: number("valid"),
        },
      );
      return [result, sortReport(result)];
    },
  },
  sh: {
    backend: options.gpu,
    async time(page) {
      const result = await page.evaluate(
        (sh) => window.radixBench.shBench(sh),
        {
          url: `${radixUrl("rdx-sh")}sutro-2m.rdx`,
          frames: frames ?? 60,
          rounds: number("rounds"),
        },
      );
      return [result, shReport(result)];
    },
  },
};

function frameRuns(build: (add: Add) => void, server: string) {
  const runs: FrameRun[] = [];
  build((file, backend, config) => {
    const { url, ...preset } = FILES[file];
    const c: RunConfig = {
      url: sampleUrl(server, url),
      frames: frames ?? 180,
      ...preset,
      ...config,
    };
    const parts = [
      file,
      backend === "webgpu" ? "wgpu" : "gl",
      c.mode,
      c.method ?? "ewa",
      `${c.bits ?? 24}b`,
    ];
    if (c.layout && c.layout !== "extSplats") {
      parts.push(c.layout.replace("Splats", ""));
    }
    if (c.ratio && c.ratio !== 1) {
      parts.push(`x${c.ratio}`);
    }
    if (c.tag) {
      parts.push(c.tag);
    }
    delete c.tag;
    runs.push({ name: parts.join("-"), backend, config: c });
  });
  return runs.filter((run) => !only || only.test(run.name));
}

const fmt = (value: number | undefined, digits = 2) =>
  value === undefined || Number.isNaN(value) ? "" : value.toFixed(digits);

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".map": "application/json",
};

async function serve(dir: string) {
  const server = createServer((request, response) => {
    const file = path.join(
      dir,
      decodeURIComponent(new URL(request.url ?? "/", "http://host").pathname),
    );
    const notFound = () => response.writeHead(404).end();
    if (!file.startsWith(dir + path.sep)) {
      notFound();
      return;
    }
    stat(file).then((info) => {
      if (!info.isFile()) {
        notFound();
        return;
      }
      response.writeHead(200, {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "content-length": info.size,
      });
      createReadStream(file).pipe(response);
    }, notFound);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function openPage(browser: Browser, url: string, backend: string) {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
  });
  page.on("pageerror", (error) =>
    console.log(`  page error: ${error.message}`),
  );
  page.on(
    "console",
    (message) =>
      message.type() === "error" &&
      console.log(`  console: ${message.text().slice(0, 300)}`),
  );
  await page.goto(`${url}/build/bench/index.html?gpu=${backend}`);
  await page.waitForFunction(() => "radixBench" in window, null, {
    timeout: 60000,
  });
  return page;
}

async function main() {
  const frameMatrix = FRAME_MATRICES[options.matrix];
  const call = CALLS[options.matrix];
  if (!frameMatrix && !call) {
    throw new Error(
      `Unknown matrix ${options.matrix}: ${[...Object.keys(FRAME_MATRICES), ...Object.keys(CALLS)].join(" | ")}`,
    );
  }
  await buildBench();
  const { server, url } = await serve(root);
  const runs = frameMatrix ? frameRuns(frameMatrix, url) : [];
  if (frameMatrix && runs.length === 0) {
    server.close();
    throw new Error(
      `No run of ${options.matrix} matches --only ${options.only}`,
    );
  }
  await mkdir(frameMatrix ? path.join(outDir, label) : outDir, {
    recursive: true,
  });
  const browser = await chromium.launch({
    channel: "chrome",
    headless: !options.headed,
    args: [
      "--enable-unsafe-webgpu",
      "--enable-webgpu-developer-features",
      "--disable-gpu-vsync",
      "--disable-frame-rate-limit",
      "--js-flags=--max-old-space-size=16384",
    ],
  });
  try {
    if (call) {
      const page = await openPage(browser, url, call.backend);
      const [result, table] = await call.time(page);
      await writeFile(
        path.join(outDir, `${label}.json`),
        JSON.stringify(
          { label, date: new Date().toISOString(), ...result },
          null,
          2,
        ),
      );
      await writeFile(path.join(outDir, `${label}.md`), table);
      console.log(`\n${table}\nWrote recordings/bench/${label}.json and .md`);
    } else {
      await timeFrames(browser, url, runs);
    }
  } finally {
    await browser.close();
    server.close();
  }
}

async function timeFrames(browser: Browser, url: string, runs: FrameRun[]) {
  const results: (Success | Failure)[] = [];
  const pages = new Map<string, Page>();
  for (const run of runs) {
    let page = pages.get(run.backend);
    if (!page) {
      page = await openPage(browser, url, run.backend);
      pages.set(run.backend, page);
    }
    process.stdout.write(`${run.name} ... `);
    try {
      const result = await page.evaluate(
        (config) => window.radixBench.run(config),
        run.config,
      );
      const size = run.config.size ?? [1920, 1080];
      const shot = path.join(outDir, label, `${run.name}.png`);
      await page.screenshot({
        path: shot,
        clip: {
          x: 0,
          y: 0,
          width: Math.min(1920, size[0]),
          height: Math.min(1080, size[1]),
        },
      });
      const entry: Success = {
        name: run.name,
        backend: run.backend,
        ...result,
        screenshot: path.relative(outDir, shot),
      };
      if (options.compare) {
        entry.compare = await compareImages(
          page,
          path.join(outDir, options.compare, `${run.name}.png`),
          shot,
        );
      }
      results.push(entry);
      console.log(frameLine(entry));
    } catch (error) {
      console.log(`FAILED: ${(error as Error).message.split("\n")[0]}`);
      results.push({
        name: run.name,
        backend: run.backend,
        config: run.config,
        error: (error as Error).message,
      });
      // A crashed page (out of memory, device lost) is replaced for the next run
      await page.close().catch(() => {});
      pages.delete(run.backend);
    }
    await writeFile(
      path.join(outDir, `${label}.json`),
      JSON.stringify(
        { label, date: new Date().toISOString(), results },
        null,
        2,
      ),
    );
  }
  const table = frameReport(results);
  await writeFile(path.join(outDir, `${label}.md`), table);
  console.log(
    `\n${table}\nWrote recordings/bench/${label}.json, .md and ${label}/*.png`,
  );
}

async function compareImages(page: Page, before: string, after: string) {
  let a: Buffer;
  try {
    a = await readFile(before);
  } catch {
    return undefined;
  }
  const b = await readFile(after);
  return page.evaluate(
    async ([a64, b64]) => {
      const pixels = async (b64: string) => {
        const bitmap = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${b64}`)).blob(),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [pa, pb] = await Promise.all([pixels(a64), pixels(b64)]);
      if (pa.length !== pb.length) {
        return { psnr: 0, maxDiff: 255 };
      }
      let sum = 0;
      let maxDiff = 0;
      for (let i = 0; i < pa.length; i += 4) {
        for (let c = 0; c < 3; c += 1) {
          const d = pa[i + c] - pb[i + c];
          sum += d * d;
          maxDiff = Math.max(maxDiff, Math.abs(d));
        }
      }
      const mse = sum / ((pa.length / 4) * 3);
      return {
        psnr: mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse),
        maxDiff,
      };
    },
    [a.toString("base64"), b.toString("base64")],
  );
}

function frameLine({ parts }: Success) {
  return `wall ${parts.map((part) => fmt(part.wallMs)).join(" / ")} ms, gpu ${parts.map((part) => fmt(part.gpu.total)).join(" / ")} ms`;
}

function frameReport(results: (Success | Failure)[]) {
  const lines = [
    "| run | splats | wall still / level / tilted ms | GPU tilted: project | compact | radix | draw | total ms | cpu sort: read + sort + upload ms, lag frames | load s | PSNR | fragments / pixel (covered) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const r of results) {
    if ("error" in r) {
      lines.push(
        `| ${r.name} | | FAILED: ${r.error.split("\n")[0].slice(0, 80)} | | | | | | | | | |`,
      );
      continue;
    }
    const overdraw = r.overdraw
      ? `${fmt(r.overdraw.perPixel, 1)} (${fmt(r.overdraw.perCoveredPixel, 1)})`
      : "";
    const tilted = r.parts[2];
    const g = tilted.gpu;
    const cpuSort = tilted.sorts
      ? `${fmt(tilted.readMs, 1)} + ${fmt(tilted.sortMs, 1)} + ${fmt(tilted.uploadMs, 1)}, ${fmt(tilted.latencyFrames, 1)} (${tilted.sorts} sorts)`
      : "";
    const psnr = r.compare
      ? `${fmt(r.compare.psnr, 1)} (${r.compare.maxDiff})`
      : "";
    lines.push(
      `| ${r.name} | ${(r.splats / 1e6).toFixed(2)}M | ${r.parts.map((p) => fmt(p.wallMs)).join(" / ")} | ${fmt(g.project)} | ${fmt(g.compact)} | ${fmt(g.radix)} | ${fmt(g.draw)} | ${fmt(g.total)} | ${cpuSort} | ${fmt(r.load.loadMs / 1000, 1)} | ${psnr} | ${overdraw} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function sortReport(result: SortResult) {
  const lines = [
    "| splats | bits | wall ms | compact | radix | args | GPU total |",
    "|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const r of result.rows) {
    lines.push(
      `| ${(r.count / 1e6).toFixed(1)}M | ${r.bits} | ${fmt(r.wallMs)} | ${fmt(r.gpu.compact)} | ${fmt(r.gpu.radix)} | ${fmt(r.gpu.args)} | ${fmt(r.gpu.total)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function shReport(result: ShResult) {
  const none = result.rows[0];
  const lines = [
    `sutro-2m.rdx: ${(result.splats / 1e6).toFixed(2)}M splats, SH${result.degree}, ${result.backend}${result.timestamps ? "" : " (no timestamps)"}`,
    "",
    "| variant | project GPU ms | vs none | draw GPU ms | wall ms |",
    "|---|---:|---:|---:|---:|",
  ];
  for (const r of result.rows) {
    lines.push(
      `| ${r.name} | ${fmt(r.project)} | ${fmt(r.project - none.project)} | ${fmt(r.draw)} | ${fmt(r.wallMs)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
