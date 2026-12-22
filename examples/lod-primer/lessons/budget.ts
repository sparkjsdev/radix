// Lesson 3: a budget, spent where the camera looks, in two parts over the
// flight, both with the foveation on. A budget to slide and a replay that
// spends it one split at a time; then the foveation, with its two cones as
// handles on the overview.
import type { LodFoveation } from "@sparkjsdev/radix/addons/spark-lod";
import { MONO } from "../glyphs.js";
import { INK } from "../ink.js";
import { Parts, type Context, type Lesson } from "../lesson.js";
import { drawTree } from "../trees.js";
import type { Icon, Layout, Ui } from "../ui.js";
import {
  FOVEATION,
  openFlight,
  pixelsOf,
  standByFlight,
  type FlightWorld,
} from "./flight.js";

const REPLAY: Icon = {
  name: "replay",
  draw(g, color) {
    g.strokeStyle = color;
    g.lineWidth = 1.5;
    g.lineCap = "round";
    g.beginPath();
    g.arc(7, 7, 4.6, -0.4, Math.PI * 1.4);
    g.stroke();
    g.beginPath();
    g.moveTo(8.6, 2.2);
    g.lineTo(11.6, 4.4);
    g.lineTo(11.9, 1);
    g.stroke();
  },
};

const parts = new Parts(2);
let world: FlightWorld | undefined;
let entered = 0;
// The budget's slider, from 300 splats to every leaf, and the slider of minPixels
const BUDGET = 0.68;
let slider = BUDGET;
let pixels = 0;
const foveation: LodFoveation = { ...FOVEATION };
// The budget of a replay under way, which climbs to the slider's
let replay: number | undefined;
let slow = false;
// Whether the budget ended the latest cut, as the note says
let bound: boolean | undefined;

const budgetOf = (value: number) =>
  Math.round(300 * ((world?.leaves ?? 60000) / 300) ** value);

function apply({ stage }: Context) {
  if (world) {
    world.session.options = {
      minPixels: pixelsOf(pixels),
      budget: Math.floor(replay ?? budgetOf(slider)),
      foveation: { ...foveation },
    };
  }
  if (stage.marks) {
    stage.marks.cones = foveation;
    // The first part only shows them
    stage.marks.fixed = parts.at === 0;
  }
}

