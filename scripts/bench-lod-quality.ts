// Scores the LoD builder's methods on a splat file: builds a tree with each, and with Spark's
// build-lod when given, writes each as a RAD file in the compact encodings, draws cuts of each
// at fixed budgets from fixed views (test/bench/lod-quality.html, which it builds and serves),
// and reports their PSNR against one reference, the input's splats drawn alone, and the build
// times. It scores the working tree alone: the methods are compared with each other and with
// Spark's, and a change to one is compared by two runs.
//
//   npm run bench:lod-quality [-- options]
//   --file <path>        a PLY, SPZ, RAD or RDX file of splats, read without SH (default the hosted bicycle.rdx, downloaded to splats/ where missing)
//   --budgets <list>     the splats a cut draws, as shares of the file's splats (default 0.05,0.2,0.5)
//   --spark-lod <path>   Spark's build-lod binary: also scores its --quick and --quality trees
//   --spark <dir>        a Spark checkout: with --spark-lod, also times its wasm builds (rust/spark-rs/pkg)
//   --only <names>       of quick,quality,spark-quick,spark-quality (default all)
//   --bases <list>       also the quality method at these values of base, as quality-<base>
//   --keep               use the trees already in build/lod-quality/
//   --json <path>        also write the results as JSON
//   --help               these options
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { SplatFiles } from "@sparkjsdev/radix/core";
import { LodBuilder, LodRad } from "@sparkjsdev/radix/addons/spark-lod/core";
import { machine, machineLine } from "./bench-machine.ts";
import { serve } from "./bench-server.ts";
import { buildBench } from "./build-bench.ts";
import { chromeOptions } from "./chrome-options.ts";
import { samples } from "./samples.ts";

// What this script reads of the page's radixLodQuality (test/bench/lodQuality.ts)
interface QualityResult {
  leaves: number;
  nodes: number;
  rows: { view: number; budget: number; selected: number; psnr: number }[];
}

const SAMPLE = "bicycle.rdx";

