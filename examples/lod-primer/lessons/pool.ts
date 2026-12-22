// Lesson 6: a pool smaller than the world, in three parts. Sixteen pages for
// a world of over a hundred chunks: a chunk's life through its five states as
// the camera turns; the priorities that decide which chunks stay; and the
// steps that free a retired chunk's page, with a cut that is held, whose pages become overdue.
import type { AnySplatObject } from "@sparkjsdev/radix";
import type { LodPagerEntry } from "@sparkjsdev/radix/addons/spark-lod";
import { Diagram } from "../diagram.js";
import { Flow } from "../flow.js";
import { MONO } from "../glyphs.js";
import { hex, INK, PART } from "../ink.js";
import { Parts, stand, stream, type Context, type Lesson } from "../lesson.js";
import type { Session } from "../session.js";
import type { Rect } from "../stage.js";
import { cellAt, drawWall, stateLook, type WallLayout } from "../wall.js";
import { LARGE, creditOf, type World } from "../worlds.js";

const PAGES = 16;
const RESERVE = 2;
// The chunks in a row of the picture of the file
const ACROSS = 32;

const life = new Diagram(
  [
    {
      id: "absent",
      label: "absent",
      x: 0.08,
      y: 0.5,
      about:
        "Nothing of the chunk is held. A chunk whose load failed waits here to be tried again.",
    },
    {
      id: "loading",
      label: "loading",
      part: "source",
      x: 0.29,
      y: 0.5,
      about: "Its source is fetching and decoding it.",
    },
    {
      id: "staged",
      label: "staged",
      x: 0.5,
      y: 0.5,
      about: "It is decoded, and waits for a page to come free.",
    },
    {
      id: "resident",
      label: "resident",
      part: "pager",
      x: 0.71,
      y: 0.5,
      about: "It is in a page of the pool, and cuts read it.",
    },
    {
      id: "retiring",
      label: "retiring",
      x: 0.92,
      y: 0.5,
      about:
        "No new cut reads it. Its page is free once every object that still reads it is released.",
    },
  ],
  [
    { id: "a", from: "absent", to: "loading" },
    { id: "b", from: "loading", to: "staged" },
    { id: "c", from: "staged", to: "resident" },
    { id: "d", from: "resident", to: "retiring" },
  ],
);

const tile = (
  id: string,
  label: string,
  x: number,
  y: number,
  part?: "pager" | "selector" | "renderer",
) => ({ id, label, part, x, y, about: "" });

const freeing = new Diagram(
  [
    tile("pager", "LodPager", 0.12, 0.2, "pager"),
    tile("worker", "selector's worker", 0.52, 0.2, "selector"),
    tile("page", "the page", 0.9, 0.2, "pager"),
    tile("object", "an object that reads it", 0.26, 0.82, "renderer"),
    tile("loop", "your loop", 0.76, 0.82),
  ],
  [
    { id: "hide", from: "pager", to: "worker", part: "pager", aside: -6 },
    { id: "stale", from: "pager", to: "object", part: "pager" },
    { id: "cut", from: "loop", to: "worker", aside: 6 },
    { id: "release", from: "loop", to: "object", part: "renderer" },
    { id: "free", from: "worker", to: "page", part: "pager", aside: -6 },
  ],
);

const parts = new Parts(3);
let world: World;
let session: Session | undefined;
let chunks = 100;
let opening = 0;
// The chunk whose life is followed: the one tapped, else the one that changed last
let followed = 1;
let picked = false;
const states = new Map<number, string>();
// A cut made once and kept alive without being drawn
let heldCut: AnySplatObject[] | undefined;
let note: ReturnType<Diagram["about"]>;
// The overdue pages the note was last laid out with
let shownOverdue = 0;
// Where the wall and the row of chunks were drawn, for taps
let wall: WallLayout | undefined;
let row: WallLayout | undefined;

const foveation = { coneFov0: 30, coneFov: 90, coneFoveate: 0.06 };

