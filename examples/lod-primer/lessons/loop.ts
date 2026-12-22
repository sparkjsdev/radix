// Lesson 4: the selector and your loop, in two parts over the flight. One
// turn of the loop stepped through, with what crosses between the loop, the
// selector, its worker and the renderer; and the questions a loop can ask
// the selector, as lamps. Its cuts have a budget and lesson 3's foveation.
import * as THREE from "three";
import type { AnySplatObject } from "@sparkjsdev/radix";
import { LodCut } from "@sparkjsdev/radix/addons/spark-lod";
import { Diagram } from "../diagram.js";
import { Flow } from "../flow.js";
import { MONO } from "../glyphs.js";
import { INK, PART, hex } from "../ink.js";
import { Parts, type Context, type Lesson } from "../lesson.js";
import {
  FOVEATION,
  openFlight,
  standByFlight,
  type FlightWorld,
} from "./flight.js";

// What every cut of the lesson is made with
const BUDGET = 200_000;

const CODE = `const options = { budget: ${BUDGET}, foveation };
if (selector.isDirty(camera, instances, options)) {
  selector.traverse(camera, instances, options)?.then((objects) => {
    splats.collection = new SplatCollection(objects);
  });
}
renderer.render(scene, camera);`;

const diagram = new Diagram(
  [
    {
      id: "loop",
      label: "your loop",
      x: 0.1,
      y: 0.24,
      about: "",
    },
    {
      id: "selector",
      label: "LodSelector",
      part: "selector",
      x: 0.44,
      y: 0.24,
      about: "",
    },
    {
      id: "worker",
      label: "worker: LodCut",
      part: "selector",
      x: 0.84,
      y: 0.24,
      about: "",
    },
    {
      id: "object",
      label: "SplatObject",
      part: "renderer",
      x: 0.44,
      y: 0.8,
      about: "",
    },
    {
      id: "renderer",
      label: "SplatRenderer",
      part: "renderer",
      x: 0.84,
      y: 0.8,
      about: "",
    },
  ],
  [
    { id: "ask", from: "loop", to: "selector", aside: -6 },
    {
      id: "request",
      from: "selector",
      to: "worker",
      part: "selector",
      label: "request",
      aside: -6,
    },
    {
      id: "list",
      from: "worker",
      to: "selector",
      part: "selector",
      label: "reply",
      aside: -6,
    },
    { id: "made", from: "selector", to: "object", part: "selector" },
    {
      id: "shown",
      from: "object",
      to: "renderer",
      part: "renderer",
      label: "collection",
      aside: -6,
    },
    {
      id: "release",
      from: "renderer",
      to: "object",
      part: "renderer",
      label: "release",
      aside: -6,
    },
  ],
);

const parts = new Parts(2);
let world: FlightWorld | undefined;
let entered = 0;
// The first part's cut: the objects that landed and are not yet shown, and the numbers of its request
let landed: (AnySplatObject | undefined)[] | undefined;
let asked: { origin: number[]; facing: number[]; scale: number } | undefined;
// The steps' requests so far: only the latest one's objects are kept
let requests = 0;
let wasDirty = false;
// The second part: when each question was last answered with yes, in seconds
const lit = new Map<string, number>();

const round = (values: number[]) =>
  `[${values.map((value) => value.toFixed(2)).join(", ")}]`;
const count = (value: number) => value.toLocaleString("en-US");

