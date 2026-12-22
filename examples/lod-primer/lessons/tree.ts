// Lesson 1: a tree of splats, in three parts over one butterfly, which the
// camera turns about. A level to slide, where the splats of a group fly
// together into the node that stands for them; one node picked out, or its
// children in its place, to see what a merge makes; and the two tables that
// hold the tree, a row of each byte by byte.
import * as THREE from "three";
import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  GpuExtSplatReader,
  GpuSplats,
  SplatCollection,
  SplatGenerator,
  Splats,
  TSL,
  defineBundle,
  type AnySplatObject,
} from "@sparkjsdev/radix";
import {
  LodNodes,
  buildLod,
  type LodBuilt,
} from "@sparkjsdev/radix/addons/spark-lod";
import { STYLE } from "../discs.js";
import { MONO } from "../glyphs.js";
import { INK, PART, hex, levelColor } from "../ink.js";
import { Dial, Parts, type Context, type Lesson } from "../lesson.js";
import { pacer } from "../pace.js";
import {
  bindLook,
  levelArrays,
  look,
  worldGenerator,
  worldLook,
  type ObjectLook,
  type WorldData,
} from "../session.js";
import { Spring } from "../spring.js";
import type { Rect } from "../stage.js";
import { butterfly } from "../subjects.js";
import { drawTree, levelAt, treeInfo, type TreeInfo } from "../trees.js";
import type { Block, ChipSpec } from "../ui.js";

const { dot, float, floor, fract, min, mix, normalize, select, uint, uniform } =
  TSL;

// For each leaf and each level, the node that draws the leaf when the tree is
// cut at that level, with the top bit set where the leaf is the node's first
const LEVELS = defineBundle({ node: "uint32" });

interface LevelData {
  splats: GpuArrays;
  levels: GpuArrays;
  rows: number;
  look: ObjectLook;
}

const splats = new GpuExtSplatReader();
const levels = new GpuArrayReader(LEVELS);
const level = uniform(0);
const rows = uniform(1, "uint");

// One splat per leaf, between the node that draws it at the whole level below
// the level that is set and the node at the level above. Only a node's first
// leaf shows it, so the others fade as they arrive.
const generator: SplatGenerator<LevelData> = {
  generateSplat: (index, context = SplatGenerator.context) => {
    const leaf = uint(index);
    const low = min(uint(floor(level)), rows.sub(uint(1))).toVar();
    const high = min(low.add(uint(1)), rows.sub(uint(1)));
    const share = fract(level).toVar();
    const eased = share
      .mul(share)
      .mul(float(3).sub(share.mul(2)))
      .toVar();
    const side = (row: ReturnType<typeof uint>) => {
      const entry = levels.fetch("node", leaf.mul(rows).add(row)).toVar();
      const node = entry.bitAnd(uint(0x7fffffff));
      return {
        splat: splats.loadSplat(node).toVar(),
        shown: float(entry.shiftRight(uint(31))),
      };
    };
    const a = side(low);
    const b = side(high);
    const quatA = a.splat.get("quaternion");
    const quatB = b.splat.get("quaternion");
    const near = select(dot(quatA, quatB).lessThan(0), quatA.negate(), quatA);
    return worldLook(
      GpuSplats.Splat(
        mix(a.splat.get("center"), b.splat.get("center"), eased),
        mix(a.splat.get("scales"), b.splat.get("scales"), eased),
        normalize(mix(near, quatB, eased)),
        mix(a.splat.get("rgb"), b.splat.get("rgb"), eased),
        mix(
          a.splat.get("opacity").mul(a.shown),
          b.splat.get("opacity").mul(b.shown),
          eased,
        ),
        a.splat.get("index"),
      ),
      context,
      // The color of the level that is set
      level.div(float(rows.sub(uint(1)))),
    );
  },
  bind: (data) => {
    splats.bind(data.splats);
    levels.bind(data.levels, "levels");
    rows.value = data.rows;
    bindLook({ look: data.look });
  },
};

const TEXT = hex(INK.text);
const FAINT = hex(INK.faint);
const DIM = hex(INK.dim);
const AMBER = hex(PART.tree);