const flow = new Flow(
  freeing,
  [
    {
      arrow: "hide",
      title: "LodPager  >  the selector's worker",
      call: "hideChunk({ tree, chunk })",
      words:
        "The pager retires a chunk whose priority fell out of the pool, and tells the worker to hide its nodes. No new cut reads the chunk from now on.",
      data: () =>
        `chunks retired so far: ${session?.pager?.stats().retired ?? 0}`,
    },
    {
      arrow: "stale",
      title: "LodPager  >  the objects that read the chunk",
      call: "selector.isStale(object)",
      words:
        "Each object whose index list reads the chunk turns stale. `onInvalidate(tree)` is called, and `isDirty` answers true.",
    },
    {
      arrow: "cut",
      title: "your loop  >  LodSelector",
      call: "selector.traverse(camera, instances, options)",
      words:
        "The loop cuts again, as it does whenever `isDirty` is true. The new cut reads the tree without the hidden chunk.",
    },
    {
      arrow: "release",
      title: "your loop  >  SplatRenderer",
      call: "splats.collection = new SplatCollection(objects)",
      words:
        "The new objects take the place of the old ones, and the renderer calls the old ones' `release`. Their lists no longer hold the chunk.",
    },
    {
      arrow: "free",
      title: "the page is free",
      call: "no list reads it, and the worker has confirmed the hide",
      words:
        "The page goes to the next chunk that is decoded and waiting. A chunk that is wanted again before that is read again from the page it kept.",
      data: () => {
        const stats = session?.pager?.stats();
        return stats
          ? `now: ${stats.free} pages free, ${stats.retiring} retiring, ${stats.overdue} overdue`
          : "";
      },
    },
  ],
  "pager",
);

// The cuts held so far: only the latest one's objects are kept
let holds = 0;

function release() {
  heldCut?.forEach((object) => object.release?.());
  heldCut = undefined;
}

const TEXT = hex(INK.text);
const FAINT = hex(INK.faint);
const DIM = hex(INK.dim);
const TEAL = hex(PART.pager);

// Where the picture of the file and the pool goes in a band: the file's chunks in rows, and the pool's pages under them
function poolLayout(band: Rect) {
  const columns = Math.min(chunks, ACROSS);
  const cell = Math.min(24, (band.w - 16) / columns - 3);
  const rows = Math.ceil(chunks / columns);
  const file: WallLayout = {
    x: band.x + (band.w - columns * (cell + 3)) / 2,
    y: band.y + 18,
    columns,
    cell,
    gap: 3,
  };
  const page = Math.max(
    16,
    Math.min(26, (band.w - 16) / PAGES - 5, cell * 1.6),
  );
  const pool: WallLayout = {
    x: band.x + (band.w - PAGES * (page + 5)) / 2,
    y: file.y + rows * (cell + 3) + 22,
    columns: PAGES,
    cell: page,
    gap: 5,
  };
  // The height the two take, from the band's top
  return { file, pool, height: pool.y + page + 12 - band.y };
}

