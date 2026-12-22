// The page's scenarios: each combines pagers, selectors, cameras and instances
// in another way, and says what it shows. docs/spark-lod.md covers the parts
import * as THREE from "three";
import {
  SplatCollection,
  type AnySplatObject,
  type ArrayData,
  type SplatRenderer,
} from "@sparkjsdev/radix";
import {
  LodMemorySource,
  buildLod,
  type LodChunk,
  type LodFoveation,
  type LodPager,
  type LodPagerOptions,
  type LodInstance,
  type LodLoadOptions,
  type LodSelector,
  type LodSelectorOptions,
  type LodSource,
  type LodSplats,
  type LodTraverseOptions,
  type LodTreeHandle,
  type RadSource,
} from "@sparkjsdev/radix/addons/spark-lod";
import type { Side } from "./cameras.js";
import type { RangeOptions } from "./panel.js";
import { tintsOf, type Tint } from "./tints.js";

// What the panel's controls set. Scenarios read it every frame.
export interface LodSettings {
  // The most splats a cut selects, and the size on screen it refines down to
  budget: number;
  minPixels: number;
  foveation: LodFoveation;
  tint: Tint;
  // No cuts are requested, but one per view each time step goes up
  frozen: boolean;
  step: number;
  // isDirty gets shownBy: on the CPU sort a cut waits until the last one is drawn
  paced: boolean;
}

export interface LodContext {
  // Shows an error of the page's
  fail(error: unknown): void;
  // The two cameras, each drawn in its half of the canvas
  A: THREE.PerspectiveCamera;
  B: THREE.PerspectiveCamera;
  settings: LodSettings;
  // Goes up with every change of a setting that a cut depends on
  revision(): number;
  // The height of a camera's view, in the drawing buffer's pixels: what a cut
  // from that camera is made for
  height(side: Side): number;
  // A pool's GPU memory
  megabytes: number;
  progress(text: string): void;
  // A splat renderer in the scene, in the page's sort mode
  splatRenderer(): SplatRenderer;
  // A pager, a selector and a tree that the panel lists, by these names
  pager(name: string, options?: Omit<LodPagerOptions, "renderer">): LodPager;
  selector(
    name: string,
    options?: Omit<LodSelectorOptions, "renderer">,
  ): LodSelector;
  tree(
    name: string,
    selector: LodSelector,
    from: LodSplats | LodSource,
    options?: { pager?: LodPager; from?: string },
  ): LodTreeHandle;
  nameOf(tree: LodTreeHandle): string;
  // The streamed world, the small tree loaded whole, and the small file without a tree
  world(): Promise<RadSource>;
  whole(): Promise<LodSplats>;
  plain(): Promise<ArrayData>;
  // A slider of the scenario's own in the panel, as a function that reads it
  range(label: string, options: RangeOptions): () => number;
  // Where the cameras start: A's eye and what it faces, and B's circle
  look(
    eye: [number, number, number],
    at: [number, number, number],
    orbit: {
      center: readonly [number, number, number];
      radius: number;
      height: number;
    },
  ): void;
}

// One viewpoint's cuts, as the panel shows them
export interface LodViewStatus {
  // The camera it is cut from
  side: Side;
  selector: LodSelector;
  key: string;
  // What it cuts and where the objects go, in words
  instances: string;
  target: string;
  // cutting: a request is with the worker. waiting: a cut is due, and the last
  // one is not drawn yet. idle: nothing changed since the last cut. stopped:
  // the selector stopped on an error
  state: "cutting" | "waiting" | "idle" | "frozen" | "stopped";
  // Why the latest request was made, and how many were made for each reason
  reason: string;
  reasons: Map<string, number>;
  requests: number;
  cuts: number;
  // Of the latest cut: the splats and objects drawn, the splats by tree, its
  // budget, the height of the view it was made for, and its times
  splats: number;
  shares: [string, number][];
  objects: number;
  budget: number;
  height: number;
  bound: boolean;
  visited: number;
  cutMs: number;
  waitMs: number;
  landMs: number;
}

