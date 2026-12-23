import {
  ArrayData,
  GpuArrays,
  Sh,
  SplatGenerator,
  SplatRenderer,
  Splats,
  SplatView,
  type AnySplatObject,
  type ShPalette,
  type SplatCollection,
  type SplatModifier,
  type SplatObjectParams,
  type StoredSplats,
} from "@sparkjsdev/radix";
import * as THREE from "three/webgpu";
import type { WebGPURenderer } from "three/webgpu";
import { guard } from "./callbacks.js";
import { LodCut, type LodFoveation } from "./core/LodCut.js";
import type {
  LodCutReply,
  LodCutRequest,
  LodForestList,
} from "./core/LodForest.js";
import type { LodNodesData } from "./core/LodNodes.js";
import type { LodClaim } from "./core/LodPageTable.js";
import { LodQueue, type LodQueueEffect } from "./core/LodQueue.js";
import { deviceSplats } from "./device.js";
import { nextObjectId, nextTreeId } from "./ids.js";
import type { LodPager, LodPagerClient } from "./LodPager.js";
import type { LodSource } from "./LodSource.js";
import { modifiedGenerator } from "./modified.js";
import {
  LodWorker,
  type LodWorkerArgs,
  type LodWorkerCall,
} from "./workers.js";

const DEFAULT_KEY = Symbol("default");
const IDENTITY = new THREE.Matrix4();
// A snapshot's numbers per instance: the matrix, the detail and the foveation
const INSTANCE = 20;
// Index lists kept for the next cuts
const FREE_LISTS = 512;
// The keys past which a selector warns that it keeps each one's state
const MAX_KEYS = 32;
// Spark's: a cut is asked for again past a millimeter, or a turn of 0.51 degrees
const DEFAULT_CHANGE = { distance: 1e-3, angle: 0.009 };

/** What a cut of one instance gives the instance's make. */
export interface LodList {
  /** The tree that was cut. */
  tree: LodTreeHandle;
  /** The index list, which the selector frees at the object's release. */
  indices: GpuArrays;
  /** The number of splats selected. */
  count: number;
  /** The arrays the indices read: the tree's own, or its pager's pool. */
  splats?: GpuArrays;
  /** The palette of a tree with clustered SH. */
  shPalette?: GpuArrays;
}

interface InstanceBase {
  /** The tree to draw, from LodSelector.addTree. */
  tree: LodTreeHandle;
  /**
   * The tree's world transform, or a function returning it. The cut reads it
   * at the call, and the returned object carries it.
   *
   * @default the identity
   */
  matrixWorld?: THREE.Matrix4 | (() => THREE.Matrix4);
  /**
   * A factor on the size of every node, so 2 refines as if twice as near.
   *
   * @default 1
   */
  detail?: number;
  /** Foveation for this instance, overriding the call's. */
  foveation?: Partial<LodFoveation>;
  /** The returned object's params. */
  params?: Partial<SplatObjectParams>;
  /** The returned object's projectionData. */
  projectionData?: unknown;
}

// An instance whose object the selector builds
interface InstanceDrawn extends InstanceBase {
  /** A generator over { splats, indices, shPalette } in place of the default one. */
  generator?: SplatGenerator<StoredSplats>;
  /**
   * Functions run in turn on each splat of the instance, in the tree's space,
   * after its generator. Make each once and keep it, since a new function
   * compiles new programs.
   */
  modifiers?: readonly SplatModifier[];
  make?: undefined;
}

// An instance whose object the app builds, with a generator of its own
interface InstanceMade extends InstanceBase {
  /**
   * Builds the instance's object from its list, in place of the default one.
   * The selector adds its own release to the object's.
   */
  make: (list: LodList) => AnySplatObject;
  generator?: undefined;
  modifiers?: undefined;
}

/**
 * A tree with a place in the world, as traverse takes it. The app owns it. The
 * selector builds its object, with a generator and modifiers where they are
 * given, or its make does.
 */
export type LodInstance = InstanceDrawn | InstanceMade;

/** A tree, or an instance of one. */
export type LodInstanceLike = LodTreeHandle | LodInstance;

/** What traverse cuts: an array or a plain object of trees and instances. */
export type LodInstances =
  | readonly LodInstanceLike[]
  | Readonly<Record<string, LodInstanceLike>>;

/** What traverse resolves to: an object per instance, in the shape given. */
export type LodObjects<P extends LodInstances> = P extends readonly unknown[]
  ? (AnySplatObject | undefined)[]
  : { [K in keyof P]: AnySplatObject | undefined };

/** Options of one traverse call, overriding the selector's settings. */
export interface LodTraverseOptions {
  /**
   * The viewpoint the request belongs to, any value. One default key when
   * left out. The selector keeps each key's latest request until removeView,
   * so a viewpoint passes the same key every time.
   */
  key?: unknown;
  /**
   * Whether to join the queue even when the key has a request outstanding.
   *
   * @default false
   */
  queue?: boolean;
  /** The most splats the call's instances draw together. */
  budget?: number;
  /** The size on screen, in pixels, below which a node is not refined. */
  minPixels?: number;
  /** Foveation for this call, overriding the selector's. */
  foveation?: Partial<LodFoveation>;
  /**
   * A factor on the request's chunk priorities, its share of the pool.
   *
   * @default 1
   */
  weight?: number;
  /**
   * The height, in pixels, of the viewport the cut is drawn in.
   *
   * @default the renderer's drawing buffer, or the first eye's viewport in an XR session
   */
  height?: number;
}

/** Options of isDirty: those of traverse, and shownBy. */
export interface LodDirtyOptions extends LodTraverseOptions {
  /**
   * The renderer that draws the key's cuts, or a view of it. With the CPU sort
   * isDirty then waits until the latest cut's objects that are in the view's
   * collection are on screen. An object kept out of it is not waited for, and
   * nothing is of a view that was disposed.
   */
  shownBy?: SplatRenderer | SplatView;
}

/** How far a camera may move or turn before hasChanged counts it. */
export interface LodChange {
  /**
   * How far the camera may move, in world units.
   *
   * @default 0.001
   */
  distance: number;
  /**
   * How far the camera may turn, in radians. A turn only counts with foveation on, which an
   * orthographic camera never has.
   *
   * @default 0.009
   */
  angle: number;
}

/** Options of a LodSelector. */
export interface LodSelectorOptions {
  /** The renderer that draws the trees. */
  renderer: WebGPURenderer;
  /** The pager of streamed trees added without one of their own. */
  pager?: LodPager;
  /**
   * The size on screen, in pixels, below which a node is not refined.
   *
   * @default 1
   */
  minPixels?: number;
  /**
   * The most splats one call's instances draw together. Infinity for no limit.
   *
   * @default LodSelector.deviceBudget()
   */
  budget?: number;
  /** Foveation settings. Unset ones come from LodCut.DEFAULT_FOVEATION. */
  foveation?: Partial<LodFoveation>;
  /**
   * How far the camera may move or turn before hasChanged counts it, by
   * default as far as Spark's: a millimeter, or half a degree.
   *
   * @default { distance: 0.001, angle: 0.009 }
   */
  change?: Partial<LodChange>;
  /** Called when an object of a tree turns stale, and when a tree's root arrives. */
  onInvalidate?: (tree: LodTreeHandle) => void;
  /** Called once when the selector stops on an error. */
  onError?: (error: Error) => void;
  /**
   * Whether to check the queue's and the pagers' invariants after every cut,
   * and throw on the first that is broken.
   *
   * @default false
   */
  debug?: boolean;
}

