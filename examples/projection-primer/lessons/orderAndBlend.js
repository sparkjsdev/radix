// Lesson 7: the order splats draw in, and how they blend (sortDistance, material). A
// slider draws only the first part of the order, so the order shows.
import * as THREE from "three";
import {
  Dial,
  FLIGHT,
  LookDeal,
  labelAt,
  subject,
  view,
               
              
} from "../lesson.js";
import { order } from "../projections.js";
import { hsl, torus } from "../subjects.js";

const SAMPLES = 6;
const COUNT = 20000;
// How far the rings reach from the middle of the stage
const REACH = 1;
// A splat's size is its spacing, a ring's area over the count to the half
const sizeOf = (count        ) => Math.sqrt(2.67 / count);
// reach is how far over the ring its look's label sits, or under it when negative
const RINGS = [
  {
    key: "ring-a",
    look: "coral",
    reach: 0.8,
    x: -0.3,
    hue: 8,
    make: (count        ) =>
      torus(
        count,
        0.52,
        0.13,
        true,
        (u, v) => ({
          size: sizeOf(count),
          color: hsl(
            8 + Math.sin(u * 6.283) * 14,
            0.92,
            0.5 + 0.14 * Math.sin(v * 6.283),
          ),
          opacity: 0.9,
        }),
        31,
      ),
  },
  {
    key: "ring-b",
    look: "scales",
    reach: -0.8,
    x: 0.3,
    hue: 176,
    make: (count        ) =>
      torus(
        count,
        0.52,
        0.13,
        false,
        (u, v) => ({
          size: sizeOf(count),
          color: hsl(
            176 + Math.sin(u * 6.283) * 16,
            0.9,
            0.46 + 0.14 * Math.sin(v * 6.283),
          ),
          opacity: 0.9,
        }),
        37,
      ),
  },
];
const MODES = {
  back: {
    label: "far first",
    caption:
      "Splats are blended over what is already drawn, so the order matters. Each frame Radix sorts the splats by `sortDistance` and draws the farthest first. The default is the distance from the head: the camera, or in VR the point between the eyes. The slider stops the draw partway. Its dots are 12 sample splats in sort order.",
    code: "sortDistance: ({ head }) =>\n  length(head.center)  // the default",
  },
  front: {
    label: "near first",
    caption:
      "`sortDistance` returns the value each splat is sorted by. It must be 0 or more, and larger values draw first. Here the order is reversed: near splats draw first and far ones cover them.",
    code: "sortDistance: ({ head }) =>\n  // 0 or more: 64 is past every splat here\n  float(64).sub(length(head.center))",
  },
  additive: {
    label: "additive",
    caption:
      "`material` receives the three.js material that draws the splats, so you can change the blending. Here each splat's color is added to what is already there. Addition gives the same result in any order, so additive splats need no sorting.",
    code: "material(material) {\n  material.blendDst = THREE.OneFactor; }",
  },
};
                               

let mode       = "back";
// The share of the order that is drawn, which fills up by itself until the slider is dragged
const drawn = new Dial(7, true);
const looks = new LookDeal(RINGS.map(({ look }) => look));
const point = new THREE.Vector3();

function apply({ stage }         ) {
  stage.splats.method =
    mode === "additive" ? "primer-order-add" : "primer-order";
  order.reversed.value = mode === "front" ? 1 : 0;
  // Many splats cover each pixel, so each adds a little
  order.gain.value = mode === "additive" ? 0.07 : 1;
}

function labelOf({ stage }         , index        ) {
  const { key, reach, x } = RINGS[index];
  const el = stage.pool.element(key);
  return labelAt(stage, point.set(el?.x.value ?? x, 0, 0), reach);
}

