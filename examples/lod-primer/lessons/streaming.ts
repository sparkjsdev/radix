// Lesson 5: streaming, in three parts over a world streamed from its file. A
// live picture of the source, the pager, its pool and the selector, with a
// network to slow; one chunk's trip from the file to the screen, stepped
// through; and the size and the format of a pool.
import { LodPager } from "@sparkjsdev/radix/addons/spark-lod";
import { Diagram } from "../diagram.js";
import { Flow } from "../flow.js";
import { MONO } from "../glyphs.js";
import { INK, PART, hex } from "../ink.js";
import { Parts, stand, stream, type Context, type Lesson } from "../lesson.js";
import { SPEEDS } from "../net.js";
import type { Session } from "../session.js";
import { drawQueue, drawWall } from "../wall.js";
import { creditOf, worldOf, type World } from "../worlds.js";

const PAGES = 16;

const live = new Diagram(
  [
    {
      id: "file",
      label: "world-lod.rad",
      part: "source",
      x: 0.1,
      y: 0.24,
      narrow: [0.2, 0.12],
      about:
        "A RAD file: a header, then the tree in chunks of 65,536 nodes, the root's chunk first.",
    },
    {
      id: "source",
      label: "RadSource",
      part: "source",
      x: 0.38,
      y: 0.24,
      narrow: [0.75, 0.12],
      about:
        "Reads the header once, then fetches each chunk by its byte range when the pager asks, and has it decoded on a worker.",
    },
    {
      id: "pager",
      label: "LodPager",
      part: "pager",
      x: 0.64,
      y: 0.24,
      narrow: [0.75, 0.5],
      about:
        "Owns the pool and its page table: which chunk is in which page, what to load next and what to retire.",
    },
    {
      id: "selector",
      label: "LodSelector",
      part: "selector",
      x: 0.36,
      y: 0.8,
      narrow: [0.75, 0.9],
      about:
        "Cuts the chunks that are in the pool, and tells the pager which chunks its cuts wanted and did not find.",
    },
    {
      id: "pool",
      label: "pool",
      part: "pager",
      x: 0.9,
      y: 0.24,
      narrow: [0.2, 0.5],
      about:
        "One set of GPU arrays, in pages of 65,536 splats. A cut's index list points into it.",
    },
  ],
  [
    { id: "fetch", from: "file", to: "source", part: "source", label: "bytes" },
    {
      id: "chunk",
      from: "source",
      to: "pager",
      part: "source",
      label: "chunk",
    },
    { id: "place", from: "pager", to: "pool", part: "pager" },
    {
      id: "want",
      from: "selector",
      to: "pager",
      part: "selector",
      label: "wanted chunks",
      aside: 7,
    },
    {
      id: "nodes",
      from: "pager",
      to: "selector",
      part: "pager",
      label: "nodes",
      aside: 7,
    },
  ],
);

const tile = (
  id: string,
  label: string,
  part: "source" | "pager" | "selector",
  x: number,
  y: number,
) => ({ id, label, part, x, y, about: "" });

const trip = new Diagram(
  [
    tile("file", "world-lod.rad", "source", 0.1, 0.22),
    tile("source", "RadSource", "source", 0.38, 0.22),
    tile("pager", "LodPager", "pager", 0.66, 0.22),
    tile("pool", "pool", "pager", 0.92, 0.22),
    tile("selector", "LodSelector", "selector", 0.38, 0.82),
    tile("worker", "its worker", "selector", 0.7, 0.82),
  ],
  [
    { id: "open", from: "source", to: "file", part: "source", aside: -6 },
    { id: "add", from: "source", to: "selector", part: "source" },
    { id: "first", from: "selector", to: "pager", part: "selector", aside: -6 },
    { id: "load", from: "pager", to: "source", part: "pager", aside: -6 },
    { id: "chunk", from: "source", to: "pager", part: "source", aside: -6 },
    { id: "place", from: "pager", to: "pool", part: "pager" },
    { id: "tell", from: "pager", to: "worker", part: "pager", aside: -6 },
    { id: "next", from: "worker", to: "selector", part: "selector" },
  ],
);

const parts = new Parts(3);
let world: World;
let session: Session | undefined;
let made: Awaited<ReturnType<typeof stream>> | undefined;
let opening = 0;
// The network slider's stop, a place in SPEEDS
let stop = 1;
let note: ReturnType<Diagram["about"]>;
// The third part's pool: megabytes as a slider from 64 to 4096, an SH degree, and a layout
let megabytes = 0.5;
let degree = 0;
let packed = false;