// What the lesson holds of the butterfly once its tree is built
interface Subject {
  built: LodBuilt;
  info: TreeInfo;
  // The tree's splats, each node's level, and the butterfly cut at the level that is set
  splats: GpuArrays;
  levels: GpuArrays;
  whole: AnySplatObject;
  wholeLook: ObjectLook;
  // A node's children, as its child count and the row of the first
  kids(node: number): [number, number];
  splat(node: number): ReturnType<typeof Splats.makeSplat>;
}

const parts = new Parts(3);
const dial = new Dial(20);
let made: Subject | undefined;
// Counts the times the lesson was entered, so a build that ends late knows it was left
let entered = 0;
// The node the second and third parts look at, and the level the butterfly around it draws at
let node = 0;
// Whether the second part shows the node's children in its place
let opened = false;
const around = new Spring(0, 60, 16);
// Where the picture of the tree and the rows of the table were drawn, for presses
let chart: Rect | undefined;
let table: { y: number; pitch: number; nodes: number[] } | undefined;

// The butterfly's tree and the tables made from it
interface Prepared {
  built: LodBuilt;
  info: TreeInfo;
  // The LEVELS table
  levels: ArrayData;
}

let prepared: Promise<Prepared> | undefined;

// Loads the butterfly and builds its tree, once for the page: ahead of the lesson, or by its first visit
function prepare({ stage }: Context) {
  if (!prepared) {
    const mine = butterfly(stage.tier.phone)
      .then((splats) =>
        buildLod(splats as unknown as ArrayData, { transfer: true }),
      )
      .then(async (built) => {
        const info = await treeInfo(built.splats);
        const rest = pacer();
        const perLeaf = info.top + 1;
        const levels = new ArrayData({
          count: info.leaves.length * perLeaf,
        }).addBundle("levels", LEVELS);
        const entries = levels.bundles.levels.channels.node.data;
        for (let i = 0; i < info.leaves.length; i += 1) {
          if ((i & 4095) === 4095) {
            await rest();
          }
          const leaf = info.leaves[i];
          let at = leaf;
          for (let row = 0; row <= info.top; row += 1) {
            // Up while the parent is no higher than the level
            while (at !== 0 && info.level[info.parent[at]] <= row) {
              at = info.parent[at];
            }
            entries[i * perLeaf + row] =
              (at | (info.first[at] === leaf ? 0x80000000 : 0)) >>> 0;
          }
        }
        return { built, info, levels };
      });
    prepared = mine;
    // One that failed is made again by the next visit
    mine.catch(() => {
      if (prepared === mine) {
        prepared = undefined;
      }
    });
  }
  return prepared;
}

// Puts the tree on the GPU for this visit
async function build(ctx: Context) {
  const { stage } = ctx;
  const mine = (entered += 1);
  const { built, info, levels: data } = await prepare(ctx);
  if (mine !== entered) {
    return;
  }
  const perLeaf = info.top + 1;
  const { renderer } = stage;
  const wholeLook: ObjectLook = {};
  const drawn: LevelData = {
    splats: GpuArrays.fromData(renderer, built.splats, {
      bundles: ["extSplats"],
    }),
    levels: GpuArrays.fromData(renderer, data),
    rows: perLeaf,
    look: wholeLook,
  };
  const levelOf = levelArrays(renderer, info.level);
  const tree = built.splats.bundles.lodTree.channels.node.data as Uint32Array;
  const { bundle } = Splats.get(built.splats);
  const one = Splats.makeSplat();
  made = {
    built,
    info,
    splats: drawn.splats,
    levels: levelOf,
    wholeLook,
    whole: {
      generator,
      data: drawn,
      count: info.leaves.length,
      release: () => {
        drawn.splats.dispose();
        drawn.levels.dispose();
        levelOf.dispose();
      },
    },
    kids: (at) => [tree[at * 2], tree[at * 2 + 1]],
    splat: (at) => Splats.load(bundle, at, one),
  };
  // A node of a middle level with a few children, to begin with
  pick(ctx, another(made, 1));
  show(ctx);
  ctx.refresh();
}

