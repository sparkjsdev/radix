// Times the core bundle with scripts/bench-core.ts on the working tree and
// the base commit in turn, each run in a Node process of its own
//
//   npm run bench:core [-- options]
//   --file <path>     a splat file, repeatable (default the hosted samples, downloaded to splats/ where missing)
//   --only <part>     load | sort (default both)
//   --base <commit>   the commit to time against (default git merge-base HEAD main)
//   --rounds <n>      runs of each side, after 2 warm-up runs (default 10)
//   --threshold <n>   the smallest change in percent called slower or faster (default 5)
//   --json <path>     also write the results as JSON
//   --help            these options
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import esbuild from "esbuild";
import { extractBase, resolveBase } from "./base-commit.ts";
import { libraryOptions } from "./library-options.ts";
import { BASE_DIR, change, changeText, spread, verdict } from "./bench-base.ts";
import { machine, machineLine } from "./bench-machine.ts";
import { CORPUS, samples } from "./samples.ts";

// What this script reads of scripts/bench-core.ts's results
interface CoreResults {
  load: { file: string; layout: string; ms: number }[];
  encode: {
    file: string;
    writer: string;
    encodeMs: number;
    decodeMs: number;
  }[];
  sort: { file: string; variant: string; ms: number }[];
}

function readOptions() {
  try {
    return parseArgs({
      options: {
        file: { type: "string", multiple: true, default: [] },
        only: { type: "string" },
        base: { type: "string" },
        rounds: { type: "string", default: "10" },
        threshold: { type: "string", default: "5" },
        json: { type: "string" },
        help: { type: "boolean", default: false },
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

const root = path.resolve(import.meta.dirname, "..");
const cache = path.join(root, "node_modules/.cache");
const WARMUP = 2;
const rounds = Number(options.rounds);
const threshold = Number(options.threshold) / 100;
const CORE = {
  head: path.join(root, "dist/radix-core.module.js"),
  base: path.join(BASE_DIR, "dist/radix-core.module.js"),
};

function runSide(side: "head" | "base"): [string, number][] {
  const json = path.join(cache, `bench-core-${side}.json`);
  execFileSync(
    process.execPath,
    [
      "--max-old-space-size=16384",
      path.join(root, "scripts/bench-core.ts"),
      "--core",
      CORE[side],
      ...options.file.flatMap((file) => ["--file", file]),
      ...(options.only ? ["--only", options.only] : []),
      "--json",
      json,
    ],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
  const { results } = JSON.parse(readFileSync(json, "utf8")) as {
    results: CoreResults;
  };
  const short = (file: string) => path.basename(file);
  return [
    ...results.load.map((r): [string, number] => [
      `${short(r.file)} decode ${r.layout}`,
      r.ms,
    ]),
    ...results.encode.flatMap((r): [string, number][] => [
      [`${short(r.file)} encode ${r.writer}`, r.encodeMs],
      [`${short(r.file)} decode the ${r.writer} written`, r.decodeMs],
    ]),
    ...results.sort.map((r): [string, number] => [
      `${short(r.file)} sort ${r.variant}`,
      r.ms,
    ]),
  ];
}

const fmt = (value: number) => value.toFixed(value < 10 ? 2 : 0);
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

if (options.file.length === 0) {
  // Before the runs, which would each look for them
  await samples(CORPUS);
}
const base = resolveBase(options.base);
mkdirSync(cache, { recursive: true });
extractBase(base, BASE_DIR);
await esbuild.build({
  ...libraryOptions(path.join(BASE_DIR, "src"), path.join(BASE_DIR, "dist")),
  logLevel: "warning",
});

const times = {
  head: new Map<string, number[]>(),
  base: new Map<string, number[]>(),
};
for (let round = 0; round < WARMUP + rounds; round += 1) {
  process.stdout.write(
    round < WARMUP ? `warm-up ${round + 1} ... ` : `round ${round - 1} ... `,
  );
  for (const side of round % 2
    ? (["base", "head"] as const)
    : (["head", "base"] as const)) {
    for (const [name, ms] of runSide(side)) {
      if (round >= WARMUP) {
        times[side].set(name, [...(times[side].get(name) ?? []), ms]);
      }
    }
  }
  console.log("done");
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const rows = [...times.head].flatMap(([name, head]) => {
  const before = times.base.get(name);
  if (!before) {
    return [];
  }
  const c = change(head, before);
  return [
    {
      name,
      base: median(before),
      head: median(head),
      spread: { base: spread(before), head: spread(head) },
      ...c,
      verdict: verdict(c, spread(head), spread(before), threshold),
    },
  ];
});
const about = machine();
const lines = [
  `Head: the working tree. Base: ${base.slice(0, 7)}${options.base ? "" : ", git merge-base HEAD main"}. A change over ${percent(threshold)} whose 95% interval leaves out no change is slower or faster, and a spread over 10% on either side is noisy.`,
  "",
  "| measure | ms: base | head | change (95% interval) | spread: base | head |",
  "|---|---:|---:|---|---:|---:|",
  ...rows.map(
    (r) =>
      `| ${r.name} | ${fmt(r.base)} | ${fmt(r.head)} | ${changeText(r)} | ${percent(r.spread.base)} | ${percent(r.spread.head)} |`,
  ),
  "",
  machineLine(about),
];
console.log(`\n${lines.join("\n")}`);
if (options.json) {
  writeFileSync(
    options.json,
    JSON.stringify(
      { date: new Date().toISOString(), machine: about, base, rows },
      null,
      2,
    ),
  );
  console.log(`\nWrote ${options.json}`);
}