export interface LodDemo {
  // What the scenario shows, things to try in it, and what each camera draws
  about: string;
  tryThis: string[];
  cameras: Record<Side, string>;
  views: LodViewStatus[];
  // Every frame before the render: asks for the cuts that are due
  frame(): void;
  // Whether every view has drawn a cut
  ready(): boolean;
  // Resolves once every view is at rest: its cut is shown, no cut is due and nothing loads
  settled(signal?: AbortSignal): Promise<void>;
  // Lines of the scenario's own in the panel
  status?(): string[];
}

// One viewpoint that is cut: a camera, the instances and where its objects go
interface View {
  side: Side;
  selector: LodSelector;
  key?: string;
  instances(): LodInstance[];
  options?(): LodTraverseOptions;
  shownBy: SplatRenderer;
  // A tree without its root gives no object, which a collection leaves out
  show(objects: (AnySplatObject | undefined)[]): void;
  target: string;
}

const WORLD = new THREE.Matrix4().makeTranslation(0, -1, 0);
const ASIDE = new THREE.Matrix4().makeTranslation(22, -1, 0);
// Circles around the world, and around the world and its copy aside
const AROUND = { center: [-2, 1.5, -5], radius: 26, height: 18 } as const;
const AROUND_BOTH = { center: [9, 1.5, -5], radius: 40, height: 26 } as const;
// The small tree is stored upside down and facing away
const UPRIGHT = new THREE.Quaternion(-0.2897, -0.0065, 0.9571, -0.002);
const ONE = new THREE.Vector3(1, 1, 1);
const GREEN = [0.2, 1, 0.4] as const;
const UNCUT =
  "No cut of its own. It draws the same collection, so it shows A's cut from outside: fine splats near A, coarse ones far from it, and no finer anywhere than A's view needs.";

const small = (x: number, y: number, z: number, scale = 1) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    UPRIGHT,
    ONE.clone().multiplyScalar(scale),
  );

// An instance with a modifier that the page's tint can color by: by size,
// or by where its splats come from, which is a pool page or one color
function place(
  tree: LodTreeHandle,
  matrixWorld: THREE.Matrix4,
  more: Pick<LodInstance, "detail"> = {},
  from: "page" | readonly [number, number, number] = "page",
): LodInstance {
  return {
    tree,
    matrixWorld,
    modifiers: tintsOf(from),
    ...more,
  };
}

// The trees of some instances, as "world, butterfly x16"
function named(ctx: LodContext, instances: LodInstance[]) {
  const counts = new Map<string, number>();
  for (const { tree } of instances) {
    const name = ctx.nameOf(tree);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => (count > 1 ? `${name} x${count}` : name))
    .join(", ");
}

const watch = (
  view: Pick<
    LodViewStatus,
    "side" | "selector" | "key" | "instances" | "target"
  >,
): LodViewStatus & { revision: number; step: number } => ({
  ...view,
  state: "idle",
  reason: "",
  reasons: new Map(),
  requests: 0,
  cuts: 0,
  splats: 0,
  shares: [],
  objects: 0,
  budget: 0,
  height: 0,
  bound: false,
  visited: 0,
  cutMs: 0,
  waitMs: 0,
  landMs: 0,
  revision: 0,
  step: 0,
});

// Whether to cut a view now, as the reason for it, and the view's state
function due(
  ctx: LodContext,
  status: ReturnType<typeof watch>,
  camera: THREE.Camera,
  instances: LodInstance[],
  options: LodTraverseOptions,
  shownBy: SplatRenderer,
): string | undefined {
  const { selector } = status;
  const { frozen, step } = ctx.settings;
  if (selector.error) {
    status.state = "stopped";
    return undefined;
  }
  // While frozen, a view is cut once each time one cut is asked for
  const once = frozen && status.step !== step;
  if (frozen && !once) {
    status.state = "frozen";
    return undefined;
  }
  if (!frozen) {
    status.step = step;
  }
  if (selector.isBusy(options.key)) {
    status.state = "cutting";
    return undefined;
  }
  const reason = once
    ? "one cut was asked for"
    : status.requests === 0
      ? "the first cut"
      : selector.hasChanged(camera, instances, options)
        ? status.revision === ctx.revision()
          ? "the camera moved"
          : "a setting or the view's size changed"
        : selector.isStale(options.key)
          ? "the pool's pages changed"
          : undefined;
  if (!reason) {
    status.state = "idle";
    return undefined;
  }
  const dirty = selector.isDirty(
    camera,
    instances,
    ctx.settings.paced ? { ...options, shownBy } : options,
  );
  if (!once && !dirty) {
    status.state = "waiting";
    return undefined;
  }
  return reason;
}