// A node with a handful of children some levels up, by chance from a seed
function another({ info, kids }: Subject, seed = Math.random() * 1e6) {
  const want = Math.min(3, Math.max(1, info.top - 2));
  const found: number[] = [];
  for (let at = 0; at < info.count && found.length < 400; at += 1) {
    if (info.level[at] === want && kids(at)[0] >= 3 && kids(at)[0] <= 12) {
      found.push(at);
    }
  }
  return found[Math.floor(seed * 7919) % Math.max(1, found.length)] ?? 0;
}

// Whether the node's children show in its place: in the second part, for a node that has some
const childrenShown = () =>
  opened && parts.at === 1 && (made?.kids(node)[0] ?? 0) > 0;

// The node looked at, on the overview only: one disc inside a white line, or
// its children as discs inside its outline
function inspected(
  { stage }: Context,
  { splats, levels, info, kids }: Subject,
) {
  const list = (rows: number[], own: ObjectLook): AnySplatObject => {
    const indices = SplatGenerator.indices(
      stage.renderer,
      Uint32Array.from(rows),
    );
    return {
      generator: worldGenerator,
      data: {
        splats,
        indices,
        levels,
        top: info.top,
        look: { only: "overview", ...own },
      } satisfies WorldData,
      count: rows.length,
      release: () => indices.dispose(),
    };
  };
  if (!childrenShown()) {
    return [list([node], { style: STYLE.picked })];
  }
  const [count, first] = kids(node);
  return [
    list(
      Array.from({ length: count }, (_, i) => first + i),
      { style: STYLE.disc },
    ),
    list([node], { style: STYLE.ring, by: "color", color: [1, 1, 1] }),
  ];
}

// Gives the stage what the part draws: the butterfly at a level, and from the second part on the node looked at
function show(ctx: Context) {
  if (!made) {
    return;
  }
  const close = parts.at > 0;
  // Behind the node the butterfly stays as a faint ground, and in front of it the butterfly is cut away
  Object.assign(made.wholeLook, {
    dim: close ? 0.1 : 1,
    by: close ? "color" : undefined,
    color: [0.5, 0.56, 0.64],
    cutaway: close,
  } satisfies ObjectLook);
  ctx.stage.world.collection = new SplatCollection([
    made.whole,
    ...(close ? inspected(ctx, made) : []),
  ]);
  frameViews(ctx);
}

// Looks at a node, and brings the overview over its family
function pick(ctx: Context, to: number) {
  node = to;
  if (made) {
    around.target = made.info.level[node];
  }
  if (parts.at > 0) {
    show(ctx);
  }
}

// The middle of the butterfly, which the camera turns about
const MIDDLE = new THREE.Vector3(0, 0, 0);

// The overview: the whole butterfly, or the node looked at among its siblings
function frameViews({ stage }: Context) {
  const { plan } = stage;
  if (!made || parts.at === 0) {
    plan.x.target = MIDDLE.x;
    plan.y.target = MIDDLE.y;
    plan.z.target = MIDDLE.z;
    plan.span.target = 1.55;
    plan.drift = 0.12;
    return;
  }
  // The parent and all its children stay in view, so a step to a sibling moves the disc and
  // nothing else. A node whose children show fills the view itself.
  const parent = made.info.parent[node];
  const family = parent >= 0 && !childrenShown() ? parent : node;
  const { center } = made.splat(family);
  const at = [center.x, center.y, center.z];
  const [count, first] = made.kids(family);
  let reach = LodNodes.nodeSize(made.built.lodNodes, family);
  for (let i = 0; i < count; i += 1) {
    const kid = made.splat(first + i).center;
    reach = Math.max(
      reach,
      Math.hypot(kid.x - at[0], kid.y - at[1], kid.z - at[2]) * 1.6,
    );
  }
  plan.x.target = at[0];
  plan.y.target = at[1];
  plan.z.target = at[2];
  plan.span.target = Math.max(reach * 1.5, 0.02);
  plan.drift = 0;
}

// The plane through the node looked at that faces the overview: the butterfly in front of it is cut away
function cutAway({ stage }: Context) {
  const plane = look.plane.value;
  if (!made || parts.at === 0) {
    plane.set(0, 1, 0, 1e9);
    return;
  }
  const { yaw, tilt } = stage.plan;
  const [x, y, z] = [
    Math.sin(yaw.value) * Math.cos(tilt.value),
    Math.sin(tilt.value),
    Math.cos(yaw.value) * Math.cos(tilt.value),
  ];
  const { center } = made.splat(node);
  const size = LodNodes.nodeSize(made.built.lodNodes, node);
  plane.set(x, y, z, x * center.x + y * center.y + z * center.z - size * 0.3);
}

