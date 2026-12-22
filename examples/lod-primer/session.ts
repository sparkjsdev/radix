// What a lesson draws its world with: a selector, a pager when it streams,
// the loop that cuts for the camera, and the one generator of every world,
// which on the overview tints splats by level, size or chunk, draws them as
// discs, cuts the world away above the camera and flashes what is new
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  SplatCollection,
  SplatGenerator,
  TSL,
  defineBundle,
  type AnySplatObject,
  type SplatNode,
  type SplatView,
  type StoredSplats,
} from "@sparkjsdev/radix";
import {
  LodPager,
  LodSelector,
  type LodList,
  type LodPagerEntry,
  type LodPagerOptions,
  type LodInstance,
  type LodSelectorOptions,
  type LodTraverseOptions,
  type LodTreeHandle,
  type RadSource,
} from "@sparkjsdev/radix/addons/spark-lod";
import { STYLE } from "./discs.js";
import { LEVEL_STOPS, type Rgb } from "./ink.js";
import type { Sound } from "./sound.js";
import { drawing, type Stage, type ViewName } from "./stage.js";
import type { GaugeSpec } from "./ui.js";

const {
  abs,
  clamp,
  dot,
  exp,
  float,
  fract,
  length,
  log2,
  max,
  mix,
  select,
  uint,
  uniform,
  vec3,
  vec4,
} = TSL;

type TslNode = ReturnType<typeof float>;

// How one object draws on the overview
export interface ObjectLook {
  // What its tint shows: each node's level in its tree, its size, the chunk it is in, or one color
  by?: "level" | "size" | "chunk" | "color";
  color?: Rgb;
  // A STYLE of discs.ts
  style?: number;
  // A factor on its opacity
  dim?: number;
  // Whether it is left out on the near side of the look's plane
  cutaway?: boolean;
  // The one view that draws it
  only?: ViewName;
}

// How the overview draws a world, set by the lesson
export const look = {
  // How much the overview tints, 0 to 1
  tint: uniform(1),
  // The sizes tinted as the finest and the coarsest, as log2 of the tree's units
  fine: uniform(-6),
  coarse: uniform(0),
  // The height of the world above which the overview draws nothing
  cut: uniform(1e9),
  // The size above which the overview draws no splat, in the tree's units: a sky's splats would cover it
  most: uniform(1e9),
  // How far from its tree's own origin the overview draws a splat, level with the ground, in the tree's units
  reach: uniform(1e9),
  // Seconds, which the times in a Born table are compared with
  now: uniform(0),
  // A plane of the world, as its normal and its distance from the origin along it: the overview
  // leaves out what lies past it of the objects that are cut away, so what is behind shows
  plane: uniform(new THREE.Vector4(0, 1, 0, 1e9)),
  // What objects that do not say draw as
  by: "size" as NonNullable<ObjectLook["by"]>,
  style: STYLE.disc as number,
};

// When each node of a tree, or each page of a pool, last became part of what is drawn, in seconds. 0 is never.
const BORN = defineBundle({ born: "float32" });

export class Born {
  readonly arrays: GpuArrays;
  private readonly data: ArrayData<{ born: typeof BORN }>;
  private dirty = true;

  constructor(renderer: WebGPURenderer, count: number) {
    this.data = new ArrayData({ count }).addBundle("born", BORN);
    this.arrays = new GpuArrays({
      renderer,
      bundles: { born: BORN },
      capacity: this.data.capacity,
    });
  }

  set(index: number, time: number) {
    this.data.bundles.born.channels.born.data[index] = time;
    this.dirty = true;
  }

  // Sends the times to the GPU, if any changed
  flush() {
    if (this.dirty) {
      this.dirty = false;
      this.arrays.upload(this.data);
    }
  }

  dispose() {
    this.arrays.dispose();
  }
}

// Each node's level in a whole tree: 0 for a leaf
const LEVEL = defineBundle({ level: "uint32" });

export function levelArrays(renderer: WebGPURenderer, levels: Uint8Array) {
  const data = new ArrayData({ count: levels.length }).addBundle(
    "level",
    LEVEL,
  );
  data.bundles.level.channels.level.data.set(levels);
  return GpuArrays.fromData(renderer, data);
}

// The data of a world's objects: a tree's splats and a cut's index list, the
// times its nodes or its pool's pages were born, and its nodes' levels
export interface WorldData extends StoredSplats {
  born?: GpuArrays;
  byPage?: boolean;
  levels?: GpuArrays;
  // The root's level
  top?: number;
  look?: ObjectLook;
}