/** Counts of a selector, and the times of its latest cut. */
export interface LodSelectorStats {
  /** Trees in the selector. */
  trees: number;
  /** Objects returned and not yet released. */
  objects: number;
  /** Requests waiting or being worked on. */
  queued: number;
  /** Cuts finished so far. */
  cuts: number;
  /** Splats that the latest cut selected. */
  selected: number;
  /** Nodes whose size the latest cut checked. */
  visited: number;
  /** Whether the budget stopped the latest cut. */
  bound: boolean;
  /** The latest cut's time on the worker, in milliseconds. */
  cutMs: number;
  /** The latest cut's time from its call to its objects, in milliseconds. */
  waitMs: number;
  /** The main-thread time of the latest cut's uploads and objects, in milliseconds. */
  landMs: number;
  /** The main-thread time of every cut's uploads and objects so far, in milliseconds. */
  totalLandMs: number;
}

// What a request read at its call
class Snapshot {
  names?: string[];
  count = 0;
  trees: number[] = [];
  // What draws each instance, its modifiers included, or undefined for a make
  generators: (SplatGenerator<StoredSplats> | undefined)[] = [];
  values = new Float64Array(INSTANCE * 4);
  // Position, direction, the lens's x and y scales, orthographic, viewport height
  camera = new Float64Array(10);
  // Budget, minPixels, weight, coneFov0, coneFov, coneFoveate
  options = new Float64Array(6);
}

// The streamed trees of a request, whose roots are wanted until its cut has
// landed and its key has asked for another
interface Asked {
  trees: Set<LodTreeHandle>;
  landed: boolean;
}

interface KeyState {
  // What the worker knows the key by
  index: number;
  snapshot?: Snapshot;
  // The trees of that request
  asked?: Asked;
  // Live objects its requests returned, and those of its latest cut
  live: Set<Entry>;
  latest: Entry[];
  // Streamed trees its latest cut returned nothing for
  rootless: LodTreeHandle[];
}

// One returned object, from its cut to its release. The object is held
// weakly, so one the app drops without a release can be collected and
// released then.
interface Entry {
  id: number;
  state: KeyState;
  tree: LodTreeHandle;
  object: WeakRef<AnySplatObject>;
  indices: GpuArrays;
  stale: boolean;
  released: boolean;
}

// An object as a cut made it, with the release it came with from an instance's make
interface Made {
  entry: Entry;
  object: AnySplatObject;
  release?: () => void;
}

interface Given {
  tree: LodTreeHandle;
  instance?: LodInstance;
  generator?: SplatGenerator<StoredSplats>;
}

interface Request {
  state: KeyState;
  names?: string[];
  given: Given[];
  asked: Asked;
  cut: LodCutRequest;
  weight: number;
  called: number;
  resolve: (objects: unknown) => void;
  reject: (error: Error) => void;
}

// Index lists as GpuArrays, kept between cuts so a cut allocates few textures
class IndexLists {
  private readonly renderer: WebGPURenderer;
  private free: GpuArrays[] = [];
  private closed = false;

  constructor(renderer: WebGPURenderer) {
    this.renderer = renderer;
  }

  // indices holds whole texture rows, so it is uploaded as it is
  upload(indices: Uint32Array<ArrayBuffer>, count: number): GpuArrays {
    const { free } = this;
    // The smallest that fits, else the largest, which grows
    let best = -1;
    for (let i = 0; i < free.length; i += 1) {
      const [a, b] = [free[i].capacity, best < 0 ? 0 : free[best].capacity];
      if (best < 0 || (b >= count ? a >= count && a < b : a > b)) {
        best = i;
      }
    }
    const arrays =
      best < 0
        ? new GpuArrays({
            renderer: this.renderer,
            bundles: { indices: ArrayData.INDICES },
            capacity: count,
          })
        : free.splice(best, 1)[0];
    arrays.upload(
      new ArrayData({ count }).addBundle("indices", ArrayData.INDICES, {
        data: { index: indices },
      }),
    );
    return arrays;
  }

  // The textures move to a holder of their own, which leaves the released
  // object's list empty: drawn again, the object fails at its bind, where it
  // would draw another cut's indices
  give(arrays: GpuArrays) {
    if (this.closed || this.free.length >= FREE_LISTS) {
      arrays.dispose();
      return;
    }
    const kept: GpuArrays = new GpuArrays({
      renderer: this.renderer,
      bundles: { indices: ArrayData.INDICES },
      capacity: 0,
    });
    kept.swap(arrays);
    this.free.push(kept);
  }

  dispose() {
    this.closed = true;
    this.free.forEach((arrays) => arrays.dispose());
    this.free = [];
  }
}

const drawnBy = new WeakMap<SplatCollection, Set<AnySplatObject>>();
function objectsOf(collection: SplatCollection) {
  let objects = drawnBy.get(collection);
  if (!objects) {
    objects = new Set(collection.objects.map(({ object }) => object));
    drawnBy.set(collection, objects);
  }
  return objects;
}

// Whether shownBy is a view its renderer no longer has: it draws nothing more
const disposedView = (shownBy: SplatRenderer | SplatView) =>
  shownBy instanceof SplatView &&
  shownBy.splats.views.get(shownBy.key) !== shownBy;

// The trees of a call's instances
const treesOf = (instances: LodInstances) =>
  (Array.isArray(instances)
    ? (instances as readonly LodInstanceLike[])
    : Object.values(instances as Readonly<Record<string, LodInstanceLike>>)
  ).map((item) => (item instanceof LodTreeHandle ? item : item.tree));

// What draws an instance's object, or undefined where its make says
function generatorOf(
  tree: LodTreeHandle,
  instance?: LodInstance,
): SplatGenerator<StoredSplats> | undefined {
  if (instance?.make) {
    if (instance.generator || instance.modifiers) {
      throw new Error(
        "LodSelector: an instance with a make takes no generator and no modifiers; give them to the object it makes",
      );
    }
    return undefined;
  }
  const modifiers = instance?.modifiers;
  const generator = instance?.generator ?? tree.generator;
  return generator && modifiers && modifiers.length > 0
    ? modifiedGenerator(generator, modifiers)
    : generator;
}

// Whether two values of a request differ. A value that is not a number, as a
// budget read from a bad query, is like itself: it does not ask for a cut at
// every frame.
const unlike = (a: number, b: number) =>
  a !== b && !(Number.isNaN(a) && Number.isNaN(b));

// Whether two lens scales or viewport heights differ by more than rounding
// leaves between frames, the tolerance of Spark's pixel limit
const apart = (a: number, b: number) =>
  unlike(a, b) && !(Math.abs(a - b) <= 1e-5 * Math.abs(b));

// What a call resolves to when nothing of it is drawn: every instance
// undefined, under the names it was given or as a list of that many
const nothing = (names: string[] | undefined, count: number): unknown =>
  names
    ? Object.fromEntries(names.map((name) => [name]))
    : new Array<undefined>(count).fill(undefined);
const nothingOf = ({ names, given }: Request) => nothing(names, given.length);

const scratch = {
  position: new THREE.Vector3(),
  direction: new THREE.Vector3(),
  size: new THREE.Vector2(),
  matrix: new THREE.Matrix4(),
  inverse: new THREE.Matrix4(),
  point: new THREE.Vector3(),
  head: new THREE.Matrix4(),
};

/**
 * A tree in a selector, returned by addTree: a whole tree with its own splat
 * arrays, or a streamed one whose chunks are in a pager's pool.
 */
export class LodTreeHandle {
  /** The selector the tree was added to. */
  readonly selector: LodSelector;
  /** The number of nodes in the tree. */
  readonly count: number;
  /** A streamed tree's pager. */
  readonly pager?: LodPager;
  /** A streamed tree's source. */
  readonly source?: LodSource;
  /** @internal What the worker and the page table know the tree by */
  readonly id: number;
  /** @internal The default generator of the tree's objects */
  readonly generator?: SplatGenerator<StoredSplats>;
  /** @internal Live objects of the tree */
  live = 0;
  /** @internal The requests that want its root: those outstanding, and each key's latest */
  askers = 0;
  /** @internal The error of its first chunk that failed for good */
  failure?: Error;
  private readonly arrays?: GpuArrays;
  private readonly palette?: GpuArrays;
  // The arrays the selector made, which it frees
  private readonly owned: GpuArrays[];
  private gone = false;