// The file's chunks in rows, and under them the pool's pages, with the followed chunk marked
function drawPool(
  { stage, time }: Context,
  band: Rect,
  entries: LodPagerEntry[],
) {
  const { dots } = stage;
  const byChunk = new Map<number, LodPagerEntry>();
  for (const entry of entries) {
    byChunk.set(entry.chunk, entry);
  }
  const layout = poolLayout(band);
  row = layout.file;
  wall = layout.pool;
  const { cell } = row;
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const [cx, cy] = cellAt(row, chunk);
    const entry = byChunk.get(chunk);
    const [color, solid] = stateLook(
      entry?.overdue ? "overdue" : (entry?.state ?? "absent"),
      time,
    );
    dots.frame(cx - cell / 2, cy - cell / 2, cell, cell, 1, FAINT, 0.8);
    dots.box(cx, cy, cell / 2 - 1.5, cell / 2 - 1.5, color, solid);
    if (cell >= 18) {
      dots.number(
        String(chunk),
        cx + dots.numberWidth(String(chunk), cell * 0.4) / 2,
        cy,
        cell * 0.4,
        entry && entry.state !== "absent" ? hex(INK.paper) : FAINT,
        1,
        true,
        3,
      );
    }
    if (chunk === followed && parts.at === 0) {
      dots.frame(
        cx - cell / 2 - 2.5,
        cy - cell / 2 - 2.5,
        cell + 5,
        cell + 5,
        1.6,
        TEXT,
        1,
        3,
      );
    }
  }
  drawWall(
    dots,
    wall,
    PAGES,
    entries,
    time,
    parts.at === 0 ? (entry) => entry.chunk === followed : undefined,
  );
  // A line from the followed chunk to its page, while it has one
  const slot = byChunk.get(followed)?.slot ?? -1;
  if (slot >= 0 && parts.at === 0) {
    const [ax, ay] = cellAt(row, followed);
    const [bx, by] = cellAt(wall, slot);
    dots.line(ax, ay + cell / 2 + 3, bx, by - wall.cell / 2 - 3, 1, TEAL, 0.8);
  }
}

// The chunks in order of priority as bars, with a line after the last one that fits the pool
function drawPriorities(
  { stage, time }: Context,
  band: Rect,
  entries: LodPagerEntry[],
) {
  const { dots } = stage;
  const sorted = [...entries].sort((a, b) => b.priority - a.priority);
  const most = sorted.find((entry) => Number.isFinite(entry.priority));
  const scale = Math.log2(1 + (most?.priority ?? 1));
  const pitch = Math.min(26, (band.w - 20) / Math.max(sorted.length, 10));
  const floor = band.y + band.h - 22;
  const tall = band.h - 62;
  sorted.forEach((entry, i) => {
    const x = band.x + 10 + i * pitch + pitch / 2;
    const share = Number.isFinite(entry.priority)
      ? Math.log2(1 + Math.max(0, entry.priority)) / Math.max(scale, 1e-6)
      : 1;
    const h = Math.max(2, tall * Math.min(1, share));
    const [color, solid] = stateLook(
      entry.overdue ? "overdue" : entry.state,
      time,
    );
    dots.box(x, floor - h / 2, pitch / 2 - 2, h / 2, color, solid);
    dots.number(
      String(entry.chunk),
      x + dots.numberWidth(String(entry.chunk), 8) / 2,
      floor + 10,
      8,
      DIM,
      1,
      true,
    );
  });
  // The pool keeps as many as it has pages, less its reserve
  const keeps = PAGES - RESERVE;
  if (sorted.length > keeps) {
    const x = band.x + 10 + keeps * pitch;
    dots.dashes(x, band.y + 30, x, floor + 16, 1.2, 3, TEXT, 0.9);
  }
}

