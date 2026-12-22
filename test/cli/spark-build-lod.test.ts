// The spark-build-lod command as the package ships it, in dist/: npm run test:cli builds it first
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  link,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  PlyFile,
  RadFile,
  Sh,
  Splats,
  type ArrayData,
} from "@sparkjsdev/radix/core";
import { LodNodes, LodRad } from "@sparkjsdev/radix/addons/spark-lod/core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { cloud, validTree } from "../unit/addons/spark-lod/helpers.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const COMMAND = path.join(ROOT, "dist/addons/spark-lod/spark-build-lod.js");
const run = promisify(execFile);
let folder = "";

beforeAll(async () => {
  if (!existsSync(COMMAND)) {
    throw new Error(
      "dist/ has no spark-build-lod: run npm run test:cli, which builds it",
    );
  }
  // The command names files from its folder, which it sees without links
  folder = await realpath(
    await mkdtemp(path.join(tmpdir(), "spark-build-lod-")),
  );
});

afterAll(() => folder && rm(folder, { recursive: true, force: true }));

async function command(...args: string[]) {
  try {
    const { stdout, stderr } = await run(process.execPath, [COMMAND, ...args], {
      cwd: folder,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const { code, stdout, stderr } = error as {
      code: number;
      stdout: string;
      stderr: string;
    };
    return { code, stdout, stderr };
  }
}

async function ply(name: string, data: ArrayData) {
  const file = path.join(folder, name);
  await writeFile(file, PlyFile.write(data));
  return file;
}

// Each axis's coordinates in order, of some rows or of all
function sortedCenters(data: ArrayData, rows?: Uint32Array) {
  const { bundle } = Splats.get(data);
  const count = rows?.length ?? data.count;
  const axes = [0, 1, 2].map(() => new Float32Array(count));
  const center = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < count; i += 1) {
    Splats.loadCenter(bundle, rows ? rows[i] : i, center);
    axes[0][i] = center.x;
    axes[1][i] = center.y;
    axes[2][i] = center.z;
  }
  return axes.map((axis) => axis.sort());
}

// The tree of a table of nodes: each node's child count and first child
function treeOf(nodes: Uint32Array, count: number) {
  const tree = new Uint32Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    tree[i * 2] = nodes[i * 5 + 3] & 0xffff;
    tree[i * 2 + 1] = nodes[i * 5 + 4];
  }
  return tree;
}

test("spark-build-lod: a PLY file becomes <name>-lod.rad, a tree with every splat a leaf", async () => {
  const input = cloud(6000, 21);
  const file = await ply("cloud.ply", input);
  const { code, stdout, stderr } = await command(file);
  expect([code, stderr]).toEqual([0, ""]);
  expect(stdout).toContain("cloud.ply: 6,000 splats, SH degree 1");
  expect(stdout).toContain("quality tree of");
  expect(stdout).toContain("wrote cloud-lod.rad");

  const bytes = await readFile(path.join(folder, "cloud-lod.rad"));
  const header = RadFile.readHeader(bytes)!;
  expect(header.meta.lodTree).toBe(true);
  expect(LodRad.root(header)).toBeDefined();
  const { splats, lodNodes } = await LodRad.read(bytes);
  const table = splats as unknown as ArrayData;
  expect(table.count).toBeGreaterThan(6000);
  expect(Sh.find(table.bundles)?.degree).toBe(1);
  expect(
    validTree(
      table.bundles.lodTree.channels.node.data as Uint32Array,
      table.count,
    ),
  ).toBeUndefined();

  // The leaves are the input's splats, at the file's precision
  const leaves = LodNodes.leaves(lodNodes);
  expect(leaves).toHaveLength(6000);
  const got = sortedCenters(table, leaves);
  sortedCenters(input).forEach((axis, a) => {
    let worst = 0;
    for (let i = 0; i < axis.length; i += 1) {
      worst = Math.max(worst, Math.abs(got[a][i] - axis[i]));
    }
    expect(worst, `axis ${a}`).toBeLessThan(1e-3);
  });
}, 60_000);

