// The opening, in two parts: a world that streams in from coarse to fine under
// the page's name, then why level of detail exists, with a budget to slide
// between a few thousand splats and all of the file's
import { Parts, stand, stream, type Context, type Lesson } from "../lesson.js";
import type { Session } from "../session.js";
import { creditOf, worldOf, type World } from "../worlds.js";

// The fewest splats the budget's slider goes down to
const LEAST = 5000;

const parts = new Parts(2);
let world: World;
let session: Session | undefined;
// Counts the worlds opened, so one that opens late knows it was replaced
let opening = 0;
// The next world to open: the one the page was asked for, then others by chance
let asked: string | null | undefined;
// The budget's slider, 0 to 1 from the least to the whole file
let slider = 0.69;

const budgetOf = () => Math.round(LEAST * (world.splats / LEAST) ** slider);

function apply() {
  if (session) {
    session.options = { budget: parts.at === 0 ? world.splats : budgetOf() };
  }
}

function open(ctx: Context) {
  session?.dispose();
  session = undefined;
  world = worldOf(asked === undefined ? ctx.params.get("world") : asked);
  asked = null;
  stand(ctx.stage, world);
  const mine = (opening += 1);
  stream(ctx, world, { pager: { pages: 16 } })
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
}

export const title: Lesson = {
  heading: "Level of detail",
  parts,
  // The opening names its world under its text
  credit: () => (parts.at === 1 ? creditOf(world) : undefined),
  enter(ctx) {
    slider = 0.69;
    open(ctx);
  },
  leave() {
    opening += 1;
    session?.dispose();
    session = undefined;
  },
  turned: apply,
  chip(id, ctx) {
    if (id === "world") {
      open(ctx);
    }
  },
  slide(id, value) {
    if (id === "budget") {
      slider = value;
      apply();
    }
  },
  frame(_dt, ctx) {
    session?.frame(ctx.time);
  },
  waiting: () =>
    !session
      ? "the world's header"
      : session.drawn === 0
        ? "the first cut"
        : undefined,
  screen: () => ({
    ...(parts.at === 1
      ? {
          heading: "Why level of detail",
          title: false,
          next: "Next ›",
          caption: `This file holds \`${world.splats.toLocaleString("en-US")}\` splats. A large scan holds 100 million, and a frame can draw a few million.\n\nLevel of detail draws a part of the file, chosen for where the camera is. Lower the budget: a fraction of the splats draws much the same view.`,
          sliders: [
            {
              id: "budget",
              label: "budget: the most splats a frame draws",
              name: "The most splats a frame draws",
              value: slider,
              part: "selector" as const,
              text: () => String(budgetOf()),
            },
          ],
          hint: "drag the large view to look around, W A S D to move. The small view is the same scene from above, with the camera as the white dot: its button swaps the two.",
        }
      : {
          caption:
            "Draw splat scenes that are too large to draw whole.\nNine short lessons on Radix's `spark-lod` add-on: what each class does, and how the classes work together.\nThis page is drawn with splats, text included.",
          hint: creditOf(world),
        }),
    main: "camera",
    chips: [
      {
        id: "world",
        label: "another world",
        name: "Open another world",
        action: true,
        part: "source",
      },
    ],
    gauges: session?.gauges() ?? [],
  }),
};
