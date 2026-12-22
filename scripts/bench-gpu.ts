// Times the benchmark page (test/bench/) on the working tree's src/ and the base
// commit's in turn, in headless Chrome with WebGPU developer features on so
// that GPU timestamps are not quantized
//
//   npm run bench:gpu [-- options]
//   --label <name>      the results' name in recordings/bench/ (default <matrix>-<date and time>)
//   --matrix <name>     baseline (default) | quick | default | methods |
//                       overdraw | guard | project | debugdraw | minpx | ratio
//   --only <regex>      the runs whose names match (default all)
//   --frames <n>        frames per round (default 180)
//   --rounds <n>        rounds per run, after 2 warm-up rounds (default 10)
//   --base <commit>     the commit the frame matrices time against (default git merge-base HEAD main)
//   --threshold <n>     the smallest change in percent called slower or faster (default 5)
//   --headed            a visible browser
//   --help              these options
//   --matrix sort       the GPU sort alone, with
//     --counts <n,...>  splat counts (default the page's)
//     --valid <f>       the fraction of valid keys (default 0.9)
//   --matrix sh         the cost of SH per encoding, with
//     --gpu <name>      webgpu (default) | webgpu-gl
//     --frames <n>      frames per variant (default 60)
//     --rounds <n>      passes over all variants (default 3)
//   --matrix lod        the spark-lod ports while they stream (examples/spark/streaming-lod
//                       and multi-lod, which it builds), the working tree alone, with
//     --gpu <names>     the backends (default webgpu,webgpu-gl)
//     --rounds <n>      loads of each page (default 3)
//     --spark <dir>     also Spark's own streaming-lod example, from a Spark checkout with a built dist/
//   --matrix lod-tune   the Coit Tower world over the pager's reserve, window and placeLimit, with
//     --gpu <name>      webgpu (default) | webgpu-gl
//     --rounds <n>      loads of each page (default 3)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright";
import { extractBase, resolveBase } from "./base-commit.ts";
import { buildBench } from "./build-bench.ts";
import { chromeOptions } from "./chrome-options.ts";
import { RADIX_DATA_URL, radixUrl } from "./hosted-data.ts";
import {
  BASE_DIR,
  change,
  changeText,
  mean,
  spread,
  verdict,
  type Change,
  type Verdict,
} from "./bench-base.ts";
import { lodReport, lodRuns, timeLod } from "./bench-gpu-lod.ts";
import { machine, machineLine, type Machine } from "./bench-machine.ts";
import { serve } from "./bench-server.ts";

// What this script reads of the page's radixBench (test/bench/main.ts)
interface Part {
  // Each frame's wall ms with the GPU wait, CPU ms and GPU ms per phase
  wallMs: number[];
  cpuMs: number[];
  gpu: Record<string, number>[];
  sorts?: number;
  readMs?: number;
  sortMs?: number;
  uploadMs?: number;
  latencyFrames?: number;
}