export const orderAndBlend         = {
  heading: "Sort order and blending",
  hue: 14,
  textured: true,
  enter(ctx, back) {
    mode = back ? "additive" : "back";
    apply(ctx);
    drawn.restart();
    const count = Math.round(COUNT * (ctx.stage.tier.phone ? 0.5 : 1));
    ctx.stage.pool.morphTo(
      RINGS.map(({ key, x, make }) => ({
        key,
        rows: subject(key, () => make(count)),
        x,
      })),
      FLIGHT,
    );
    view(ctx.stage, { spin: 0.35, pitch: 0.3 });
  },
  leave() {
    order.reversed.value = 0;
    order.cut.value = -1e6;
  },
  screen: (ctx) => ({
    caption: MODES[mode].caption,
    code: MODES[mode].code,
    chips: [
      ...(Object.keys(MODES)          ).map((id) => ({
        id,
        label: MODES[id].label,
        lit: mode === id,
      })),
      LookDeal.chip,
    ],
    slider: {
      id: "drawn",
      name: "How much of the order is drawn",
      value: drawn.value,
      left: "drawn first",
      right: "last",
    },
    prompt: "Three ways to order and blend. Tap one, or press Next:",
    hint: "the slider moves on its own until you drag it",
    // Sampled splats on the slider's rail, each where the order has it, and the looks' names for a while
    extras: (layout, ui) => [
      ...(layout.slider
        ? RINGS.flatMap(({ hue }, r) =>
            Array.from({ length: SAMPLES }, (_, s) =>
              ui.place(
                `rail:${r * SAMPLES + s}`,
                ui.dot(3.5, `hsl(${hue} 90% 62%)`),
                layout.slider .x + layout.slider .w / 2,
                layout.slider .y - 9,
                { from: { scale: 0.2 } },
              ),
            ),
          )
        : []),
      ...looks.labels(ui, (i) => labelOf(ctx, i), "hsl(14 100% 84%)"),
    ],
  }),
  // One order or blend at a time, and the sweep starts over to show it
  chip(id, ctx) {
    if (id === "looks") {
      looks.deal(ctx);
      return;
    }
    mode = id        ;
    apply(ctx);
    drawn.restart();
    ctx.stage.pool.ripple(0, 0, 0, 0.7);
    ctx.aha();
  },
  step(by, ctx) {
    const modes = Object.keys(MODES)          ;
    const to = modes[modes.indexOf(mode) + by];
    if (to) {
      this.chip?.(to, ctx);
    }
    return to !== undefined;
  },
  slide(_id, value) {
    drawn.set(value);
  },
  frame(dt, ctx) {
    const { stage, ui } = ctx;
    RINGS.forEach(({ key }, i) => {
      const el = stage.pool.element(key);
      if (el) {
        el.look = stage.lookId(looks.names[i]);
      }
    });
    looks.frame(dt, ctx, (i) => labelOf(ctx, i));

    // The sort distances the rings span, and the one the slider cuts the order at
    const reversed = mode === "front";
    const far = (reversed ? 64 - stage.distance : stage.distance) + REACH;
    const span = 2 * REACH;
    drawn.step(dt);
    ui.slide(drawn.value);
    order.cut.value = drawn.value > 0.995 ? -1e6 : far - drawn.value * span;

    // Each sample's sort distance, as the projection computes it, places its dot along the rail
    const rail = ui.layout.slider;
    RINGS.forEach(({ key }, r) => {
      const el = stage.pool.element(key);
      for (let s = 0; s < SAMPLES; s += 1) {
        const dot = stage.uiPool.element(`rail:${r * SAMPLES + s}`);
        if (!el || !dot || !rail) {
          continue;
        }
        const row = Math.floor(((s + 0.5) * el.rows.count) / SAMPLES) * 4;
        const distance = point
          .set(
            el.rows.pos[row] + el.x.value,
            el.rows.pos[row + 1] + el.y.value,
            el.rows.pos[row + 2] + el.z.value,
          )
          .applyMatrix4(stage.camera.matrixWorldInverse)
          .length();
        const share = Math.max(
          0,
          Math.min(1, (far - (reversed ? 64 - distance : distance)) / span),
        );
        dot.x.target = rail.x + rail.w * share;
        dot.opacity.target = share <= drawn.value ? 1 : 0.3;
      }
    });
  },
};


//# sourceURL=examples/projection-primer/lessons/orderAndBlend.ts