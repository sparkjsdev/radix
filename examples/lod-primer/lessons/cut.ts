// Lesson 2: a cut for a camera, in two parts over a flight of butterflies. A camera
// to drag, around which nodes split down to minPixels; then what a cut gives
// back: an object with an index list, for an instance with a detail.
import { Diagram } from "../diagram.js";
import { MONO } from "../glyphs.js";
import { INK } from "../ink.js";
import { Parts, type Context, type Lesson } from "../lesson.js";
import { drawTree } from "../trees.js";
import {
  openFlight,
  pixelsOf,
  prepareFlight,
  standByFlight,
  type FlightWorld,
} from "./flight.js";

// The detail's slider runs from a quarter to 4
const detailOf = (value: number) => 4 ** (value * 2 - 1);

const diagram = new Diagram(
  [
    {
      id: "splats",
      label: "tree.splats",
      part: "tree",
      x: 0.12,
      y: 0.3,
      about:
        "Every node of the tree as a splat, in arrays on the GPU. `addTree` uploaded them once.",
    },
    {
      id: "list",
      label: "index list",
      part: "selector",
      x: 0.42,
      y: 0.3,
      about:
        "The rows of `tree.splats` that are in this cut, 4 bytes each, in an array on the GPU.",
    },
    {
      id: "object",
      label: "SplatObject",
      part: "renderer",
      x: 0.74,
      y: 0.3,
      about:
        "What `traverse` gives back for an instance: a generator, the data it reads (`splats` and `indices`), a count and a matrix.",
    },
    {
      id: "collection",
      label: "SplatCollection",
      part: "renderer",
      x: 0.42,
      y: 0.82,
      about:
        "The objects one renderer draws, in order. A cut's objects go into one as any other objects do.",
    },
    {
      id: "renderer",
      label: "SplatRenderer",
      part: "renderer",
      x: 0.8,
      y: 0.82,
      about:
        "Projects, sorts and draws its collection. It knows nothing of trees.",
    },
  ],
  [
    {
      id: "reads",
      from: "list",
      to: "splats",
      part: "selector",
      label: "rows of",
      aside: -6,
    },
    {
      id: "holds",
      from: "object",
      to: "list",
      part: "renderer",
      label: "data.indices",
      aside: -6,
    },
    { id: "into", from: "object", to: "collection", part: "renderer" },
    { id: "draws", from: "collection", to: "renderer", part: "renderer" },
  ],
);

const parts = new Parts(2);
let world: FlightWorld | undefined;
let pixels = 0.3;
let detail = 0.5;
let entered = 0;
let note: ReturnType<Diagram["about"]>;

function apply() {
  if (world) {
    // minPixels alone ends this lesson's cuts
    world.session.options = {
      budget: Infinity,
      minPixels: pixelsOf(pixels),
    };
    world.session.instances[0].detail = parts.at === 1 ? detailOf(detail) : 1;
  }
}

export const cut: Lesson = {
  heading: "A cut for a camera",
  parts,
  enter(ctx: Context) {
    standByFlight(ctx.stage);
    pixels = 0.3;
    detail = 0.5;
    note = undefined;
    const mine = (entered += 1);
    openFlight(ctx)
      .then((opened) => {
        if (mine !== entered) {
          opened.session.dispose();
          return;
        }
        world = opened;
        apply();
        ctx.refresh();
      })
      .catch(ctx.fail);
  },
  turned: apply,
  // The flight is this lesson's and the two after's
  preload: prepareFlight,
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
  slide(id, value) {
    if (id === "pixels") {
      pixels = value;
    } else if (id === "detail") {
      detail = value;
    }
    apply();
  },
  chip(id) {
    note = diagram.about(id);
  },
  frame(_dt, { stage, ui, time }) {
    world?.frame(time);
    const { band } = ui.layout;
    if (!world || !band) {
      return;
    }
    if (parts.at === 0) {
      drawTree(
        stage.dots,
        { ...band, y: band.y + 18, h: band.h - 18 },
        world.info,
        { cut: world.mirror.byLevel },
      );
    } else {
      diagram.draw(stage.dots, time);
    }
  },
  screen: () => {
    const minPixels = {
      id: "pixels",
      label: "minPixels",
      name: "The size on the camera's screen below which a node is not split, in pixels",
      value: pixels,
      part: "selector" as const,
      text: () => pixelsOf(pixels).toFixed(pixelsOf(pixels) < 10 ? 1 : 0),
    };
    const drawn = {
      id: "cut-splats",
      label: "drawn / leaves, k",
      short: "drawn, k",
      part: "selector" as const,
      value: () => world!.session.drawn / 1000,
      of: () => world!.leaves / 1000,
      text: (value: number, of?: number) =>
        `${value.toFixed(1)}/${of!.toFixed(0)}`,
    };
    if (parts.at === 0) {
      return {
        caption:
          "A `cut` is the set of nodes one frame draws. `traverse` finds it by walking the tree from the root. A node that is larger than `minPixels` on the camera's screen is split: the walk goes on into each of its children. A node that is small enough is kept, and nothing below it is visited.\n\nThe kept nodes cover the scene once, fine near the camera and coarse far away. `traverse` gives them back as one `SplatObject` per tree.",
        code: "const tree = selector.addTree(built);\nselector.traverse(camera, [tree], { minPixels })?.then((objects) => {\n  splats.collection = new SplatCollection(objects);\n});",
        codeSize: 11.5,
        chips: [],
        band: 230,
        sliders: [minPixels],
        gauges: world ? [drawn, ...world.session.gauges().slice(-1)] : [],
        hint: "drag the white dot to move the camera, and the dot ahead of it to turn it",
        extras: (layout, ui) => {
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
    }
    return {
      heading: "What a cut returns",
      caption:
        "The object copies no splats. It holds an `index list`: the rows of the tree's splats that are in the cut, which the renderer reads from the tree's arrays on the GPU.\n\nAn `instance` is a tree with a place in the scene and a `detail`: at `detail: 2` it is cut as if the camera were twice as near. The app keeps its instances and passes them to every `traverse`. Sizes are in pixels of the camera's view, so swap the views and watch the count.",
      code: "const instances = [{ tree, matrixWorld, detail }];\nselector.traverse(camera, instances)?.then(([object]) => {\n  object?.count; // splats in this cut\n  object?.data; // { splats, indices }: the tree's splats and its index list\n});",
      codeSize: 11.5,
      chips: [],
      band: 186,
      sliders: [
        {
          id: "detail",
          label: "detail",
          name: "The factor on every node's size for this instance",
          value: detail,
          part: "selector" as const,
          text: () => detailOf(detail).toFixed(2),
        },
      ],
      gauges: world
        ? [
            drawn,
            {
              id: "list-bytes",
              label: "index list, KB",
              short: "list, KB",
              part: "selector" as const,
              value: () => (world!.session.drawn * 4) / 1024,
              text: (value: number) => value.toFixed(0),
            },
            {
              id: "tree-rows",
              label: "rows of tree.splats, k",
              short: "rows, k",
              part: "tree" as const,
              value: () => world!.info.count / 1000,
              text: (value: number) => value.toFixed(0),
            },
            {
              id: "height",
              label: "view height, px",
              short: "height",
              part: "renderer" as const,
              value: () => world!.session.cutOptions.height,
              text: (value: number) => String(value),
            },
          ]
        : [],
      extras: (layout, ui) =>
        layout.band
          ? diagram.explained(
              ui,
              layout.band,
              layout.band.w < 440 ? 10 : 11.5,
              note,
            )
          : [],
    };
  },
};