function readOptions() {
  try {
    return parseArgs({
      options: {
        file: { type: "string" },
        budgets: { type: "string", default: "0.05,0.2,0.5" },
        "spark-lod": { type: "string" },
        spark: { type: "string" },
        only: { type: "string" },
        bases: { type: "string" },
        keep: { type: "boolean", default: false },
        json: { type: "string" },
        help: { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    console.error(`${(error as Error).message}. --help lists the options.`);
    process.exit(1);
  }
}

const values = readOptions();
if (values.help) {
  const source = readFileSync(import.meta.filename, "utf8");
  console.log(source.match(/^(\/\/.*\n)+/)?.[0].replace(/^\/\/ ?/gm, ""));
  process.exit(0);
}
// What the flags name, each said to be missing where it is
for (const [flag, given] of [
  ["file", values.file],
  ["spark-lod", values["spark-lod"]],
  ["spark", values.spark && path.join(values.spark, "rust/spark-rs/pkg")],
] as const) {
  if (given && !existsSync(given)) {
    console.error(
      `bench-lod-quality: --${flag}: ${path.resolve(given)} is missing`,
    );
    process.exit(1);
  }
}
const [file] = values.file
  ? [path.resolve(values.file)]
  : await samples([SAMPLE]);
const shares = values.budgets.split(",").map(Number);
const only = values.only?.split(",");
const wanted = (name: string) => !only || only.includes(name);
const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "build/lod-quality");
mkdirSync(outDir, { recursive: true });

interface Tree {
  name: string;
  // Seconds the build took, where it ran here
  seconds?: number;
  wasmSeconds?: number;
}
const trees: Tree[] = [];
const seconds = (start: number) => (performance.now() - start) / 1000;

// Radix's methods, in Node
const bytes = new Uint8Array(readFileSync(file));
const { splats } = await SplatFiles.decode(bytes, {
  name: path.basename(file),
  sh: false,
});
console.log(
  `${path.basename(file)}: ${splats.count.toLocaleString()} splats, read without SH`,
);
// The reference of every score, which the page loads
const input = path.join(outDir, `input${path.extname(file)}`);
copyFileSync(file, input);
// The same budgets for every tree, whatever it kept as leaves
const budgets = shares.map((share) => Math.round(share * splats.count));
const builds: { name: string; method: "quick" | "quality"; base?: number }[] = [
  ...(["quick", "quality"] as const)
    .filter(wanted)
    .map((method) => ({ name: method, method })),
  ...(values.bases?.split(",").map(Number) ?? []).map((base) => ({
    name: `quality-${base}`,
    method: "quality" as const,
    base,
  })),
];
for (const { name, method, base } of builds) {
  const target = path.join(outDir, `${name}.rad`);
  const tree: Tree = { name };
  if (!values.keep || !existsSync(target)) {
    const start = performance.now();
    const built = LodBuilder.build(splats, { method, base });
    tree.seconds = seconds(start);
    // The compact encodings a build is shipped in, as Spark's trees are
    writeFileSync(target, await LodRad.write(built.splats));
    console.log(
      `${name}: ${built.splats.count.toLocaleString()} nodes in ${tree.seconds.toFixed(2)} s`,
    );
  }
  trees.push(tree);
}

// Spark's methods: the native build-lod, and the wasm package for its time
const wasm = values.spark
  ? await (async () => {
      const pkg = path.join(values.spark!, "rust/spark-rs/pkg");
      const spark = (await import(
        pathToFileURL(path.join(pkg, "spark_rs.js")).href
      )) as {
        initSync(options: { module: Uint8Array }): unknown;
        decode_to_gsplatarray(
          type: string,
          name: string,
        ): {
          push(bytes: Uint8Array): void;
          finish(): {
            tiny_lod(base: number, filter: boolean): void;
            bhatt_lod(base: number): void;
          };
        };
      };
      spark.initSync({
        module: readFileSync(path.join(pkg, "spark_rs_bg.wasm")),
      });
      return (method: "quick" | "quality") => {
        const decoder = spark.decode_to_gsplatarray(
          path.extname(file).slice(1),
          file,
        );
        for (let at = 0; at < bytes.length; at += 1 << 24) {
          decoder.push(bytes.subarray(at, at + (1 << 24)));
        }
        const array = decoder.finish();
        const start = performance.now();
        if (method === "quick") {
          array.tiny_lod(1.5, false);
        } else {
          array.bhatt_lod(1.75);
        }
        return seconds(start);
      };
    })()
  : undefined;
for (const method of ["quick", "quality"] as const) {
  const name = `spark-${method}`;
  if (!values["spark-lod"] || !wanted(name)) {
    continue;
  }
  const target = path.join(outDir, `${name}.rad`);
  const tree: Tree = { name };
  if (!values.keep || !existsSync(target)) {
    // build-lod writes beside its input
    const log = execFileSync(
      path.resolve(values["spark-lod"]),
      [`--${method}`, "--max-sh=0", "--rad", input],
      { encoding: "utf8", maxBuffer: 1 << 28 },
    );
    tree.seconds = Number(/"lod_duration": ([\d.]+)/.exec(log)?.[1]);
    renameSync(path.join(outDir, "input-lod.rad"), target);
    console.log(`${name}: built natively in ${tree.seconds.toFixed(2)} s`);
  }
  if (wasm) {
    tree.wasmSeconds = wasm(method);
    console.log(`${name}: built in wasm in ${tree.wasmSeconds.toFixed(2)} s`);
  }
  trees.push(tree);
}

await buildBench();
const { server, url } = await serve(root);
const browser = await chromium.launch({
  ...chromeOptions,
  headless: true,
  args: [...chromeOptions.args, "--js-flags=--max-old-space-size=16384"],
});
const about = { ...machine(), chrome: browser.version() };
const rows: string[] = [];
const results: unknown[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.on("pageerror", (error) =>
    console.log(`  page error: ${error.message}`),
  );
  await page.goto(`${url}/build/bench/lod-quality.html`);
  await page.waitForFunction(() => "radixLodQuality" in window, null, {
    timeout: 60000,
  });
  await page.evaluate(
    (reference) =>
      (
        window as unknown as {
          radixLodQuality: {
            prepare(config: { url: string }): Promise<unknown>;
          };
        }
      ).radixLodQuality.prepare({ url: reference }),
    `${url}/build/lod-quality/${path.basename(input)}`,
  );
  for (const tree of trees) {
    const result = await page.evaluate(
      (config) =>
        (
          window as unknown as {
            radixLodQuality: {
              score(config: {
                url: string;
                budgets: number[];
              }): Promise<QualityResult>;
            };
          }
        ).radixLodQuality.score(config),
      { url: `${url}/build/lod-quality/${tree.name}.rad`, budgets },
    );
    // The leaves alone, then each budget
    const scored = [Infinity, ...budgets];
    const means = scored.map((budget) => {
      const scores = result.rows.filter((row) => row.budget === budget);
      return scores.reduce((sum, row) => sum + row.psnr, 0) / scores.length;
    });
    const worst = scored.map((budget) =>
      Math.min(
        ...result.rows
          .filter((row) => row.budget === budget)
          .map((row) => row.psnr),
      ),
    );
    rows.push(
      `| ${tree.name} | ${(result.leaves / 1e6).toFixed(2)}M | ${(result.nodes / 1e6).toFixed(2)}M | ${tree.seconds?.toFixed(2) ?? ""} | ${tree.wasmSeconds?.toFixed(2) ?? ""} | ${means.map((mean, i) => `${mean.toFixed(2)} (${worst[i].toFixed(2)})`).join(" | ")} |`,
    );
    console.log(rows.at(-1));
    results.push({
      ...tree,
      leaves: result.leaves,
      nodes: result.nodes,
      budgets: scored.map((budget, i) => ({
        // null is the leaves alone
        budget: Number.isFinite(budget) ? budget : null,
        psnr: means[i],
        worst: worst[i],
      })),
      views: result.rows,
    });
  }
} finally {
  await browser.close();
  server.close();
}
console.log(
  [
    "",
    `| tree | leaves | nodes | build s | wasm build s | PSNR dB of its leaves: mean (worst view) | ${shares.map((share) => `at ${share * 100}%`).join(" | ")} |`,
    `|---|---:|---:|---:|---:|---:|${budgets.map(() => "---:").join("|")}|`,
    ...rows,
    "",
    machineLine(about),
  ].join("\n"),
);
if (values.json) {
  writeFileSync(
    values.json,
    JSON.stringify(
      {
        date: new Date().toISOString(),
        machine: about,
        file: path.basename(file),
        results,
      },
      null,
      2,
    ),
  );
  console.log(`\nWrote ${values.json}`);
}
