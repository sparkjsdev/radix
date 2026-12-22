// The package's spark-build-lod command: builds a LoD tree over each splat file and writes it as
// a RAD file, which the spark-lod add-on and Spark load whole or page
//
//   npx spark-build-lod [options] <file> ...   (where @sparkjsdev/radix is installed)
//   npm run spark-build-lod -- [options] <file> ...   (the same, in this repo)
//   <file> ...               PLY, compressed PLY, SPZ, RAD or RDX; of one with a tree, its leaves
//   --quality                Spark's bhatt-lod (default), several times slower to build
//   --quick                  Spark's tiny-lod
//   --base <n>               how much each level grows, 1.1 to 16 (default 1.75, --quick 1.5)
//   --chunked                a header file and a .radc file per chunk beside it (default one file)
//   --max-sh <n>             the highest SH degree written, 0 to 4 (default the input's)
//   --zstd                   zstd columns, smaller with SH, which Spark does not read (default raw deflate)
//   --zstd-level <n>         --zstd at a level from 1 to 22 (default 19)
//   --min-box=<x,y,z>        leaves out the splats centered below this corner on any axis
//   --max-box=<x,y,z>        leaves out the splats centered above this corner on any axis
//   --within-dist=<x,y,z,r>  leaves out the splats centered farther than r from a point
//   --out <file>             the output of a single input (default <name>-lod.rad)
//   --out-dir <folder>       the outputs' folder (default each input's)
//   --help, -h               this list
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  ArrayData,
  RadFile,
  Sh,
  SplatFiles,
  Splats,
  type RadHeader,
  type ShDegree,
  type ShPalette,
  type Vec3,
} from "@sparkjsdev/radix/core";
import {
  LodBuilder,
  LodNodes,
  LodRad,
  LodTree,
  type LodNodesData,
} from "@sparkjsdev/radix/addons/spark-lod/core";

const USAGE = `Usage: spark-build-lod [options] <file> ...
  <file> ...               PLY, compressed PLY, SPZ, RAD or RDX; of one with a tree, its leaves
  --quality                Spark's bhatt-lod (default), several times slower to build
  --quick                  Spark's tiny-lod
  --base <n>               how much each level grows, 1.1 to 16 (default 1.75, --quick 1.5)
  --chunked                a header file and a .radc file per chunk beside it (default one file)
  --max-sh <n>             the highest SH degree written, 0 to 4 (default the input's)
  --zstd                   zstd columns, smaller with SH, which Spark does not read (default raw deflate)
  --zstd-level <n>         --zstd at a level from 1 to 22 (default 19)
  --min-box=<x,y,z>        leaves out the splats centered below this corner on any axis
  --max-box=<x,y,z>        leaves out the splats centered above this corner on any axis
  --within-dist=<x,y,z,r>  leaves out the splats centered farther than r from a point
  --out <file>             the output of a single input (default <name>-lod.rad)
  --out-dir <folder>       the outputs' folder (default each input's)
  --help, -h               this list`;

const RAD_MAGIC = 0x30444152; // "RAD0"
const RAD_CHUNK_MAGIC = 0x43444152; // "RADC"
// Node reads and writes less than 2 GiB in one call
const SLICE = 1 << 30;
// This repo's own npm script starts in the repo's folder, where the paths are the caller's
const CWD =
  process.env.npm_package_name === "@sparkjsdev/radix" &&
  process.env.npm_lifecycle_event === "spark-build-lod"
    ? (process.env.INIT_CWD ?? process.cwd())
    : process.cwd();

interface Options {
  method: "quick" | "quality";
  base?: number;
  chunked: boolean;
  maxSh: number;
  // The columns' zstd level, or raw deflate without
  zstdLevel?: number;
  minBox?: number[];
  maxBox?: number[];
  within?: number[];
}

const shown = (file: string) => path.relative(CWD, file) || file;
const counted = (n: number) => n.toLocaleString("en-US");
const sized = (bytes: number) =>
  bytes < 1e6
    ? `${(bytes / 1e3).toFixed(1)} kB`
    : bytes < 1e9
      ? `${(bytes / 1e6).toFixed(1)} MB`
      : `${(bytes / 1e9).toFixed(2)} GB`;
const plural = (n: number, noun: string) =>
  `${counted(n)} ${noun}${n === 1 ? "" : "s"}`;
const seconds = (since: number) =>
  `${((performance.now() - since) / 1000).toFixed(1)} s`;

const tty = process.stdout.isTTY;

// A step's progress, shown in place on a terminal
function progressOf(label: string) {
  let percent = -1;
  return (fraction: number) => {
    const now = Math.min(100, Math.floor(fraction * 100));
    if (tty && now !== percent) {
      percent = now;
      process.stdout.write(`\r\x1b[K  ${label} ${percent}%`);
    }
  };
}