  /** Use LodSelector.addTree, which also adds the tree to the selector. */
  constructor(
    selector: LodSelector,
    init: {
      id: number;
      count: number;
      pager?: LodPager;
      source?: LodSource;
      arrays?: GpuArrays;
      palette?: GpuArrays;
      owned?: GpuArrays[];
      generator?: SplatGenerator<StoredSplats>;
    },
  ) {
    this.selector = selector;
    this.id = init.id;
    this.count = init.count;
    this.pager = init.pager;
    this.source = init.source;
    this.arrays = init.arrays;
    this.palette = init.palette;
    this.owned = init.owned ?? [];
    this.generator = init.generator;
  }

  /**
   * The arrays the tree's index lists read: its own, or its pager's pool.
   * Undefined for a tree added without splats.
   */
  get splats(): GpuArrays | undefined {
    return this.pager ? this.pager.splats : this.arrays;
  }

  /** The palette of a tree with clustered SH, a streamed one's once its root is here. */
  get shPalette(): GpuArrays | undefined {
    return this.pager ? this.pager.paletteOf(this.id) : this.palette;
  }

  /** Whether remove was called, or the selector or the tree's pager is gone. */
  get removed(): boolean {
    return this.gone;
  }

  /**
   * Takes the tree out of the selector: its nodes leave the worker, and a
   * streamed tree its pager. Objects already returned stay drawable until
   * their release.
   */
  remove() {
    if (!this.gone) {
      this.gone = true;
      this.selector.removeTree(this);
    }
  }

  /**
   * Whether a cut draws the tree: a whole tree always, and a streamed one
   * once its root is in the pool. The selector's onInvalidate is called with
   * the tree when it turns true.
   */
  get ready(): boolean {
    return this.hasRoot();
  }

  /**
   * The error of a streamed tree's first chunk that failed to load for good,
   * which is not tried again. With the root's chunk the tree draws nothing,
   * and with another what that chunk holds stays coarse.
   */
  get error(): Error | undefined {
    return this.failure;
  }

  /** @internal Whether a cut would draw the tree: a streamed one's root is in the pool */
  hasRoot(): boolean {
    return !this.gone && (this.pager ? this.pager.hasRoot(this.id) : true);
  }

  /** @internal The selector stopped: removed, with nothing sent */
  drop() {
    this.gone = true;
    this.settle();
  }

  /** @internal Frees the selector's arrays once the tree is removed and no object reads them */
  settle() {
    if (this.gone && this.live === 0) {
      this.owned.splice(0).forEach((arrays) => arrays.dispose());
    }
  }
}

/**
 * Cuts LoD trees for the instances each traverse call gives it, on one
 * worker that keeps the trees' nodes. Each call resolves to a new SplatObject
 * per instance, which the app puts in a SplatCollection. An object owns its
 * index list and its claim on a pager's pages until its release.
 *
 * - Requests run one at a time, in the order they joined. A key has one
 *   request outstanding unless a call asks to queue.
 * - isDirty says whether to call traverse now: the key is not busy, its last
 *   cut is shown, and the view changed or its pages did.
 * - It stops on any error of its worker or its checks: outstanding requests
 *   resolve with nothing to draw, and so does every later traverse call, as
 *   after dispose. The objects already returned stay drawable, so a loop that
 *   keeps them on screen leaves out the empty result once error is set.
 *
 * The members use these terms:
 *
 * - A key names a viewpoint, such as its camera.
 * - A cut is the choice of nodes that a view draws. It lands when its objects are made.
 * - A claim is an object's hold on a pager's pages: the chunks it reads or wants.
 * - An object is stale once a chunk it wants has arrived, or one it reads was retired to free its
 *   slot.
 * - A view is at rest when a new cut would change nothing and nothing is on its way.
 */
export class LodSelector {
  /** The renderer that draws the trees. */
  readonly renderer: WebGPURenderer;
  /** The pager of streamed trees added without one of their own. */
  readonly pager?: LodPager;
  /**
   * The size on screen, in pixels, below which a node is not refined.
   *
   * @default 1
   */
  minPixels: number;
  /**
   * The most splats one call's instances draw together. Infinity for no limit.
   *
   * @default LodSelector.deviceBudget()
   */
  budget: number;
  /** Foveation settings. Unset ones come from LodCut.DEFAULT_FOVEATION. */
  foveation: Partial<LodFoveation>;
  /** How far the camera may move or turn before hasChanged counts it. */
  change: LodChange;
  /** Called when an object of a tree turns stale, and when a tree's root arrives. */
  onInvalidate?: (tree: LodTreeHandle) => void;
  /** Called once when the selector stops on an error. */
  onError?: (error: Error) => void;
  /** Whether the queue's and the pagers' invariants are checked after every cut. */
  readonly debug: boolean;

  private worker?: LodWorker;
  private queue = new LodQueue();
  private readonly trees = new Map<number, LodTreeHandle>();
  private readonly pagers = new Set<LodPager>();
  private readonly keys = new Map<unknown, KeyState>();
  // The indices of removed keys, which new ones take
  private readonly freeKeys: number[] = [];
  private readonly requests = new Map<number, Request>();
  private readonly entries = new Map<number, Entry>();
  private readonly byObject = new WeakMap<object, Entry>();
  private readonly lists: IndexLists;
  // Releases the objects that were collected without their release
  private readonly dropped = new FinalizationRegistry<number>((id) =>
    this.collected(id),
  );
  private warnedDropped = false;
  private warnedKeys = false;
  // The calls of settled that wait
  private readonly waiting = new Set<{
    key: unknown;
    check: () => boolean;
    failure: () => Error | undefined;
    resolve: () => void;
    reject: (error: Error) => void;
  }>();
  private readonly probe = new Snapshot();
  private nextRequest = 1;
  private readonly counts = {
    cuts: 0,
    selected: 0,
    visited: 0,
    bound: false,
    cutMs: 0,
    waitMs: 0,
    landMs: 0,
    totalLandMs: 0,
  };
  private stopped?: Error;
  private disposed = false;
  private readonly client: LodPagerClient = {
    call: (name, args) => this.send(name, args),
    stale: (ids) => this.turnStale(ids),
    root: (tree) => {
      const handle = this.trees.get(tree);
      if (handle) {
        this.invalidate(handle);
      }
    },
    freed: (pager) => this.dropPager(pager),
    failed: (error, tree) => {
      const handle = tree === undefined ? undefined : this.trees.get(tree);
      if (handle) {
        handle.failure ??= error;
      }
      this.checkSettled();
    },
    stepped: () => this.checkSettled(),
  };

  /**
   * The budget a selector has by default on this device, Spark's: 2.5 million
   * splats on a desktop, 1.5 million on iOS, 1 million on Android, 750,000 on
   * a Vision Pro and 500,000 on a standalone headset.
   */
  static deviceBudget(): number {
    return deviceSplats();
  }

  /** Makes a selector. Its worker starts with its first tree. */
  constructor({
    renderer,
    pager,
    minPixels = 1,
    budget = LodSelector.deviceBudget(),
    foveation = {},
    change,
    onInvalidate,
    onError,
    debug = false,
  }: LodSelectorOptions) {
    this.renderer = renderer;
    this.pager = pager;
    this.minPixels = minPixels;
    this.budget = budget;
    this.foveation = foveation;
    this.change = { ...DEFAULT_CHANGE, ...change };
    this.onInvalidate = onInvalidate;
    this.onError = onError;
    this.debug = debug;
    this.lists = new IndexLists(renderer);
  }

