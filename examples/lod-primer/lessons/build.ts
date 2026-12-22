// Lesson 9: build and ship, in three parts. A world without a tree gets one
// in the page, by either method; the built tree is drawn from memory, or
// written as a RAD file and streamed from those bytes; and a picture of what
// the command writes, as one file and as a file per chunk.
import {
  RadFile,
  loadSplats,
  type ArrayData,
  type RadHeader,
} from "@sparkjsdev/radix";
import {
  LodRad,
  RadSource,
  buildLod,
  type LodBuilt,
} from "@sparkjsdev/radix/addons/spark-lod";
import { Diagram, type ArrowSpec, type TileSpec } from "../diagram.js";
import { MONO } from "../glyphs.js";
import { INK, PART, hex, type Part, type Rgb } from "../ink.js";
import { Parts, placeOf, stand, type Context, type Lesson } from "../lesson.js";
import { Session, levelArrays } from "../session.js";
import type { Rect } from "../stage.js";
import { treeInfo, type TreeInfo } from "../trees.js";
import type { Ui } from "../ui.js";
import { creditOf, worldOf, type World } from "../worlds.js";

const FAINT = hex(INK.faint);
const DIM = hex(INK.dim);
const TEXT = hex(INK.text);
const CORAL = hex(PART.source);

// A chunk's color in the pictures of a file
function chunkColor(chunk: number): Rgb {
  const hue = (chunk * 0.61803398875) % 1;
  const part = (shift: number) =>
    Math.max(0, Math.min(1, Math.abs(((hue + shift) % 1) * 6 - 3) - 1)) * 0.8 +
    0.1;
  return [part(0), part(2 / 3), part(1 / 3)];
}

const tile = (
  id: string,
  label: string,
  x: number,
  y: number,
  about: string,
  part?: Part,
): TileSpec => ({ id, label, x, y, about, part });
const arrow = (
  from: string,
  to: string,
  part?: Part,
  label?: string,
  aside?: number,
): ArrowSpec => ({ id: `${from}-${to}`, from, to, part, label, aside });

const ways = new Diagram(
  [
    tile(
      "splats",
      "splats",
      0.07,
      0.5,
      "Any table of splats: a file that was loaded, or splats made in the page.",
    ),
    tile(
      "build",
      "buildLod",
      0.26,
      0.5,
      "Builds the tree on one of the add-on's workers. `LodBuilder.build` does the same on the calling thread.",
      "tree",
    ),
    tile(
      "built",
      "{ splats, lodNodes }",
      0.52,
      0.5,
      "A `LodBuilt`: a new table with every node as a splat and its `lodTree` bundle, and the nodes a cut reads.",
      "tree",
    ),
    tile(
      "selector",
      "LodSelector",
      0.86,
      0.18,
      "`addTree` takes the built tree as it is, or a source that streams it.",
      "selector",
    ),
    tile(
      "file",
      "world-lod.rad",
      0.52,
      0.88,
      "`LodRad.write(built.splats)` gives the file's bytes. Spark loads the same file.",
      "source",
    ),
    tile(
      "source",
      "RadSource",
      0.86,
      0.88,
      "Streams the file through a pager. `loadLodSplats` loads it whole.",
      "source",
    ),
  ],
  [
    arrow("splats", "build"),
    arrow("build", "built", "tree"),
    arrow("built", "selector", "selector", "addTree"),
    arrow("built", "file", "source", "LodRad.write"),
    arrow("file", "source", "source"),
    arrow("source", "selector", "source", "addTree"),
  ],
);

const parts = new Parts(3);
let world: World;
// The world's own splats, read once
let plain: Promise<ArrayData> | undefined;
let built: { tree: LodBuilt; info: TreeInfo; seconds: number } | undefined;
// The built tree as a RAD file, once it was asked for
let file:
  | { bytes: Uint8Array<ArrayBuffer>; header: RadHeader; megabytes: number }
  | undefined;