function say(line: string) {
  console.log(`${tty ? "\r\x1b[K" : ""}${line}`);
}

function readBytes(file: string): Uint8Array<ArrayBuffer> {
  const size = statSync(file).size;
  const bytes = new Uint8Array(size);
  const fd = openSync(file, "r");
  try {
    for (let at = 0; at < size;) {
      const length = Math.min(SLICE, size - at);
      const read = readSync(fd, bytes.subarray(at, at + length), 0, length, at);
      if (read === 0) {
        throw new Error(`${shown(file)} ends at byte ${at} of ${size}`);
      }
      at += read;
    }
  } finally {
    closeSync(fd);
  }
  return bytes;
}

function writeBytes(file: string, bytes: Uint8Array) {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, "w");
  try {
    for (let at = 0; at < bytes.byteLength;) {
      const length = Math.min(SLICE, bytes.byteLength - at);
      at += writeSync(fd, bytes.subarray(at, at + length), 0, length, at);
    }
  } finally {
    closeSync(fd);
  }
}

// A RAD file's header: the magic, the JSON's length, and the JSON padded to 8 bytes
function headerBytes(meta: Record<string, unknown>): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const bytes = new Uint8Array(8 + ((json.byteLength + 7) & ~7));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, RAD_MAGIC, true);
  view.setUint32(4, json.byteLength, true);
  bytes.set(json, 8);
  return bytes;
}

// A RAD file with chunk files beside it as one file: the chunks after a header
// that gives their offsets
function joinChunks(
  header: RadHeader,
  file: Uint8Array,
  folder: string,
): Uint8Array<ArrayBuffer> {
  const chunks = header.chunks.map(({ offset, bytes, filename }) =>
    filename
      ? readBytes(path.join(folder, filename))
      : file.subarray(
          header.chunksStart + offset,
          header.chunksStart + offset + bytes,
        ),
  );
  let total = 0;
  const ranges = chunks.map((chunk) => {
    const range = { offset: total, bytes: chunk.byteLength };
    total += chunk.byteLength;
    return range;
  });
  const head = headerBytes({
    ...header.meta,
    allChunkBytes: total,
    chunks: ranges,
  });
  const joined = new Uint8Array(head.byteLength + total);
  joined.set(head);
  ranges.forEach(({ offset }, i) =>
    joined.set(chunks[i], head.byteLength + offset),
  );
  return joined;
}

// Rows of a table in a new one, copied in runs, without the bundles named
function pickRows(
  table: ArrayData,
  rows: Uint32Array,
  without: string[] = [],
): ArrayData {
  const out = new ArrayData({ count: rows.length, meta: table.meta });
  for (const [name, { def, meta }] of Object.entries(table.bundles)) {
    if (!without.includes(name)) {
      out.addBundle(name, def, { meta });
    }
  }
  for (let at = 0; at < rows.length;) {
    let end = at + 1;
    while (end < rows.length && rows[end] === rows[end - 1] + 1) {
      end += 1;
    }
    out.copyFrom(table, { srcStart: rows[at], dstStart: at, count: end - at });
    at = end;
  }
  return out;
}

// A file's splats with SH per splat, and of a file with a LoD tree its leaves:
// the splats the tree was built from
async function load(
  file: string,
): Promise<{ table: ArrayData; nodes: number }> {
  let bytes = readBytes(file);
  const magic =
    bytes.byteLength >= 4 ? new DataView(bytes.buffer).getUint32(0, true) : 0;
  if (magic === RAD_CHUNK_MAGIC) {
    throw new Error("one chunk of a chunked RAD file; give its header file");
  }
  let tree = false;
  if (magic === RAD_MAGIC) {
    const header = RadFile.readHeader(bytes);
    if (!header) {
      throw new Error("the file ends inside its header");
    }
    if (header.chunks.some(({ filename }) => filename)) {
      bytes = joinChunks(header, bytes, path.dirname(file));
    }
    tree = (header.meta.lodTree ?? header.meta.lod_tree) === true;
  }

  const options = {
    name: path.basename(file),
    onProgress: progressOf("reading"),
  };
  let table: ArrayData;
  let lodNodes: LodNodesData | undefined;
  let shPalette: ShPalette | undefined;
  if (tree) {
    const read = await LodRad.read(bytes, options);
    table = read.splats as unknown as ArrayData;
    ({ lodNodes, shPalette } = read);
  } else {
    const read = await SplatFiles.decode(bytes, options);
    table = read.splats as unknown as ArrayData;
    ({ shPalette } = read);
    // Another format's tree is a lodTree bundle beside its splats, as in RDX
    if (LodTree.find(table)) {
      lodNodes = LodNodes.from(table);
    }
  }
  if (lodNodes) {
    table = pickRows(table, LodNodes.leaves(lodNodes), ["lodTree"]);
  }
  return {
    table: shPalette?.expanded(table) ?? table,
    nodes: lodNodes ? lodNodes.count : 0,
  };
}

