// The opening, in two steps: the page's name over a galaxy, then why projections exist, over the remixes
// kept so far, one after another in an order drawn by chance, each with its name under it
import {
  lightGalaxy,
  lightRemix,
  stageGalaxy,
  stageRemix,
               
              
} from "../lesson.js";
                                              
import { based, shuffled,            } from "../remixes.js";
import { KEPT } from "../remixes/kept.js";
import { reducedMotion } from "../spring.js";

const HUE = 265;
// Seconds each remix shows
const EACH = 3;
const ENTRANCE             = {
  duration: 1.5,
  spread: 0.6,
  delay: "radial",
  curl: 1.4,
  lift: 0.4,
  swell: 0.3,
  flash: 0.6,
  scatter: 2.2,
};
// Those lit by a look the program holds outside the textured lessons
const SHOWN = KEPT.filter(({ look }) => !look || look === "clay");

// Whether the second step shows
let why = false;
let order          = [];
let at = 0;
let clock = 0;

function showRemix({ stage }         ) {
  at += 1;
  if (at >= order.length) {
    // A new order, which does not start on the remix just shown
    const last = order[order.length - 1];
    order = shuffled(SHOWN);
    if (order[0] === last) {
      order.reverse();
    }
    at = 0;
  }
  stageRemix(stage, order[at], based.base);
  clock = 0;
}

function show(to         , ctx         , style             ) {
  why = to;
  if (why) {
    showRemix(ctx);
  } else {
    stageGalaxy(ctx.stage, HUE, style);
  }
}

export const title         = {
  heading: "Splat projections",
  hue: HUE,
  enter(ctx, back) {
    show(back === true, ctx, ENTRANCE);
  },
  leave({ stage }) {
    stage.backdrop = undefined;
  },
  screen: () =>
    why
      ? {
          heading: "Why projections",
          title: false,
          next: "Next ›",
          caption:
            "In 3DGS, projection is the step that turns a 3D Gaussian into a 2D ellipse on screen. In Radix, a projection is that step plus the vertex and fragment shaders that draw the ellipse.\n\nRadix has four built in (`ewa`, `3dgut`, `htgs`, `raygs`) and lets you write your own. That makes the renderer customizable: change one step of a built-in for a stylized look or an effect, or pass your own per-splat data to the shaders.\n\nIt also goes beyond Gaussians. Radix sorts the splats and draws one quad for each, and your code decides what the quad shows. Any method that draws quads can be a projection. Each picture here is one.",
          chips: [],
          hint: "you will see these again at the end, with their source",
          // The name of the remix on the stage, at the stage's foot
          extras: (layout, ui) =>
            order[at]
              ? [
                  ui.place(
                    "tag:remix",
                    ui.tile(order[at].name, "hsl(265 100% 86%)", 13),
                    layout.stage.x + layout.stage.w / 2,
                    layout.stage.y + layout.stage.h - 16,
                    { from: { scale: 0.3 } },
                  ),
                ]
              : [],
        }
      : {
          caption: `Learn to write a projection, the code Radix uses to draw splats. Eight short lessons.\nThis page is drawn with splats, text included. ${matchMedia("(hover: hover)").matches ? "Move your pointer" : "Drag a finger"} over it.`,
          chips: [],
          hint: "tap anywhere to start",
        },
  step(by, ctx) {
    const to = by > 0;
    if (to === why) {
      return false;
    }
    show(to, ctx);
    return true;
  },
  // A tap on the name's page starts
  tap(_x, _y, ctx) {
    if (why) {
      return false;
    }
    show(true, ctx);
    ctx.refresh();
    return true;
  },
  frame(dt, ctx) {
    if (!why) {
      lightGalaxy(ctx.stage);
      return;
    }
    clock += dt;
    if (clock > EACH && !reducedMotion) {
      showRemix(ctx);
      ctx.refresh();
    }
    lightRemix(ctx.stage, order[at]);
  },
};


//# sourceURL=examples/projection-primer/lessons/title.ts