function asked(
  ctx: LodContext,
  status: ReturnType<typeof watch>,
  reason: string,
  budget: number,
) {
  status.height = ctx.height(status.side);
  status.state = "cutting";
  status.reason = reason;
  status.reasons.set(reason, (status.reasons.get(reason) ?? 0) + 1);
  status.requests += 1;
  status.budget = budget;
  status.revision = ctx.revision();
  status.step = ctx.settings.step;
}

// A cut's objects, each beside the tree it is of
function landed(
  ctx: LodContext,
  status: LodViewStatus,
  trees: LodTreeHandle[],
  objects: (AnySplatObject | undefined)[],
) {
  const { bound, visited, cutMs, waitMs, landMs } = status.selector.stats();
  Object.assign(status, { bound, visited, cutMs, waitMs, landMs });
  const shares = new Map<string, number>();
  status.objects = 0;
  status.splats = 0;
  objects.forEach((object, i) => {
    if (object) {
      const name = ctx.nameOf(trees[i]);
      shares.set(name, (shares.get(name) ?? 0) + object.count);
      status.objects += 1;
      status.splats += object.count;
    }
  });
  status.shares = [...shares];
  status.cuts += status.objects > 0 ? 1 : 0;
}

// Cuts each view when it is due, for the height its camera is drawn at
function cutter(
  ctx: LodContext,
  views: View[],
): Pick<LodDemo, "views" | "frame" | "ready" | "settled"> {
  // What a view asks for now: its cut, and what isDirty and settled are asked about
  const request = (view: View) => ({
    camera: ctx[view.side],
    instances: view.instances(),
    options: {
      ...view.options?.(),
      key: view.key,
      height: ctx.height(view.side),
    },
  });
  const statuses = views.map((view) =>
    watch({
      side: view.side,
      selector: view.selector,
      key: view.key ? `key ${view.key}` : "the default key",
      instances: named(ctx, view.instances()),
      target: view.target,
    }),
  );
  return {
    views: statuses,
    frame() {
      views.forEach((view, i) => {
        const status = statuses[i];
        const { camera, instances, options } = request(view);
        const reason = due(
          ctx,
          status,
          camera,
          instances,
          options,
          view.shownBy,
        );
        const cut =
          reason && view.selector.traverse(camera, instances, options);
        if (!cut) {
          return;
        }
        asked(ctx, status, reason, options.budget ?? ctx.settings.budget);
        cut.then((objects) => {
          // A selector that stopped gives nothing: its last cut stays up
          if (view.selector.error) {
            return;
          }
          view.show(objects);
          landed(
            ctx,
            status,
            instances.map(({ tree }) => tree),
            objects,
          );
          // A cut rejects only when a list could not be uploaded
        }, ctx.fail);
      });
    },
    ready: () => statuses.every((status) => status.cuts > 0),
    settled: async (signal) => {
      await Promise.all(
        views.map((view) => {
          const { camera, instances, options } = request(view);
          return view.selector.settled(camera, instances, {
            ...options,
            shownBy: view.shownBy,
            signal,
          });
        }),
      );
    },
  };
}

