// Lesson 8: scenarios. Four ways to combine cameras, selectors, pagers and
// trees over a ring of Marble worlds, each with its parts as a diagram: two
// cameras as two keys of one selector, two pools under one selector, two
// selectors that share nothing, and one tree in many instances.
import { SplatCollection, type SplatView } from "@sparkjsdev/radix";
import {
  LodPager,
  RadSource,
  type LodInstance,
} from "@sparkjsdev/radix/addons/spark-lod";
import { Diagram, type ArrowSpec, type TileSpec } from "../diagram.js";
import { hex, PART, type Part } from "../ink.js";
import { Parts, type Context, type Lesson } from "../lesson.js";
import { Session, loadErrors, look } from "../session.js";
import type { Stage } from "../stage.js";
import type { GaugeSpec, SliderSpec } from "../ui.js";
import { MARBLE_CREDIT, marble } from "../worlds.js";
import { worldAt } from "./many.js";

// What a scenario runs while it shows
interface Running {
  frame(time: number): void;
  dispose(): void;
  // What it still waits for
  waiting(): string | undefined;
  gauges(): GaugeSpec[];
}

interface Scenario {
  heading: string;
  caption: string;
  code: string;
  diagram: Diagram;
  hint?: string;
  sliders?(): SliderSpec[];
  open(ctx: Context, mine: () => boolean): Promise<Running | undefined>;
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

const parts = new Parts(4);
let running: Running | undefined;
let opening = 0;
// The first of the worlds, drawn by chance when the lesson is entered
let first = 0;
let count = 8;
// The second key's budget and weight, as sliders
let share = 0.5;
let weight = 0.25;
let note: ReturnType<Diagram["about"]>;

const MAIN = 400_000;
const mapBudget = () => Math.round(20_000 * 20 ** share);
const weightOf = () => 0.05 + 0.95 * weight;

// The worlds' files, opened through the page's network, and their places on a ring
const openSources = (ctx: Context, from = 0, to = count) =>
  Promise.all(
    Array.from({ length: to - from }, (_, i) =>
      RadSource.open(ctx.net.fetcher(marble(first + from + i).larger!)),
    ),
  );
const ring = (i: number, of = count, radius = 2.7) => {
  const angle = (i / of) * 2 * Math.PI;
  return worldAt(Math.sin(angle) * radius, -Math.cos(angle) * radius);
};

// The overview's height on the canvas, in pixels
const overviewPixels = (stage: Stage) =>
  Math.max(
    1,
    Math.round(
      (stage.rectOf("overview")?.h ?? 1) * stage.scale * stage.pixelRatio,
    ),
  );

const drawnOf = (
  id: string,
  label: string,
  short: string,
  session: () => Session,
) => ({
  id,
  label,
  short,
  part: "selector" as const,
  value: () => session().drawn / 1000,
  text: (value: number) => value.toFixed(0),
});
const cutsOf = (
  id: string,
  label: string,
  short: string,
  cuts: () => number,
) => ({
  id,
  label,
  short,
  part: "selector" as const,
  value: cuts,
  text: (value: number) => String(value),
});

const TEAL = hex(PART.pager);
const CORAL = hex(PART.source);

const SCENARIOS: Scenario[] = [
  {
    heading: "Two cameras, one selector",
    caption:
      "Each viewpoint is a `traverse` call with its own camera and a `key`. A key has its own objects and its own budget. The keys share the worker, the trees and the pool, and their cuts take turns.\n\n`weight` scales a key's claims on pages: below 1, the pool serves the other key first.",
    code: 'const show = (view) => (objects) => {\n  view.collection = new SplatCollection(objects);\n};\nselector\n  .traverse(camera, instances, { key: "main", budget })\n  ?.then(show(splats.viewFor(camera)));\nselector\n  .traverse(mapCamera, instances, { key: "map", budget: small, weight })\n  ?.then(show(splats.viewFor(mapCamera)));',
    diagram: new Diagram(
      [
        tile(
          "a",
          'camera, key "main"',
          0.14,
          0.2,
          "The camera's cuts, with the larger budget.",
        ),
        tile(
          "b",
          'overview, key "map"',
          0.14,
          0.8,
          "The overview's own cuts: another camera, another key, a smaller budget and a weight.",
        ),
        tile(
          "selector",
          "LodSelector",
          0.5,
          0.5,
          "One worker and one copy of the nodes. Requests of different keys run one at a time, in the order they came.",
          "selector",
        ),
        tile(
          "pager",
          "LodPager",
          0.84,
          0.2,
          "One pool. Each key's claims count, times its weight.",
          "pager",
        ),
        tile(
          "renderer",
          "SplatRenderer",
          0.84,
          0.8,
          "One renderer with a `SplatView` per camera, each with its own collection.",
          "renderer",
        ),
      ],
      [
        arrow("a", "selector"),
        arrow("b", "selector"),
        arrow("selector", "pager", "selector", "claims"),
        arrow("selector", "renderer", "selector", "objects per key"),
      ],
    ),
    hint: "the overview now draws a cut of its own: lower its budget, and its discs grow",
    sliders: () => [
      {
        id: "share",
        label: "the overview's budget",
        name: "The most splats the overview's cuts draw",
        value: share,
        part: "selector",
        text: () => String(mapBudget()),
      },
      {
        id: "weight",
        label: "the overview's weight",
        name: "The factor on the priorities of the overview's cuts",
        value: weight,
        part: "pager",
        text: () => weightOf().toFixed(2),
      },
    ],
    async open(ctx, mine) {
      const { stage } = ctx;
      const sources = await openSources(ctx);
      if (!mine()) {
        return undefined;
      }
      const session = new Session(stage, ctx.sound, {
        pager: { pages: count + 16, reserve: 2 },
        onError: ctx.fail,
      });
      sources.forEach((source, i) => {
        session.sources.push(source);
        session.add(session.selector.addTree(source), {
          matrixWorld: ring(i),
        });
      });
      session.options = { key: "main", budget: MAIN };
      // The overview's camera, cut under its own key into its own view of the renderer
      const view: SplatView = stage.world.viewFor(stage.plan.camera);
      const { camera } = stage.plan;
      let drawn = 0;
      let cuts = 0;
      let gone = false;
      const { fail } = ctx;
      return {
        frame(time) {
          session.frame(time);
          const { selector, instances } = session;
          const options = {
            key: "map",
            budget: mapBudget(),
            weight: weightOf(),
            shownBy: view,
            height: overviewPixels(stage),
          };
          if (selector.isDirty(camera, instances, options)) {
            selector
              .traverse(camera, instances, options)
              ?.then((objects) => {
                const made = objects.filter((object) => object !== undefined);
                if (gone) {
                  made.forEach((object) => object.release?.());
                  return;
                }
                view.collection = new SplatCollection(made);
                drawn = made.reduce((sum, object) => sum + object.count, 0);
                cuts += 1;
              })
              .catch(fail);
          }
        },
        dispose() {
          gone = true;
          view.collection = undefined;
          session.dispose();
        },
        waiting: () =>
          session.drawn === 0
            ? "the camera's first cut"
            : drawn === 0
              ? "the overview's first cut"
              : undefined,
        gauges: () => [
          drawnOf(
            "main-drawn",
            'key "main": splats, k',
            "main, k",
            () => session,
          ),
          {
            id: "map-drawn",
            label: 'key "map": splats, k',
            short: "map, k",
            part: "selector",
            value: () => drawn / 1000,
            text: (value) => value.toFixed(0),
          },
          cutsOf("map-cuts", 'key "map": cuts', "map cuts", () => cuts),
          ...session.gauges().slice(1, 2),
        ],
      };
    },
  },
  {
    heading: "Two pools",
    caption:
      "A pager is one pool in one format. A second pager is another pool, with a size and a layout of its own. One selector cuts trees from both in one call, and each object reads its own pool.\n\nThe teal worlds are in a pool of ext splats. The coral ones are in a pool of packed splats, at half the memory per splat.",
    code: 'const ext = new LodPager({ renderer, pages });\nconst packed = new LodPager({ renderer, pages, layout: "packedSplats" });\nconst selector = new LodSelector({ renderer, pager: ext });\nselector.addTree(sourceA); // into ext\nselector.addTree(sourceB, { pager: packed });',
    diagram: new Diagram(
      [
        tile(
          "camera",
          "camera",
          0.1,
          0.5,
          "One viewpoint, one key, one budget for the trees of both pools.",
        ),
        tile(
          "selector",
          "LodSelector",
          0.38,
          0.5,
          "Holds the nodes of every tree, whichever pager the tree streams through.",
          "selector",
        ),
        tile(
          "ext",
          "LodPager: ext pool",
          0.76,
          0.2,
          "A pool of ext splats: 32 bytes a splat.",
          "pager",
        ),
        tile(
          "packed",
          "LodPager: packed pool",
          0.76,
          0.8,
          "A pool of packed splats: 16 bytes a splat, with centers as half floats and one color range for every file in it.",
          "source",
        ),
      ],
      [
        arrow("camera", "selector"),
        arrow("selector", "ext", "selector"),
        arrow("selector", "packed", "selector"),
      ],
    ),
    async open(ctx, mine) {
      const { stage } = ctx;
      const sources = await openSources(ctx);
      if (!mine()) {
        return undefined;
      }
      const pages = Math.ceil(count / 2) + 10;
      const session = new Session(stage, ctx.sound, {
        pager: { pages, reserve: 2 },
        onError: ctx.fail,
      });
      const packed = new LodPager({
        renderer: stage.renderer,
        pages,
        reserve: 2,
        layout: "packedSplats",
        onError: ctx.fail,
        onLoadError: loadErrors(ctx.fail),
      });
      session.owned.push(packed);
      sources.forEach((source, i) => {
        session.sources.push(source);
        const other = i % 2 === 1;
        session.add(
          session.selector.addTree(
            source,
            other ? { pager: packed } : undefined,
          ),
          { matrixWorld: ring(i) },
          { look: { by: "color", color: other ? CORAL : TEAL } },
        );
      });
      session.options = { budget: MAIN };
      const megabytes = (
        pager: LodPager,
        id: string,
        label: string,
        short: string,
      ) => ({
        id,
        label,
        short,
        part: "pager" as const,
        value: () => pager.stats().megabytes,
        text: (value: number) => value.toFixed(0),
      });
      const resident = (
        pager: LodPager,
        id: string,
        label: string,
        short: string,
      ) => ({
        id,
        label,
        short,
        part: "pager" as const,
        value: () => pager.stats().resident,
        of: () => pager.pages,
      });
      return {
        frame: (time) => session.frame(time),
        dispose: () => session.dispose(),
        waiting: () =>
          session.drawn === 0
            ? "the first cut"
            : packed.stats().resident === 0
              ? "a chunk in the packed pool"
              : undefined,
        gauges: () => [
          resident(session.pager!, "ext-pages", "ext pool: pages", "ext"),
          megabytes(session.pager!, "ext-mb", "ext pool, MB", "ext MB"),
          resident(packed, "packed-pages", "packed pool: pages", "packed"),
          megabytes(packed, "packed-mb", "packed pool, MB", "packed MB"),
        ],
      };
    },
  },
  {
    heading: "Two selectors",
    caption:
      "Two selectors share nothing. Each has its own worker and its own copy of the nodes, and a pager serves one selector only. Their cuts run at the same time, where two keys of one selector take turns.\n\nHere the camera and the overview each have a selector, a pager and a budget.",
    code: "const a = new LodSelector({\n  renderer,\n  pager: new LodPager({ renderer, pages }),\n});\nconst b = new LodSelector({\n  renderer,\n  pager: new LodPager({ renderer, pages }),\n});",
    diagram: new Diagram(
      [
        tile("a", "camera", 0.1, 0.2, "Cut by selector A."),
        tile("b", "overview", 0.1, 0.8, "Cut by selector B."),
        tile(
          "sa",
          "LodSelector A",
          0.42,
          0.2,
          "A worker and a copy of the nodes of its own.",
          "selector",
        ),
        tile(
          "sb",
          "LodSelector B",
          0.42,
          0.8,
          "A second worker, with its own copy of the nodes.",
          "selector",
        ),
        tile(
          "pa",
          "LodPager A",
          0.78,
          0.2,
          "A's pool. A pager serves the first selector that adds a tree to it.",
          "pager",
        ),
        tile(
          "pb",
          "LodPager B",
          0.78,
          0.8,
          "B's pool: the same files are fetched and uploaded a second time.",
          "pager",
        ),
      ],
      [
        arrow("a", "sa"),
        arrow("b", "sb"),
        arrow("sa", "pa", "selector"),
        arrow("sb", "pb", "selector"),
      ],
    ),
    hint: "compare the two selectors' cuts with the two keys' of the part before",
    async open(ctx, mine) {
      const { stage } = ctx;
      const [forA, forB] = await Promise.all([
        openSources(ctx),
        openSources(ctx),
      ]);
      if (!mine()) {
        return undefined;
      }
      const pager = { pages: count + 12, reserve: 2 };
      const a = new Session(stage, ctx.sound, { pager, onError: ctx.fail });
      const b = new Session(stage, ctx.sound, {
        pager,
        onError: ctx.fail,
        eye: {
          camera: stage.plan.camera,
          height: () => overviewPixels(stage),
          view: stage.world.viewFor(stage.plan.camera),
        },
      });
      for (const [session, sources] of [
        [a, forA],
        [b, forB],
      ] as const) {
        sources.forEach((source, i) => {
          session.sources.push(source);
          session.add(session.selector.addTree(source), {
            matrixWorld: ring(i),
          });
        });
      }
      a.options = { budget: MAIN };
      b.options = { budget: 150_000 };
      return {
        frame(time) {
          a.frame(time);
          b.frame(time);
        },
        dispose() {
          b.dispose();
          a.dispose();
        },
        waiting: () =>
          a.drawn === 0
            ? "selector A's first cut"
            : b.drawn === 0
              ? "selector B's first cut"
              : undefined,
        gauges: () => [
          drawnOf("a-drawn", "selector A: splats, k", "A, k", () => a),
          cutsOf(
            "a-cuts",
            "selector A: cuts",
            "A cuts",
            () => a.selector.stats().cuts,
          ),
          drawnOf("b-drawn", "selector B: splats, k", "B, k", () => b),
          cutsOf(
            "b-cuts",
            "selector B: cuts",
            "B cuts",
            () => b.selector.stats().cuts,
          ),
        ],
      };
    },
  },
  {
    heading: "One tree, many instances",
    caption:
      "An instance is the app's: a tree, a matrix and a `detail`. One tree in several instances is drawn several times from one copy of its nodes and its pages.\n\nHere one world stands in eight places at four `detail`s, from a quarter to 2.",
    code: "const tree = selector.addTree(source);\nconst instances = places.map((matrixWorld, i) => ({\n  tree,\n  matrixWorld,\n  detail: details[i],\n}));\nselector.traverse(camera, instances)?.then((objects) => {\n  splats.collection = new SplatCollection(objects);\n});",
    diagram: new Diagram(
      [
        tile(
          "tree",
          "one tree",
          0.1,
          0.5,
          "One file, added once: one set of nodes on the worker, one set of chunks in the pool.",
          "tree",
        ),
        tile(
          "instances",
          "8 instances",
          0.36,
          0.5,
          "Each a matrix and a detail. They are plain objects of the app's, and may be made anew for every call.",
        ),
        tile(
          "selector",
          "LodSelector",
          0.64,
          0.5,
          "Cuts the tree once for each instance, with the camera in that instance's frame.",
          "selector",
        ),
        tile(
          "objects",
          "8 objects",
          0.9,
          0.5,
          "Each with its own index list into the same pages.",
          "renderer",
        ),
      ],
      [
        arrow("tree", "instances", "tree"),
        arrow("instances", "selector"),
        arrow("selector", "objects", "selector"),
      ],
    ),
    hint: "more combinations, each with a panel for every part: the LoD scenarios page, examples/lod-scenarios",
    async open(ctx, mine) {
      const { stage } = ctx;
      const [source] = await openSources(ctx, 0, 1);
      if (!mine()) {
        return undefined;
      }
      const session = new Session(stage, ctx.sound, {
        pager: { pages: source.chunks + 6, reserve: 2 },
        onError: ctx.fail,
      });
      session.sources.push(source);
      const tree = session.selector.addTree(source);
      const places = 8;
      const instances: LodInstance[] = Array.from({ length: places }, (_, i) =>
        session.add(tree, {
          matrixWorld: ring(i, places),
          detail: 2 ** ((i % 4) - 2),
        }),
      );
      session.options = { budget: MAIN };
      return {
        frame: (time) => session.frame(time),
        dispose: () => session.dispose(),
        waiting: () => (session.drawn === 0 ? "the first cut" : undefined),
        gauges: () => [
          ...session.gauges().slice(0, 3),
          {
            id: "instance-count",
            label: "instances of one tree",
            short: "places",
            part: "tree",
            value: () => instances.length,
            text: (value) => String(value),
          },
        ],
      };
    },
  },
];

function open(ctx: Context) {
  running?.dispose();
  running = undefined;
  note = undefined;
  const mine = (opening += 1);
  SCENARIOS[parts.at]
    .open(ctx, () => mine === opening)
    .then((made) => {
      if (mine !== opening) {
        made?.dispose();
        return;
      }
      running = made;
      ctx.refresh();
    })
    .catch(ctx.fail);
}

export const scenarios: Lesson = {
  heading: "Scenarios",
  parts,
  credit: () => MARBLE_CREDIT,
  enter(ctx) {
    const { stage } = ctx;
    const { viewer, plan } = stage;
    count = stage.tier.phone ? 5 : 8;
    first = Math.floor(Math.random() * 100);
    share = 0.5;
    weight = 0.25;
    viewer.place({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    viewer.speed = 2;
    viewer.walk = (time) => ({
      x: 0,
      y: 0,
      z: 0,
      yaw: -time * 0.12,
      pitch: 0,
    });
    plan.x.set(0);
    plan.y.set(0);
    plan.z.set(0);
    plan.span.set(3.9);
    plan.yaw.set(0.4);
    plan.tilt.set(1.05);
    stage.marks = { reach: 3.6 };
    stage.cutAbove = 0.1;
    look.fine.value = Math.log2(0.015);
    look.coarse.value = Math.log2(1.5);
    ctx.net.prefer(Infinity);
    open(ctx);
  },
  turned: open,
  leave() {
    opening += 1;
    running?.dispose();
    running = undefined;
  },
  waiting: () => (running ? running.waiting() : "the worlds' headers"),
  slide(id, value) {
    if (id === "share") {
      share = value;
    } else if (id === "weight") {
      weight = value;
    }
  },
  chip(id) {
    note = SCENARIOS[parts.at].diagram.about(id);
  },
  frame(_dt, { stage, ui, time }) {
    running?.frame(time);
    if (ui.layout.band) {
      SCENARIOS[parts.at].diagram.draw(stage.dots, time);
    }
  },
  screen: () => {
    const scenario = SCENARIOS[parts.at];
    return {
      heading: scenario.heading,
      caption: scenario.caption,
      code: scenario.code,
      codeSize: 10.5,
      chips: [],
      sliders: scenario.sliders?.(),
      band: 186,
      gauges: running?.gauges() ?? [],
      hint: scenario.hint,
      extras: (layout, ui) =>
        layout.band
          ? scenario.diagram.explained(
              ui,
              layout.band,
              layout.band.w < 440 ? 10 : 11.5,
              note,
            )
          : [],
    };
  },
};