  /** The error the selector stopped on, if it did. */
  get error(): Error | undefined {
    return this.stopped;
  }

  /** Counts, and the times of the latest cut. */
  stats(): LodSelectorStats {
    return {
      trees: this.trees.size,
      objects: this.entries.size,
      queued: this.queue.size,
      ...this.counts,
    };
  }

  /**
   * Adds a whole tree, as loadLodSplats and buildLod return it. Its nodes go
   * to the worker by transfer, which leaves lodNodes empty: pass
   * lodNodes.clone() to keep the table.
   *
   * @param tree.splats A table, whose splat and SH bundles the selector
   *   uploads and frees; the app's own arrays; or nothing, for a tree whose
   *   instances all have a make.
   * @param tree.shPalette The palette of a tree with clustered SH: a table, which
   *   the selector uploads and frees with the splats' table, or the app's own arrays.
   */
  addTree(tree: {
    splats?: ArrayData | GpuArrays;
    lodNodes: LodNodesData;
    shPalette?: ShPalette | GpuArrays;
  }): LodTreeHandle;
  /**
   * Adds a streamed tree, whose chunks land in a pager's pool. Its root loads
   * from the first traverse call that is given it, or from preload.
   *
   * @param [options.pager] The pager, by default the selector's.
   */
  addTree(source: LodSource, options?: { pager?: LodPager }): LodTreeHandle;
  addTree(
    target:
      | {
          splats?: ArrayData | GpuArrays;
          lodNodes: LodNodesData;
          shPalette?: ShPalette | GpuArrays;
        }
      | LodSource,
    { pager = this.pager }: { pager?: LodPager } = {},
  ): LodTreeHandle {
    this.running("addTree");
    let handle: LodTreeHandle;
    if ("lodNodes" in target) {
      handle = this.addWhole(target);
    } else {
      if (!pager) {
        throw new Error(
          "LodSelector.addTree: a streamed tree needs a pager, the selector's or its own",
        );
      }
      pager.serve(this.client);
      this.pagers.add(pager);
      const id = pager.addTree(target);
      handle = new LodTreeHandle(this, {
        id,
        count: target.count,
        pager,
        source: target,
        generator: pager.generator,
      });
      void this.send("addStreamed", { tree: id, chunks: target.chunks });
    }
    this.trees.set(handle.id, handle);
    return handle;
  }

  /**
   * Runs one traversal of the instances from a camera, read now. Every
   * accepted call makes a new index list and a new object per instance.
   *
   * - While the renderer presents an XR session, the app's camera and three's
   *   XR camera both give the head as three last rendered it: the middle of
   *   the two eyes under the app camera's parent, with the first eye's lens
   *   and viewport.
   * - A selector that is disposed or stopped on an error draws nothing: a
   *   call gets undefined, or with queue a promise of every instance
   *   undefined, as a request does that is outstanding when the selector ends.
   * - Instances that are not of this selector throw at the call. The promise
   *   rejects when an instance's make, or the upload of a list, throws.
   *
   * @param camera The viewpoint, with its parents' transforms. An ArrayCamera gives its first lens.
   * @param instances An array or a plain object of trees and instances.
   * @param options The call's options, which may be isDirty's: shownBy is not read.
   * @return A promise of the objects in the same shape, each undefined when
   *   its instance draws nothing, or undefined when the key has a request
   *   outstanding and the call did not ask to queue.
   */
  traverse<P extends LodInstances>(
    camera: THREE.Camera,
    instances: P,
    options: LodDirtyOptions & { queue: true },
  ): Promise<LodObjects<P>>;
  traverse<P extends LodInstances>(
    camera: THREE.Camera,
    instances: P,
    options?: LodDirtyOptions,
  ): Promise<LodObjects<P>> | undefined;
  traverse<P extends LodInstances>(
    camera: THREE.Camera,
    instances: P,
    options: LodDirtyOptions = {},
  ): Promise<LodObjects<P>> | undefined {
    const key = options.key === undefined ? DEFAULT_KEY : options.key;
    const queue = options.queue === true;
    // A selector that is gone draws nothing, so a loop goes on without a catch
    if (this.stopped || this.disposed) {
      return queue
        ? Promise.resolve(
            (Array.isArray(instances)
              ? nothing(undefined, instances.length)
              : nothing(Object.keys(instances), 0)) as LodObjects<P>,
          )
        : undefined;
    }
    if (!queue && this.queue.isBusy(key)) {
      return undefined;
    }
    const state = this.stateOf(key);
    const snapshot = new Snapshot();
    const given = this.read(camera, instances, options, snapshot);
    for (const { tree, instance } of given) {
      if (!instance?.make && !tree.splats && !tree.removed) {
        throw new Error(
          "LodSelector.traverse: a tree added without splats needs a make on each of its instances",
        );
      }
    }

    const id = this.nextRequest++;
    const effects = this.queue.apply({ type: "request", id, key, queue });
    state.snapshot = snapshot;
    const asked = this.wantRoots(snapshot, given);
    const before = state.asked;
    state.asked = asked;
    if (before?.landed) {
      this.unwantRoots(before);
    }
    const promise = new Promise<LodObjects<P>>((resolve, reject) => {
      this.requests.set(id, {
        state,
        names: snapshot.names,
        given,
        asked,
        cut: this.cutOf(snapshot, state.index),
        weight: snapshot.options[2],
        called: performance.now(),
        resolve: resolve as (objects: unknown) => void,
        reject,
      });
    });
    this.carry(effects);
    return promise;
  }

  /**
   * Starts loading the roots of streamed trees ahead of the first traverse
   * call that is given them, in the order they were added. Without it a root
   * loads from that call on, nearest to its camera first. A tree asked for
   * here keeps its root in the pool until a viewpoint that was given the tree
   * leaves it out.
   *
   * @param trees The trees, by default every streamed tree of the selector.
   */
  preload(trees: Iterable<LodTreeHandle> = this.trees.values()) {
    this.running("preload");
    const roots = new Map<LodPager, number[]>();
    for (const tree of trees) {
      if (tree.selector !== this) {
        throw new TypeError("LodSelector.preload: a tree of another selector");
      }
      if (tree.pager && !tree.removed) {
        roots.set(tree.pager, [...(roots.get(tree.pager) ?? []), tree.id]);
      }
    }
    roots.forEach((ids, pager) => pager.want(ids));
  }

  /**
   * Forgets a viewpoint that is no longer drawn. Its requests outstanding
   * resolve with nothing to draw, a wait for it in settled rejects, and the
   * streamed trees that no other viewpoint asks for keep their roots only
   * while the pool has room. Objects already returned stay drawable until
   * their release, so take them out of their collection too. A key that is
   * used again starts anew.
   *
   * @param [key] The key given to traverse. By default the default key.
   */
  removeView(key?: unknown) {
    const name = key === undefined ? DEFAULT_KEY : key;
    for (const waiter of [...this.waiting]) {
      if (waiter.key === name) {
        this.waiting.delete(waiter);
        waiter.reject(new Error("LodSelector: the view was removed"));
      }
    }
    const state = this.keys.get(name);
    if (!state || this.stopped || this.disposed) {
      return;
    }
    this.keys.delete(name);
    this.freeKeys.push(state.index);
    if (state.asked?.landed) {
      this.unwantRoots(state.asked);
    }
    for (const request of this.requests.values()) {
      if (request.state === state) {
        this.unwantRoots(request.asked);
      }
    }
    this.carry(this.queue.apply({ type: "removeKey", key: name }));
  }