const flow = new Flow(diagram, [
  {
    arrow: "ask",
    title: "your loop  >  LodSelector",
    call: "selector.isDirty(camera, instances, options)",
    words:
      "Answered at once. It is true when the camera moved or turned, an instance or an option changed, or a chunk came or went, and no cut of this view is under way.",
    data: () =>
      wasDirty
        ? "returns true: the view changed since the last request, or none was made yet"
        : "returns false: nothing changed, so this turn would only render. Step on to cut anyway.",
    line: 1,
  },
  {
    arrow: "ask",
    title: "your loop  >  LodSelector",
    call: "selector.traverse(camera, instances, options)",
    words:
      "Takes a snapshot of the camera and the instances, so both may change while the cut runs. It returns a promise, or `undefined` while a cut of this view is under way.",
    data: () =>
      `returns a promise. 1 instance, minPixels ${world?.session.selector.minPixels ?? 1}, a budget of ${count(BUDGET)}, a view ${world?.session.cutOptions.height ?? 0} px high`,
    line: 2,
  },
  {
    arrow: "request",
    title: "LodSelector  >  its worker",
    call: "the request",
    words:
      "For each instance: the camera's position and direction in the tree's own frame, the `scale` that turns a node's size over its distance into pixels over `minPixels`, and its foveation.",
    data: () =>
      asked
        ? `[{ tree: 1, origin: ${round(asked.origin)}, facing: ${round(asked.facing)}, scale: ${asked.scale.toFixed(0)}, foveation: { coneFov0: ${FOVEATION.coneFov0}, coneFov: ${FOVEATION.coneFov}, coneFoveate: ${FOVEATION.coneFoveate} } }], budget: ${BUDGET}`
        : "",
    line: 2,
  },
  {
    arrow: "list",
    title: "worker  >  LodSelector",
    call: "the reply",
    words:
      "`LodCut` walked the tree's nodes from the root and wrote one list per instance: the rows of the tree's splats to draw.",
    data: () => {
      const stats = world?.session.selector.stats();
      const list = landed?.[0];
      return stats && list
        ? `{ lists: [{ indices: Uint32Array(${count(list.count)}) }], selected: ${count(stats.selected)}, visited: ${count(stats.visited)}, bound: ${stats.bound}, ms: ${stats.cutMs.toFixed(1)} }`
        : "on its way";
    },
    line: 2,
  },
  {
    arrow: "made",
    title: "LodSelector  >  your loop",
    call: "the promise resolves: objects",
    words:
      "The selector uploads each list to the GPU and wraps it in a `SplatObject`, which reads the tree's splats through the list.",
    data: () =>
      landed?.[0]
        ? `[{ generator, data: { splats, indices }, count: ${count(landed[0].count)}, matrixWorld, release }]`
        : "on its way",
    line: 2,
  },
  {
    arrow: "shown",
    title: "your loop  >  SplatRenderer",
    call: "splats.collection = new SplatCollection(objects)",
    words:
      "The renderer draws the new objects from its next frame on. With the CPU sort, from the frame their sort lands.",
    data: () =>
      `the collection draws ${count(world?.session.drawn ?? 0)} splats`,
    line: 3,
  },
  {
    arrow: "release",
    title: "SplatRenderer  >  the objects before",
    call: "object.release()",
    words:
      "The objects of the cut before are in no collection now. The renderer calls their `release`, and the selector takes back their index lists.",
    data: () =>
      `index lists held now: ${world?.session.selector.stats().objects ?? 0}`,
    line: 3,
  },
]);

// What a step of the first part does when it is come to
function act(ctx: Context) {
  if (!world || parts.at !== 0) {
    return;
  }
  const { session } = world;
  const { selector, instances, cutOptions } = session;
  const { camera } = ctx.stage.viewer;
  if (flow.at === 0) {
    wasDirty = selector.isDirty(camera, instances, cutOptions);
  } else if (flow.at === 1) {
    // A cut that was never shown is the loop's to release
    landed?.forEach((object) => object?.release?.());
    landed = undefined;
    const facing = camera.getWorldDirection(new THREE.Vector3());
    asked = {
      origin: camera.position.toArray(),
      facing: facing.toArray(),
      scale: LodCut.scaleFor(
        session.selector.minPixels,
        camera.fov,
        cutOptions.height,
      ),
    };
    const mine = entered;
    const request = (requests += 1);
    selector
      .traverse(camera, instances, { ...cutOptions, queue: true })
      .then((objects) => {
        // One that the lesson left, or that a later step's takes the place of
        if (mine !== entered || parts.at !== 0 || request !== requests) {
          objects.forEach((object) => object?.release?.());
          return;
        }
        landed = objects;
        ctx.refresh();
      })
      .catch(ctx.fail);
  } else if (flow.at === 5 && landed) {
    session.show(landed);
    landed = undefined;
    ctx.sound.done();
  }
}