const born = new GpuArrayReader(BORN);
const levels = new GpuArrayReader(LEVEL);
const shift = uniform(0, "uint");
// Of the object being drawn: what its tint shows (0 size, 1 chunk, 2 level, 3 a color), and the rest of its look
const by = uniform(0);
const top = uniform(1);
const color = uniform(new THREE.Vector3(1, 1, 1));
const style = uniform(STYLE.disc, "uint");
const dim = uniform(1);
// 0 both views, 1 the overview, 2 the camera
const only = uniform(0);
const cutaway = uniform(0);

const hueColor = (hue: TslNode) =>
  clamp(
    abs(
      fract(vec3(hue, hue, hue).add(vec3(0, 2 / 3, 1 / 3)))
        .mul(6)
        .sub(3),
    ).sub(1),
    0,
    1,
  );

// The level ramp of ink.ts at a share from the leaves to the root
export const levelRamp = (share: TslNode) => {
  const at = clamp(share, 0, 1).mul(LEVEL_STOPS.length - 1);
  let ramp = vec3(...LEVEL_STOPS[0]);
  for (let i = 1; i < LEVEL_STOPS.length; i += 1) {
    ramp = mix(ramp, vec3(...LEVEL_STOPS[i]), clamp(at.sub(i - 1), 0, 1));
  }
  return ramp;
};

// On the overview a splat is a disc in the color of its level, its size or
// its chunk, and is left out above the cut. In both views it flashes when it
// is new. share, when given, is the splat's place on the level ramp.
export const worldLook = (
  splat: SplatNode,
  context = SplatGenerator.context,
  share?: TslNode,
) => {
  const out = splat.toVar();
  const onOverview = drawing.overview.greaterThan(0.5);
  const rgb = splat.get("rgb");
  const scales = splat.get("scales");
  const size = max(max(scales.x, scales.y), scales.z);
  const index = splat.get("index");
  const bySize = clamp(
    log2(max(size, 1e-9))
      .sub(look.fine)
      .div(max(look.coarse.sub(look.fine), 0.01)),
    0,
    1,
  );
  const coarse =
    share ??
    select(
      by.greaterThan(1.5),
      float(uint(levels.load("level", index))).div(max(top, 1)),
      bySize,
    );
  const light = dot(rgb, vec3(0.3, 0.59, 0.11))
    .mul(0.6)
    .add(0.55);
  const chunk = float(index.shiftRight(uint(16)));
  const tinted = select(
    by.greaterThan(2.5),
    color,
    select(
      by.greaterThan(0.5).and(by.lessThan(1.5)),
      hueColor(fract(chunk.mul(0.61803398875)))
        .mul(0.8)
        .add(0.1),
      levelRamp(coarse),
    ),
  ).mul(light);
  const time = born.load("born", index.shiftRight(shift)).toVar();
  const flash = select(
    time.greaterThan(0),
    exp(look.now.sub(time).mul(-2.2)),
    0,
  );
  const shown = mix(rgb, tinted, select(onOverview, look.tint, 0));
  out
    .get("rgb")
    .assign(
      mix(shown, vec3(1), flash.mul(select(onOverview, 0.85, 0.35))) as never,
    );
  const center = splat.get("center");
  const place = context.objectToWorld.mul(vec4(center, 1)).xyz;
  const cutAway = place.y
    .greaterThan(look.cut)
    .or(size.greaterThan(look.most))
    .or(length(center.xz).greaterThan(look.reach))
    .or(
      cutaway
        .greaterThan(0.5)
        .and(dot(place, look.plane.xyz).greaterThan(look.plane.w)),
    );
  const hidden = select(
    onOverview,
    cutAway.or(only.greaterThan(1.5)),
    only.greaterThan(0.5).and(only.lessThan(1.5)),
  );
  out
    .get("opacity")
    .assign(
      select(
        hidden,
        0,
        splat.get("opacity").mul(select(onOverview, dim, 1)),
      ) as never,
    );
  // The projection reads the style from the index, which nothing after this needs
  out
    .get("index")
    .assign(select(onOverview, style, uint(STYLE.gaussian)) as never);
  return out;
};

// Sets what worldLook reads for an object
export function bindLook(data: Partial<WorldData> = {}) {
  born.bind(data.born, data.born ? "born" : undefined);
  shift.value = data.byPage ? 16 : 0;
  levels.bind(data.levels, data.levels ? "level" : undefined);
  top.value = data.top ?? 1;
  const own = data.look ?? {};
  const shows = own.by ?? (data.levels ? "level" : look.by);
  by.value = { size: 0, chunk: 1, level: data.levels ? 2 : 0, color: 3 }[shows];
  color.value.set(...(own.color ?? [1, 1, 1]));
  style.value = own.style ?? look.style;
  dim.value = own.dim ?? 1;
  cutaway.value = own.cutaway ? 1 : 0;
  only.value = own.only === "overview" ? 1 : own.only === "camera" ? 2 : 0;
}

