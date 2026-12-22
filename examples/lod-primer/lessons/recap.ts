// The recap, in four parts over a large world that streams behind them: a map
// of the add-on's parts, each tile leading to its lesson; the whole loop, with
// what goes wrong most often; what is Radix's own beside Spark's; and a free
// roam with every slider
import { Diagram, type ArrowSpec, type TileSpec } from "../diagram.js";
import type { Part } from "../ink.js";
import { Parts, stand, stream, type Context, type Lesson } from "../lesson.js";
import { SPEEDS } from "../net.js";
import type { Session } from "../session.js";
import { creditOf, worldOf, type World } from "../worlds.js";

// A tile that leads to a lesson
const tile = (
  id: string,
  label: string,
  x: number,
  y: number,
  lesson: number,
  part?: Part,
): TileSpec => ({ id, label, x, y, part, about: String(lesson) });
const arrow = (
  from: string,
  to: string,
  part?: Part,
  label?: string,
  aside?: number,
): ArrowSpec => ({ id: `${from}-${to}`, from, to, part, label, aside });

// Three rows: the loop and its cuts, what is built and drawn, and what streams
const map = new Diagram(
  [
    tile("loop", "your loop", 0.12, 0.12, 4),
    tile("selector", "LodSelector", 0.42, 0.12, 4, "selector"),
    tile("cut", "worker: LodCut", 0.8, 0.12, 3, "selector"),
    tile("build", "buildLod", 0.1, 0.5, 9, "tree"),
    tile("tree", "a tree", 0.3, 0.5, 1, "tree"),
    tile("object", "SplatObject", 0.64, 0.5, 2, "renderer"),
    tile("renderer", "SplatRenderer", 0.91, 0.5, 8, "renderer"),
    tile("file", "RAD file", 0.12, 0.88, 9, "source"),
    tile("source", "RadSource", 0.36, 0.88, 5, "source"),
    tile("pager", "LodPager", 0.6, 0.88, 6, "pager"),
    tile("pool", "pool", 0.86, 0.88, 5, "pager"),
  ],
  [
    arrow("loop", "selector", undefined, "traverse"),
    arrow("selector", "cut", "selector"),
    arrow("build", "tree", "tree"),
    arrow("build", "file", "tree"),
    arrow("tree", "selector", "tree", "addTree"),
    arrow("file", "source", "source"),
    arrow("source", "pager", "source", "chunks"),
    arrow("pager", "pool", "pager"),
    arrow("pager", "selector", "pager", "nodes", -1),
    arrow("selector", "object", "selector"),
    arrow("pool", "object", "pager"),
    arrow("object", "renderer", "renderer"),
  ],
);

const LOOP = `const pager = new LodPager({ renderer, megabytes: 512 });
const selector = new LodSelector({ renderer, pager, budget });
const world = selector.addTree(await RadSource.open(url));
const options = { shownBy: splats };

renderer.setAnimationLoop(() => {
  if (selector.isDirty(camera, [world], options)) {
    selector.traverse(camera, [world], options)?.then((objects) => {
      splats.collection = new SplatCollection(
        objects.filter((object) => object !== undefined),
      );
    });
  }
  renderer.render(scene, camera);
});`;

const parts = new Parts(4);
let world: World;
let session: Session | undefined;
let opening = 0;
// The sliders of the free roam, each from 0 to 1
// A foveation of 0.2, stronger than the default of 0.4, so that it shows
const START = { budget: 0.8, pixels: 0, foveate: 0.158, net: 1 };
const sliders = { ...START };
let most = 1_500_000;

const budgetOf = () => Math.round(50_000 * (most / 50_000) ** sliders.budget);
const pixelsOf = () => 16 ** sliders.pixels;
const foveateOf = () => 0.05 + 0.95 * sliders.foveate;

function apply() {
  if (session) {
    session.options = {
      budget: budgetOf(),
      minPixels: pixelsOf(),
      foveation: { coneFoveate: foveateOf() },
    };
  }
}

