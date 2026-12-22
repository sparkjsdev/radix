// Lesson 7: many worlds, one budget. A spiral of Marble worlds, each cut to a
// sphere as in Spark's multi-lod example, in one pager and one cut: their
// roots load nearest first, and the budget goes to the worlds the camera faces.
import * as THREE from "three";
import { RadSource } from "@sparkjsdev/radix/addons/spark-lod";
import type { Context, Lesson } from "../lesson.js";
import { Session, look } from "../session.js";
import { MARBLE_CREDIT, marble } from "../worlds.js";

// A world's size among the others, and the budget's slider from the least to the most
export const WORLD_SCALE = 0.22;
const LEAST = 30_000;
const MOST = 1_500_000;

let session: Session | undefined;
let opening = 0;
let count = 14;
let slider = 0.6;

const budgetOf = () => Math.round(LEAST * (MOST / LEAST) ** slider);
// Stronger than the default of 0.4, so that the budget is seen to follow the camera
const foveation = { coneFov0: 60, coneFov: 120, coneFoveate: 0.15 };
const optionsOf = () => ({ budget: budgetOf(), foveation });

// A Marble world's place: the files are stored upside down
export const worldAt = (x: number, z: number, scale = WORLD_SCALE) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, 0, z),
    new THREE.Quaternion(1, 0, 0, 0),
    new THREE.Vector3().setScalar(scale),
  );

async function open(ctx: Context) {
  const { stage } = ctx;
  const mine = (opening += 1);
  const made = new Session(stage, ctx.sound, {
    pager: { pages: count + 14, reserve: 2 },
    onError: ctx.fail,
  });
  const first = Math.floor(Math.random() * 100);
  const sources = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      RadSource.open(ctx.net.fetcher(marble(first + i).larger!)),
    ),
  ).catch((error: unknown) => {
    made.dispose();
    throw error;
  });
  if (mine !== opening) {
    made.dispose();
    return;
  }
  sources.forEach((source, i) => {
    // Along a spiral, so each is a little farther than the one before
    const angle = (i / count) * 2 * Math.PI * 1.35;
    const radius = 2.4 + i * 0.42;
    made.sources.push(source);
    made.add(made.selector.addTree(source), {
      matrixWorld: worldAt(Math.sin(angle) * radius, -Math.cos(angle) * radius),
    });
  });
  made.options = optionsOf();
  session = made;
  ctx.refresh();
}

export const many: Lesson = {
  heading: "Many worlds, one budget",
  credit: () => MARBLE_CREDIT,
  enter(ctx) {
    const { stage } = ctx;
    const { viewer, plan } = stage;
    count = stage.tier.phone ? 8 : 14;
    slider = 0.6;
    viewer.place({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    viewer.speed = 2;
    viewer.walk = (time) => ({
      x: 0,
      y: 0,
      z: 0,
      yaw: -time * 0.14,
      pitch: 0,
    });
    plan.x.set(0);
    plan.y.set(0);
    plan.z.set(0);
    plan.span.set(9);
    plan.yaw.set(0.4);
    plan.tilt.set(1.05);
    stage.marks = { reach: 7, cones: foveation };
    // The overview shows each world from its middle down, so that a room shows its floor
    stage.cutAbove = 0.1;
    look.fine.value = Math.log2(0.015);
    look.coarse.value = Math.log2(1.5);
    ctx.net.prefer(64);
    open(ctx).catch(ctx.fail);
  },
  leave({ net }) {
    opening += 1;
    session?.dispose();
    session = undefined;
    net.prefer(Infinity);
  },
  waiting: () =>
    !session
      ? "the worlds' headers"
      : session.drawn === 0
        ? "the first cut"
        : session.pager!.stats().resident < Math.min(count, 4)
          ? "the nearest worlds' roots"
          : undefined,
  slide(id, value) {
    if (id === "budget") {
      slider = value;
      if (session) {
        session.options = optionsOf();
      }
    }
  },
  frame(_dt, { time }) {
    session?.frame(time);
  },
  screen: () => ({
    caption: `One selector and one pager hold any number of trees. A \`traverse\` call cuts every instance it is given under one budget, and gives back an object for each. Here that is \`${count}\` worlds, and the budget goes to the ones the camera faces.\n\nA streamed tree draws once its root's chunk has a page, and \`tree.ready\` says when. Roots load nearest first, and \`pager.stats().rootless\` counts the trees whose root has no page to come to.`,
    code: "const instances = sources.map((source, i) => ({\n  tree: selector.addTree(source),\n  matrixWorld: places[i],\n}));\nselector.traverse(camera, instances, { budget })?.then((objects) => {\n  splats.collection = new SplatCollection(objects);\n});",
    codeSize: 10.5,
    chips: [],
    sliders: [
      {
        id: "budget",
        label: "budget, for all the worlds together",
        name: "The most splats a cut draws, over every world",
        value: slider,
        part: "selector",
        text: () => String(budgetOf()),
      },
    ],
    gauges: session
      ? [
          ...session.gauges().slice(0, 3),
          {
            id: "roots",
            label: "worlds with a root",
            short: "roots",
            part: "pager",
            value: () =>
              session!.instances.filter(({ tree }) => tree.ready).length,
            of: () => count,
          },
        ]
      : [],
    hint: "drag the white dot to stand among the worlds, or turn the camera with the dot ahead of it",
  }),
};