// A whole tree and a streamed one in one selector, under one budget
async function basic(ctx: LodContext): Promise<LodDemo> {
  const pager = ctx.pager("pager");
  const selector = ctx.selector("selector", { pager });
  const splats = ctx.splatRenderer();
  const world = ctx.tree("world", selector, await ctx.world());
  const tree = ctx.tree("butterfly", selector, await ctx.whole());
  const beside = small(0.3, -0.2, -0.2, 0.6);
  ctx.look([0, 0, 1.5], [0.5, -0.2, -2], AROUND);
  return {
    about:
      "One pager and one selector hold two trees. `world` is streamed: its chunks of 65,536 splats are fetched as cuts want them and uploaded to the pager's pool. `butterfly` was loaded whole, into arrays of its own. Every cut covers both instances under one budget and returns two objects, which go into one `SplatCollection`.",
    tryThis: [
      "Move A and watch B: the fine splats follow A's position and, with foveation on, the direction it faces.",
      "Make A's view lower: its cut gets coarser, since min pixels is a size in that view's pixels, and B shows it enlarged. Make it higher: once the budget ends the cut, the height changes nothing more.",
      "Lower the budget until it ends the cut, then raise min pixels until it no longer does.",
      "Freeze the cuts and move A: the picture keeps the last cut. Then cut once, and it jumps to the new one.",
      "Tint by pages: each hue is one chunk of `world` in the pool. `butterfly` is green, since it is not paged.",
    ],
    cameras: { A: "Cut from here: detail follows this camera.", B: UNCUT },
    ...cutter(ctx, [
      {
        side: "A",
        selector,
        instances: () => [place(world, WORLD), place(tree, beside, {}, GREEN)],
        shownBy: splats,
        show: (objects) => (splats.collection = new SplatCollection(objects)),
        target: "splats.collection",
      },
    ]),
  };
}

// One pager and one selector, a key per camera with its own budget and weight:
// two index lists over the one pool
async function views(ctx: LodContext): Promise<LodDemo> {
  const pager = ctx.pager("pager");
  const selector = ctx.selector("selector", { pager });
  const splats = ctx.splatRenderer();
  const world = ctx.tree("world", selector, await ctx.world());
  const share = ctx.range("B's share of the budget", {
    min: 0.05,
    max: 1,
    value: 1,
    step: 0.05,
    help: "B's cuts get this fraction of the budget, as the `budget` option of its `traverse` calls.",
  });
  const weight = ctx.range("B's weight", {
    min: 0.05,
    max: 1,
    value: 0.25,
    step: 0.05,
    help: "A factor on the priorities B's cuts give to chunks. Below 1, the pool keeps what A wants before what B wants.",
  });
  ctx.look([0, 0, 1.5], [0, -0.2, -2], AROUND);
  const view = (side: Side, options: () => LodTraverseOptions): View => ({
    side,
    selector,
    key: side,
    instances: () => [place(world, WORLD)],
    options,
    shownBy: splats,
    show: (objects) =>
      (splats.viewFor(ctx[side]).collection = new SplatCollection(objects)),
    target: `splats.viewFor(camera${side}).collection`,
  });
  return {
    about:
      "One pager and one selector serve two viewpoints. Each camera is a key of its own: its requests have their own budget and weight, and their objects go to that camera's `SplatView`, so the one tree is drawn as two subsets through two index lists over one pool. The two keys take turns on the selector's worker.",
    tryThis: [
      "Swap the views (X): each cut is for its own view's height, so the camera that gets the small view now needs fewer splats than before, and the other more.",
      "Tint by size: the same wall is drawn from larger splats in the view that is lower or farther away.",
      "Lower B's weight to 0.05: the pool keeps the chunks A wants, and B's cut gets coarser.",
      "Stop B (O): its key goes idle, and A gets every cut.",
      "Switch to the cpu sort: each view waits for its own order before its next cut.",
    ],
    cameras: {
      A: "Cut from here with the whole budget, as key `A`.",
      B: "Cut from here as well, as key `B`, with a budget and a weight of its own.",
    },
    ...cutter(ctx, [
      view("A", () => ({ budget: ctx.settings.budget })),
      view("B", () => ({
        budget: Math.round(ctx.settings.budget * share()),
        weight: weight(),
      })),
    ]),
  };
}