let session: Session | undefined;
let opening = 0;
// The build under way, which the next one and the lesson's end stop
let building: AbortController | undefined;
let quality = false;
// Whether the second part draws from the file, where it otherwise draws the built tree from memory
let fromFile = false;
let note: ReturnType<Diagram["about"]>;
// How far the read and the build are, 0 to 1
const progress = { read: 0, build: 0 };

// Reads the world and builds its tree, then shows it
async function make(ctx: Context) {
  const mine = (opening += 1);
  session?.dispose();
  session = undefined;
  built = undefined;
  file = undefined;
  progress.build = 0;
  plain ??= loadSplats(world.plain!, {
    sh: false,
    worker: true,
    onProgress: (fraction) => {
      progress.read = fraction;
    },
  }) as unknown as Promise<ArrayData>;
  const splats = await plain;
  if (mine !== opening) {
    return;
  }
  progress.read = 1;
  building?.abort();
  building = new AbortController();
  const { signal } = building;
  const started = performance.now();
  const tree = await buildLod(splats, {
    method: quality ? "quality" : "quick",
    onProgress: (fraction) => {
      progress.build = fraction;
    },
    signal,
  }).catch((error: unknown) => {
    // A build that was stopped has nothing to report
    if (signal.aborted) {
      return undefined;
    }
    throw error;
  });
  if (!tree) {
    return;
  }
  const seconds = (performance.now() - started) / 1000;
  const info = await treeInfo(tree.splats);
  if (mine !== opening) {
    return;
  }
  progress.build = 1;
  built = { tree, info, seconds };
  await present(ctx);
}

// The built tree as a file, written once
async function written() {
  if (!file && built) {
    const { tree } = built;
    const bytes = await LodRad.write(tree.splats);
    if (built?.tree === tree) {
      file = {
        bytes,
        header: RadFile.readHeader(bytes)!,
        megabytes: bytes.byteLength / 2 ** 20,
      };
    }
  }
  return file;
}

// Draws the built tree as the part asks: from memory, or streamed from its file's bytes
async function present(ctx: Context) {
  if (!built) {
    return;
  }
  const mine = (opening += 1);
  session?.dispose();
  session = undefined;
  const { stage } = ctx;
  const { tree, info } = built;
  const matrixWorld = placeOf(world);
  // The third part draws no world, and only needs the file
  if (parts.at === 2) {
    await written();
    if (mine === opening) {
      ctx.refresh();
    }
    return;
  }
  if (fromFile && parts.at === 1) {
    const made = await written();
    if (mine !== opening || !made) {
      return;
    }
    const streamed = new Session(stage, ctx.sound, {
      pager: { pages: made.header.chunks.length + 4 },
      onError: ctx.fail,
    });
    const source = await RadSource.open(made.bytes).catch((error: unknown) => {
      streamed.dispose();
      throw error;
    });
    if (mine !== opening) {
      streamed.dispose();
      return;
    }
    streamed.sources.push(source);
    streamed.add(
      streamed.selector.addTree(source),
      { matrixWorld },
      { look: { by: "chunk" } },
    );
    session = streamed;
  } else {
    const whole = new Session(stage, ctx.sound, { onError: ctx.fail });
    const levels = levelArrays(stage.renderer, info.level);
    whole.owned.push(levels);
    whole.add(
      whole.selector.addTree({
        splats: tree.splats,
        lodNodes: tree.lodNodes.clone(),
      }),
      { matrixWorld },
      parts.at === 0 ? { levels, top: info.top } : { look: { by: "chunk" } },
    );
    session = whole;
  }
  ctx.refresh();
}

// Where the picture of the files puts the chunked output, in units under the band's top:
// lower in a narrow band, whose labels take more lines
const chunkedTop = (band: Rect) => band.y + (band.w < 440 ? 182 : 150);