const megabytesOf = () => Math.round(64 * 64 ** megabytes);
const pagesOf = () =>
  LodPager.pagesFor(megabytesOf(), {
    layout: packed ? "packedSplats" : "extSplats",
    sh: degree > 0 ? { degree: degree as 1 | 2 | 3 | 4 } : false,
  });
const count = (value: number) => value.toLocaleString("en-US");
const kilobytes = (bytes: number) =>
  bytes > 2 ** 20
    ? `${(bytes / 2 ** 20).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;

// The file's first chunk: its place in the file, and its page in the pool
function rootChunk() {
  const header = made?.source.header;
  const range = header?.chunks[0];
  const slot = session?.pager
    ?.snapshot()
    .find((entry) => entry.chunk === 0)?.slot;
  return { header, range, slot };
}

const flow = new Flow(
  trip,
  [
    {
      arrow: "open",
      title: "RadSource  >  the file",
      call: "await RadSource.open(url)",
      words:
        "One range request reads the header. It lists every chunk's place in the file. No splats are loaded.",
      data: () => {
        const { header } = rootChunk();
        return header
          ? `Range: bytes=0-65535   gives { count: ${count(header.count)}, chunks: [{ offset, bytes } x ${header.chunks.length}] }`
          : "";
      },
    },
    {
      arrow: "add",
      title: "RadSource  >  LodSelector",
      call: "selector.addTree(source)",
      words:
        "The selector's worker learns of a streamed tree with none of its chunks here, and the pager takes the tree into its page table.",
      data: () =>
        made
          ? `a tree of ${count(made.source.count)} nodes in ${made.source.chunks} chunks`
          : "",
    },
    {
      arrow: "first",
      title: "LodSelector  >  LodPager",
      call: "selector.traverse(camera, [world])",
      words:
        "The first cut that places the tree asks the pager for chunk 0, which holds the root. Until it lands, the tree's object is `undefined`.",
      data: () => "resolves to [undefined]: nothing to draw yet",
    },
    {
      arrow: "load",
      title: "LodPager  >  RadSource",
      call: "source.load(0, { signal, format })",
      words:
        "The source fetches the chunk's bytes. The signal aborts the fetch if the chunk stops being wanted before it arrives.",
      data: () => {
        const { header, range } = rootChunk();
        if (!header || !range) {
          return "";
        }
        const from = header.chunksStart + range.offset;
        return `Range: bytes=${from}-${from + range.bytes - 1}   ${kilobytes(range.bytes)}`;
      },
    },
    {
      arrow: "chunk",
      title: "RadSource  >  LodPager",
      call: "{ splats, lodNodes }",
      words:
        "One of the add-on's workers decodes the bytes into the pool's format: the chunk's splats, up to 65,536, and their nodes.",
      data: () =>
        "splats: 65,536 rows of extSplats   lodNodes: 65,536 rows of 20 bytes",
    },
    {
      arrow: "place",
      title: "LodPager  >  its pool",
      call: "upload",
      words: "The pager uploads the splats into a page that is free.",
      data: () => {
        const { slot } = rootChunk();
        return slot === undefined || slot < 0
          ? "on its way"
          : `page ${slot} holds chunk 0`;
      },
    },
    {
      arrow: "tell",
      title: "LodPager  >  the selector's worker",
      call: "addChunk({ tree, chunk: 0, slot, nodes })",
      words:
        "Only now does the worker get the chunk's nodes and its page. A cut therefore never reads splats that are not on the GPU.",
    },
    {
      arrow: "next",
      title: "the next cut",
      call: "selector.isDirty(camera, [world])",
      words:
        "This is now true, since a chunk arrived. The new cut reads chunk 0, and reports the chunks it wanted and did not find, each with a priority. The pager loads those of highest priority, `window` (6) at a time.",
      data: () => {
        const stats = session?.pager?.stats();
        return stats
          ? `now: ${stats.resident} chunks in the pool, ${stats.loading} loading, ${stats.staged} decoded and waiting, ${stats.wanted} more wanted`
          : "";
      },
    },
  ],
  "pager",
);

function open(ctx: Context) {
  session?.dispose();
  session = undefined;
  made = undefined;
  const mine = (opening += 1);
  stream(ctx, world, { pager: { pages: PAGES } })
    .then((opened) => {
      if (mine !== opening) {
        opened.session.dispose();
        return;
      }
      made = opened;
      session = opened.session;
      session.options = { budget: 500_000 };
      session.onPage = () => {
        live.send("place", 0.4);
        live.send("nodes", 0.5);
      };
      // A cut tells the pager what it wanted: shown for one cut in a while, since cuts come every frame
      let last = 0;
      session.onCut = () => {
        if (performance.now() - last > 700) {
          last = performance.now();
          live.send("want", 0.5);
        }
      };
      ctx.refresh();
    })
    .catch(ctx.fail);
}

const TEAL = hex(PART.pager);
const FAINT = hex(INK.faint);

export const streaming: Lesson = {
  heading: "Streaming",
  parts,
  credit: () => creditOf(world),
  enter(ctx) {
    world = worldOf(ctx.params.get("world"));
    stand(ctx.stage, world);
    megabytes = 0.5;
    degree = 0;
    packed = false;
    stop = ctx.net.asked ? stop : 1;
    ctx.net.prefer(SPEEDS[stop]);
    note = undefined;
    ctx.net.onStart = () => live.light("file");
    ctx.net.onBytes = () => {
      live.send("fetch", 0.4);
      setTimeout(() => live.send("chunk", 0.4), 300);
    };
    flow.onStep = ctx.refresh;
    flow.restart();
    open(ctx);
  },
  turned() {
    flow.restart();
  },
  leave({ net }) {
    opening += 1;
    session?.dispose();
    session = undefined;
    made = undefined;
    net.onStart = undefined;
    net.onBytes = undefined;
    net.prefer(Infinity);
    flow.onStep = undefined;
  },
  waiting: () =>
    !session
      ? "the world's header"
      : session.drawn === 0
        ? "the first cut"
        : (session.pager?.stats().resident ?? 0) < 3
          ? "three chunks in the pool"
          : undefined,
  slide(id, value, { net }) {
    if (id === "net") {
      stop = Math.round(value * (SPEEDS.length - 1));
      net.set(SPEEDS[stop]);
    } else if (id === "megabytes") {
      megabytes = value;
    } else if (id === "degree") {
      degree = Math.round(value * 4);
    }
  },
  chip(id, ctx) {
    if (id === "again") {
      open(ctx);
    } else if (id === "ext" || id === "packed") {
      packed = id === "packed";
    } else if (parts.at === 1) {
      flow.chip(id);
    } else {
      note = live.about(id);
    }
  },
  frame(_dt, { stage, ui, time }) {
    session?.frame(time);
    const { band } = ui.layout;
    if (!band) {
      return;
    }
    const { dots } = stage;
    if (parts.at === 1) {
      flow.frame(dots, time);
      return;
    }
    if (parts.at === 2) {
      // The pool as a wall: a cell for each page it would have
      const pages = pagesOf();
      const room = { w: band.w - 8, h: band.h - 30 };
      const cell = Math.max(
        3,
        Math.min(16, Math.floor(Math.sqrt((room.w * room.h) / pages))),
      );
      const columns = Math.max(1, Math.floor(room.w / cell));
      const shown = Math.min(pages, columns * Math.floor(room.h / cell));
      for (let i = 0; i < shown; i += 1) {
        dots.box(
          band.x + 4 + (i % columns) * cell + cell / 2,
          band.y + 26 + Math.floor(i / columns) * cell + cell / 2,
          cell / 2 - Math.min(1, cell * 0.12),
          cell / 2 - Math.min(1, cell * 0.12),
          TEAL,
          0.8,
        );
      }
      if (shown < pages) {
        dots.line(
          band.x + 4,
          band.y + band.h - 1,
          band.x + band.w - 4,
          band.y + band.h - 1,
          1,
          FAINT,
        );
      }
      return;
    }
    live.draw(dots, time);
    // The pool's wall under its tile: a cell for each page
    const pool = live.box("pool");
    if (!pool) {
      return;
    }
    const cell = Math.min(15, (band.w * 0.3) / 8 - 3);
    const width = 8 * (cell + 3) - 3;
    const layout = {
      x: Math.max(
        band.x + 2,
        Math.min(band.x + band.w - width - 2, pool.x - width / 2),
      ),
      y: pool.y + pool.h / 2 + 8,
      columns: 8,
      cell,
      gap: 3,
    };
    const entries = session?.pager?.snapshot() ?? [];
    drawWall(dots, layout, PAGES, entries, time);
    drawQueue(dots, layout.x, layout.y + 2 * (cell + 3) + 6, entries, time);
  },
  screen: ({ net }) => {
    const gauges = session?.gauges() ?? [];
    if (parts.at === 0) {
      return {
        caption:
          "A file too large to load whole is streamed. Its tree is in `chunks` of 65,536 nodes, the root's chunk first. `RadSource` fetches a chunk by its byte range, and `LodPager` puts it in a `page` of its pool on the GPU.\n\nThe scene draws from the first chunk on, and each flash is a chunk that landed.",
        code: "const pager = new LodPager({ renderer, pages: 16 });\nconst selector = new LodSelector({ renderer, pager });\nconst world = selector.addTree(await RadSource.open(url));",
        codeSize: 11.5,
        main: "camera",
        chips: [
          {
            id: "again",
            label: "stream it again",
            action: true,
            part: "source",
          },
        ],
        band: 206,
        sliders: [
          {
            id: "net",
            label: "network, Mbit/s: slow it to watch chunks land",
            name: "The speed of the network, in megabits a second",
            value: SPEEDS.indexOf(net.speed) / (SPEEDS.length - 1),
            part: "source",
            ticks: SPEEDS.length,
            text: () => (Number.isFinite(net.speed) ? String(net.speed) : "-"),
          },
        ],
        gauges,
        hint: "the cells are the pool's pages, and the small squares under them the chunks on their way",
        extras: (layout, ui) =>
          layout.band
            ? live.explained(
                ui,
                layout.band,
                layout.band.w < 440 ? 10 : 11.5,
                note,
              )
            : [],
      };
    }
    if (parts.at === 1) {
      return {
        heading: "One chunk's trip",
        caption:
          "From a file's address to its splats on screen, one step at a time, with this file's numbers.\n\nThe order is the rule: a chunk is uploaded before the worker is told of it.",
        main: "camera",
        chips: flow.chips(),
        band: 340,
        bandShare: 0.62,
        gauges,
        extras: (layout, ui) =>
          layout.band
            ? flow.specs(ui, layout.band, layout.band.w < 440 ? 10 : 11.5)
            : [],
      };
    }
    return {
      heading: "The pool",
      caption:
        "The pool is one set of GPU arrays in pages of 65,536 splats. Its size is given as `megabytes` or `pages`. Its format, a layout and an SH degree, is the same for every file in it, and chunks are converted to it as they land.\n\nA `LodChunkCache` keeps fetched chunks in CPU memory, compressed, so a chunk that returns is not downloaded again.",
      code: "new LodPager({ renderer, megabytes: 512, sh: { degree: 1 } });\nLodPager.pagesFor(512, { sh: { degree: 1 } }); // the pages of a size\nRadSource.open(url, { cache: new LodChunkCache() });",
      codeSize: 11,
      main: "camera",
      chips: [
        {
          id: "ext",
          label: "extSplats",
          name: "A pool of ext splats: 32 bytes each",
          lit: !packed,
          part: "pager",
          group: "layout",
        },
        {
          id: "packed",
          label: "packedSplats",
          name: "A pool of packed splats: 16 bytes each",
          lit: packed,
          part: "pager",
          group: "layout",
        },
      ],
      band: 190,
      sliders: [
        {
          id: "megabytes",
          label: "megabytes",
          name: "The pool's GPU memory, in megabytes",
          value: megabytes,
          part: "pager",
          text: () => String(megabytesOf()),
        },
        {
          id: "degree",
          label: "sh degree",
          name: "The degree of the spherical harmonics the pool keeps",
          value: degree / 4,
          part: "pager",
          ticks: 5,
          text: () => String(degree),
        },
      ],
      gauges: [
        {
          id: "pool-pages",
          label: "pages",
          part: "pager",
          value: pagesOf,
          text: (value) => String(value),
        },
        {
          id: "pool-splats",
          label: "splats, million",
          short: "M splats",
          part: "pager",
          value: () => (pagesOf() * 65536) / 1e6,
          text: (value) => value.toFixed(1),
        },
        {
          id: "pool-bytes",
          label: "bytes per splat",
          short: "bytes",
          part: "pager",
          value: () => (megabytesOf() * 2 ** 20) / (pagesOf() * 65536),
          text: (value) => value.toFixed(0),
        },
      ],
      hint: "the sliders call LodPager.pagesFor: no pool is made",
      extras: (layout, ui) => {
        if (!layout.band) {
          return [];
        }
        const label = ui.text(
          "LodPager.pagesFor(megabytes, { layout, sh }): a cell for each page",
          { size: 10, font: MONO, color: INK.faint, align: "left" },
        );
        return [
          ui.place(
            "band:label",
            label,
            layout.band.x + 6 + label.width / 2,
            layout.band.y + 8,
          ),
        ];
      },
    };
  },
};