// Two pagers of different sizes, of ext and of packed splats, cut by one
// selector under one budget
async function pools(ctx: LodContext): Promise<LodDemo> {
  const ext = ctx.pager("ext pool");
  const packed = ctx.pager("packed pool", {
    megabytes: ctx.megabytes / 4,
    layout: "packedSplats",
  });
  const selector = ctx.selector("selector", { pager: ext });
  const splats = ctx.splatRenderer();
  const near = ctx.tree("world", selector, await ctx.world());
  const far = ctx.tree("copy", selector, await ctx.world(), { pager: packed });
  ctx.look([0, 0, 1.5], [6, -0.2, -2], AROUND_BOTH);
  return {
    about:
      "Two pagers with pools of different sizes and layouts. `ext pool` streams `world` as ext splats. `packed pool` has a quarter of the memory and streams `copy`, the same file instances 22 m aside, as packed splats of half the bytes each. One selector cuts both instances under one budget, and each object's index list reads its own pool.",
    tryThis: [
      "Fly A to the copy aside: the packed pool fills with its chunks, and the budget moves from `world` to `copy`.",
      "Tint by pages to see each pool's chunks.",
    ],
    cameras: { A: "Cut from here: detail follows this camera.", B: UNCUT },
    ...cutter(ctx, [
      {
        side: "A",
        selector,
        instances: () => [place(near, WORLD), place(far, ASIDE)],
        shownBy: splats,
        show: (objects) => (splats.collection = new SplatCollection(objects)),
        target: "splats.collection",
      },
    ]),
  };
}

// Two pagers and two selectors that share nothing, each drawn by its own
// renderer on a layer only its camera sees
async function independent(ctx: LodContext): Promise<LodDemo> {
  ctx.look([0, 0, 1.5], [0, -0.2, -2], AROUND);
  const side = async (
    name: Side,
    layer: number,
    tint: readonly [number, number, number],
    options: Omit<LodPagerOptions, "renderer">,
  ): Promise<View> => {
    const pager = ctx.pager(`pager ${name}`, options);
    const selector = ctx.selector(`selector ${name}`, { pager });
    const splats = ctx.splatRenderer();
    splats.layers.set(layer);
    ctx[name].layers.enable(layer);
    const world = ctx.tree(`world ${name}`, selector, await ctx.world());
    return {
      side: name,
      selector,
      instances: () => [place(world, WORLD, {}, tint)],
      shownBy: splats,
      show: (objects) => (splats.collection = new SplatCollection(objects)),
      target: `splats${name}.collection`,
    };
  };
  return {
    about:
      "Two pagers, two selectors and two `SplatRenderer`s that share nothing: each side has its own worker, its own copy of the nodes, its own pool and its own budget. Each renderer is on a three.js layer that only its camera draws.",
    tryThis: [
      "The two sides cut at the same time, on two workers. Compare their cuts per second with the `views` scene, where two keys share one worker.",
      "Tint by pages: A's splats are blue and B's orange, one color per selector.",
    ],
    cameras: {
      A: "Cut by `selector A` from `pager A`, a pool of ext splats.",
      B: "Cut by `selector B` from `pager B`, a pool of packed splats with half the memory.",
    },
    ...cutter(ctx, [
      await side("A", 1, [0.3, 0.6, 1], {}),
      await side("B", 2, [1, 0.6, 0.2], {
        megabytes: ctx.megabytes / 2,
        layout: "packedSplats",
      }),
    ]),
  };
}

// One tree in many instances with different detail, from one copy of its
// nodes and its pages
async function instances(ctx: LodContext): Promise<LodDemo> {
  const pager = ctx.pager("pager");
  const selector = ctx.selector("selector", { pager });
  const splats = ctx.splatRenderer();
  const world = ctx.tree("world", selector, await ctx.world());
  const tree = ctx.tree("butterfly", selector, await ctx.whole());
  const ringDetail = ctx.range("Detail of the ring", {
    min: 0.125,
    max: 8,
    value: 1,
    log: true,
    help: "A factor on the `detail` of the 16 butterflies, which is 1/8 to 2 around the ring. An instance with `detail` 2 is refined as if it were twice as near.",
  });
  const ring = Array.from({ length: 16 }, (_, i) => {
    const angle = (i / 16) * Math.PI * 2;
    return {
      matrixWorld: small(
        Math.sin(angle) * 2.5,
        -0.3,
        Math.cos(angle) * 2.5,
        0.5,
      ),
      detail: 2 ** ((i % 5) - 3),
    };
  });
  ctx.look([0, 0.2, 0.5], [0, -0.3, -2.5], AROUND_BOTH);
  return {
    about:
      "One streamed tree placed twice and one whole tree placed 16 times, from one copy of each tree's nodes and splats. Each instance has its own matrix and `detail`: the copy of the world 22 m aside is cut at a quarter of the detail, and the butterflies in the ring around A at 1/8 to 2 times.",
    tryThis: [
      "Turn A around the ring: neighboring butterflies differ in detail by a factor of 2.",
      "Raise the ring's detail and watch the budget move from the world to the ring.",
      "Tint by size to compare the instances.",
    ],
    cameras: { A: "Cut from here: detail follows this camera.", B: UNCUT },
    ...cutter(ctx, [
      {
        side: "A",
        selector,
        instances: () => [
          place(world, WORLD),
          place(world, ASIDE, { detail: 0.25 }),
          ...ring.map(({ matrixWorld, detail }) =>
            place(tree, matrixWorld, { detail: detail * ringDetail() }, GREEN),
          ),
        ],
        shownBy: splats,
        show: (objects) => (splats.collection = new SplatCollection(objects)),
        target: "splats.collection",
      },
    ]),
  };
}