const generators = new Map<string, SplatGenerator<WorldData>>();

// One generator for every world in a layout, so its programs are built once
export function worldGeneratorOf(
  layout: "extSplats" | "packedSplats" = "extSplats",
): SplatGenerator<WorldData> {
  let generator = generators.get(layout);
  if (!generator) {
    const stored = SplatGenerator.fromSplats({
      layout,
      remap: "indices",
      modifiers: [worldLook],
    });
    generator = {
      generateSplat: stored.generateSplat!,
      bind: (data, context) => {
        stored.bind?.(data, context);
        bindLook(data);
      },
    };
    generators.set(layout, generator);
  }
  return generator;
}

export const worldGenerator = worldGeneratorOf();

// What an instance's objects draw with, besides its tree's splats
export type InstanceLook = Pick<WorldData, "levels" | "top" | "look">;

export interface SessionOptions {
  // A pool for streamed trees, of ext splats without SH
  pager?: Omit<Partial<LodPagerOptions>, "renderer" | "layout" | "sh">;
  selector?: Omit<Partial<LodSelectorOptions>, "renderer" | "pager">;
  // Another viewpoint than the stage's camera: its camera, the height of its
  // view in pixels, and the view of the world's renderer that shows its cuts
  eye?: { camera: THREE.Camera; height: () => number; view: SplatView };
  onError: (error: unknown) => void;
}

// A pager's onLoadError: the lesson says which chunk failed for good, and the
// console which is tried again
export const loadErrors =
  (
    onError: SessionOptions["onError"],
  ): NonNullable<LodPagerOptions["onLoadError"]> =>
  (error, { chunk, final }) => {
    const text = `chunk ${chunk}: ${error instanceof Error ? error.message : String(error)}`;
    if (final) {
      onError(new Error(text, { cause: error }));
    } else {
      console.warn(`${text} (tried again)`);
    }
  };

export class Session {
  readonly selector: LodSelector;
  readonly pager?: LodPager;
  // The times the pool's pages landed, which flash on both views
  readonly pages?: Born;
  // The instances every cut is made of, and the options of each call
  instances: LodInstance[] = [];
  options: LodTraverseOptions = {};
  // While true the loop makes no cut, for a lesson that shows one step by step
  held = false;
  // The files it streams, whose bytes the gauges count
  sources: RadSource[] = [];
  // Called with a cut's objects once they are shown
  onCut?: (objects: AnySplatObject[]) => void;
  // Called for each chunk that landed in the pool
  onPage?: (event: "land", entry: LodPagerEntry) => void;
  // The splats the latest cut drew
  drawn = 0;
  // What its disposal also frees
  readonly owned: { dispose(): void }[] = [];

  private readonly stage: Stage;
  private readonly sound: Sound;
  private readonly eye: SessionOptions["eye"];
  private readonly onError: SessionOptions["onError"];
  // What it last put on the stage
  private shown?: SplatCollection;
  private readonly inPool = new Set<string>();
  private readonly ids = new Map<object, number>();
  private time = 0;
  private gone = false;

  constructor(stage: Stage, sound: Sound, options: SessionOptions) {
    this.stage = stage;
    this.sound = sound;
    this.eye = options.eye;
    this.onError = options.onError;
    const { renderer } = stage;
    if (options.pager) {
      this.pager = new LodPager({
        renderer,
        ...options.pager,
        onError: options.onError,
        onLoadError: loadErrors(options.onError),
      });
      this.pages = new Born(renderer, this.pager.pages);
    }
    this.selector = new LodSelector({
      renderer,
      pager: this.pager,
      ...options.selector,
      onError: options.onError,
    });
  }

  // An instance of a tree, drawn by the page's generator
  instance(
    tree: LodTreeHandle,
    more: Pick<LodInstance, "matrixWorld" | "detail" | "foveation"> = {},
    drawn: InstanceLook = {},
  ): LodInstance {
    const mine = tree.pager !== undefined && tree.pager === this.pager;
    return {
      tree,
      ...more,
      make: (list: LodList) => ({
        generator: worldGeneratorOf(tree.pager?.format.layout),
        data: {
          splats: list.splats!,
          indices: list.indices,
          born: mine ? this.pages?.arrays : undefined,
          byPage: mine,
          ...drawn,
        } satisfies WorldData,
        count: list.count,
        matrixWorld: more.matrixWorld,
      }),
    };
  }