const megabytes = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MB`;
const kilobytes = (bytes: number) =>
  `${Math.max(1, Math.round(bytes / 1024))} KB`;

// What the command writes, drawn to scale: one file, and a file per chunk
function drawFiles({ stage }: Context, band: Rect, header: RadHeader) {
  const { dots } = stage;
  const bytes = header.chunks.map((chunk) => chunk.bytes);
  const total = header.chunksStart + bytes.reduce((sum, each) => sum + each, 0);
  const left = band.x + 14;
  const width = band.w - 28;
  // The header is a few kilobytes, drawn wide enough to see
  const head = Math.max(10, (header.chunksStart / total) * width);
  const scale = (width - head) / (total - header.chunksStart);

  // One file: the header, then the chunks
  const y = band.y + 62;
  let x = left;
  dots.box(x + head / 2, y, head / 2 - 0.8, 12, TEXT, 0.9);
  x += head;
  bytes.forEach((each, chunk) => {
    const w = each * scale;
    dots.box(
      x + w / 2,
      y,
      Math.max(1, w / 2 - 0.8),
      12,
      chunkColor(chunk),
      0.9,
    );
    x += w;
  });
  dots.frame(left, y - 13, width, 26, 1, FAINT, 0.8);
  // A tick from the header to its label, and a bracket under one chunk: a range request
  dots.line(left + head / 2, y + 14, left + head / 2, y + 30, 1, CORAL, 0.9);
  const at = Math.min(2, bytes.length - 1);
  const from =
    left +
    head +
    bytes.slice(0, at).reduce((sum, each) => sum + each, 0) * scale;
  const to = from + bytes[at] * scale;
  dots.line(from + 1, y + 18, to - 1, y + 18, 1.2, DIM);
  dots.line(from + 1, y + 14, from + 1, y + 18, 1.2, DIM);
  dots.line(to - 1, y + 14, to - 1, y + 18, 1.2, DIM);
  dots.line((from + to) / 2, y + 18, (from + to) / 2, y + 30, 1, DIM);

  // A file per chunk: the header alone, then each chunk as a file of its own
  const top = chunkedTop(band);
  const gap = 8;
  let fx = left;
  let fy = top + 30;
  const one = (w: number, color: Rgb) => {
    if (fx + w > left + width) {
      fx = left;
      fy += 34;
    }
    dots.box(fx + w / 2, fy, w / 2, 10, color, 0.9);
    // A file's folded corner
    dots.box(fx + w - 2.5, fy - 7.5, 2.5, 2.5, hex(INK.paper), 1);
    fx += w + gap;
  };
  one(head, TEXT);
  // The files in one row where they fit, on a scale that leaves room for the gaps between them
  const room = width - head - gap * (bytes.length + 1);
  const each = room / (total - header.chunksStart);
  bytes.forEach((size, chunk) =>
    one(Math.max(6, size * each), chunkColor(chunk)),
  );
}

export const build: Lesson = {
  heading: "Build and ship",
  parts,
  credit: () => creditOf(world),
  enter(ctx) {
    // The build is over a world's own splats, which the Marble worlds come with
    const asked = worldOf(ctx.params.get("world"));
    world = asked.plain ? asked : worldOf(null);
    stand(ctx.stage, world);
    plain = undefined;
    progress.read = 0;
    note = undefined;
    make(ctx).catch(ctx.fail);
  },
  turned(ctx) {
    note = undefined;
    present(ctx).catch(ctx.fail);
  },
  leave() {
    opening += 1;
    building?.abort();
    building = undefined;
    session?.dispose();
    session = undefined;
    built = undefined;
    file = undefined;
    plain = undefined;
  },
  waiting: () =>
    !built
      ? "the read and the build"
      : parts.at === 2
        ? file
          ? undefined
          : "the file to be written"
        : !session
          ? "the tree to be added"
          : session.drawn === 0
            ? "the first cut"
            : undefined,
  chip(id, ctx) {
    if (id === "quick" || id === "quality") {
      if (quality !== (id === "quality")) {
        quality = id === "quality";
        make(ctx).catch(ctx.fail);
      }
    } else if (id === "memory" || id === "file") {
      if (fromFile !== (id === "file")) {
        fromFile = id === "file";
        present(ctx).catch(ctx.fail);
      }
    } else {
      note = ways.about(id);
    }
  },
  frame(_dt, ctx) {
    const { stage, ui, time } = ctx;
    session?.frame(time);
    const { band } = ui.layout;
    if (!band) {
      return;
    }
    if (parts.at === 1) {
      ways.marked = fromFile
        ? ["built-file", "file-source", "source-selector"]
        : "built-selector";
      ways.draw(stage.dots, time);
    } else if (parts.at === 2 && file) {
      drawFiles(ctx, band, file.header);
    }
  },
  screen: () => {
    const nodes = {
      id: "nodes",
      label: "nodes, k",
      part: "tree" as const,
      value: () => (built?.info.count ?? 0) / 1000,
      text: (value: number) => value.toFixed(0),
    };
    if (parts.at === 0) {
      return {
        heading: "Build a tree",
        caption:
          "Any splats can get a tree. `buildLod` builds one on a worker and gives back `{ splats, lodNodes }`. It leaves out splats that have no size or no opacity.\n\n`quick` merges the nodes that share a grid cell, level by level. `quality` merges each node with the neighbor most like it. It takes several times longer, and which of the two draws better depends on the scene.",
        code: `const built = await buildLod(splats, { method: "${quality ? "quality" : "quick"}" });`,
        codeSize: 11.5,
        chips: [
          {
            id: "quick",
            label: "quick",
            name: "Build with the quick method",
            lit: !quality,
            part: "tree",
            group: "method",
          },
          {
            id: "quality",
            label: "quality",
            name: "Build with the quality method, which takes several times longer",
            lit: quality,
            part: "tree",
            group: "method",
          },
        ],
        gauges: [
          {
            id: "read",
            label: "1 read, %",
            short: "read",
            part: "source",
            value: () => progress.read * 100,
            of: () => 100,
            text: (value) => String(Math.round(value)),
          },
          {
            id: "build",
            label: "2 build, %",
            short: "build",
            part: "tree",
            value: () => progress.build * 100,
            of: () => 100,
            text: (value) => String(Math.round(value)),
          },
          nodes,
          {
            id: "seconds",
            label: "build time, s",
            short: "build, s",
            part: "tree",
            value: () => built?.seconds ?? 0,
            text: (value) => value.toFixed(1),
          },
        ],
        hint: built
          ? `${world.splats.toLocaleString("en-US")} splats, ${built.info.leaves.length.toLocaleString("en-US")} of them leaves of the tree. On the overview a color is a level.`
          : "reading the file and building its tree",
      };
    }
    if (parts.at === 1) {
      return {
        heading: "Draw it, or save it",
        caption:
          "A built tree goes one of two ways. `addTree(built)` draws it now: the whole tree is in memory, and no pager is needed. `LodRad.write` saves it as a RAD file, to load whole with `loadLodSplats` or to stream with `RadSource`, in Radix and in Spark.\n\nSwitch between the two. On the overview a color is a chunk.",
        code: "// Draw it now, whole\nconst tree = selector.addTree(built);\n\n// Or save it, and stream it later\nconst file = await LodRad.write(built.splats);\nconst streamed = selector.addTree(await RadSource.open(file));",
        codeSize: 10.5,
        chips: [
          {
            id: "memory",
            label: "memory",
            name: "Draw the built tree from memory",
            lit: !fromFile,
            part: "selector",
            group: "drawn from",
          },
          {
            id: "file",
            label: "the file",
            name: "Write the tree as a RAD file and stream it from those bytes",
            lit: fromFile,
            part: "source",
            group: "drawn from",
          },
        ],
        band: 186,
        gauges: [
          nodes,
          {
            id: "file-mb",
            label: "RAD file, MB",
            short: "file, MB",
            part: "source",
            value: () => file?.megabytes ?? 0,
            text: (value) => (value > 0 ? value.toFixed(1) : "-"),
          },
          ...(session?.pager ? session.gauges().slice(1, 2) : []),
          ...(session ? session.gauges().slice(0, 1) : []),
        ],
        extras: (layout, ui) =>
          layout.band
            ? ways.explained(
                ui,
                layout.band,
                layout.band.w < 440 ? 10 : 11.5,
                note,
              )
            : [],
      };
    }
    return {
      heading: "The file",
      caption:
        "`spark-build-lod` builds trees for files, in Node. It writes one RAD file: a header, then the chunks. A reader gets the header with one range request and each chunk with another.\n\n`--chunked` writes the header and every chunk as files of their own, for a host that answers no range requests. A RAD file's compact encodings round values, so keep the source file.",
      code: "npx spark-build-lod world.spz            # one file\nnpx spark-build-lod --chunked world.spz  # a file per chunk",
      codeSize: 11,
      chips: [],
      views: false,
      gauges: [],
      hint: "the command's method is quality unless it is given --quick",
      extras: (layout, ui) =>
        layout.band && file ? fileTexts(ui, layout.band, file.header) : [],
    };
  },
};

// The words of the picture of the files
function fileTexts(ui: Ui, band: Rect, header: RadHeader) {
  const small = (text: string, color: string = INK.faint) =>
    ui.text(text, {
      size: 10.5,
      lineHeight: 15,
      font: MONO,
      color,
      align: "left",
      maxWidth: band.w - 28,
    });
  const at = (
    key: string,
    block: ReturnType<typeof small>,
    x: number,
    y: number,
  ) => ui.place(key, block, x + block.width / 2, y + block.height / 2);
  const total =
    header.chunksStart +
    header.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
  const count = header.chunks.length;
  const left = band.x + 14;
  const top = chunkedTop(band);
  const third = header.chunks[Math.min(2, count - 1)];
  const from = header.chunksStart + third.offset;
  const { bounds } = header;
  const box = bounds?.max
    .map((max, axis) => (max - bounds.min[axis]).toFixed(1))
    .join(" x ");
  const root = LodRad.root(header);
  const narrow = band.w < 440;
  const values = [
    `${header.count.toLocaleString("en-US")} nodes, in chunks of ${header.chunkSize.toLocaleString("en-US")}`,
    "each chunk's offset and bytes, or its file's name",
    `the box of the centers${box ? `: ${box}` : ""}`,
    `the root splat${root ? `, of opacity ${root.opacity.toFixed(2)}` : ""}, to draw before any chunk`,
    "how each property is stored, which rounds values",
  ];
  const keys = ["count", "chunks", "bounds", "root", "splatEncoding"];
  // Under the files, which take a second row in a narrow band
  const json = top + (narrow ? 104 : 96);
  return [
    at(
      "files:one",
      small(
        `world-lod.rad   ${megabytes(total)}: a header, then ${count} chunks`,
        INK.text,
      ),
      left,
      band.y + 18,
    ),
    at(
      "files:header",
      small(`the header, ${kilobytes(header.chunksStart)}`, PART.source),
      left,
      band.y + 96,
    ),
    at(
      "files:range",
      small(
        `one chunk, one request:  Range: bytes=${from}-${from + third.bytes - 1}`,
        INK.dim,
      ),
      narrow ? left : left + 150,
      band.y + (narrow ? 114 : 96),
    ),
    at(
      "files:chunked",
      small(
        `--chunked:   world-lod.rad, the header alone, and world-lod-0.radc to world-lod-${count - 1}.radc`,
        INK.text,
      ),
      left,
      top - (narrow ? 22 : 6),
    ),
    at("files:json", small("the header holds, as JSON:", INK.text), left, json),
    ...(narrow
      ? [
          at(
            "files:values",
            small(
              keys.map((key, i) => `${key}: ${values[i]}`).join("\n"),
              INK.dim,
            ),
            left,
            json + 20,
          ),
        ]
      : [
          at(
            "files:keys",
            small(keys.join("\n"), PART.source),
            left + 10,
            json + 20,
          ),
          at(
            "files:values",
            small(values.join("\n"), INK.dim),
            left + 118,
            json + 20,
          ),
        ]),
  ];
}