const fixed = (value: number, digits = 2) => value.toFixed(digits);

// Where the third part's band has its strips of bytes and its rows, in units under its top
const STRIPS = [46, 104];
const ROWS = 180;
// The fields of a row of each table: a name, a type and its bytes
type Field = [name: string, type: string, bytes: number];
const TREE_FIELDS: Field[] = [
  ["children", "uint32", 4],
  ["first child", "uint32", 4],
];
const NODE_FIELDS: Field[] = [
  ["center x", "float32", 4],
  ["center y", "float32", 4],
  ["center z", "float32", 4],
  ["children", "uint16", 2],
  ["ln size", "float16", 2],
  ["first child", "uint32", 4],
];

// Where a strip's bytes start in a band, and how wide a byte is
const bytesIn = (band: Rect) => ({
  x: band.x + 74,
  byte: Math.min(24, (band.w - 82) / 20),
});

// One row of each table as its bytes, with the values of the node looked at
function drawBytes({ stage }: Context, { built, kids }: Subject, band: Rect) {
  const { dots } = stage;
  const { x, byte } = bytesIn(band);
  const [count, first] = kids(node);
  const { center } = made!.splat(node);
  const size = LodNodes.nodeSize(built.lodNodes, node);
  const strips: [number[], string[]][] = [
    [TREE_FIELDS.map(([, , bytes]) => bytes), [String(count), String(first)]],
    [
      NODE_FIELDS.map(([, , bytes]) => bytes),
      [
        fixed(center.x),
        fixed(center.y),
        fixed(center.z),
        String(count),
        fixed(Math.log(size), 1),
        String(first),
      ],
    ],
  ];
  strips.forEach(([widths, values], strip) => {
    const y = band.y + STRIPS[strip] + 14;
    let at = x;
    widths.forEach((bytes, i) => {
      const w = bytes * byte;
      dots.box(at + w / 2, y, w / 2 - 1, 10, AMBER, 0.16);
      dots.frame(at + 1, y - 10, w - 2, 20, 1, AMBER, 0.9);
      // A mark for each byte along the cell's lower edge
      for (let k = 1; k < bytes; k += 1) {
        dots.line(at + k * byte, y + 6, at + k * byte, y + 10, 1, AMBER, 0.7);
      }
      const height = Math.min(9, (w - 6) / (values[i].length * 0.62));
      dots.number(
        values[i],
        at + w / 2 + dots.numberWidth(values[i], height) / 2,
        y - 1,
        height,
        TEXT,
        1,
        true,
      );
      at += w;
    });
  });
}

// The rows of lodTree around the node looked at: its parent, itself, and its children
function drawRows({ stage }: Context, { info, kids }: Subject, band: Rect) {
  const { dots } = stage;
  const [count, first] = kids(node);
  const pitch = 17;
  const room = Math.max(3, Math.floor((band.h - ROWS - 30) / pitch));
  const parent = info.parent[node];
  const shown = [
    ...(parent >= 0 ? [parent] : []),
    node,
    ...Array.from(
      { length: Math.min(count, room - (parent >= 0 ? 2 : 1)) },
      (_, i) => first + i,
    ),
  ];
  const y0 = band.y + ROWS + 34;
  const columns = [band.x + 96, band.x + 186, band.x + 290];
  shown.forEach((at, i) => {
    const y = y0 + i * pitch;
    const [children, start] = kids(at);
    const own = at === node;
    const color = own ? TEXT : info.parent[at] === node ? DIM : FAINT;
    dots.disc(
      band.x + 18,
      y,
      4,
      levelColor(info.level[at] / Math.max(1, info.top)),
    );
    dots.number(String(at), columns[0], y, 9, color, 1, true);
    dots.number(String(children), columns[1], y, 9, color, 1, true);
    if (children > 0) {
      dots.number(String(start), columns[2], y, 9, color, 1, true);
    } else {
      dots.line(columns[2] - 12, y, columns[2], y, 1.2, FAINT);
    }
    if (own) {
      dots.frame(band.x + 6, y - pitch / 2 + 1, 300, pitch - 2, 1.2, TEXT, 0.9);
    }
  });
  // A bracket from the node's first child to its last one shown
  const from = shown.indexOf(node) + 1;
  if (shown.length > from) {
    const x = band.x + 312;
    const [top, bottom] = [
      y0 + from * pitch - 5,
      y0 + (shown.length - 1) * pitch + 5,
    ];
    dots.line(x, top, x, bottom, 1.2, DIM);
    dots.line(x - 4, top, x, top, 1.2, DIM);
    dots.line(x - 4, bottom, x, bottom, 1.2, DIM);
  }
  table = { y: y0, pitch, nodes: shown };
}