  // An instance of a tree that is in every cut from now on
  add(
    tree: LodTreeHandle,
    more: Pick<LodInstance, "matrixWorld" | "detail" | "foveation"> = {},
    drawn: InstanceLook = {},
  ): LodInstance {
    const instance = this.instance(tree, more, drawn);
    this.instances.push(instance);
    return instance;
  }

  // The camera its cuts are made for
  get camera() {
    return this.eye?.camera ?? this.stage.viewer.camera;
  }

  // The options of a cut made now: the lesson's, for the camera as it shows on the canvas
  get cutOptions() {
    return {
      ...this.options,
      shownBy: this.eye?.view ?? this.stage.world,
      height: this.eye?.height() ?? this.stage.cameraPixels,
    };
  }

  // Shows a cut's objects in place of the last one's
  show(objects: (AnySplatObject | undefined)[]) {
    const drawn = objects.filter((object) => object !== undefined);
    if (this.gone) {
      drawn.forEach((object) => object.release?.());
      return;
    }
    this.drawn = drawn.reduce((sum, object) => sum + object.count, 0);
    this.shown = new SplatCollection(drawn);
    (this.eye?.view ?? this.stage.world).collection = this.shown;
    this.onCut?.(drawn);
  }

  // The loop's part: a cut when one is due, and what the pool's pages did since the last frame
  frame(time: number) {
    this.time = time;
    look.now.value = time;
    const { cutAbove, viewer } = this.stage;
    look.cut.value = cutAbove === undefined ? 1e9 : viewer.pose.y + cutAbove;
    if (this.gone) {
      return;
    }
    const { selector, instances, cutOptions, camera } = this;
    if (
      !this.held &&
      instances.length > 0 &&
      selector.isDirty(camera, instances, cutOptions)
    ) {
      selector
        .traverse(camera, instances, cutOptions)
        ?.then((objects) => this.show(objects))
        // A cut rejects only when a list could not be made
        .catch(this.onError);
    }
    this.watchPages();
    this.pages?.flush();
  }

  // Compares the pool with the last frame's: chunks that landed, and chunks that left
  private watchPages() {
    if (!this.pager) {
      return;
    }
    const now = new Set<string>();
    for (const entry of this.pager.snapshot()) {
      if (entry.state !== "resident") {
        continue;
      }
      let id = this.ids.get(entry.source);
      if (id === undefined) {
        id = this.ids.size;
        this.ids.set(entry.source, id);
      }
      const key = `${id}:${entry.chunk}:${entry.slot}`;
      now.add(key);
      if (!this.inPool.has(key)) {
        this.inPool.add(key);
        this.pages!.set(entry.slot, this.time);
        this.sound.land();
        this.onPage?.("land", entry);
      }
    }
    for (const key of this.inPool) {
      if (!now.has(key)) {
        this.inPool.delete(key);
        this.sound.retire();
      }
    }
  }

  // The gauges of a session: splats, pages, bytes and the cut's time
  gauges(): GaugeSpec[] {
    const { selector, pager } = this;
    const short = (value: number) =>
      value >= 100 ? String(Math.round(value)) : value.toFixed(1);
    const gauges: GaugeSpec[] = [
      {
        id: "drawn",
        label: "drawn / budget, k",
        short: "drawn, k",
        part: "selector",
        value: () => this.drawn / 1000,
        of: () => (this.options.budget ?? selector.budget) / 1000,
        text: (value, of) =>
          of !== undefined && Number.isFinite(of)
            ? `${short(value)}/${short(of)}`
            : short(value),
      },
    ];
    if (pager) {
      gauges.push(
        {
          id: "pages",
          label: "pages in pool",
          short: "pages",
          part: "pager",
          value: () => pager.stats().resident,
          of: () => pager.pages,
        },
        {
          id: "fetched",
          label: "fetched, MB",
          short: "MB",
          part: "source",
          value: () =>
            this.sources.reduce(
              (sum, source) => sum + source.requests.bytes,
              0,
            ) /
            2 ** 20,
          text: (value) => value.toFixed(1),
        },
      );
    }
    gauges.push({
      id: "cut",
      label: "cut, ms",
      short: "cut, ms",
      part: "selector",
      value: () => selector.stats().cutMs,
      text: (value) => value.toFixed(1),
    });
    return gauges;
  }

  // Takes the world off the stage, unless another lesson has put its own there
  // since, and frees what the session made
  dispose() {
    if (this.gone) {
      return;
    }
    this.gone = true;
    if (this.eye) {
      this.eye.view.collection = undefined;
    } else if (this.stage.world.collection === this.shown) {
      this.stage.world.collection = SplatCollection.EMPTY;
    }
    this.selector.dispose();
    this.pager?.dispose();
    this.pages?.dispose();
    this.owned.forEach((each) => each.dispose());
  }
}