  /**
   * Whether to call traverse now: the key has no request outstanding, its
   * latest cut is shown by options.shownBy, and the view changed since its
   * latest request or the pages of the trees given did. A stale object of a
   * tree that is not among the instances does not count, since no cut of
   * them replaces it.
   */
  isDirty(
    camera: THREE.Camera,
    instances: LodInstances,
    options: LodDirtyOptions = {},
  ): boolean {
    if (this.stopped || this.disposed) {
      return false;
    }
    const key = options.key === undefined ? DEFAULT_KEY : options.key;
    if (this.queue.isBusy(key)) {
      return false;
    }
    this.checkSettled();
    const state = this.keys.get(key);
    if (state && !this.shown(state, camera, options.shownBy)) {
      return false;
    }
    return (
      this.hasChanged(camera, instances, options) ||
      this.staleIn(state, instances)
    );
  }

  /**
   * Whether the key's view is at rest, which takes all of these:
   *
   * - The key has made a request, and none is outstanding.
   * - The view has not changed since.
   * - None of the key's objects of the trees given is stale.
   * - The pagers of those trees have nothing loading, staged, waiting to load or leaving a slot.
   * - With options.shownBy, every live object of the key is also in that view's collection, so the
   *   latest cut's objects have reached it and the ones they replaced are released. With the CPU
   *   sort, the latest cut is also drawn.
   *
   * False for a selector that is disposed or stopped.
   */
  isSettled(
    camera: THREE.Camera,
    instances: LodInstances,
    options: LodDirtyOptions = {},
  ): boolean {
    if (this.stopped || this.disposed) {
      return false;
    }
    const key = options.key === undefined ? DEFAULT_KEY : options.key;
    const state = this.keys.get(key);
    if (
      !state?.snapshot ||
      this.queue.isBusy(key) ||
      !this.shown(state, camera, options.shownBy) ||
      !this.inPlace(state, camera, options.shownBy) ||
      this.hasChanged(camera, instances, options) ||
      this.staleIn(state, instances)
    ) {
      return false;
    }
    return treesOf(instances).every(
      (tree) => !tree.pager || tree.removed || tree.pager.atRest,
    );
  }

  /**
   * Waits for the key's view to be at rest, as isSettled says.
   *
   * The view is checked when a cut lands, when a pager ends a step, stops or is disposed, and
   * whenever isDirty is asked, so a loop that calls isDirty every frame keeps it up to date. Each
   * check reads the camera, the instances and the options again.
   *
   * The promise rejects in these cases:
   *
   * - The selector is disposed or stops, before the call or during the wait.
   * - The key is removed during the wait.
   * - A tree that was given can never be complete, because a chunk of it failed to load for good or
   *   its pager stopped. The promise then rejects with that error.
   *
   * @param [options.signal] Stops the wait, which then rejects.
   * @return A promise that resolves once the view is at rest.
   */
  settled(
    camera: THREE.Camera,
    instances: LodInstances,
    options: LodDirtyOptions & { signal?: AbortSignal } = {},
  ): Promise<void> {
    const { signal, ...request } = options;
    const failure = () => {
      for (const tree of treesOf(instances)) {
        const error = tree.removed
          ? undefined
          : (tree.error ?? tree.pager?.error);
        if (error) {
          return error;
        }
      }
      return undefined;
    };
    try {
      this.running("settled");
      signal?.throwIfAborted();
      const failed = failure();
      if (failed) {
        throw failed;
      }
      if (this.isSettled(camera, instances, request)) {
        return Promise.resolve();
      }
    } catch (error) {
      return Promise.reject(error as Error);
    }
    return new Promise<void>((resolve, reject) => {
      const stop = () => {
        this.waiting.delete(waiter);
        reject(signal!.reason as Error);
      };
      const done =
        <T>(end: (value: T) => void) =>
        (value: T) => {
          signal?.removeEventListener("abort", stop);
          end(value);
        };
      const waiter = {
        key: options.key === undefined ? DEFAULT_KEY : options.key,
        check: () => this.isSettled(camera, instances, request),
        failure,
        resolve: done<void>(resolve),
        reject: done(reject),
      };
      signal?.addEventListener("abort", stop, { once: true });
      this.waiting.add(waiter);
    });
  }

  /** Whether a key has a request waiting or with the worker. */
  isBusy(key?: unknown): boolean {
    return this.queue.isBusy(key === undefined ? DEFAULT_KEY : key);
  }

  /**
   * Whether an object the selector returned is out of date, or any of a key's.
   *
   * - An object is stale once a chunk its cut wanted has arrived, or one its
   *   list reads was retired. One of a tree that was removed is never stale,
   *   since no cut replaces it.
   * - A key is stale while a live object of its requests is, or a tree that
   *   its latest cut returned nothing for now has its root.
   *
   * @param [target] A returned object, else a key. By default the default key.
   */
  isStale(target?: unknown): boolean {
    const entry =
      typeof target === "object" && target !== null
        ? this.byObject.get(target)
        : undefined;
    if (entry) {
      return entry.stale && !entry.released && !entry.tree.removed;
    }
    return this.staleIn(
      this.keys.get(target === undefined ? DEFAULT_KEY : target),
    );
  }

  /**
   * Whether a request made now would differ from the key's latest: in the
   * camera's pose, lens or viewport height, in the instances' trees,
   * matrices, detail, foveation, generators or modifiers, or in the budget,
   * minPixels, foveation or weight. True for a key that has made no request.
   */
  hasChanged(
    camera: THREE.Camera,
    instances: LodInstances,
    options: LodDirtyOptions = {},
  ): boolean {
    const state = this.keys.get(
      options.key === undefined ? DEFAULT_KEY : options.key,
    );
    if (!state?.snapshot) {
      return true;
    }
    this.read(camera, instances, options, this.probe);
    return this.differs(state.snapshot, this.probe);
  }

  // Whether a key has a stale object, or a tree whose root came since its
  // latest cut drew nothing of it: among the trees of the instances given, or any
  private staleIn(state?: KeyState, instances?: LodInstances): boolean {
    if (!state) {
      return false;
    }
    let trees: LodTreeHandle[] | undefined;
    const given = (tree: LodTreeHandle) =>
      !instances || (trees ??= treesOf(instances)).includes(tree);
    for (const { stale, tree } of state.live) {
      if (stale && !tree.removed && given(tree)) {
        return true;
      }
    }
    return state.rootless.some((tree) => tree.hasRoot() && given(tree));
  }