export const budget: Lesson = {
  heading: "A budget",
  parts,
  enter(ctx) {
    standByFlight(ctx.stage);
    // A lesson starts from its own settings, whatever an earlier visit left
    slider = BUDGET;
    pixels = 0;
    slow = false;
    Object.assign(foveation, FOVEATION);
    replay = undefined;
    bound = undefined;
    const mine = (entered += 1);
    openFlight(ctx)
      .then((opened) => {
        if (mine !== entered) {
          opened.session.dispose();
          return;
        }
        world = opened;
        apply(ctx);
        ctx.refresh();
      })
      .catch(ctx.fail);
    apply(ctx);
  },
  turned: apply,
  leave() {
    entered += 1;
    world?.session.dispose();
    world = undefined;
  },
  waiting: () =>
    !world
      ? "the tree's build"
      : world.session.drawn === 0
        ? "the first cut"
        : undefined,
  slide(id, value, ctx) {
    if (id === "budget") {
      slider = value;
      replay = undefined;
    } else if (id === "pixels") {
      pixels = value;
    } else if (id === "outside") {
      foveation.coneFoveate = 0.05 + 0.95 * value;
    }
    apply(ctx);
  },
  cone(id, degrees, ctx) {
    if (id === "cone0") {
      foveation.coneFov0 = Math.min(degrees, 340);
      foveation.coneFov = Math.max(foveation.coneFov, foveation.coneFov0);
    } else {
      foveation.coneFov = Math.max(degrees, 8);
      foveation.coneFov0 = Math.min(foveation.coneFov0, foveation.coneFov);
    }
    apply(ctx);
  },
  chip(id, ctx) {
    if (id === "replay") {
      replay = 1;
    } else if (id === "slow") {
      slow = !slow;
    }
    apply(ctx);
  },
  frame(dt, ctx) {
    const { stage, ui, time, refresh } = ctx;
    if (replay !== undefined) {
      // One split at a time at first, then faster
      replay =
        replay < 30
          ? replay + dt * (slow ? 4 : 12)
          : replay * Math.exp(dt * (slow ? 0.8 : 2.5));
      if (replay >= budgetOf(slider)) {
        replay = undefined;
        refresh();
      }
      apply(ctx);
    }
    world?.frame(time);
    if (world && world.session.drawn > 0) {
      const now = world.session.selector.stats().bound;
      if (now !== bound) {
        bound = now;
        refresh();
      }
    }
    const { band } = ui.layout;
    if (world && band) {
      drawTree(
        stage.dots,
        { ...band, y: band.y + 18, h: band.h - 18 },
        world.info,
        { cut: world.mirror.byLevel },
      );
    }
  },
  screen: () => {
    const shared = {
      band: 230,
      gauges: world
        ? [
            ...world.session.gauges().slice(0, 1),
            {
              id: "visited",
              label: "nodes visited, k",
              short: "visited, k",
              part: "selector" as const,
              value: () => world!.session.selector.stats().visited / 1000,
              text: (value: number) => value.toFixed(1),
            },
            ...world.session.gauges().slice(-1),
          ]
        : [],
      extras: (layout: Layout, ui: Ui) => {
        if (!layout.band) {
          return [];
        }
        const label = ui.text(
          "the tree, and filled in each row the nodes of this cut",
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
    // The splats the cut holds over the budget, so a replay shows the cut fill up to it
    const budgetSlider = {
      id: "budget",
      label: "splats in the cut / budget",
      name: "The most splats a cut may hold",
      value: slider,
      part: "selector" as const,
      text: () =>
        `${(world?.session.drawn ?? 0).toLocaleString("en-US")}/${budgetOf(slider).toLocaleString("en-US")}`,
    };
    if (parts.at === 0) {
      return {
        ...shared,
        caption:
          "`budget` is the most splats a cut may hold. The cut splits nodes above `minPixels` as before, and a cut that needs fewer splats than the budget ends there. One that would pass the budget switches to a queue: the node that is largest on screen is split next, until the budget is spent.\n\nPress replay to watch it being spent.",
        code: "selector.traverse(camera, [tree], { minPixels, budget, foveation });\nselector.stats().bound; // whether the budget ended the cut",
        codeSize: 11,
        sliders: [
          budgetSlider,
          {
            id: "pixels",
            label: "minPixels",
            name: "The size on the camera's screen below which a node is not split, in pixels",
            value: pixels,
            part: "selector" as const,
            text: () => pixelsOf(pixels).toFixed(pixelsOf(pixels) < 10 ? 1 : 0),
          },
        ],
        chips: [
          {
            id: "replay",
            label: "replay",
            name: "Spend the budget again from one splat",
            action: true,
            part: "selector",
            icon: REPLAY,
          },
          { id: "slow", label: "slow", lit: slow, part: "selector" },
        ],
        note:
          bound === undefined
            ? undefined
            : {
                text: bound
                  ? "This cut was ended by its budget."
                  : "This cut ended at `minPixels`, under its budget.",
                part: "selector",
              },
        hint: "raise the budget or minPixels, or turn the camera away, and the cut ends under its budget. The violet cones are the foveation, which the next part is about.",
      };
    }
    return {
      ...shared,
      heading: "Foveation",
      caption:
        "`foveation` counts nodes away from the view direction as smaller, so the budget goes where the camera looks. Inside the cone `coneFov0` a node counts in full. From there its size is scaled down, to `coneFoveate` at the cone `coneFov` and everywhere outside it, behind the camera too.",
      code: "selector.traverse(camera, [tree], {\n  budget,\n  // The defaults are 90, 120 and 0.4: milder than here\n  foveation: { coneFov0: 40, coneFov: 100, coneFoveate: 0.1 },\n});",
      codeSize: 11.5,
      sliders: [
        budgetSlider,
        {
          id: "outside",
          label: "coneFoveate: 1 is no foveation",
          name: "The factor on the size of nodes outside the outer cone",
          value: (foveation.coneFoveate - 0.05) / 0.95,
          part: "selector" as const,
          text: () => foveation.coneFoveate.toFixed(2),
        },
      ],
      chips: [],
      hint: "drag the violet handles on the overview: the solid lines are coneFov0, the dashed ones coneFov",
    };
  },
};