function crop(table: ArrayData, { minBox, maxBox, within }: Options) {
  if (!minBox && !maxBox && !within) {
    return table;
  }
  const { bundle } = Splats.get(table);
  const center: Vec3 = { x: 0, y: 0, z: 0 };
  const rows = new Uint32Array(table.count);
  let kept = 0;
  for (let i = 0; i < table.count; i += 1) {
    const { x, y, z } = Splats.loadCenter(bundle, i, center);
    const inside =
      (!minBox || (x >= minBox[0] && y >= minBox[1] && z >= minBox[2])) &&
      (!maxBox || (x <= maxBox[0] && y <= maxBox[1] && z <= maxBox[2])) &&
      (!within ||
        (x - within[0]) ** 2 + (y - within[1]) ** 2 + (z - within[2]) ** 2 <=
          within[3] ** 2);
    if (inside) {
      rows[kept++] = i;
    }
  }
  return kept === table.count ? table : pickRows(table, rows.subarray(0, kept));
}

// The table with SH of at most a degree, before the build merges it
function capSh(table: ArrayData, degree: number): ArrayData {
  const found = Sh.find(table.bundles);
  if (!found || found.degree <= degree) {
    return table;
  }
  if (degree === 0) {
    table.removeBundle(found.name);
    return table;
  }
  return Sh.convert(table, found.codec, { degree: degree as ShDegree });
}

async function build(input: string, output: string, options: Options) {
  const name = path.basename(input);
  let started = performance.now();
  const loaded = await load(input);
  const read = loaded.table.count;
  let table = crop(loaded.table, options);
  if (table.count === 0) {
    throw new Error("no splat is left to build over");
  }
  table = capSh(table, options.maxSh);
  const degree = Sh.find(table.bundles)?.degree ?? 0;
  say(
    `${name}: ${
      loaded.nodes > 0
        ? `${counted(read)} leaves of a tree of ${counted(loaded.nodes)} nodes`
        : `${counted(read)} splats`
    }${table.count < read ? `, ${counted(table.count)} after the crop` : ""}, ${
      degree > 0 ? `SH degree ${degree}` : "no SH"
    }, read in ${seconds(started)}`,
  );

  started = performance.now();
  const built = LodBuilder.build(table, {
    method: options.method,
    base: options.base,
    onProgress: progressOf("building"),
  });
  const leaves = LodNodes.leaves(built.lodNodes).length;
  say(
    `  ${options.method} tree of ${counted(built.splats.count)} nodes in ${seconds(started)}${
      leaves < table.count
        ? `, without ${counted(table.count - leaves)} splats that have no size, no opacity or a value that is not finite`
        : ""
    }`,
  );

  started = performance.now();
  // A chunked file's chunks are written as they are encoded, each a file
  // beside the header, named as Spark's --rad-chunked names them
  const prefix = `${path.basename(output).replace(/\.[^.]*$/, "")}-`;
  let chunkBytes = 0;
  const file = await LodRad.write(built.splats, {
    onProgress: progressOf("encoding"),
    radCompression: options.zstdLevel === undefined ? "gz" : "zstd",
    zstdLevel: options.zstdLevel,
    chunkFile: options.chunked
      ? (index, bytes) => {
          const filename = `${prefix}${index}.radc`;
          writeBytes(path.join(path.dirname(output), filename), bytes);
          chunkBytes += bytes.byteLength;
          return filename;
        }
      : undefined,
  });
  writeBytes(output, file);
  const chunks = Math.ceil(built.splats.count / 65536);
  say(
    `  wrote ${shown(output)}${
      options.chunked ? ` and ${plural(chunks, "chunk file")}` : ""
    }: ${sized(file.byteLength + chunkBytes)}${
      options.chunked ? "" : ` in ${plural(chunks, "chunk")}`
    }, in ${seconds(started)}`,
  );
}

// A list of numbers, as in --min-box=-1,0,2.5
function numbers(name: string, text: string | undefined, count: number) {
  if (text === undefined) {
    return undefined;
  }
  const list = text
    .split(",")
    .map((part) => (part.trim() === "" ? NaN : Number(part)));
  if (list.length !== count || list.some((n) => !Number.isFinite(n))) {
    throw new Error(`--${name} takes ${count} numbers with commas between`);
  }
  return list;
}