test("spark-build-lod --quick --chunked: a header and a file per chunk, read back by chunk and built over again", async () => {
  const file = await ply("big.ply", cloud(70000, 22, false));
  const { code, stdout, stderr } = await command(
    "--quick",
    "--chunked",
    "--out-dir",
    "parts",
    file,
  );
  expect([code, stderr]).toEqual([0, ""]);
  expect(stdout).toContain("quick tree of");
  expect(stdout).toContain("and 2 chunk files");

  const parts = path.join(folder, "parts");
  expect((await readdir(parts)).sort()).toEqual([
    "big-lod-0.radc",
    "big-lod-1.radc",
    "big-lod.rad",
  ]);
  const head = await readFile(path.join(parts, "big-lod.rad"));
  const header = RadFile.readHeader(head)!;
  expect(head.byteLength).toBe(header.chunksStart);
  expect(header.chunks.map(({ filename }) => filename)).toEqual([
    "big-lod-0.radc",
    "big-lod-1.radc",
  ]);
  const nodes = new Uint32Array(header.count * 5);
  let leaves = 0;
  for (const [index, { filename, bytes }] of header.chunks.entries()) {
    const chunk = await readFile(path.join(parts, filename!));
    expect(chunk.byteLength).toBe(bytes);
    const read = await LodRad.readChunk(header, chunk);
    expect(read.base).toBe(index * 65536);
    expect(read.splats.count).toBe(Math.min(65536, header.count - read.base));
    nodes.set(
      read.lodNodes.bundles.lodNodes.channels.node.data.subarray(
        0,
        read.lodNodes.count * 5,
      ),
      read.base * 5,
    );
    leaves += LodNodes.leaves(read.lodNodes).length;
  }
  expect(leaves).toBe(70000);
  expect(validTree(treeOf(nodes, header.count), header.count)).toBeUndefined();

  // A file with a tree is an input too: its leaves, from the chunk files
  const again = await command(
    "--quick",
    "--out",
    "again.rad",
    path.join(parts, "big-lod.rad"),
  );
  expect([again.code, again.stderr]).toEqual([0, ""]);
  expect(again.stdout).toContain(
    `70,000 leaves of a tree of ${header.count.toLocaleString("en-US")} nodes`,
  );
  const whole = RadFile.readHeader(
    await readFile(path.join(folder, "again.rad")),
  )!;
  expect(whole.count).toBeGreaterThan(70000);
  expect(whole.chunks.map(({ filename }) => filename)).toEqual([
    undefined,
    undefined,
  ]);
}, 60_000);

test("spark-build-lod --min-box, --max-box, --within-dist, --max-sh and --base: a tree of another shape over the splats inside the crop, without SH", async () => {
  const input = cloud(4000, 25);
  const file = await ply("crop.ply", input);
  // The splats the three crops leave together
  const { bundle } = Splats.get(input);
  const center = { x: 0, y: 0, z: 0 };
  let inside = 0;
  for (let i = 0; i < input.count; i += 1) {
    const { x, y, z } = Splats.loadCenter(bundle, i, center);
    inside +=
      x >= -2 && y >= -2 && x <= 5 && x * x + y * y + z * z <= 36 ? 1 : 0;
  }
  expect(inside).toBeGreaterThan(200);
  expect(inside).toBeLessThan(2000);
  const crops = [
    "--min-box=-2,-2,-100",
    "--max-box=5,100,100",
    "--within-dist=0,0,0,6",
  ];

  const { code, stdout, stderr } = await command(
    "--quick",
    ...crops,
    "--max-sh",
    "0",
    "--base",
    "4",
    "--out",
    "cropped.rad",
    file,
  );
  expect([code, stderr]).toEqual([0, ""]);
  expect(stdout).toContain(
    `4,000 splats, ${inside.toLocaleString("en-US")} after the crop, no SH`,
  );
  const { splats, lodNodes } = await LodRad.read(
    await readFile(path.join(folder, "cropped.rad")),
  );
  const table = splats as unknown as ArrayData;
  expect(Sh.find(table.bundles)).toBeUndefined();
  const leaves = LodNodes.leaves(lodNodes);
  expect(leaves).toHaveLength(inside);
  const [xs, ys] = sortedCenters(table, leaves);
  expect(xs[0]).toBeGreaterThanOrEqual(-2 - 1e-3);
  expect(xs.at(-1)).toBeLessThanOrEqual(5 + 1e-3);
  expect(ys[0]).toBeGreaterThanOrEqual(-2 - 1e-3);

  // The default base grows the levels by less, so its tree has more nodes,
  // and without --max-sh the SH stays
  const plain = await command("--quick", ...crops, "--out", "plain.rad", file);
  expect([plain.code, plain.stderr]).toEqual([0, ""]);
  const finer = await LodRad.read(
    await readFile(path.join(folder, "plain.rad")),
  );
  expect(LodNodes.leaves(finer.lodNodes)).toHaveLength(inside);
  expect(finer.splats.count).toBeGreaterThan(table.count);
  expect(Sh.find((finer.splats as unknown as ArrayData).bundles)?.degree).toBe(
    1,
  );

  // SH of degree 4 is kept, and a lower --max-sh cuts it
  const deep = await ply("deep.ply", cloud(300, 26, 4));
  for (const [args, degree] of [
    [[], 4],
    [["--max-sh", "3"], 3],
  ] as const) {
    const built = await command("--quick", ...args, "--out", "deep.rad", deep);
    expect([built.code, built.stderr]).toEqual([0, ""]);
    expect(built.stdout).toContain(`300 splats, SH degree ${degree}`);
    const file = await readFile(path.join(folder, "deep.rad"));
    expect(RadFile.readHeader(file)!.maxSh).toBe(degree);
    const read = (await LodRad.read(file)).splats as unknown as ArrayData;
    expect(Sh.find(read.bundles)?.degree).toBe(degree);
  }

  // --zstd compresses the same columns another way
  const sizes: number[] = [];
  for (const args of [[], ["--zstd"], ["--zstd-level", "3"]]) {
    const built = await command("--quick", ...args, "--out", "deep.rad", deep);
    expect([built.code, built.stderr]).toEqual([0, ""]);
    const file = await readFile(path.join(folder, "deep.rad"));
    const text = file.toString("latin1");
    expect(text.includes('"compression":"zstd"')).toBe(args.length > 0);
    expect(text.includes('"compression":"gz"')).toBe(args.length === 0);
    expect((await LodRad.read(file)).splats.count).toBeGreaterThan(300);
    sizes.push(file.byteLength);
  }
  expect(sizes[1]).toBeLessThan(sizes[2]);

  // A crop that leaves nothing fails by the file's name
  const empty = await command("--within-dist=100,100,100,1", file);
  expect(empty.code).toBe(1);
  expect(empty.stderr).toContain("crop.ply: no splat is left to build over");
}, 60_000);