// Leaves a part: what it held goes, and the loop runs by itself again
function settle(ctx: Context) {
  landed?.forEach((object) => object?.release?.());
  landed = undefined;
  lit.clear();
  if (world) {
    world.session.held = parts.at === 0;
  }
  if (parts.at === 0) {
    flow.restart();
    act(ctx);
  }
}

// The questions of the second part, each with what a yes means
const QUESTIONS: [string, string, string][] = [
  ["dirty", "isDirty(camera, instances, options)", "a cut is due now"],
  ["busy", "isBusy()", "a request is waiting, or is with the worker"],
  [
    "changed",
    "hasChanged(camera, instances, options)",
    "the view differs from the last request",
  ],
  [
    "stale",
    "isStale()",
    "a chunk came or went since the last cut: streamed trees only",
  ],
  [
    "settled",
    "isSettled(camera, instances, options)",
    "the view is at rest: cut, shown, nothing loading",
  ],
];
const VIOLET = hex(PART.selector);
const FAINT = hex(INK.faint);

export const loop: Lesson = {
  heading: "The selector and your loop",
  parts,
  enter(ctx) {
    standByFlight(ctx.stage);
    Object.assign(ctx.stage.marks!, { cones: FOVEATION, fixed: true });
    flow.onStep = () => {
      act(ctx);
      ctx.refresh();
    };
    const mine = (entered += 1);
    openFlight(ctx)
      .then((opened) => {
        if (mine !== entered) {
          opened.session.dispose();
          return;
        }
        world = opened;
        world.session.options = { budget: BUDGET, foveation: FOVEATION };
        // The page's own loop cuts once, so the world shows, and then leaves the cuts to the steps
        world.session.onCut = () => {
          if (world && parts.at === 0) {
            world.session.held = true;
          }
        };
        settle(ctx);
        world.session.held = false;
        ctx.refresh();
      })
      .catch(ctx.fail);
  },
  turned: settle,
  leave() {
    entered += 1;
    landed?.forEach((object) => object?.release?.());
    landed = undefined;
    world?.session.dispose();
    world = undefined;
    flow.onStep = undefined;
  },
  waiting: () =>
    !world
      ? "the tree's build"
      : world.session.drawn === 0
        ? "the first cut to be shown"
        : undefined,
  chip(id, ctx) {
    if (flow.chip(id)) {
      act(ctx);
    }
    ctx.sound.tap();
  },
  frame(_dt, ctx) {
    const { stage, ui, time } = ctx;
    const { band } = ui.layout;
    if (!world) {
      return;
    }
    const { session } = world;
    const { selector, instances, cutOptions } = session;
    const { camera } = stage.viewer;
    if (parts.at === 0) {
      session.frame(time);
      if (band) {
        flow.frame(stage.dots, time);
      }
      return;
    }
    // The questions are asked before the page's own loop answers the first of them with a cut
    const answers: Record<string, boolean> = {
      dirty: selector.isDirty(camera, instances, cutOptions),
      busy: selector.isBusy(),
      changed: selector.hasChanged(camera, instances, cutOptions),
      stale: selector.isStale(),
      settled: selector.isSettled(camera, instances, cutOptions),
    };
    for (const [id, yes] of Object.entries(answers)) {
      if (yes) {
        lit.set(id, time);
      }
    }
    session.frame(time);
    if (band) {
      QUESTIONS.forEach(([id], i) => {
        const y = band.y + 30 + i * 30;
        // A yes of one frame stays lit long enough to see
        const glow = Math.max(0, 1 - (time - (lit.get(id) ?? -9)) / 0.35);
        stage.dots.ring(band.x + 16, y, 7, 1.2, FAINT, 0.9);
        if (glow > 0) {
          stage.dots.disc(band.x + 16, y, 5, VIOLET, glow);
        }
      });
    }
  },
  screen: ({ stage }) => {
    const lists = {
      id: "lists",
      label: "index lists held",
      short: "lists",
      part: "selector" as const,
      value: () => world!.session.selector.stats().objects,
      text: (value: number) => String(value),
    };
    const cuts = {
      id: "cuts",
      label: "cuts so far",
      short: "cuts",
      part: "selector" as const,
      value: () => world!.session.selector.stats().cuts,
      text: (value: number) => String(value),
    };
    if (parts.at === 0) {
      return {
        heading: "One turn of the loop",
        caption:
          "A `LodSelector` is a worker and a queue of requests. `addTree` sends a tree's nodes to the worker and its splats to the GPU. Each frame the loop asks whether a cut is due, and starts one. The cut runs on the worker, so its objects arrive a frame or more later.",
        // A tall window has room for the steps or for the code
        ...(stage.wide
          ? { code: CODE, codeSize: 10.5, codeLit: flow.step.line }
          : {}),
        chips: flow.chips(),
        band: 330,
        bandShare: 0.6,
        gauges: world ? [lists, cuts, ...world.session.gauges().slice(-1)] : [],
        hint: "the card shows what crosses each arrow, with this cut's numbers. The violet cones are the cuts' foveation: the same as in the last lesson.",
        extras: (layout, ui) =>
          layout.band
            ? flow.specs(ui, layout.band, layout.band.w < 440 ? 10 : 11.5)
            : [],
      };
    }
    return {
      heading: "Questions a loop can ask",
      caption:
        "The selector answers these at once, and none of them starts or changes a cut. Move the camera and watch them.\n\nWith the CPU sort a collection shows only once its sort lands. `shownBy` names the renderer, and `isDirty` then waits until the last cut is on screen.",
      code: "const options = { shownBy: splats };\nawait selector.settled(camera, instances, options); // before a screenshot\nselector.onInvalidate = () => requestRender(); // rendering on demand",
      codeSize: 10.5,
      chips: [],
      band: 190,
      gauges: world
        ? [
            cuts,
            {
              id: "cut-ms",
              label: "on the worker, ms",
              short: "worker",
              part: "selector" as const,
              value: () => world!.session.selector.stats().cutMs,
              text: (value: number) => value.toFixed(1),
            },
            {
              id: "wait-ms",
              label: "call to objects, ms",
              short: "wait",
              part: "selector" as const,
              value: () => world!.session.selector.stats().waitMs,
              text: (value: number) => value.toFixed(1),
            },
            {
              id: "land-ms",
              label: "main thread, ms",
              short: "main",
              part: "selector" as const,
              value: () => world!.session.selector.stats().landMs,
              text: (value: number) => value.toFixed(2),
            },
          ]
        : [],
      hint: "drag the white dot, or look around in the camera's view",
      extras: (layout, ui) => {
        const { band } = layout;
        if (!band) {
          return [];
        }
        return QUESTIONS.flatMap(([id, call, means], i) => {
          const y = band.y + 30 + i * 30;
          const code = ui.text(`selector.${call}`, {
            size: 11,
            font: MONO,
            color: INK.text,
            align: "left",
          });
          const words = ui.text(means, {
            size: 11,
            color: INK.dim,
            align: "left",
            maxWidth: Math.max(120, band.w - 36),
          });
          return [
            ui.place(`ask:${id}`, code, band.x + 32 + code.width / 2, y - 6),
            ui.place(
              `means:${id}`,
              words,
              band.x + 32 + words.width / 2,
              y + 8,
            ),
          ];
        });
      },
    };
  },
};