// One key cuts only the instances near the camera, and those whose objects
// are stale, and keeps the earlier objects of the rest
async function subset(ctx: LodContext): Promise<LodDemo> {
  const pager = ctx.pager("pager");
  const selector = ctx.selector("selector", { pager });
  const splats = ctx.splatRenderer();
  const world = ctx.tree("world", selector, await ctx.world());
  const tree = ctx.tree("butterfly", selector, await ctx.whole());
  const radius = ctx.range("Radius", {
    min: 1,
    max: 30,
    value: 5,
    step: 0.5,
    format: (value) => `${value} m`,
    help: "A butterfly nearer to A than this is cut again whenever A moves. The others keep the objects they have.",
  });
  interface Item {
    tree: LodTreeHandle;
    matrixWorld: THREE.Matrix4;
    at: THREE.Vector3;
    object?: AnySplatObject;
  }
  const items: Item[] = [
    { tree: world, matrixWorld: WORLD, at: new THREE.Vector3() },
  ];
  for (let x = -2; x <= 2; x += 1) {
    for (let z = -2; z <= 2; z += 1) {
      const at = new THREE.Vector3(x * 4 - 2, -0.3, z * 4 - 5);
      items.push({ tree, matrixWorld: small(at.x, at.y, at.z), at });
    }
  }
  ctx.look([0, 0, 1.5], [0, -0.3, -5], AROUND);
  const status = watch({
    side: "A",
    selector,
    key: "the default key",
    instances: `of world and butterfly x${items.length - 1}, those near A or stale`,
    target: "splats.collection, with the kept objects",
  });
  let last = { cut: 0, kept: 0 };
  // What the page asks for now: the instances near A and the stale ones
  const request = () => {
    const eye = ctx.A.position;
    const near = radius();
    const stale = items.filter(
      (item) =>
        !item.object ||
        selector.isStale(item.object) ||
        item.at.distanceTo(eye) < near,
    );
    const kept = items.filter((item) => !stale.includes(item));
    const held = kept.reduce((sum, item) => sum + item.object!.count, 0);
    return {
      stale,
      kept,
      instances: stale.map((item) =>
        place(item.tree, item.matrixWorld, {}, GREEN),
      ),
      // The budget is for the call, so the splats that stay drawn come off it
      options: {
        budget: Math.max(ctx.settings.budget - held, stale.length),
        height: ctx.height("A"),
      },
    };
  };
  return {
    about:
      "A page that cuts only what is near. `world` and a grid of 25 butterflies are instances of one selector. Each frame the page asks for the instances within the radius of A and for those whose objects went stale (`selector.isStale(object)`), and the others keep the objects they have. A budget is for one call, so the page takes the splats of the kept objects off it.",
    tryThis: [
      "Fly A across the grid: a butterfly it leaves keeps its last cut, as B shows.",
      "Raise the radius to 30 m: every instance is cut each time.",
    ],
    cameras: {
      A: "Cut from here, for the instances near it.",
      B: UNCUT,
    },
    views: [status],
    frame() {
      const { stale, kept, instances, options } = request();
      if (stale.length === 0) {
        status.state = ctx.settings.frozen ? "frozen" : "idle";
        return;
      }
      const reason = due(ctx, status, ctx.A, instances, options, splats);
      const cut = reason && selector.traverse(ctx.A, instances, options);
      if (!cut) {
        return;
      }
      asked(ctx, status, reason, ctx.settings.budget);
      cut.then((objects) => {
        if (selector.error) {
          return;
        }
        stale.forEach((item, i) => (item.object = objects[i]));
        splats.collection = new SplatCollection(
          items.map(({ object }) => object),
        );
        landed(
          ctx,
          status,
          items.map((item) => item.tree),
          items.map((item) => item.object),
        );
        last = { cut: stale.length, kept: kept.length };
      }, ctx.fail);
    },
    ready: () => status.cuts > 0,
    // What is cut changes from frame to frame, so the selector is asked each frame
    settled: async (signal) => {
      const atRest = () => {
        const { instances, options } = request();
        return instances.length > 0
          ? selector.isSettled(ctx.A, instances, {
              ...options,
              shownBy: splats,
            })
          : !selector.isBusy();
      };
      while (!atRest()) {
        signal?.throwIfAborted();
        await new Promise(requestAnimationFrame);
      }
    },
    status: () => [
      `The last call cut ${last.cut} of ${items.length} instances and kept the objects of ${last.kept}.`,
    ],
  };
}