interface RunResult {
  splats: number;
  timestamps: boolean;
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
      adapter: string;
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

interface Round {
  wall: number;
  wallP90: number;
  cpu: number;
  gpu: Record<string, number>;
}

interface Summary extends Round {
  spread: { wall: number; gpu: number };
  sort?: Record<string, number>;
  rounds: Round[];
}

interface FrameResult extends Omit<RunResult, "parts"> {
  summary: Summary;
  rounds: Part[][];
}

interface Judged extends Change {
  verdict: Verdict;
}

interface Success extends FrameResult {
  name: string;
  backend: string;
  screenshot: string;
  base?: FrameResult;
  baseError?: string;
  change?: { wall: Judged; gpu?: Judged };
  psnr?: Compare;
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
        base: { type: "string" },
        threshold: { type: "string", default: "5" },
        headed: { type: "boolean", default: false },
        help: { type: "boolean", default: false },
        counts: { type: "string" },
        valid: { type: "string", default: "0.9" },
        gpu: { type: "string" },
        rounds: { type: "string" },
        spark: { type: "string" },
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

const number = (name: "frames" | "valid" | "rounds" | "threshold") => {
  const value = Number(options[name]);
  if (!Number.isFinite(value)) {
    throw new Error(`--${name} takes a number, not ${options[name]}`);
  }
  return value;
};
const root = path.resolve(import.meta.dirname, "..");
const only = options.only ? new RegExp(options.only) : undefined;
const label =
  options.label ??
  `${options.matrix}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
const frames = options.frames === undefined ? undefined : number("frames");
const rounds = options.rounds === undefined ? undefined : number("rounds");
const WARMUP = 2;
const threshold = number("threshold") / 100;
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
    backend: options.gpu ?? "webgpu",
    async time(page) {
      const result = await page.evaluate(
        (sh) => window.radixBench.shBench(sh),
        {
          url: `${radixUrl("rdx-sh")}sutro-2m.rdx`,
          frames: frames ?? 60,
          rounds: rounds ?? 3,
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
  await page.goto(`${url}/index.html?gpu=${backend}`);
  await page.waitForFunction(() => "radixBench" in window, null, {
    timeout: 60000,
  });
  if (!(await page.evaluate(() => window.crossOriginIsolated))) {
    throw new Error("The benchmark page is not cross-origin isolated");
  }
  return page;
}

// The matrices that load the spark-lod ports (bench-gpu-lod.ts)
const LOD_MATRICES = ["lod", "lod-tune"] as const;

async function lodMain(matrix: (typeof LOD_MATRICES)[number]) {
  execFileSync(process.execPath, ["scripts/build.ts", "--lib-only"], {
    cwd: root,
    stdio: "inherit",
  });
  const { buildExamples } = await import("./build-examples.ts");
  await buildExamples();
  const { server, url } = await serve(root);
  const gpus =
    options.gpu?.split(",") ??
    (matrix === "lod" ? ["webgpu", "webgpu-gl"] : ["webgpu"]);
  const runs = lodRuns(matrix, url, gpus, options.spark).filter(
    (run) => !only || only.test(run.name),
  );
  if (runs.length === 0) {
    server.close();
    throw new Error(`No run of ${matrix} matches --only ${options.only}`);
  }
  await mkdir(path.join(outDir, label), { recursive: true });
  // Frames at the display's rate: without the limit the GPU process falls
  // behind, and uploads then wait for it on the main thread
  const browser = await chromium.launch({
    ...chromeOptions,
    headless: !options.headed,
    args: [...chromeOptions.args, "--js-flags=--max-old-space-size=16384"],
  });
  const about: Machine = { ...machine(), chrome: browser.version() };
  let results;
  try {
    results = await timeLod(browser, runs, {
      rounds: rounds ?? 3,
      shots: path.join(outDir, label),
      spark: options.spark,
    });
  } finally {
    await browser.close();
    server.close();
  }
  const { power, load } = machine();
  about.end = { power, load };
  await writeFile(
    path.join(outDir, `${label}.json`),
    JSON.stringify({
      label,
      date: new Date().toISOString(),
      machine: about,
      results,
    }),
  );
  const text = `${lodReport(results)}\n${machineLine(about)}\n`;
  await writeFile(path.join(outDir, `${label}.md`), text);
  console.log(
    `\n${text}\nWrote recordings/bench/${label}.json, .md and ${label}/*.png`,
  );
}

async function main() {
  const frameMatrix = FRAME_MATRICES[options.matrix];
  const call = CALLS[options.matrix];
  const lodMatrix = LOD_MATRICES.find((name) => name === options.matrix);
  if (lodMatrix) {
    return lodMain(lodMatrix);
  }
  if (!frameMatrix && !call) {
    throw new Error(
      `Unknown matrix ${options.matrix}: ${[...Object.keys(FRAME_MATRICES), ...Object.keys(CALLS), ...LOD_MATRICES].join(" | ")}`,
    );
  }
  await buildBench();
  const base = frameMatrix ? await buildBase() : undefined;
  const sides: Side[] = base && !base.error ? ["head", "base"] : ["head"];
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
    ...chromeOptions,
    headless: !options.headed,
    args: [
      ...chromeOptions.args,
      "--enable-webgpu-developer-features",
      "--disable-gpu-vsync",
      "--disable-frame-rate-limit",
      "--js-flags=--max-old-space-size=16384",
    ],
  });
  const gpu: Record<string, string> = {};
  const about: Machine = { ...machine(), chrome: browser.version(), gpu };
  const results: (Success | Failure)[] = [];
  let output: object = { base, results };
  const save = () =>
    writeFile(
      path.join(outDir, `${label}.json`),
      JSON.stringify({
        label,
        date: new Date().toISOString(),
        machine: about,
        ...output,
      }),
    );
  const pageFor = async (side: Side, backend: string) => {
    const page = await openPage(
      browser,
      `${url}/build/${side === "head" ? "bench" : "bench-base"}`,
      backend,
    );
    gpu[backend] ??= await page.evaluate(() => window.radixBench.adapter);
    return page;
  };
  let table: string;
  try {
    if (call) {
      const [result, report] = await call.time(
        await pageFor("head", call.backend),
      );
      output = result;
      table = report;
    } else {
      await timeFrames(runs, sides, pageFor, results, save);
      table = `${base ? `${compareReport(results, base)}\n` : ""}${frameReport(results)}`;
    }
  } finally {
    await browser.close();
    server.close();
  }
  const { power, load } = machine();
  about.end = { power, load };
  await save();
  const text = `${table}\n${machineLine(about)}\n`;
  await writeFile(path.join(outDir, `${label}.md`), text);
  console.log(
    `\n${text}\nWrote recordings/bench/${label}.json, .md${call ? "" : ` and ${label}/*.png`}`,
  );
}

type Side = "head" | "base";

interface Base {
  commit: string;
  error?: string;
}

async function buildBase() {
  const base: Base = { commit: resolveBase(options.base) };
  try {
    extractBase(base.commit, BASE_DIR);
    await buildBench({ src: path.join(BASE_DIR, "src"), outdir: BASE_DIR });
  } catch (error) {
    base.error = `the base commit's page did not build: ${(error as Error).message.split("\n")[0]}`;
    console.log(`${base.error}, so the head is timed alone`);
  }
  return base;
}

async function timeFrames(
  runs: FrameRun[],
  sides: Side[],
  pageFor: (side: Side, backend: string) => Promise<Page>,
  results: (Success | Failure)[],
  save: () => Promise<void>,
) {
  const pages = new Map<string, Page>();
  const open = async (side: Side, backend: string) => {
    let page = pages.get(`${side} ${backend}`);
    if (!page) {
      page = await pageFor(side, backend);
      pages.set(`${side} ${backend}`, page);
    }
    return page;
  };
  // A crashed page (out of memory, device lost) is replaced for the next run
  const close = async (side: Side, backend: string) => {
    await pages
      .get(`${side} ${backend}`)
      ?.close()
      .catch(() => {});
    pages.delete(`${side} ${backend}`);
  };
  for (const run of runs) {
    process.stdout.write(`${run.name} ... `);
    const measured: Record<Side, RunResult[]> = { head: [], base: [] };
    let baseError: string | undefined;
    try {
      for (let round = 0; round < WARMUP + (rounds ?? 10); round += 1) {
        for (const side of round % 2 ? [...sides].reverse() : sides) {
          if (side === "base" && baseError) {
            continue;
          }
          try {
            const page = await open(side, run.backend);
            await page.bringToFront();
            const result = await page.evaluate(
              (config) => window.radixBench.run(config),
              run.config,
            );
            if (round >= WARMUP) {
              measured[side].push(result);
            }
          } catch (error) {
            await close(side, run.backend);
            if (side === "head") {
              throw error;
            }
            baseError = (error as Error).message.split("\n")[0];
          }
        }
      }
      const size = run.config.size ?? [1920, 1080];
      const clip = {
        x: 0,
        y: 0,
        width: Math.min(1920, size[0]),
        height: Math.min(1080, size[1]),
      };
      const head = await open("head", run.backend);
      const shot = path.join(outDir, label, `${run.name}.png`);
      await head.screenshot({ path: shot, clip });
      const entry: Success = {
        name: run.name,
        backend: run.backend,
        ...frameSummary(measured.head),
        screenshot: path.relative(outDir, shot),
      };
      if (baseError) {
        entry.baseError = baseError;
      } else if (sides.includes("base")) {
        const baseShot = path.join(outDir, label, `${run.name}.base.png`);
        await (
          await open("base", run.backend)
        ).screenshot({ path: baseShot, clip });
        entry.psnr = await compareImages(head, baseShot, shot);
        entry.base = frameSummary(measured.base);
        entry.change = judge(
          entry.summary,
          entry.base.summary,
          entry.timestamps,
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
    }
    await save();
  }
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

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (sorted[above] - sorted[below]) * (at - below);
};
const median = (values: number[]) => quantile(values, 0.5);

const phaseMedians = (frames: Record<string, number>[]) =>
  Object.fromEntries(
    [...new Set(frames.flatMap((frame) => Object.keys(frame)))].map((phase) => [
      phase,
      median(frames.map((frame) => frame[phase] ?? 0)),
    ]),
  );

function frameSummary(measured: RunResult[]): FrameResult {
  const rounds = measured.map(({ parts }): Round => {
    const wall = parts.flatMap((part) => part.wallMs);
    return {
      wall: median(wall),
      wallP90: quantile(wall, 0.9),
      cpu: median(parts.flatMap((part) => part.cpuMs)),
      gpu: phaseMedians(parts.flatMap((part) => part.gpu)),
    };
  });
  const tilted = measured.map(({ parts }) => parts[2]);
  const sortKeys = [
    "sorts",
    "readMs",
    "sortMs",
    "uploadMs",
    "latencyFrames",
  ] as const;
  const { parts: _, ...last } = measured[measured.length - 1];
  return {
    ...last,
    summary: {
      wall: median(rounds.map((r) => r.wall)),
      wallP90: median(rounds.map((r) => r.wallP90)),
      cpu: median(rounds.map((r) => r.cpu)),
      gpu: phaseMedians(rounds.map((r) => r.gpu)),
      spread: {
        wall: spread(rounds.map((r) => r.wall)),
        gpu: spread(rounds.map((r) => r.gpu.total)),
      },
      sort: tilted[0].sorts
        ? Object.fromEntries(
            sortKeys.map((key) => [
              key,
              mean(tilted.map((part) => part[key] ?? 0)),
            ]),
          )
        : undefined,
      rounds,
    },
    rounds: measured.map(({ parts }) => parts),
  };
}

const percent = (value: number) =>
  Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "";

function frameLine({ summary: s, timestamps, change: c }: Success) {
  return `wall ${fmt(s.wall)} ms, p90 ${fmt(s.wallP90)} ms${timestamps ? `, GPU ${fmt(s.gpu.total)} ms` : ""}, spread ${percent(s.spread.wall)}${c ? `, wall ${changeText(c.wall)}` : ""}`;
}

function judge(head: Summary, base: Summary, timestamps: boolean) {
  const measure = (value: (round: Round) => number, kind: "wall" | "gpu") => {
    const c = change(head.rounds.map(value), base.rounds.map(value));
    return {
      ...c,
      verdict: verdict(c, head.spread[kind], base.spread[kind], threshold),
    };
  };
  return {
    wall: measure((round) => round.wall, "wall"),
    gpu: timestamps ? measure((round) => round.gpu.total, "gpu") : undefined,
  };
}

function compareReport(results: (Success | Failure)[], base: Base) {
  const lines = [
    `Head: the working tree. Base: ${base.commit.slice(0, 7)}${options.base ? "" : ", git merge-base HEAD main"}. A change over ${percent(threshold)} whose 95% interval leaves out no change is slower or faster, and a spread over 10% on either side is noisy.`,
    "",
  ];
  if (base.error) {
    return `${lines.join("\n")}${base.error}\n`;
  }
  lines.push(
    "| run | wall ms: base | head | change (95% interval) | GPU ms: base | head | change (95% interval) | wall p90 ms: base | head | spread wall: base | head | PSNR (largest difference) |",
    "|---|---:|---:|---|---:|---:|---|---:|---:|---:|---:|---:|",
  );
  for (const r of results) {
    if ("error" in r || !r.base || !r.change) {
      const error = "error" in r ? r.error : `base: ${r.baseError}`;
      lines.push(
        `| ${r.name} | | | FAILED: ${error.split("\n")[0].slice(0, 80)} | | | | | | | | |`,
      );
      continue;
    }
    const h = r.summary;
    const b = r.base.summary;
    const gpu = r.change.gpu;
    lines.push(
      `| ${r.name} | ${fmt(b.wall)} | ${fmt(h.wall)} | ${changeText(r.change.wall)} | ${gpu ? fmt(b.gpu.total) : ""} | ${gpu ? fmt(h.gpu.total) : ""} | ${gpu ? changeText(gpu) : ""} | ${fmt(b.wallP90)} | ${fmt(h.wallP90)} | ${percent(b.spread.wall)} | ${percent(h.spread.wall)} | ${r.psnr ? `${fmt(r.psnr.psnr, 1)} (${r.psnr.maxDiff})` : ""} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function frameReport(results: (Success | Failure)[]) {
  const lines = [
    "| run | splats | wall ms: median | p90 | GPU ms: project | compact | radix | draw | total | spread: wall | GPU | cpu sort: read + sort + upload ms, lag frames | load s | fragments / pixel (covered) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const r of results) {
    if ("error" in r) {
      lines.push(
        `| ${r.name} | | FAILED: ${r.error.split("\n")[0].slice(0, 80)} | | | | | | | | | | | |`,
      );
      continue;
    }
    const s = r.summary;
    const g: Record<string, number> = r.timestamps ? s.gpu : {};
    const overdraw = r.overdraw
      ? `${fmt(r.overdraw.perPixel, 1)} (${fmt(r.overdraw.perCoveredPixel, 1)})`
      : "";
    const cpuSort = s.sort
      ? `${fmt(s.sort.readMs, 1)} + ${fmt(s.sort.sortMs, 1)} + ${fmt(s.sort.uploadMs, 1)}, ${fmt(s.sort.latencyFrames, 1)} (${fmt(s.sort.sorts, 0)} sorts)`
      : "";
    lines.push(
      `| ${r.name} | ${(r.splats / 1e6).toFixed(2)}M | ${fmt(s.wall)} | ${fmt(s.wallP90)} | ${fmt(g.project)} | ${fmt(g.compact)} | ${fmt(g.radix)} | ${fmt(g.draw)} | ${fmt(g.total)} | ${percent(s.spread.wall)} | ${r.timestamps ? percent(s.spread.gpu) : ""} | ${cpuSort} | ${fmt(r.load.loadMs / 1000, 1)} | ${overdraw} |`,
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