export const pool: Lesson = {
  heading: "A pool smaller than the world",
  parts,
  credit: () => creditOf(world),
  enter(ctx) {
    // A world of far more chunks than the pool has pages
    world = LARGE[ctx.params.get("world") ?? ""] ?? LARGE.spaceship;
    stand(ctx.stage, world);
    // Turning all the way around makes the cuts want other chunks
    const { start } = world;
    ctx.stage.viewer.walk = (time) => ({
      ...start,
      yaw: start.yaw + time * 0.22,
    });
    ctx.stage.marks = { reach: world.span * 0.55, cones: foveation };
    ctx.net.prefer(32);
    note = undefined;
    picked = false;
    states.clear();
    flow.onStep = ctx.refresh;
    flow.restart();
    const mine = (opening += 1);
    stream(ctx, world, { pager: { pages: PAGES, reserve: RESERVE } })
      .then((made) => {
        if (mine !== opening) {
          made.session.dispose();
          return;
        }
        session = made.session;
        chunks = made.source.chunks;
        session.options = { foveation, budget: 600_000 };
        ctx.refresh();
      })
      .catch(ctx.fail);
  },
  turned() {
    flow.restart();
    release();
  },
  leave({ net }) {
    opening += 1;
    release();
    session?.dispose();
    session = undefined;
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
  chip(id, ctx) {
    if (flow.chip(id)) {
      return;
    }
    if (id !== "hold") {
      note = life.about(id);
      return;
    }
    if (heldCut) {
      release();
      return;
    }
    if (!session) {
      return;
    }
    // A cut under a key of its own, whose objects are kept and never drawn
    const { selector, instances, cutOptions } = session;
    heldCut = [];
    const mine = (holds += 1);
    selector
      .traverse(ctx.stage.viewer.camera, instances, {
        ...cutOptions,
        shownBy: undefined,
        key: "held",
        queue: true,
      })
      .then((objects) => {
        const kept = objects.filter((object) => object !== undefined);
        // Let go meanwhile, or held again since: this cut's objects go
        if (heldCut && mine === holds) {
          heldCut = kept;
        } else {
          kept.forEach((object) => object.release?.());
        }
      })
      .catch(ctx.fail);
  },
  tap(x, y, ctx) {
    if (parts.at !== 0) {
      return false;
    }
    for (const layout of [row, wall]) {
      if (!layout) {
        continue;
      }
      const count = layout === row ? chunks : PAGES;
      for (let i = 0; i < count; i += 1) {
        const [cx, cy] = cellAt(layout, i);
        if (
          Math.abs(x - cx) < layout.cell / 2 + 2 &&
          Math.abs(y - cy) < layout.cell / 2 + 2
        ) {
          const entry =
            layout === row
              ? undefined
              : session?.pager?.snapshot().find((each) => each.slot === i);
          followed = layout === row ? i : (entry?.chunk ?? followed);
          picked = true;
          ctx.sound.tap();
          return true;
        }
      }
    }
    return false;
  },
  frame(_dt, ctx) {
    const { stage, ui, time, refresh } = ctx;
    session?.frame(time);
    const { band } = ui.layout;
    if (!band) {
      return;
    }
    const { dots } = stage;
    const entries = session?.pager?.snapshot() ?? [];
    // The chunk that changed its state last is the one followed, until one is tapped
    const byChunk = new Map(entries.map((entry) => [entry.chunk, entry]));
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      const state = byChunk.get(chunk)?.state ?? "absent";
      if (states.get(chunk) !== state) {
        states.set(chunk, state);
        if (!picked && chunk !== 0) {
          followed = chunk;
        }
      }
    }
    if (parts.at === 1) {
      drawPriorities(ctx, band, entries);
      return;
    }
    drawPool(ctx, band, entries);
    if (parts.at === 0) {
      // The five states, with the followed chunk's lit
      life.draw(dots, time);
      const state = byChunk.get(followed)?.state ?? "absent";
      if (Math.floor(time * 4) !== Math.floor((time - 0.017) * 4)) {
        life.light(state);
      }
      return;
    }
    flow.frame(dots, time);
    // The overdue count shows in the note, which is laid out again when it changes
    const overdue = session?.pager?.stats().overdue ?? 0;
    if (overdue !== shownOverdue) {
      shownOverdue = overdue;
      refresh();
    }
  },
  screen: () => {
    const all = session?.gauges() ?? [];
    const stat = (
      id:
        | "resident"
        | "retiring"
        | "overdue"
        | "retired"
        | "wanted"
        | "loading",
      label: string,
      of?: number,
    ) => ({
      id: `pool-${id}`,
      label,
      part: "pager" as const,
      value: () => session!.pager!.stats()[id],
      ...(of === undefined ? {} : { of: () => of }),
      text: (value: number) => String(value),
    });
    if (parts.at === 0) {
      return {
        caption: `This pool has \`${PAGES}\` pages, and the file has ${session ? `\`${chunks}\`` : "many more"} chunks. The pager keeps the chunks that the cuts need most. As the camera turns, it retires a chunk that is needed less and gives its page to one that is needed more.\n\nA chunk is in one of five states. Tap a chunk to follow it.`,
        code: `const pager = new LodPager({ renderer, pages: ${PAGES} });`,
        chips: [],
        band: 300,
        bandShare: 0.6,
        gauges: session
          ? [...all.slice(1, 3), stat("retired", "chunks retired")]
          : [],
        hint: "the file's chunks above, in the colors of their states, and the pool's pages below",
        extras: (layout, ui) => {
          const { band } = layout;
          if (!band) {
            return [];
          }
          // Under the chunks and the pages
          const top = poolLayout(band).height;
          return life.explained(
            ui,
            { ...band, y: band.y + top, h: band.h - top },
            10.5,
            note,
          );
        },
      };
    }
    if (parts.at === 1) {
      return {
        heading: "Which chunks stay",
        caption:
          "Each cut leaves a `claim` with the pager: a priority for every chunk it read or wanted, which is how large on screen the nodes are that need it. A chunk's priority is the highest of the live claims, and a claim lives as long as its object.\n\nThe pool keeps the chunks of highest priority that fit, less a `reserve` of pages for arrivals. The root's chunk always stays while its tree is shown.",
        code: `new LodPager({ renderer, pages: ${PAGES}, reserve: ${RESERVE} });`,
        chips: [],
        band: 210,
        gauges: session
          ? [
              stat("resident", "resident", PAGES),
              stat("wanted", "wanted"),
              stat("loading", "loading"),
              stat("retired", "retired"),
            ]
          : [],
        hint: "a resident chunk counts 1.5 times its priority, so two chunks of nearly the same priority do not swap back and forth",
        extras: (layout, ui) => {
          if (!layout.band) {
            return [];
          }
          const label = ui.text(
            `chunks by priority, highest first. The pool keeps those left of the line: ${PAGES} pages less ${RESERVE} in reserve.`,
            {
              size: 10,
              font: MONO,
              color: INK.faint,
              align: "left",
              maxWidth: layout.band.w - 12,
            },
          );
          return [
            ui.place(
              "band:label",
              label,
              layout.band.x + 6 + label.width / 2,
              layout.band.y + label.height / 2 + 2,
            ),
          ];
        },
      };
    }
    return {
      heading: "Retire before reuse",
      caption:
        "A retired chunk keeps its page for as long as an object reads it. The page is free once each such object has been replaced by a newer cut and released.\n\nAn object that is kept and never cut again holds on to its pages. After 2 seconds the pager counts them as `overdue` and plans without them.",
      chips: [
        ...flow.chips(),
        {
          id: "hold",
          label: heldCut ? "release the cut" : "hold a cut",
          name: "Keep one cut's objects alive without drawing them",
          lit: heldCut !== undefined,
          part: "renderer",
        },
      ],
      note: heldCut
        ? {
            text:
              shownOverdue > 0
                ? `${shownOverdue} ${shownOverdue === 1 ? "page is" : "pages are"} overdue, in red: retired, and still read by the held cut's objects. The pool goes on with the pages that are left.`
                : "A cut was made and its objects kept, without drawing them. The pages they read cannot be given away while they live.",
            part: "renderer",
          }
        : undefined,
      band: 420,
      bandShare: 0.68,
      gauges: session
        ? [
            stat("retiring", "retiring"),
            stat("overdue", "pages overdue", PAGES),
            stat("retired", "chunks retired"),
          ]
        : [],
      extras: (layout, ui) => {
        const { band } = layout;
        if (!band) {
          return [];
        }
        // Under the chunks and the pages
        const top = poolLayout(band).height;
        return flow.specs(
          ui,
          { ...band, y: band.y + top, h: band.h - top },
          band.w < 440 ? 10 : 11,
        );
      },
    };
  },
};