function parse() {
  const { values, positionals } = parseArgs({
    options: {
      quick: { type: "boolean", default: false },
      quality: { type: "boolean", default: false },
      base: { type: "string" },
      chunked: { type: "boolean", default: false },
      "max-sh": { type: "string", default: "4" },
      zstd: { type: "boolean", default: false },
      "zstd-level": { type: "string" },
      "min-box": { type: "string" },
      "max-box": { type: "string" },
      "within-dist": { type: "string" },
      out: { type: "string" },
      "out-dir": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (positionals.length === 0) {
    throw new Error("no input file");
  }
  if (values.quick && values.quality) {
    throw new Error("--quick and --quality are two methods; give one");
  }
  // An empty value, as of a variable that is not set, is no number
  const number = (text: string) => (text.trim() === "" ? NaN : Number(text));
  const base = values.base === undefined ? undefined : number(values.base);
  if (base !== undefined && !(base >= 1.1 && base <= 16)) {
    throw new Error("--base takes a number from 1.1 to 16");
  }
  const maxSh = number(values["max-sh"]);
  if (!Number.isInteger(maxSh) || maxSh < 0 || maxSh > 4) {
    throw new Error("--max-sh takes 0, 1, 2, 3 or 4");
  }
  const level = values["zstd-level"];
  const zstdLevel =
    level !== undefined ? number(level) : values.zstd ? 19 : undefined;
  if (
    zstdLevel !== undefined &&
    !(Number.isInteger(zstdLevel) && zstdLevel >= 1 && zstdLevel <= 22)
  ) {
    throw new Error("--zstd-level takes a whole number from 1 to 22");
  }
  const within = numbers("within-dist", values["within-dist"], 4);
  if (within && within[3] < 0) {
    throw new Error("--within-dist takes a radius of 0 or more");
  }
  const options: Options = {
    method: values.quick ? "quick" : "quality",
    base,
    chunked: values.chunked,
    maxSh,
    zstdLevel,
    minBox: numbers("min-box", values["min-box"], 3),
    maxBox: numbers("max-box", values["max-box"], 3),
    within,
  };

  const inputs = positionals.map((file) => path.resolve(CWD, file));
  for (const input of inputs) {
    if (!existsSync(input) || !statSync(input).isFile()) {
      throw new Error(`${shown(input)} is not a file`);
    }
  }
  if (values.out !== undefined && values["out-dir"] !== undefined) {
    throw new Error("--out and --out-dir both place the output; give one");
  }
  if (values.out !== undefined && inputs.length > 1) {
    throw new Error(
      "--out names the output of a single input; --out-dir places several",
    );
  }
  // <name>-lod.rad, a name that already ends in -lod kept as it is
  const outputs = inputs.map((input) =>
    values.out !== undefined
      ? path.resolve(CWD, values.out)
      : path.resolve(
          CWD,
          values["out-dir"] ?? path.dirname(input),
          `${path
            .basename(input)
            .replace(/\.[^.]*$/, "")
            .replace(/-lod$/, "")}-lod.rad`,
        ),
  );
  // What a path names: a file that exists by its device and inode, which a
  // link to it shares, and a new one by its folder's real path
  const identity = (file: string) => {
    if (existsSync(file)) {
      const { dev, ino } = statSync(file);
      return `${dev}:${ino}`;
    }
    const folder = path.dirname(file);
    return path.join(
      existsSync(folder) ? realpathSync(folder) : folder,
      path.basename(file),
    );
  };
  const read = inputs.map(identity);
  const written = outputs.map(identity);
  outputs.forEach((output, i) => {
    const over = read.indexOf(written[i]);
    if (over >= 0) {
      throw new Error(
        `${shown(inputs[i])} would be written over ${
          over === i ? "itself" : `the input ${shown(inputs[over])}`
        }; place its output with --out or --out-dir`,
      );
    }
    const first = written.indexOf(written[i]);
    if (first !== i) {
      throw new Error(
        `${shown(inputs[first])} and ${shown(inputs[i])} would both be written to ${shown(output)}`,
      );
    }
  });
  return { options, inputs, outputs };
}

let parsed: ReturnType<typeof parse>;
try {
  parsed = parse();
} catch (error) {
  console.error(
    `spark-build-lod: ${(error as Error).message}\n--help lists the options`,
  );
  process.exit(1);
}

const { options, inputs, outputs } = parsed;
for (const [i, input] of inputs.entries()) {
  try {
    await build(input, outputs[i], options);
  } catch (error) {
    if (tty) {
      process.stdout.write("\r\x1b[K");
    }
    console.error(`${shown(input)}: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