test("spark-build-lod: a wrong call exits with 1 and writes nothing", async () => {
  const file = await ply("small.ply", cloud(200, 23, false));
  const before = await stat(file);
  // Other names of the input: a link to it, a second name of the same file,
  // and its own name in a folder that is a link to its folder
  await symlink(file, path.join(folder, "alias.rad"));
  await link(file, path.join(folder, "twin.rad"));
  await symlink(folder, path.join(folder, "same"));
  const other = await ply("small-lod.ply", cloud(200, 24, false));
  const listed = (await readdir(folder)).sort();
  const cases: [string[], string][] = [
    [["--out", file, file], "would be written over itself"],
    [["--out", "alias.rad", file], "would be written over itself"],
    [["--out", "twin.rad", file], "would be written over itself"],
    [["--out", "same/small.ply", file], "would be written over itself"],
    // Two outputs that are one file, by their folder's two names
    [
      [file, path.join("same", path.basename(other))],
      "would both be written to",
    ],
    [["--nope", file], "Unknown option '--nope'"],
    [["--quick", "--quality", file], "two methods"],
    [["--max-sh", "5", file], "--max-sh takes 0, 1, 2, 3 or 4"],
    // An empty value, as of a variable that is not set, is no degree
    [["--max-sh=", file], "--max-sh takes 0, 1, 2, 3 or 4"],
    [["--zstd-level", "23", file], "--zstd-level takes a whole number"],
    [["--zstd-level=", file], "--zstd-level takes a whole number"],
    [["--base", "1.05", file], "--base takes a number from 1.1 to 16"],
    [["--base", "17", file], "--base takes a number from 1.1 to 16"],
    [["--base=", file], "--base takes a number from 1.1 to 16"],
    [["--min-box=1,2", file], "--min-box takes 3 numbers"],
    [["--max-box=1,2,x", file], "--max-box takes 3 numbers"],
    [["--within-dist=0,0,0,-1", file], "a radius of 0 or more"],
    [[path.join(folder, "missing.ply")], "missing.ply is not a file"],
    [[], "no input file"],
  ];
  for (const [args, message] of cases) {
    const { code, stdout, stderr } = await command(...args);
    expect([code, stdout], args.join(" ")).toEqual([1, ""]);
    expect(stderr).toContain(message);
    expect(stderr).toContain("--help lists the options");
  }
  expect((await readdir(folder)).sort()).toEqual(listed);
  expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);

  // A file that is no splat file fails by name, and the others are still built
  const junk = path.join(folder, "junk.ply");
  await writeFile(junk, "not a splat file");
  const mixed = await command("--quick", junk, file);
  expect(mixed.code).toBe(1);
  expect(mixed.stderr).toContain("junk.ply: ");
  expect(mixed.stdout).toContain("wrote small-lod.rad");

  const help = await command("--help");
  expect(help.code).toBe(0);
  expect(help.stdout).toContain("Usage: spark-build-lod [options] <file> ...");
  expect(help.stdout).toContain("--help, -h");
}, 60_000);