// The add-on's source of a tree in memory, with a count of its loads and a
// delay before each, as a fetch would take
class SlowSource extends LodMemorySource {
  delay = 0;
  loads = 0;

  async load(chunk: number, options: LodLoadOptions): Promise<LodChunk> {
    this.loads += 1;
    if (this.delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delay));
    }
    return super.load(chunk, options);
  }
}

// A tree built here and kept in CPU memory, paged through LodMemorySource
async function source(ctx: LodContext): Promise<LodDemo> {
  ctx.progress("building a tree...");
  const built = await buildLod(await ctx.plain());
  const from = new SlowSource(built);
  const delay = ctx.range("Load delay", {
    min: 0,
    max: 2000,
    value: 60,
    step: 10,
    format: (value) => `${value} ms`,
    help: "How long the page's source takes to hand out a chunk, as a fetch would.",
  });
  // A pool smaller than the tree, so its chunks come and go
  const pager = ctx.pager("pager", {
    pages: Math.max(4, Math.ceil(from.chunks / 2)),
  });
  const selector = ctx.selector("selector", { pager });
  const splats = ctx.splatRenderer();
  const tree = ctx.tree("built", selector, from, {
    from: "built in the page by `buildLod` and kept in CPU memory; a `LodMemorySource` hands out its chunks",
  });
  // The file is stored upside down
  const upright = new THREE.Matrix4().makeRotationX(Math.PI);
  ctx.look([0, 0, 2.5], [0, 0, 0], {
    center: [0, 0, 0],
    radius: 5,
    height: 2,
  });
  const demo = cutter(ctx, [
    {
      side: "A",
      selector,
      instances: () => [place(tree, upright)],
      shownBy: splats,
      show: (objects) => (splats.collection = new SplatCollection(objects)),
      target: "splats.collection",
    },
  ]);
  return {
    about:
      "A tree paged from memory. `buildLod` builds a tree on a worker over a file that has none, and the page keeps the result in CPU memory. A `LodMemorySource` hands out its chunks as rows of that table, here after a delay, as a fetch would take. The pool holds half of the tree's chunks, so chunks come and go as A moves.",
    tryThis: [
      "Fly A up to the butterfly and away again, or lower min pixels: chunks load, and others are retired to make room.",
      "Raise the load delay: the cut stays coarse until its chunks arrive.",
    ],
    cameras: { A: "Cut from here: detail follows this camera.", B: UNCUT },
    ...demo,
    frame() {
      from.delay = delay();
      demo.frame();
    },
    status: () => [
      `The source has handed out ${from.loads} chunks of its ${from.chunks}.`,
    ],
  };
}

export const SCENARIOS: Record<string, (ctx: LodContext) => Promise<LodDemo>> =
  {
    basic,
    views,
    pools,
    independent,
    instances,
    subset,
    source,
  };
