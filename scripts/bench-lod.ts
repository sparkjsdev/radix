// Times the spark-lod add-on's core in Node, on the working tree alone: cuts,
// nodes, chunk decodes and tree builds. It has no base commit to time against
// while the add-on is new, so a change is compared by two runs.
//
//   npm run bench:lod [-- options]
//   --nodes <list>   generated trees, in millions of nodes (default 1,10,50)
//   --file <path>    a RAD file with a LoD tree, repeatable, cut and decoded too
//   --only <parts>   cut,many,nodes,chunks,build (default all)
//   --rounds <n>     timed rounds per case (default 7)
//   --spark <dir>    a Spark checkout: also times its wasm traversal (rust/spark-rs/pkg)
//   --json <path>    also write the results as JSON
//   --help           these options
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  Encoding,
  RadFile,
  Splats,
  Zstd,
  type ArrayData,
} from "@sparkjsdev/radix/core";
import {
  LodBuilder,
  LodCut,
  LodNodes,
  LodRad,
  LodTree,
  type LodBuildMethod,
  type LodCutTree,
} from "@sparkjsdev/radix/addons/spark-lod/core";
import { machine, machineLine } from "./bench-machine.ts";

function readOptions() {
  try {
    return parseArgs({
      options: {
        nodes: { type: "string", default: "1,10,50" },
        file: { type: "string", multiple: true, default: [] },
        only: { type: "string" },
        rounds: { type: "string", default: "7" },
        spark: { type: "string" },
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
const sizes = values.nodes
  .split(",")
  .map(Number)
  .filter((n) => n > 0);
const only = values.only?.split(",");
const wanted = (part: string) => !only || only.includes(part);
const rounds = Number(values.rounds);
const results: Record<string, unknown[]> = {
  cut: [],
  many: [],
  nodes: [],
  chunks: [],
  build: [],
};

const CHUNK = 65536;
// One pixel through a 60 degree lens, 1080 pixels high
const SCALE = LodCut.scaleFor(1, 60, 1080);
const SIZE_LIMIT = 1 / SCALE;
const BUDGET = 1_500_000;
const OFF = { coneFoveate: 1 };

function median(list: number[]) {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function table(title: string, header: string[], rows: (string | number)[][]) {
  console.log(`\n${title}\n`);
  console.log(`| ${header.join(" | ")} |`);
  console.log(
    `|${header.map((_, i) => (i === 0 ? "---" : "---:")).join("|")}|`,
  );
  for (const row of rows) {
    console.log(`| ${row.join(" | ")} |`);
  }
}

const fixed = (value: number, digits = 1) => value.toFixed(digits);
const millions = (count: number) => `${fixed(count / 1e6, 2)}M`;

// A tree of `count` nodes as LodNodes words, in file order: each node has 2 to
// 5 children inside it, about 0.6 its size, down to leaves of a few centimeters
// in a scene 20 units across
function makeTree(count: number, seed = 1): Uint32Array<ArrayBuffer> {
  const words = new Uint32Array(count * 5);
  const floats = new Float32Array(words.buffer);
  const size = new Float32Array(count);
  let state = seed | 1;
  const random = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  size[0] = 20;
  let next = 1;
  for (let node = 0; node < count; node += 1) {
    const o = node * 5;
    const children = Math.min(count - next, 2 + Math.floor(random() * 4));
    words[o + 3] =
      (children | (Encoding.encodeHalf(Math.log(size[node])) << 16)) >>> 0;
    words[o + 4] = children > 0 ? next : 0;
    for (let c = 0; c < children; c += 1, next += 1) {
      size[next] = size[node] * (0.5 + 0.2 * random());
      const at = next * 5;
      floats[at] = floats[o] + (random() - 0.5) * size[node];
      floats[at + 1] = floats[o + 1] + (random() - 0.5) * size[node];
      floats[at + 2] = floats[o + 2] + (random() - 0.5) * size[node];
    }
  }
  return words;
}

interface Pose {
  name: string;
  origin: [number, number, number];
  facing: [number, number, number];
}

// Inside the scene and outside it
const POSES: Pose[] = [
  { name: "center", origin: [0, 0, 0], facing: [0, 0, -1] },
  { name: "inside", origin: [3, 1, 5], facing: [-0.6, 0, -0.8] },
  { name: "edge", origin: [0, 2, 14], facing: [0, 0, -1] },
  { name: "outside", origin: [0, 5, 40], facing: [0, 0, -1] },
  { name: "far", origin: [80, 30, 0], facing: [-1, 0, 0] },
];

const chunksOf = (words: Uint32Array) =>
  Array.from({ length: Math.ceil(words.length / 5 / CHUNK) }, (_, c) =>
    words.subarray(c * CHUNK * 5, (c + 1) * CHUNK * 5),
  );

interface Timing {
  ms: number;
  selected: number;
  visited: number;
}

// The median over the poses of each pose's median time
function timePoses(
  poses: Pose[],
  run: (pose: Pose) => { selected: number; visited: number },
): Timing {
  const times: number[] = [];
  const selected: number[] = [];
  const visited: number[] = [];
  for (const pose of poses) {
    run(pose);
    const each: number[] = [];
    let last = { selected: 0, visited: 0 };
    for (let round = 0; round < rounds; round += 1) {
      const start = performance.now();
      last = run(pose);
      each.push(performance.now() - start);
    }
    times.push(median(each));
    selected.push(last.selected);
    visited.push(last.visited);
  }
  return {
    ms: median(times),
    selected: median(selected),
    visited: median(visited),
  };
}

// The same for several contenders that take turns: each pose's rounds go
// around them all, and one that takes long gets fewer rounds
function timeTurns(
  poses: Pose[],
  runs: ((pose: Pose) => { selected: number; visited: number })[],
): Timing[] {
  const times = runs.map(() => [] as number[]);
  const selected = runs.map(() => [] as number[]);
  const visited = runs.map(() => [] as number[]);
  for (const pose of poses) {
    const each = runs.map(() => [] as number[]);
    const last = runs.map((run) => run(pose));
    for (let round = 0; round < rounds; round += 1) {
      runs.forEach((run, i) => {
        if (round >= 3 && median(each[i]) > 400) {
          return;
        }
        const start = performance.now();
        last[i] = run(pose);
        each[i].push(performance.now() - start);
      });
    }
    runs.forEach((_, i) => {
      times[i].push(median(each[i]));
      selected[i].push(last[i].selected);
      visited[i].push(last[i].visited);
    });
  }
  return runs.map((_, i) => ({
    ms: median(times[i]),
    selected: median(selected[i]),
    visited: median(visited[i]),
  }));
}

type Run = (
  pose: Pose,
  budget: number,
  bound: boolean,
) => { selected: number; visited: number };

// Another traversal over the same nodes, views and budgets
interface Baseline {
  name: string;
  whole?: (words: Uint32Array<ArrayBuffer>) => Run;
  chunked?: (words: Uint32Array<ArrayBuffer>) => Run;
  dispose?: () => void;
}

// An input that a flag names: its path, or nothing, with a line that says what is missing
function given(flag: string, file: string, note = ""): string | undefined {
  if (existsSync(file)) {
    return file;
  }
  console.log(`--${flag}: ${file} is missing${note}`);
  return undefined;
}

async function baselines(): Promise<Baseline[]> {
  const list: Baseline[] = [];
  const pkg = values.spark && path.resolve(values.spark, "rust/spark-rs/pkg");
  const sparkFile =
    pkg &&
    given(
      "spark",
      path.join(pkg, "spark_rs.js"),
      ": it is built in the checkout, with its wasm beside it",
    );
  if (pkg && sparkFile) {
    const spark = (await import(pathToFileURL(sparkFile).href)) as {
      initSync(options: { module: Uint8Array }): unknown;
      init_lod_tree(count: number, tree: Uint32Array): { lodId: number };
      dispose_lod_tree(id: number): void;
      traverse_lod_trees(
        maxSplats: number,
        pixelScaleLimit: number,
        last: undefined,
        ids: Uint32Array,
        rootPages: Uint32Array,
        viewToObjects: Float32Array,
        lodScales: Float32Array,
        behind: Float32Array,
        cone: Float32Array,
        fov0: Float32Array,
        fov: Float32Array,
      ): {
        instanceIndices: { numSplats: number }[];
        outputSize: number;
        frontierSize: number;
      };
    };
    spark.initSync({
      module: readFileSync(path.join(pkg, "spark_rs_bg.wasm")),
    });
    let id: number | undefined;
    list.push({
      name: "Spark wasm",
      // Spark's nodes: half-float centers and sizes, its pages the chunks in order
      chunked: (words) => {
        const count = words.length / 5;
        const floats = new Float32Array(words.buffer);
        const expHalf = LodNodes.expHalf();
        const tree = new Uint32Array(count * 4);
        for (let i = 0; i < count; i += 1) {
          const half = Encoding.encodeHalf;
          tree[i * 4] =
            (half(floats[i * 5]) | (half(floats[i * 5 + 1]) << 16)) >>> 0;
          tree[i * 4 + 1] =
            (half(floats[i * 5 + 2]) |
              (half(expHalf[words[i * 5 + 3] >>> 16]) << 16)) >>>
            0;
          tree[i * 4 + 2] = words[i * 5 + 3] & 0xffff;
          tree[i * 4 + 3] = words[i * 5 + 4];
        }
        id = spark.init_lod_tree(count, tree).lodId;
        const ids = Uint32Array.of(id);
        const roots = Uint32Array.of(0);
        const one = Float32Array.of(1);
        return ({ origin, facing }, budget) => {
          // Its forward is the view matrix's -z column
          const view = new Float32Array(16);
          view.set([-facing[0], -facing[1], -facing[2]], 8);
          view.set(origin, 12);
          const result = spark.traverse_lod_trees(
            // It reserves its output for the budget
            Math.min(budget, count),
            SIZE_LIMIT,
            undefined,
            ids,
            roots,
            view,
            one,
            one,
            one,
            Float32Array.of(90),
            Float32Array.of(120),
          );
          return {
            selected: result.instanceIndices[0].numSplats,
            visited: result.outputSize + result.frontierSize,
          };
        };
      },
      dispose: () => {
        if (id !== undefined) {
          spark.dispose_lod_tree(id);
          id = undefined;
        }
      },
    });
  }
  return list;
}

function benchCuts(
  label: string,
  words: Uint32Array<ArrayBuffer>,
  poses: Pose[],
  others: Baseline[],
) {
  const count = words.length / 5;
  const cut = new LodCut();
  const chunks = chunksOf(words);
  const slots = Int32Array.from(chunks, (_, c) => c);
  // The upper levels only: a quarter of the chunks, which come first in file order
  const some = chunks.map((chunk, c) =>
    c < Math.max(1, chunks.length >> 2) ? chunk : undefined,
  );
  const view = (
    pose: Pose,
    layout: "whole" | "chunked" | "some",
    foveation = OFF,
  ): LodCutTree => ({
    chunks: layout === "whole" ? [words] : layout === "chunked" ? chunks : some,
    slots: layout === "whole" ? undefined : slots,
    origin: pose.origin,
    facing: pose.facing,
    scale: SCALE,
    foveation,
  });
  const ours =
    (layout: "whole" | "chunked" | "some", foveation = OFF): Run =>
    (pose, budget, bound) =>
      cut.select([view(pose, layout, foveation)], { budget, bound });

  // The budget cases come from what an unbounded cut selects
  const free = timePoses(poses, (pose) => ours("whole")(pose, Infinity, false));
  const loose = Math.ceil(free.selected * 1.5) + 10;
  const tight = Math.max(100, Math.min(BUDGET, Math.floor(free.selected / 4)));
  const cases: [string, number, boolean][] = [
    ["minPixels alone", Infinity, false],
    ["budget that does not bind", loose, false],
    ["budget that binds, first cut", tight, false],
    ["budget that binds, later cuts", tight, true],
  ];
  const rows: (string | number)[][] = [];
  for (const [caseName, budget, bound] of cases) {
    const contenders: [string, string, Run][] = [
      ["LodCut", "whole", ours("whole")],
      ["LodCut", "chunked", ours("chunked")],
      ["LodCut, some chunks", "chunked", ours("some")],
      ["LodCut, foveated", "whole", ours("whole", LodCut.DEFAULT_FOVEATION)],
    ];
    for (const other of others) {
      // Spark's traversal always takes a budget
      if (other.name === "Spark wasm" && budget === Infinity) {
        continue;
      }
      if (other.whole) {
        contenders.push([other.name, "whole", other.whole(words)]);
      }
      if (other.chunked) {
        contenders.push([other.name, "chunked", other.chunked(words)]);
      }
    }
    // The contenders take turns, round by round, so that none has the machine at its best
    const timings = timeTurns(
      poses,
      contenders.map(
        ([, , run]) =>
          (pose: Pose) =>
            run(pose, budget, bound),
      ),
    );
    contenders.forEach(([name, layout], i) => {
      const timing = timings[i];
      const reference =
        i >= 4 ? timings[layout === "whole" ? 0 : 1] : undefined;
      rows.push([
        name,
        layout,
        caseName,
        fixed(timing.ms, 2),
        timing.visited > 0 ? fixed((timing.ms * 1e6) / timing.visited, 1) : "",
        millions(timing.selected),
        reference ? `${fixed(timing.ms / reference.ms, 2)}x` : "",
      ]);
      results.cut.push({
        tree: label,
        nodes: count,
        name,
        layout,
        caseName,
        ...timing,
      });
    });
    others.forEach((other) => other.dispose?.());
  }
  table(
    `Cuts of ${label} (${millions(count)} nodes): medians over ${poses.length} poses, ${rounds} rounds each; the last column is against LodCut on the same case`,
    [
      "traversal",
      "tree",
      "case",
      "ms",
      "ns / visited node",
      "selected",
      "vs LodCut",
    ],
    rows,
  );
}

// 100 instances of one tree under one budget
function benchMany(words: Uint32Array<ArrayBuffer>) {
  const cut = new LodCut();
  const chunks = chunksOf(words);
  const slots = Int32Array.from(chunks, (_, c) => c);
  const rows: (string | number)[][] = [];
  for (const instances of [1, 100]) {
    for (const layout of ["whole", "chunked"] as const) {
      const trees = (pose: Pose): LodCutTree[] =>
        Array.from({ length: instances }, (_, i) => ({
          chunks: layout === "whole" ? [words] : chunks,
          slots: layout === "whole" ? undefined : slots,
          // The instances stand on a grid 30 apart
          origin: [
            pose.origin[0] - 30 * ((i % 10) - 4.5),
            pose.origin[1],
            pose.origin[2] - 30 * (Math.floor(i / 10) - 4.5),
          ],
          facing: pose.facing,
          scale: SCALE,
        }));
      const free = timePoses(POSES, (pose) => cut.select(trees(pose)));
      for (const [caseName, budget, bound] of [
        ["minPixels alone", Infinity, false],
        ["budget that binds", Math.floor(free.selected / 4), true],
      ] as const) {
        const timing = timePoses(POSES, (pose) =>
          cut.select(trees(pose), { budget, bound }),
        );
        rows.push([
          instances,
          layout,
          caseName,
          fixed(timing.ms, 2),
          fixed((timing.ms * 1e6) / timing.visited, 1),
          millions(timing.selected),
        ]);
        results.many.push({ instances, layout, caseName, ...timing });
      }
    }
  }
  table(
    `Instances of one tree of ${millions(words.length / 5)} nodes in one cut`,
    ["instances", "tree", "case", "ms", "ns / visited node", "selected"],
    rows,
  );
}

// A table of splats with the tree of makeTree's nodes
function makeSplats(words: Uint32Array) {
  const count = words.length / 5;
  const floats = new Float32Array(words.buffer);
  const expHalf = LodNodes.expHalf();
  const data = Splats.make(count).addBundle("lodTree", LodTree.BUNDLE);
  const tree = data.bundles.lodTree.channels.node.data;
  const s = Splats.makeExtSplat();
  for (let i = 0; i < count; i += 1) {
    const scale = expHalf[words[i * 5 + 3] >>> 16] / 2;
    s.center.x = floats[i * 5];
    s.center.y = floats[i * 5 + 1];
    s.center.z = floats[i * 5 + 2];
    s.scales.x = scale;
    s.scales.y = scale * 0.8;
    s.scales.z = scale * 1.2;
    s.rgb.r = (i % 251) / 251;
    s.rgb.g = (i % 241) / 241;
    s.rgb.b = (i % 239) / 239;
    s.opacity = 0.9;
    Splats.encodeExt(data.bundles.extSplats, i, s);
    tree[i * 2] = words[i * 5 + 3] & 0xffff;
    tree[i * 2 + 1] = words[i * 5 + 4];
  }
  return data as ArrayData;
}

async function timed<T>(run: () => T | Promise<T>, times = rounds) {
  const each: number[] = [];
  let last: T | undefined;
  for (let i = 0; i < times; i += 1) {
    const start = performance.now();
    last = await run();
    each.push(performance.now() - start);
  }
  return { ms: median(each), last: last! };
}

async function benchNodes(
  label: string,
  data: ArrayData,
  file: Uint8Array<ArrayBuffer>,
) {
  const perMillion = (ms: number) => fixed(ms / (data.count / 1e6), 1);
  const rows: (string | number)[][] = [];
  for (const layout of ["extSplats", "covSplats", "packedSplats"] as const) {
    const table = Splats.convert(data, { layout });
    const { ms } = await timed(() => LodNodes.from(table));
    rows.push([`LodNodes.from, ${layout}`, fixed(ms, 1), perMillion(ms)]);
    results.nodes.push({ tree: label, name: `from ${layout}`, ms });
  }
  const plain = await timed(() => RadFile.read(file), 3);
  const withNodes = await timed(() => LodRad.read(file), 3);
  rows.push(
    ["RadFile.read (splats alone)", fixed(plain.ms, 1), perMillion(plain.ms)],
    [
      "LodRad.read (splats, tree and nodes)",
      fixed(withNodes.ms, 1),
      perMillion(withNodes.ms),
    ],
    [
      "nodes in the RAD decode",
      fixed(withNodes.ms - plain.ms, 1),
      perMillion(withNodes.ms - plain.ms),
    ],
    [
      "LodNodes.leaves",
      fixed(
        (await timed(() => LodNodes.leaves(withNodes.last.lodNodes))).ms,
        1,
      ),
      "",
    ],
  );
  results.nodes.push({
    tree: label,
    name: "rad",
    plain: plain.ms,
    withNodes: withNodes.ms,
  });
  table(
    `Nodes of ${label} (${millions(data.count)} splats)`,
    ["step", "ms", "ms / M splats"],
    rows,
  );
}

const pad8 = (n: number) => (n + 7) & ~7;

// The chunk with every column compressed again, as zstd frames or left raw
async function recompress(chunk: Uint8Array, compression: "zstd" | undefined) {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  const length = view.getUint32(4, true);
  const meta = JSON.parse(
    new TextDecoder().decode(chunk.subarray(8, 8 + length)),
  ) as {
    payloadBytes: number;
    properties: { offset: number; bytes: number; compression?: string }[];
  };
  const payloadAt = 8 + pad8(length) + 8;
  const columns = await Promise.all(
    meta.properties.map(async ({ offset, bytes }) => {
      const stored = chunk.slice(
        payloadAt + offset,
        payloadAt + offset + bytes,
      );
      const raw = new Uint8Array(
        await new Response(
          new Blob([stored])
            .stream()
            .pipeThrough(new DecompressionStream("deflate-raw")),
        ).arrayBuffer(),
      );
      return compression ? Zstd.compress(raw) : raw;
    }),
  );
  let payloadBytes = 0;
  meta.properties.forEach((property, i) => {
    property.offset = payloadBytes;
    property.bytes = columns[i].byteLength;
    property.compression = compression;
    payloadBytes += pad8(columns[i].byteLength);
  });
  meta.payloadBytes = payloadBytes;
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(8 + pad8(json.byteLength) + 8 + payloadBytes);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, 0x43444152, true);
  outView.setUint32(4, json.byteLength, true);
  out.set(json, 8);
  const at = 8 + pad8(json.byteLength);
  outView.setUint32(at, payloadBytes, true);
  meta.properties.forEach((property, i) =>
    out.set(columns[i], at + 8 + property.offset),
  );
  return out;
}

async function benchChunks(label: string, file: Uint8Array<ArrayBuffer>) {
  const header = RadFile.readHeader(file)!;
  // A full chunk from the middle of the file
  const index = Math.min(header.chunks.length - 1, header.chunks.length >> 1);
  const { offset, bytes } = header.chunks[index];
  const chunk = file.subarray(
    header.chunksStart + offset,
    header.chunksStart + offset + bytes,
  );
  const rows: (string | number)[][] = [];
  const variants: [string, Uint8Array][] = [
    ['as stored ("gz", raw deflate)', chunk],
    ["zstd columns", await recompress(chunk, "zstd")],
    ["uncompressed columns", await recompress(chunk, undefined)],
  ];
  for (const [name, each] of variants) {
    for (const [target, format] of [
      ["ext, no SH", { sh: false }],
      ["ext, with its SH", {}],
      ["packed, no SH", { layout: "packedSplats", sh: false }],
    ] as const) {
      const { ms, last } = await timed(
        () => LodRad.readChunk(header, each, format),
        Math.max(rounds, 9),
      );
      rows.push([
        name,
        target,
        last.splats.count,
        fixed(each.byteLength / 2 ** 20, 2),
        fixed(ms, 1),
        fixed(last.splats.count / ms / 1000, 2),
      ]);
      results.chunks.push({
        file: label,
        name,
        target,
        ms,
        bytes: each.byteLength,
      });
    }
  }
  table(
    `LodRad.readChunk, one chunk of ${label} (SH degree ${header.maxSh})`,
    ["columns", "into", "splats", "MiB", "ms", "M splats/s"],
    rows,
  );
}

const others = await baselines();
const trees = new Map<number, Uint32Array<ArrayBuffer>>();
const treeOf = (million: number) => {
  let words = trees.get(million);
  if (!words) {
    words = makeTree(Math.round(million * 1e6));
    trees.set(million, words);
  }
  return words;
};

if (wanted("cut")) {
  for (const million of sizes) {
    benchCuts(`a generated tree`, treeOf(million), POSES, others);
    trees.delete(million);
  }
}
if (wanted("many")) {
  benchMany(treeOf(Math.min(...sizes, 1)));
}

const small = makeSplats(treeOf(Math.min(...sizes, 1)));
// Float32 columns, so the decode is timed without an encoding's own cost
const smallFile = await LodRad.write(small, {
  radEncodings: {
    center: "f32",
    alpha: "f32",
    rgb: "f32",
    scales: "f32",
    orientation: "f32",
  },
});
if (wanted("nodes")) {
  await benchNodes("a generated tree", small, smallFile);
}
if (wanted("chunks")) {
  await benchChunks("a generated tree", smallFile);
}

for (const file of values.file) {
  if (!given("file", path.resolve(file))) {
    continue;
  }
  const bytes = new Uint8Array(readFileSync(file)) as Uint8Array<ArrayBuffer>;
  const name = path.basename(file);
  if (wanted("chunks")) {
    await benchChunks(name, bytes);
  }
  if (wanted("nodes") || wanted("cut")) {
    const start = performance.now();
    const { splats, lodNodes } = await LodRad.read(bytes, { sh: false });
    console.log(
      `\n${name}: ${millions(splats.count)} nodes read in ${fixed(performance.now() - start, 0)} ms`,
    );
    if (wanted("nodes")) {
      await benchNodes(name, splats as unknown as ArrayData, bytes);
    }
    if (wanted("cut")) {
      const words = lodNodes.bundles.lodNodes.channels.node.data.subarray(
        0,
        lodNodes.count * 5,
      );
      // Around the file's own root: its center, and one and three sizes away
      const floats = new Float32Array(words.buffer, words.byteOffset, 3);
      const [x, y, z] = floats;
      const size = LodNodes.nodeSize(lodNodes, 0);
      benchCuts(
        name,
        words,
        [
          { name: "center", origin: [x, y, z], facing: [0, 0, -1] },
          {
            name: "inside",
            origin: [x + size / 8, y, z + size / 8],
            facing: [-0.6, 0, -0.8],
          },
          { name: "edge", origin: [x, y, z + size / 2], facing: [0, 0, -1] },
          { name: "outside", origin: [x, y, z + size], facing: [0, 0, -1] },
          { name: "far", origin: [x + 3 * size, y, z], facing: [-1, 0, 0] },
        ],
        others,
      );
    }
  }
}

if (wanted("build")) {
  // The input: the leaves of a generated tree
  const leaves = LodNodes.leaves(LodNodes.from(small));
  const input = Splats.make(leaves.length);
  const [from, to] = [
    small.bundles.extSplats.channels,
    input.bundles.extSplats.channels,
  ];
  leaves.forEach((row, i) => {
    for (const channel of ["extA", "extB"] as const) {
      (to[channel].data as Uint32Array).set(
        (from[channel].data as Uint32Array).subarray(row * 4, row * 4 + 4),
        i * 4,
      );
    }
  });
  const rows: (string | number)[][] = [];
  const methods: LodBuildMethod[] = ["quick", "quality"];
  for (const method of methods) {
    const { ms, last } = await timed(
      () => LodBuilder.build(input, { method }),
      method === "quick" ? 3 : 1,
    );
    rows.push([
      method,
      millions(input.count),
      millions(last.splats.count),
      fixed(ms, 0),
      fixed(ms / (input.count / 1e6), 0),
    ]);
    results.build.push({
      method,
      input: input.count,
      nodes: last.splats.count,
      ms,
    });
  }
  table(
    "LodBuilder.build",
    ["method", "input splats", "nodes", "ms", "ms / M input splats"],
    rows,
  );
}

const about = machine();
console.log(`\n${machineLine(about)}`);
if (values.json) {
  writeFileSync(
    values.json,
    JSON.stringify(
      { date: new Date().toISOString(), machine: about, results },
      null,
      2,
    ),
  );
  console.log(`\nWrote ${values.json}`);
}