export const tree: Lesson = {
  heading: "A tree of splats",
  parts,
  enter(ctx) {
    const { stage } = ctx;
    const { viewer, plan } = stage;
    viewer.place({ x: 0, y: 0.15, z: 2.7, yaw: 0, pitch: 0 });
    viewer.speed = 1.5;
    // One subject: the camera turns about it
    stage.orbit(MIDDLE);
    plan.x.set(MIDDLE.x);
    plan.y.set(MIDDLE.y);
    plan.z.set(MIDDLE.z);
    plan.span.set(1.55);
    plan.yaw.set(0.5);
    plan.tilt.set(0.45);
    look.fine.value = Math.log2(0.01);
    look.coarse.value = Math.log2(0.8);
    dial.restart(0);
    opened = false;
    made = undefined;
    build(ctx).catch(ctx.fail);
  },
  turned: show,
  preload: prepare,
  leave({ stage }) {
    entered += 1;
    made = undefined;
    look.plane.value.set(0, 1, 0, 1e9);
    stage.world.collection = SplatCollection.EMPTY;
  },
  slide(id, value) {
    if (id === "level") {
      dial.set(value);
    }
  },
  grab(x, y, { ui }) {
    if (
      parts.at !== 0 ||
      !made ||
      !chart ||
      x < chart.x ||
      x > chart.x + chart.w ||
      y < chart.y ||
      y > chart.y + chart.h
    ) {
      return false;
    }
    dial.set(levelAt(chart, made.info, y));
    ui.slide("level", dial.value);
    return true;
  },
  tap(_x, y, ctx) {
    if (parts.at !== 2 || !table) {
      return false;
    }
    const row = Math.round((y - table.y) / table.pitch);
    const to = table.nodes[row];
    if (to === undefined || to === node) {
      return false;
    }
    pick(ctx, to);
    ctx.sound.tap();
    ctx.refresh();
    return true;
  },
  chip(id, ctx) {
    if (!made) {
      return;
    }
    const { info, kids } = made;
    const parent = info.parent[node];
    if (id === "node" || id === "children") {
      opened = id === "children";
      show(ctx);
    } else if (id === "parent" && parent >= 0) {
      pick(ctx, parent);
    } else if (id === "child" && kids(node)[0] > 0) {
      pick(ctx, kids(node)[1]);
    } else if (id === "sibling" && parent >= 0) {
      const [count, first] = kids(parent);
      pick(ctx, first + ((node - first + 1) % count));
    } else if (id === "another") {
      pick(ctx, another(made));
    }
  },
  waiting: () => (made ? undefined : "the tree's build"),
  frame(dt, ctx) {
    const { stage, ui } = ctx;
    dial.step(dt);
    if (dial.auto && parts.at === 0) {
      ui.slide("level", dial.value);
    }
    around.step(dt);
    const top = made?.info.top ?? 0;
    level.value = parts.at === 0 ? dial.value * top : Math.max(0, around.value);
    cutAway(ctx);
    // The worker sort cannot see splats move inside a generator
    if (stage.world.sortMode === "cpu") {
      stage.world.requestSort();
    }
    const { band } = ui.layout;
    chart = undefined;
    if (!made || !band) {
      return;
    }
    if (parts.at === 2) {
      drawBytes(ctx, made, band);
      drawRows(ctx, made, band);
    } else if (parts.at === 0) {
      chart = { ...band, y: band.y + 18, h: band.h - 18 };
      drawTree(stage.dots, chart, made.info, { level: level.value as number });
    }
  },
  screen: () => {
    const top = made?.info.top ?? 0;
    const at = () => Math.round(dial.value * top);
    if (parts.at === 0) {
      return {
        caption:
          "A `tree` is built over a file's splats, which become its leaves. Each `node` above them is one more splat, made to stand for the nodes below it. The root stands for all of them.\n\nDrag the level. A color is a level, here and in the picture of the tree.",
        code: "const built = await buildLod(splats);\nbuilt.splats; // every node as a splat, root first\nbuilt.lodNodes; // the table that a cut reads",
        chips: [],
        band: 210,
        sliders: [
          {
            id: "level",
            label: "level: 0 the leaves, up to the root",
            name: "The level of the tree that is drawn, from the leaves to the root",
            value: dial.value,
            part: "tree",
            ticks: top + 1,
            text: () => String(at()),
          },
        ],
        gauges: made
          ? [
              {
                id: "level-splats",
                label: "splats drawn",
                short: "splats",
                part: "tree",
                value: () => made!.info.splats[at()],
                of: () => made!.info.leaves.length,
                text: (value, of) => `${value}/${of}`,
              },
              {
                id: "level-nodes",
                label: "nodes in the tree",
                short: "nodes",
                part: "tree",
                value: () => made!.info.count,
                text: (value) => String(value),
              },
            ]
          : [],
        hint: "scroll over the overview to zoom in on single splats, drag it to turn. The small view is the camera's: drag it to go around the butterfly. From its distance the coarse levels look like the fine ones for a long while.",
        extras: (layout, ui) => {
          if (!layout.band) {
            return [];
          }
          const label = ui.text(
            "the tree: a row for each level, as wide as it has nodes. Press a row to go to it.",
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
              layout.band.y + 8,
            ),
          ];
        },
      };
    }

    const kids = made?.kids(node) ?? [0, 0];
    const parent = made?.info.parent[node] ?? -1;
    // Only the ways there are from this node
    const walk: ChipSpec[] = [
      ...(parent >= 0
        ? [
            {
              id: "parent",
              label: "parent",
              action: true,
              part: "tree" as const,
            },
          ]
        : []),
      ...(kids[0] > 0
        ? [
            {
              id: "child",
              label: "first child",
              action: true,
              part: "tree" as const,
            },
          ]
        : []),
      ...(parent >= 0 && (made?.kids(parent)[0] ?? 0) > 1
        ? [
            {
              id: "sibling",
              label: "next sibling",
              action: true,
              part: "tree" as const,
            },
          ]
        : []),
      { id: "another", label: "another node", action: true, part: "tree" },
    ];
    // What the overview shows of the node: itself, or its children
    const shown: ChipSpec[] =
      kids[0] > 0
        ? [
            {
              id: "node",
              label: "the node",
              lit: !childrenShown(),
              group: "shown",
              part: "tree",
            },
            {
              id: "children",
              label: "its children",
              lit: childrenShown(),
              group: "shown",
              part: "tree",
            },
          ]
        : [];
    const level = made ? made.info.level[node] : 0;
    const what = !made
      ? undefined
      : kids[0] === 0
        ? "The disc in the white line is this node, a leaf: one of the file's own splats, with no children."
        : childrenShown()
          ? `The ${kids[0]} discs are this node's children. The white ring is the node: the one splat made from them.`
          : parent < 0
            ? `The disc in the white line is the root: the whole butterfly as one splat, made from its ${kids[0]} children.`
            : `The disc in the white line is this node: one splat of level ${level}, made from its ${kids[0]} children.`;
    const gauges = made
      ? [
          {
            id: "node-children",
            label: "children",
            part: "tree" as const,
            value: () => made!.kids(node)[0],
            text: (value: number) => String(value),
          },
          {
            id: "node-opacity",
            label: "opacity",
            part: "tree" as const,
            value: () => made!.splat(node).opacity,
            text: (value: number) => fixed(value),
          },
          {
            id: "node-size",
            label: "size",
            part: "tree" as const,
            value: () => LodNodes.nodeSize(made!.built.lodNodes, node),
            text: (value: number) => fixed(value, 3),
          },
          {
            id: "node-level",
            label: "level",
            part: "tree" as const,
            value: () => made!.info.level[node],
            of: () => made!.info.top,
          },
        ]
      : [];
    if (parts.at === 1) {
      return {
        heading: "How a node is made",
        caption:
          "A parent is made from its children. Its center and color are their means, each child counted by its area times its opacity. Its shape covers the spread of all of them. Where children overlap, the parent's opacity is above 1, so that it covers what they covered.",
        chips: [...shown, ...walk],
        note: what ? { text: what, part: "tree" } : undefined,
        gauges,
        hint: "the butterfly behind the node is drawn in grey at the node's level, and in front of it is cut away. A node's size is twice its mean scale: it is what a cut compares with the camera's pixels.",
      };
    }
    const count = made?.info.count ?? 0;
    const megabytes = (bytes: number) =>
      `${((count * bytes) / 2 ** 20).toFixed(1)} MB`;
    return {
      heading: "How a tree is stored",
      caption:
        "A tree is rows in two tables. `lodTree` is saved with the splats: for each row, the number of its children and the row of the first. Row 0 is the root, and a node's children are rows next to one another.\n\nA cut reads a second table, `lodNodes`: each node's center, size, child count and first child, in 20 bytes.",
      code: "LodTree.find(built.splats); // node: uint32x2\nbuilt.lodNodes; // node: uint32x5",
      chips: walk,
      gauges,
      band: 320,
      bandShare: 0.6,
      hint: "tap a row to go to it",
      extras: (layout, ui) => {
        const { band } = layout;
        if (!band) {
          return [];
        }
        const small = (text: string, color: string = INK.faint, size = 10) =>
          ui.text(text, {
            size,
            font: MONO,
            color,
            align: "left",
            maxWidth: band.w - 12,
          });
        const at = (key: string, block: Block, x: number, y: number) =>
          ui.place(key, block, x + block.width / 2, y);
        const { x, byte } = bytesIn(band);
        // A strip's fields: each one's name over its cell and its type under it, a line
        // further out where the one before it is wider than its cell
        const names = (strip: number, fields: Field[]) => {
          let from = x;
          const ends = [
            [0, 0],
            [0, 0],
          ];
          return fields.flatMap(([name, type, bytes], i) => {
            const blocks = [
              small(name, INK.dim, 9),
              small(type, INK.faint, 8.5),
            ];
            const specs = blocks.map((block, which) => {
              const line = from + 2 >= ends[which][0] + 4 ? 0 : 1;
              ends[which][line] = from + 2 + block.width;
              return at(
                `${which ? "types" : "bytes"}:${strip}:${i}`,
                block,
                from + 2,
                band.y +
                  STRIPS[strip] +
                  (which ? 32 + line * 10 : -3 - line * 11),
              );
            });
            from += bytes * byte;
            return specs;
          });
        };
        const head = (key: string, text: string, right: number) => {
          const block = small(text);
          return ui.place(
            key,
            block,
            right - block.width / 2,
            band.y + ROWS + 16,
          );
        };
        return [
          at(
            "bytes:title",
            small(
              `one row of each table, for this node. All ${count.toLocaleString("en-US")} nodes: lodTree ${megabytes(8)}, lodNodes ${megabytes(20)}, and the splats ${megabytes(32)}.`,
            ),
            band.x + 6,
            band.y + 10,
          ),
          at(
            "bytes:tree",
            small("lodTree", PART.tree),
            band.x + 6,
            band.y + STRIPS[0] + 8,
          ),
          at(
            "bytes:tree8",
            small("8 bytes"),
            band.x + 6,
            band.y + STRIPS[0] + 21,
          ),
          at(
            "bytes:nodes",
            small("lodNodes", PART.tree),
            band.x + 6,
            band.y + STRIPS[1] + 8,
          ),
          at(
            "bytes:nodes20",
            small("20 bytes"),
            band.x + 6,
            band.y + STRIPS[1] + 21,
          ),
          ...names(0, TREE_FIELDS),
          ...names(1, NODE_FIELDS),
          at(
            "rows:title",
            small("the rows of lodTree around this node"),
            band.x + 6,
            band.y + ROWS,
          ),
          head("rows:row", "row", band.x + 96),
          head("rows:children", "children", band.x + 186),
          head("rows:first", "first child", band.x + 290),
        ];
      },
    };
  },
};