  /**
   * Stops the worker, resolves the requests in the queue with nothing to draw
   * and empties each pager the selector used, which may then serve another.
   * Objects already returned stay drawable until their release.
   */
  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.shutdown();
  }

  /** @internal A tree's remove */
  removeTree(tree: LodTreeHandle) {
    if (!this.trees.delete(tree.id)) {
      return;
    }
    if (tree.pager) {
      tree.pager.removeTree(tree.id);
    } else {
      void this.send("removeTree", { tree: tree.id });
    }
    tree.settle();
  }

  // A pager was disposed: its trees leave the selector, so cuts draw nothing
  // of them and no root is waited for
  private dropPager(pager: LodPager) {
    this.pagers.delete(pager);
    for (const tree of [...this.trees.values()]) {
      if (tree.pager === pager) {
        this.trees.delete(tree.id);
        void this.send("removeTree", { tree: tree.id });
        tree.drop();
      }
    }
    this.checkSettled();
  }

  // Resolves the calls of settled whose views are at rest, and rejects those
  // whose views never come to it
  private checkSettled() {
    for (const waiter of this.waiting) {
      let failure: Error | undefined;
      let rested = false;
      try {
        failure = waiter.failure();
        rested = !failure && waiter.check();
      } catch (error) {
        // Instances that cannot be read, as a tree of another selector: the
        // wait ends with why, and whoever made this check goes on
        failure = error instanceof Error ? error : new Error(String(error));
      }
      if (failure) {
        this.waiting.delete(waiter);
        waiter.reject(failure);
      } else if (rested) {
        this.waiting.delete(waiter);
        waiter.resolve();
      }
    }
  }

  private invalidate(tree: LodTreeHandle) {
    const { onInvalidate } = this;
    if (onInvalidate) {
      guard("LodSelector: onInvalidate", () => onInvalidate(tree));
    }
  }

  private running(call: string) {
    if (this.disposed) {
      throw new Error(`LodSelector.${call}: the selector is disposed`);
    }
    if (this.stopped) {
      throw new Error(
        `LodSelector.${call}: the selector stopped: ${this.stopped.message}`,
        { cause: this.stopped },
      );
    }
  }

  private addWhole({
    splats,
    lodNodes,
    shPalette,
  }: {
    splats?: ArrayData | GpuArrays;
    lodNodes: LodNodesData;
    shPalette?: ShPalette | GpuArrays;
  }): LodTreeHandle {
    const { count } = lodNodes;
    const nodes = lodNodes.bundles.lodNodes.channels.node.data;
    if (count < 1 || nodes.length < count * 5) {
      throw new Error(
        "LodSelector.addTree: lodNodes is empty, as a table is once its nodes were transferred",
      );
    }
    const owned: GpuArrays[] = [];
    const own = (arrays: GpuArrays) => {
      owned.push(arrays);
      return arrays;
    };
    const { renderer } = this;
    let arrays: GpuArrays | undefined;
    if (splats instanceof GpuArrays) {
      arrays = splats;
    } else if (splats) {
      if (splats.count !== count) {
        throw new Error(
          `LodSelector.addTree: ${splats.count} splats for ${count} nodes`,
        );
      }
      const sh = Sh.find(splats.bundles);
      arrays = own(
        GpuArrays.fromData(renderer, splats, {
          bundles: [
            Splats.get(splats).name,
            ...(sh ? [sh.name] : []),
            ...(shPalette && splats.bundles.shLabel ? ["shLabel"] : []),
          ],
        }),
      );
    }
    const palette =
      shPalette instanceof GpuArrays
        ? shPalette
        : shPalette && arrays
          ? own(GpuArrays.fromData(renderer, shPalette.data))
          : undefined;
    const id = nextTreeId();
    void this.send("addTree", { tree: id, nodes });
    return new LodTreeHandle(this, {
      id,
      count,
      arrays,
      palette,
      owned,
      generator:
        arrays &&
        SplatGenerator.forArrays(arrays, {
          remap: "indices",
          shPalette: palette,
        }),
    });
  }

  // Sends the worker a message. A worker that fails stops the selector.
  private send<N extends LodWorkerCall>(
    name: N,
    args: LodWorkerArgs<N>,
  ): Promise<unknown> {
    if (!this.worker) {
      this.worker = new LodWorker();
      this.worker.onFailure = (error) => this.fail(error);
    }
    const sent = this.worker.call(name, args);
    sent.catch((error: unknown) => this.fail(error));
    return sent;
  }

  private stateOf(key: unknown): KeyState {
    let state = this.keys.get(key);
    if (!state) {
      state = {
        index: this.freeKeys.pop() ?? this.keys.size,
        live: new Set(),
        latest: [],
        rootless: [],
      };
      this.keys.set(key, state);
      // A key is kept until removeView: an app that makes them anew is told
      if (this.keys.size > MAX_KEYS && !this.warnedKeys) {
        this.warnedKeys = true;
        console.warn(
          `LodSelector: ${this.keys.size} keys have made requests, and the selector keeps each one's latest request; for a viewpoint that is cut again and again, pass traverse the same key, and call removeView for one that is no longer drawn`,
        );
      }
    }
    return state;
  }

  // three's XR camera, for a camera that stands for it. While three presents
  // an XR session it draws from cameras of its own, which it places under the
  // app camera's parent as it renders, and it gives the app's camera the
  // first eye's lens. A camera with another lens is a view of the app's own,
  // read as outside a session.
  private headsetOf(camera: THREE.Camera) {
    const xrCamera = this.renderer.xr.isPresenting
      ? this.renderer.xr.getCamera()
      : undefined;
    return xrCamera &&
      (camera === xrCamera ||
        camera.projectionMatrix.equals(xrCamera.projectionMatrix))
      ? xrCamera
      : undefined;
  }

  // Reads a request into a snapshot, and returns its instances in order
  private read(
    camera: THREE.Camera,
    instances: LodInstances,
    options: LodTraverseOptions,
    into: Snapshot,
  ): Given[] {
    if (instances instanceof LodTreeHandle) {
      throw new TypeError(
        "LodSelector: instances are an array or a plain object of trees and instances",
      );
    }
    const names = Array.isArray(instances) ? undefined : Object.keys(instances);
    const list = names
      ? names.map(
          (name) =>
            (instances as Readonly<Record<string, LodInstanceLike>>)[name],
        )
      : (instances as readonly LodInstanceLike[]);

    // The cut of a session is made from the head the splats are sorted from,
    // the middle of the eyes, with the first eye's lens
    const headset = this.headsetOf(camera);
    let head = camera.matrixWorld;
    let eye = camera;
    let height = 0;
    if (headset) {
      eye = headset.cameras[0] ?? headset;
      head = SplatRenderer.headOf(this.renderer, headset, scratch.head);
      height = (eye as { viewport?: THREE.Vector4 }).viewport?.w ?? 0;
    } else {
      camera.updateWorldMatrix(true, false);
      const array = camera as THREE.ArrayCamera;
      if (array.isArrayCamera && array.cameras.length > 0) {
        eye = array.cameras[0];
      }
    }
    const lens = eye.projectionMatrix.elements;
    const c = into.camera;
    scratch.position.setFromMatrixPosition(head).toArray(c, 0);
    scratch.direction.set(0, 0, -1).transformDirection(head).toArray(c, 3);
    c[6] = lens[0];
    c[7] = lens[5];
    c[8] = lens[15] === 1 ? 1 : 0;
    c[9] =
      options.height ??
      (height > 0
        ? height
        : this.renderer.getDrawingBufferSize(scratch.size).y);

    // Field by field, so that a field left undefined takes the next one down
    const [call, own, base] = [
      options.foveation,
      this.foveation,
      LodCut.DEFAULT_FOVEATION,
    ];
    const foveation = {
      coneFov0: call?.coneFov0 ?? own.coneFov0 ?? base.coneFov0,
      coneFov: call?.coneFov ?? own.coneFov ?? base.coneFov,
      coneFoveate: call?.coneFoveate ?? own.coneFoveate ?? base.coneFoveate,
    };
    const o = into.options;
    o[0] = options.budget ?? this.budget;
    o[1] = options.minPixels ?? this.minPixels;
    o[2] = options.weight ?? 1;
    o[3] = foveation.coneFov0;
    o[4] = foveation.coneFov;
    o[5] = foveation.coneFoveate;

    into.names = names;
    into.count = list.length;
    into.trees.length = list.length;
    into.generators.length = list.length;
    if (into.values.length < list.length * INSTANCE) {
      into.values = new Float64Array(list.length * INSTANCE * 2);
    }
    const given: Given[] = [];
    list.forEach((item, i) => {
      const instance = item instanceof LodTreeHandle ? undefined : item;
      const tree = instance ? instance.tree : (item as LodTreeHandle);
      if (!(tree instanceof LodTreeHandle) || tree.selector !== this) {
        throw new TypeError(
          `LodSelector: instance ${names ? names[i] : i} has no tree of this selector`,
        );
      }
      const generator = generatorOf(tree, instance);
      given.push({ tree, instance, generator });
      into.trees[i] = tree.id;
      into.generators[i] = generator;
      const at = i * INSTANCE;
      const matrix = instance?.matrixWorld;
      ((typeof matrix === "function" ? matrix() : matrix) ?? IDENTITY).toArray(
        into.values,
        at,
      );
      const own = instance?.foveation;
      into.values[at + 16] = instance?.detail ?? 1;
      into.values[at + 17] = own?.coneFov0 ?? foveation.coneFov0;
      into.values[at + 18] = own?.coneFov ?? foveation.coneFov;
      into.values[at + 19] = own?.coneFoveate ?? foveation.coneFoveate;
    });
    return given;
  }

  // Asks each pager for the roots of the trees given that have none yet, with
  // how far the request's camera is from each: they load nearest first. One
  // that is here is asked for too when no other request wants its tree.
  private wantRoots(snapshot: Snapshot, given: Given[]): Asked {
    const { camera: c, values } = snapshot;
    const trees = new Set<LodTreeHandle>();
    const told = new Map<LodPager, { trees: number[]; distances: number[] }>();
    given.forEach(({ tree }, i) => {
      if (!tree.pager || tree.removed) {
        return;
      }
      const first = tree.askers === 0;
      if (!trees.has(tree)) {
        trees.add(tree);
        tree.askers += 1;
      }
      if (tree.hasRoot() && !first) {
        return;
      }
      let of = told.get(tree.pager);
      if (!of) {
        of = { trees: [], distances: [] };
        told.set(tree.pager, of);
      }
      const at = i * INSTANCE + 12;
      of.trees.push(tree.id);
      of.distances.push(
        Math.hypot(
          values[at] - c[0],
          values[at + 1] - c[1],
          values[at + 2] - c[2],
        ),
      );
    });
    told.forEach((of, pager) => pager.want(of.trees, of.distances));
    return { trees, landed: false };
  }

  // A request that landed, and is no longer its key's latest, wants no roots
  private unwantRoots({ trees }: Asked) {
    const told = new Map<LodPager, number[]>();
    for (const tree of trees) {
      tree.askers -= 1;
      if (tree.askers === 0 && tree.pager && !tree.removed) {
        told.set(tree.pager, [...(told.get(tree.pager) ?? []), tree.id]);
      }
    }
    told.forEach((ids, pager) => pager.unwant(ids));
  }

  private differs(a: Snapshot, b: Snapshot): boolean {
    if (
      a.count !== b.count ||
      (a.names === undefined) !== (b.names === undefined)
    ) {
      return true;
    }
    for (let i = 0; i < 6; i += 1) {
      if (unlike(a.options[i], b.options[i])) {
        return true;
      }
    }
    const [ca, cb] = [a.camera, b.camera];
    if (
      apart(ca[6], cb[6]) ||
      apart(ca[7], cb[7]) ||
      unlike(ca[8], cb[8]) ||
      apart(ca[9], cb[9])
    ) {
      return true;
    }
    if (
      Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]) >
      this.change.distance
    ) {
      return true;
    }
    // An orthographic camera has no foveation
    const perspective = ca[8] !== 1;
    let foveated = perspective && a.options[5] < 1;
    for (let i = 0; i < a.count; i += 1) {
      if (
        a.trees[i] !== b.trees[i] ||
        a.names?.[i] !== b.names?.[i] ||
        a.generators[i] !== b.generators[i]
      ) {
        return true;
      }
      const at = i * INSTANCE;
      for (let v = at; v < at + INSTANCE; v += 1) {
        if (unlike(a.values[v], b.values[v])) {
          return true;
        }
      }
      foveated ||= perspective && a.values[at + 19] < 1;
    }
    // A cut without foveation does not depend on the view direction
    const dot = ca[3] * cb[3] + ca[4] * cb[4] + ca[5] * cb[5];
    // Rounding can leave the dot of two unit vectors just outside -1 to 1
    return (
      foveated && Math.acos(Math.min(1, Math.max(-1, dot))) > this.change.angle
    );
  }

  // The worker's request of a snapshot: the viewpoint in each tree's frame
  private cutOf(snapshot: Snapshot, key: number): LodCutRequest {
    const { camera: c, options: o, values } = snapshot;
    const ortho = c[8] === 1;
    // A node of size s at distance d is s / d * height * lens / 2 pixels tall
    const base = (c[9] * c[7]) / (2 * Math.max(o[1], 1e-9));
    const { matrix, inverse, point } = scratch;
    const instances: LodCutRequest["instances"] = [];
    for (let i = 0; i < snapshot.count; i += 1) {
      const at = i * INSTANCE;
      matrix.fromArray(values, at);
      inverse.copy(matrix).invert();
      const origin = point
        .set(c[0], c[1], c[2])
        .applyMatrix4(inverse)
        .toArray();
      const facing = point
        .set(c[3], c[4], c[5])
        .transformDirection(inverse)
        .toArray();
      instances.push({
        tree: snapshot.trees[i],
        origin,
        facing,
        // An orthographic size is not divided by a distance, so the tree's own scale counts
        scale:
          base *
          values[at + 16] *
          (ortho ? Math.cbrt(Math.abs(matrix.determinant())) : 1),
        ortho,
        foveation: {
          coneFov0: values[at + 17],
          coneFov: values[at + 18],
          coneFoveate: values[at + 19],
        },
      });
    }
    return { instances, budget: o[0], key };
  }

  private carry(effects: LodQueueEffect[]) {
    for (const effect of effects) {
      if (effect.type === "post") {
        const { id, epoch } = effect;
        this.send("cut", this.requests.get(id)!.cut).then(
          (reply) => this.land(id, epoch, reply as LodCutReply),
          () => {},
        );
      } else if (effect.type === "cancel") {
        const request = this.requests.get(effect.id);
        this.requests.delete(effect.id);
        // Disposed, stopped or its view removed: what a call gets for trees removed while it ran
        request?.resolve(nothingOf(request));
      }
    }
  }

  // A cut's reply: its objects and their claims, in the task the reply came
  // in, so the lists hold their chunks before a pager can plan again
  private land(id: number, epoch: number, reply: LodCutReply) {
    const effects = this.queue.apply({ type: "reply", id, epoch });
    const request = this.requests.get(id);
    if (!request || !effects.some((effect) => effect.type === "resolve")) {
      // Of a view that was removed: the next request goes to the worker
      this.carry(effects);
      return;
    }
    this.requests.delete(id);
    try {
      const start = performance.now();
      const objects = this.objectsOf(request, reply);
      const { asked, state } = request;
      asked.landed = true;
      if (state.asked !== asked) {
        this.unwantRoots(asked);
      }
      const { counts } = this;
      counts.cuts += 1;
      counts.selected = reply.selected;
      counts.visited = reply.visited;
      counts.bound = reply.bound;
      counts.cutMs = reply.ms;
      counts.landMs = performance.now() - start;
      counts.waitMs = performance.now() - request.called;
      counts.totalLandMs += counts.landMs;
      this.carry(effects);
      if (objects instanceof Error) {
        request.reject(objects);
        return;
      }
      request.resolve(objects);
      if (this.debug) {
        this.verify();
      }
      this.checkSettled();
    } catch (error) {
      // The selector stops, and the call gets what the calls in its queue get
      request.resolve(nothingOf(request));
      this.fail(error);
      if (this.debug) {
        throw error;
      }
    }
  }

  // The objects of a reply in the request's shape, or the error of a make that threw
  private objectsOf(request: Request, reply: LodCutReply): unknown {
    const { state, given, weight, names } = request;
    const made: Made[] = [];
    const results: (AnySplatObject | undefined)[] = [];
    const rootless: LodTreeHandle[] = [];
    const claims = new Map<LodPager, LodClaim[]>();
    try {
      given.forEach(({ tree, instance, generator }, i) => {
        const list = reply.lists[i];
        // A tree removed since the call draws nothing, and neither does a freed pool
        if (!list || tree.removed || tree.pager?.freed) {
          if (tree.pager && !tree.removed) {
            rootless.push(tree);
          }
          results.push(undefined);
          return;
        }
        const one = this.entryOf(state, tree, instance, generator, list);
        const { entry } = one;
        made.push(one);
        results.push(one.object);
        if (tree.pager && list.chunks && list.priorities && list.flags) {
          if (weight !== 1) {
            for (let c = 0; c < list.priorities.length; c += 1) {
              list.priorities[c] *= weight;
            }
          }
          let of = claims.get(tree.pager);
          if (!of) {
            of = [];
            claims.set(tree.pager, of);
          }
          of.push({
            id: entry.id,
            tree: tree.id,
            chunks: list.chunks,
            priorities: list.priorities,
            flags: list.flags,
          });
        }
      });
    } catch (error) {
      // The call gets none of its objects: those made before the throw are
      // released as the app made them, and their lists come back
      for (const { entry, object, release } of made) {
        entry.released = true;
        if (release) {
          guard("LodSelector: an object's release", () => release.call(object));
        }
        this.lists.give(entry.indices);
      }
      return error instanceof Error ? error : new Error(String(error));
    }

    for (const { entry, object } of made) {
      this.entries.set(entry.id, entry);
      this.byObject.set(object, entry);
      this.dropped.register(object, entry.id, entry);
      state.live.add(entry);
      entry.tree.live += 1;
    }
    state.latest = made.map(({ entry }) => entry);
    state.rootless = rootless;
    claims.forEach((of, pager) => pager.cut(of));
    return names
      ? Object.fromEntries(names.map((name, i) => [name, results[i]]))
      : results;
  }

  private entryOf(
    state: KeyState,
    tree: LodTreeHandle,
    instance: LodInstance | undefined,
    generator: SplatGenerator<StoredSplats> | undefined,
    list: LodForestList,
  ): Made {
    const indices = this.lists.upload(list.indices, list.count);
    let object: AnySplatObject;
    try {
      const { splats, shPalette } = tree;
      if (instance?.make) {
        object = instance.make({
          tree,
          indices,
          count: list.count,
          splats,
          shPalette,
        });
        object.matrixWorld ??= instance.matrixWorld;
        object.params ??= instance.params;
        object.projectionData ??= instance.projectionData;
      } else {
        object = {
          generator: generator!,
          data: { splats: splats!, indices, shPalette },
          count: list.count,
          matrixWorld: instance?.matrixWorld,
          params: instance?.params,
          projectionData: instance?.projectionData,
        };
      }
    } catch (error) {
      this.lists.give(indices);
      throw error;
    }
    const entry: Entry = {
      id: nextObjectId(),
      state,
      tree,
      object: new WeakRef(object),
      indices,
      stale: false,
      released: false,
    };
    const release = object.release;
    object.release = () => {
      // The list and the claim go even when the app's own release throws
      try {
        release?.call(object);
      } finally {
        this.released(entry);
      }
    };
    return { entry, object, release };
  }

  // An object's release: its list and its claim go. It only records, and the pager plans later.
  private released(entry: Entry) {
    if (entry.released) {
      return;
    }
    entry.released = true;
    this.dropped.unregister(entry);
    this.entries.delete(entry.id);
    entry.state.live.delete(entry);
    this.lists.give(entry.indices);
    entry.tree.pager?.release(entry.id);
    entry.tree.live -= 1;
    entry.tree.settle();
    this.checkSettled();
  }

  // An object was garbage collected without its release: its list and its
  // claim on pages, held until now, go
  private collected(id: number) {
    const entry = this.entries.get(id);
    if (!entry || entry.released) {
      return;
    }
    this.released(entry);
    // A selector that is gone has nothing left to tell
    if (!this.warnedDropped && !this.disposed && !this.stopped) {
      this.warnedDropped = true;
      console.warn(
        "LodSelector: an object that traverse returned was dropped without its release, so its index list and its pages were held until it was garbage collected. Put every returned object in a collection that a SplatRenderer draws, which releases it when it leaves, or call its release().",
      );
    }
  }

  private turnStale(ids: readonly number[]) {
    const trees = new Set<LodTreeHandle>();
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (entry && !entry.stale) {
        entry.stale = true;
        trees.add(entry.tree);
      }
    }
    trees.forEach((tree) => this.invalidate(tree));
  }

  // The view that draws a key's cuts, when it has one. In an XR session a
  // renderer is drawn from three's camera, so its view is that camera's.
  private viewOf(camera: THREE.Camera, shownBy: SplatRenderer | SplatView) {
    return shownBy instanceof SplatView
      ? shownBy
      : (shownBy.view ??
          shownBy.views.get(shownBy.viewKey(this.headsetOf(camera) ?? camera)));
  }

  // Whether every live object of a key is in the collection of the view that
  // draws its cuts. One outside it is a new cut's on its way there, or one
  // that a cut replaced and whose release is still to come.
  private inPlace(
    state: KeyState,
    camera: THREE.Camera,
    shownBy?: SplatRenderer | SplatView,
  ): boolean {
    if (!shownBy || disposedView(shownBy)) {
      return true;
    }
    const splats = shownBy instanceof SplatView ? shownBy.splats : shownBy;
    const held = objectsOf(
      this.viewOf(camera, shownBy)?.collection ?? splats.collection,
    );
    for (const entry of state.live) {
      const object = entry.object.deref();
      if (object && !held.has(object)) {
        return false;
      }
    }
    return true;
  }

  // Whether the view that draws a key's cuts shows its latest one: every
  // object of it that the view's collection holds is in the order the view
  // draws. An object the app keeps out of the collection is not waited for,
  // and nothing is waited for of a view that was disposed.
  private shown(
    state: KeyState,
    camera: THREE.Camera,
    shownBy?: SplatRenderer | SplatView,
  ): boolean {
    if (!shownBy || disposedView(shownBy)) {
      return true;
    }
    const splats = shownBy instanceof SplatView ? shownBy.splats : shownBy;
    if (splats.sortMode === "gpu") {
      return true;
    }
    const view = this.viewOf(camera, shownBy);
    const held = objectsOf(view?.collection ?? splats.collection);
    const ordered = view?.order?.collection;
    const drawn = ordered && objectsOf(ordered);
    return state.latest.every((entry) => {
      const object = entry.released ? undefined : entry.object.deref();
      return !object || !held.has(object) || drawn?.has(object) === true;
    });
  }

  private verify() {
    let problem = this.queue.invariants();
    for (const pager of this.pagers) {
      problem ??= pager.check();
    }
    for (const entry of this.entries.values()) {
      if (entry.tree.pager && !entry.tree.pager.holds(entry.id)) {
        problem ??= `object ${entry.id} is live without a claim`;
      }
    }
    if (problem) {
      throw new Error(`LodSelector: ${problem}`);
    }
  }

  private fail(error: unknown) {
    if (this.stopped || this.disposed) {
      return;
    }
    const stopped = error instanceof Error ? error : new Error(String(error));
    this.stopped = stopped;
    this.shutdown();
    const { onError } = this;
    if (onError) {
      guard("LodSelector: onError", () => onError(stopped));
    } else {
      console.error("LodSelector stopped:", stopped);
    }
  }

  private shutdown() {
    const gone =
      this.stopped ?? new Error("LodSelector: the selector was disposed");
    this.waiting.forEach(({ reject }) => reject(gone));
    this.waiting.clear();
    this.carry(this.queue.apply({ type: "stop" }));
    this.worker?.terminate();
    this.pagers.forEach((pager) => pager.reset(this.client));
    this.pagers.clear();
    this.trees.forEach((tree) => tree.drop());
    this.trees.clear();
    this.lists.dispose();
  }
}