export const recap: Lesson = {
  heading: "The whole picture",
  parts,
  // The first part names its world in its hint
  credit: () => (parts.at === 0 ? undefined : creditOf(world)),
  enter(ctx) {
    const { stage } = ctx;
    world = worldOf(ctx.params.get("world"), true);
    stand(stage, world);
    Object.assign(sliders, START);
    most = stage.tier.phone ? 600_000 : 1_500_000;
    ctx.net.prefer(Infinity);
    // A speed the page was asked for stays
    sliders.net = SPEEDS.indexOf(ctx.net.speed) / (SPEEDS.length - 1);
    const mine = (opening += 1);
    stream(ctx, world, { pager: { pages: stage.tier.phone ? 24 : 64 } })
      .then((made) => {
        if (mine !== opening) {
          made.session.dispose();
          return;
        }
        session = made.session;
        apply();
        ctx.refresh();
      })
      .catch(ctx.fail);
  },
  leave() {
    opening += 1;
    session?.dispose();
    session = undefined;
  },
  waiting: () =>
    !session
      ? "the world's header"
      : session.drawn === 0
        ? "the first cut"
        : undefined,
  slide(id, value, { net }) {
    if (id === "net") {
      sliders.net =
        Math.round(value * (SPEEDS.length - 1)) / (SPEEDS.length - 1);
      net.set(SPEEDS[Math.round(sliders.net * (SPEEDS.length - 1))]);
    } else if (id in sliders) {
      sliders[id as keyof typeof sliders] = value;
    }
    apply();
  },
  chip(id, ctx) {
    // A tile of the map leads to the lesson that covers it
    const found = map.tiles.find((each) => `tile:${each.id}` === id);
    if (found) {
      ctx.go(Number(found.about));
    }
  },
  frame(_dt, { stage, ui, time }: Context) {
    session?.frame(time);
    if (parts.at === 0 && ui.layout.band) {
      map.draw(stage.dots, time);
    }
  },
  screen: ({ net }) => {
    const shared = {
      main: "camera" as const,
      gauges: session?.gauges() ?? [],
      chips: [],
    };
    if (parts.at === 0) {
      return {
        ...shared,
        caption:
          "A tree holds merged splats above a file's own. A cut picks the nodes that one camera draws, within a budget. A pager keeps the chunks that cuts need in a pool, and a source fetches them. Your loop asks for cuts and hands their objects to the renderer.",
        band: 300,
        bandShare: 0.58,
        inset: false,
        hint: `tap a tile to go back to its lesson. Behind it: ${creditOf(world)}`,
        extras: (layout, ui) =>
          layout.band
            ? map.specs(ui, layout.band, layout.band.w < 440 ? 9.5 : 11.5)
            : [],
      };
    }
    if (parts.at === 1) {
      return {
        ...shared,
        heading: "The whole loop",
        caption:
          "What goes wrong most often:\n\nAn object that reaches no renderer is yours to release.\nWith the CPU sort, pass `shownBy`.\nA pool needs a page for each tree's root before any detail fits.\nA RAD file rounds values: keep the source.",
        code: LOOP,
        codeSize: 10,
        inset: false,
      };
    }
    if (parts.at === 2) {
      return {
        ...shared,
        heading: "What is Radix's own",
        caption:
          "The method and the RAD file are Spark's. In Spark, level of detail is part of `SparkRenderer` and `SplatMesh`. In Radix it is separate parts:\n\nA cut gives ordinary `SplatObject`s, so modifiers and generators of your own apply to them (`generator`, `make`).\nThe app owns the loop and the instances.\nOne selector serves many cameras, by `key`.\nA whole tree needs no pager.\nA `LodSource` can supply chunks from anywhere.",
        hint: "docs/spark-lod.md is the guide, and docs/spark-lod-details.md has every option and rule",
      };
    }
    return {
      ...shared,
      heading: "Roam",
      caption: `${world.name}: \`${world.splats.toLocaleString("en-US")}\` splats, of which a frame draws what the budget allows.`,
      sliders: [
        {
          id: "budget",
          label: "budget",
          name: "The most splats a cut draws",
          value: sliders.budget,
          part: "selector",
          text: () => String(budgetOf()),
        },
        {
          id: "pixels",
          label: "minPixels",
          name: "The size on screen below which a node is not split, in pixels",
          value: sliders.pixels,
          part: "selector",
          text: () => pixelsOf().toFixed(1),
        },
        {
          id: "foveate",
          label: "coneFoveate",
          name: "The factor on the size of nodes outside the view's cone",
          value: sliders.foveate,
          part: "selector",
          text: () => foveateOf().toFixed(2),
        },
        {
          id: "net",
          label: "network, Mbit/s",
          name: "The speed of the network, in megabits a second",
          value: sliders.net,
          part: "source",
          ticks: SPEEDS.length,
          text: () => (Number.isFinite(net.speed) ? String(net.speed) : "-"),
        },
      ],
      hint: "drag the view to look around; W A S D and the wheel move, Q and E go down and up",
    };
  },
};
