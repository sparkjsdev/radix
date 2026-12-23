import {
  ArrayFormats,
  GpuArrays,
  SplatGenerator,
  Splats,
  TextureLayout,
  type GpuBundle,
  type PackedEncoding,
  type ShCodecName,
  type ShDegree,
  type StoredSplats,
} from "@sparkjsdev/radix";
import type { WebGPURenderer } from "three/webgpu";
import { guard } from "./callbacks.js";
import { LodFormats, type LodChunk, type LodFormat } from "./core/LodFormat.js";
import {
  LodPageTable,
  type LodClaim,
  type LodPageEffect,
  type LodPageEntry,
  type LodPageEvent,
  type LodPageStats,
} from "./core/LodPageTable.js";
import { deviceKind, POOL_MEGABYTES } from "./device.js";
import { nextTreeId } from "./ids.js";
import type { LodSource } from "./LodSource.js";
import type { LodWorkerArgs, LodWorkerCall } from "./workers.js";

const CHUNK = LodFormats.CHUNK;
// Chunks per tree in a key of a load, far above any tree's
const KEY = 2 ** 24;
// The wait for chunks past placeLimit, about a frame, in milliseconds
const LATER = 16;
const MAX_TEXELS =
  TextureLayout.WIDTH * TextureLayout.MAX_HEIGHT * TextureLayout.MAX_LAYERS;

/**
 * The SH a pager's pool keeps: SH per splat at a degree, which sizes the pool,
 * or with palette the labels of files with clustered SH, each drawn through
 * its own file's palette.
 */
export type LodPagerSh =
  | {
      /** The highest band kept. Files with fewer bands are padded with zeros. */
      degree: ShDegree;
      /**
       * The codec of the SH.
       *
       * @default "ext" in an ext pool, "packed" in a packed one
       */
      codec?: ShCodecName;
      palette?: false;
    }
  | {
      /**
       * Whether the pool keeps a clustered file's labels, with one palette per
       * file, where it would otherwise keep SH per splat. A file with SH per
       * splat then draws without SH.
       */
      palette: true;
      /**
       * The highest band drawn. Each file's palette keeps its own degree, and
       * the pool's memory does not depend on it.
       *
       * @default 4
       */
      degree?: ShDegree;
      /**
       * The codec of the palettes.
       *
       * @default "ext" in an ext pool, "packed" in a packed one
       */
      codec?: ShCodecName;
    };

// The highest band a pool of labels draws by default, the most SH holds
const PALETTE_DEGREE = 4;

/** Options of a LodPager. Give megabytes or pages, not both. */
export interface LodPagerOptions {
  /** The renderer whose device holds the pool. */
  renderer: WebGPURenderer;
  /**
   * The pool's GPU memory, which holds as many pages as fit.
   *
   * @default 256 on iOS, 512 on Android and on a headset, 1024 on desktop
   */
  megabytes?: number;
  /** The pool's size in pages of 65,536 splats. */
  pages?: number;
  /**
   * The layout of the pool's splats. A packed pool takes half the memory, with
   * half-float centers.
   *
   * @default "extSplats"
   */
  layout?: "extSplats" | "packedSplats";
  /**
   * A packed pool's encoding, shared by every file in it. Unset fields come from
   * Splats.DEFAULT_PACKED_ENCODING. Colors outside rgbMin to rgbMax are clipped, and lodOpacity is
   * always on.
   */
  encoding?: Partial<PackedEncoding>;
  /**
   * The SH the pool keeps.
   *
   * @default false
   */
  sh?: LodPagerSh | false;
  /**
   * Slots kept free, or about to come free, for chunks that arrive.
   *
   * @default 8, or fewer in a pool of few pages
   */
  reserve?: number;
  /**
   * The most chunks loading or staged at once.
   *
   * @default 6
   */
  window?: number;
  /**
   * The most chunks uploaded in a frame's time, 16 milliseconds. The rest
   * wait for the next.
   *
   * @default 8
   */
  placeLimit?: number;
  /**
   * The wait before a chunk that failed loads again, in milliseconds, doubled
   * with each failure in a row up to 8 times it.
   *
   * @default 1000
   */
  retryDelayMs?: number;
  /**
   * Called for every load that failed. Without it the pager warns in the
   * console at the first failure, once more when a chunk has failed 4 times
   * in a row, and logs an error for each tree with a chunk that failed for
   * good.
   *
   * @param load.source The source of the tree the chunk belongs to.
   * @param load.chunk The chunk's index in its tree, from 0, the root's chunk.
   * @param load.failures The chunk's failed loads in a row, this one included.
   * @param load.final Whether the load failed for good, so the chunk is not
   *   tried again. Otherwise it is, after a wait.
   */
  onLoadError?: (
    error: unknown,
    load: {
      source: LodSource;
      chunk: number;
      failures: number;
      final: boolean;
    },
  ) => void;
  /** Called once when the pager stops on an error it does not recover from. */
  onError?: (error: Error) => void;
  /**
   * Whether to check the page table's invariants after every step, and throw
   * on the first that is broken.
   *
   * @default false
   */
  debug?: boolean;
}

/** Counts of a pager's pages and loads. */
export interface LodPagerStats extends LodPageStats {
  /** Pages in the pool, each for one chunk. */
  pages: number;
  /** The pool's GPU memory, in megabytes. */
  megabytes: number;
  /** Chunks uploaded so far. */
  placed: number;
  /** The main-thread time of those uploads, in milliseconds. */
  placeMs: number;
  /**
   * The GPU memory of the palettes of a pool that keeps labels, in bytes. It
   * is not part of megabytes.
   */
  paletteBytes: number;
}

/** One chunk of a pager's pool, as its snapshot lists it. */
export interface LodPagerEntry extends Omit<LodPageEntry, "tree"> {
  /** The chunk's tree, by its source. */
  source: LodSource;
}

/** @internal What a pager asks of the selector it serves */
export interface LodPagerClient {
  // Sends the worker a message. The promise resolves when the worker answered.
  call<N extends LodWorkerCall>(
    name: N,
    args: LodWorkerArgs<N>,
  ): Promise<unknown>;
  stale(ids: readonly number[]): void;
  root(tree: number): void;
  // The pager was disposed: its trees draw nothing from now on
  freed(pager: LodPager): void;
  // A chunk of a tree failed for good, or with no tree the pager stopped
  failed(error: Error, tree?: number): void;
  // A planning step ended: what is loading or resident may have changed
  stepped(): void;
}

interface Tree {
  source: LodSource;
  palette?: GpuArrays;
  // Live objects that read it
  live: number;
  removed: boolean;
  // Whether a chunk of it failed for good
  failed: boolean;
}

// One generator per kind of palette pool, so pagers of one format share programs
const paletteGenerators = new Map<string, SplatGenerator<StoredSplats>>();

function formatOf(
  layout: "extSplats" | "packedSplats",
  encoding: Partial<PackedEncoding> | undefined,
  sh: LodPagerSh | false,
): LodFormat {
  return {
    layout,
    encoding:
      layout === "packedSplats"
        ? { ...Splats.DEFAULT_PACKED_ENCODING, ...encoding, lodOpacity: true }
        : undefined,
    sh: sh
      ? {
          codec: sh.codec ?? (layout === "packedSplats" ? "packed" : "ext"),
          degree: sh.degree ?? PALETTE_DEGREE,
          palette: sh.palette ?? false,
        }
      : false,
  };
}

// An option that counts pages or chunks
function whole(name: string, value: number | undefined, least: number) {
  if (value !== undefined && !(Number.isInteger(value) && value >= least)) {
    throw new Error(
      `LodPager: ${name} must be a whole number of at least ${least}, and is ${value}`,
    );
  }
}

// An option that is a size or a time
function finite(name: string, value: number | undefined, least: number) {
  if (value !== undefined && !(Number.isFinite(value) && value >= least)) {
    throw new Error(
      `LodPager: ${name} must be a number of at least ${least}, and is ${value}`,
    );
  }
}

// The GPU memory of arrays, with the texture layouts' padding
function arrayBytes(arrays: GpuArrays): number {
  let bytes = 0;
  for (const bundle of Object.values(
    arrays.bundles as Record<string, GpuBundle>,
  )) {
    for (const { texelFormat } of Object.values(bundle.channels)) {
      bytes += bundle.layout.texels * ArrayFormats.info(texelFormat).bytes;
    }
  }
  return bytes;
}

// The GPU memory of a pool of some pages, with the texture layouts' padding
function poolBytes(format: LodFormat, pages: number): number {
  let bytes = 0;
  for (const def of Object.values(LodFormats.bundles(format))) {
    const { texels } = TextureLayout.for(
      Math.ceil((pages * CHUNK) / def.packing),
    );
    for (const channel of Object.values(def.channels)) {
      bytes += texels * ArrayFormats.info(channel).bytes * def.packing;
    }
  }
  return bytes;
}

/**
 * A GPU pool of pages, 65,536 splats each, that holds chunks of streamed trees. It decides which
 * chunks to load, which slot each one gets and which ones to retire.
 *
 * - It needs no call from the app. Cuts, releases and loads ask for its planning step, which runs
 *   once after the current task.
 * - It serves one selector, the first to add a tree in it.
 * - A load that fails is tried again. One that fails for good leaves its chunk out, while the rest
 *   go on.
 * - It stops only on an error of its own, such as a failed upload.
 * - Its waits, for a retry or before a chunk is overdue, stand still while the page is hidden.
 */
export class LodPager {
  /** The renderer whose device holds the pool. */
  readonly renderer: WebGPURenderer;
  /** What the pool stores per splat, which sources decode their chunks into. */
  readonly format: LodFormat;
  /** The number of pages in the pool, each for one chunk of up to 65,536 splats. */
  readonly pages: number;
  /** The pool, which the lists of streamed trees index. */
  readonly splats: GpuArrays;
  /** The generator of the default objects: the pool at an index list. */
  readonly generator: SplatGenerator<StoredSplats>;
  /** Called for every load that failed, with whether it failed for good. */
  onLoadError?: LodPagerOptions["onLoadError"];
  /** Called once when the pager stops on an error it does not recover from. */
  onError?: (error: Error) => void;
  /** Whether the page table's invariants are checked after every step. */
  readonly debug: boolean;

  private readonly table: LodPageTable;
  private readonly bundles: string[];
  private client?: LodPagerClient;
  private trees = new Map<number, Tree>();
  // The tree of each live object
  private live = new Map<number, number>();
  private loads = new Map<
    number,
    { token: number; controller: AbortController }
  >();
  private staged = new Map<number, LodChunk>();
  // The chunk of the load that is ending, for the stage it may be given
  private arriving?: LodChunk;
  // Loaded chunks past this tick's placeLimit, which wait for the next
  private arrivals: (() => void)[] = [];
  private arrived = 0;
  private tickTimer?: ReturnType<typeof setTimeout>;
  private stepQueued = false;
  private wakeAt = Infinity;
  private wakeTimer?: ReturnType<typeof setTimeout>;
  private laterTimer?: ReturnType<typeof setTimeout>;
  // When the page was hidden, and how long it has been in all
  private hiddenAt?: number;
  private hiddenMs = 0;
  private touching = false;
  private checkRoots = false;
  private warned = {
    rootless: false,
    failure: false,
    repeated: false,
    overdue: false,
  };
  private placed = 0;
  private placeMs = 0;
  private stopped?: Error;
  private disposed = false;

  /** Makes a pager and allocates its pool. */
  constructor({
    renderer,
    megabytes,
    pages,
    layout = "extSplats",
    encoding,
    sh = false,
    reserve,
    window,
    placeLimit,
    retryDelayMs = 1000,
    onLoadError,
    onError,
    debug = false,
  }: LodPagerOptions) {
    if (megabytes !== undefined && pages !== undefined) {
      throw new Error("LodPager: give megabytes or pages, not both");
    }
    whole("pages", pages, 1);
    finite("megabytes", megabytes, 0);
    finite("retryDelayMs", retryDelayMs, 0);
    this.renderer = renderer;
    this.format = formatOf(layout, encoding, sh);
    this.pages =
      pages ??
      LodPager.pagesFor(megabytes ?? POOL_MEGABYTES[deviceKind()], {
        layout,
        sh,
      });
    if (!(this.pages >= 1)) {
      throw new Error("LodPager: the pool does not hold one page");
    }
    this.onLoadError = onLoadError;
    this.onError = onError;
    this.debug = debug;
    // Before the pool, so that an option the table refuses allocates nothing
    this.table = new LodPageTable({
      slots: this.pages,
      reserve,
      window,
      placeLimit,
      retryDelayMs,
      maxRetryDelayMs: 8 * retryDelayMs,
    });

    const bundles = LodFormats.bundles(this.format);
    this.bundles = Object.keys(bundles);
    this.splats = new GpuArrays({
      renderer,
      bundles,
      capacity: this.pages * CHUNK,
    });
    if (this.format.encoding) {
      this.splats.bundle(layout).meta = { encoding: this.format.encoding };
    }
    this.generator = LodPager.generatorOf(this.format, this.splats);
    if (typeof document !== "undefined") {
      this.hiddenAt = document.hidden ? performance.now() : undefined;
      document.addEventListener("visibilitychange", this.onVisibility);
    }
  }

  /**
   * The pages a memory budget gives a pool, counting the layout, the SH and
   * the padding of the textures.
   *
   * @param megabytes The pool's GPU memory, in megabytes.
   * @param [options.layout="extSplats"] The layout of the pool's splats.
   * @param [options.sh=false] The SH the pool keeps.
   */
  static pagesFor(
    megabytes: number,
    {
      layout = "extSplats",
      sh = false,
    }: { layout?: "extSplats" | "packedSplats"; sh?: LodPagerSh | false } = {},
  ): number {
    const format = formatOf(layout, undefined, sh);
    const budget = megabytes * 2 ** 20;
    // The most an array texture holds, at the pool's smallest packing
    const most = Object.values(LodFormats.bundles(format)).reduce(
      (pages, { packing }) => Math.min(pages, (MAX_TEXELS * packing) / CHUNK),
      CHUNK,
    );
    let pages = Math.min(
      most,
      Math.floor(budget / (LodFormats.bytesPerSplat(format) * CHUNK)),
    );
    while (pages > 0 && poolBytes(format, pages) > budget) {
      pages -= 1;
    }
    return pages;
  }

  private static generatorOf(format: LodFormat, pool: GpuArrays) {
    const { layout, sh } = format;
    if (!sh || !sh.palette) {
      return SplatGenerator.forArrays(pool, { remap: "indices" });
    }
    const key = `${layout}|${sh.codec}|${sh.degree}`;
    let generator = paletteGenerators.get(key);
    if (!generator) {
      generator = SplatGenerator.fromSplats({ layout, remap: "indices", sh });
      paletteGenerators.set(key, generator);
    }
    return generator;
  }

  /** Slots kept free, or about to come free, for chunks that arrive. */
  get reserve(): number {
    return this.table.reserve;
  }

  /** The most chunks loading or staged at once. */
  get window(): number {
    return this.table.window;
  }

  /** The most chunks uploaded in a frame's time. */
  get placeLimit(): number {
    return this.table.placeLimit;
  }

  /** The error the pager stopped on, if it did. */
  get error(): Error | undefined {
    return this.stopped;
  }

  /** Counts of pages and loads. */
  stats(): LodPagerStats {
    let paletteBytes = 0;
    for (const { palette } of this.trees.values()) {
      paletteBytes += palette ? arrayBytes(palette) : 0;
    }
    return {
      ...this.table.stats(),
      pages: this.pages,
      megabytes: poolBytes(this.format, this.pages) / 2 ** 20,
      placed: this.placed,
      placeMs: this.placeMs,
      paletteBytes,
    };
  }

  /**
   * Lists the chunks that are in a slot of the pool, on their way to one or
   * wanted, for tools that draw a pool. The list is a copy, made at the call.
   */
  snapshot(): LodPagerEntry[] {
    const entries: LodPagerEntry[] = [];
    for (const { tree, ...entry } of this.table.snapshot()) {
      const source = this.trees.get(tree)?.source;
      if (source) {
        entries.push({ source, ...entry });
      }
    }
    return entries;
  }

  /**
   * Frees the pool at once and stops every load. Its trees leave their
   * selector, whose cuts then draw nothing of them. Take the pager's objects
   * out of their renderers first.
   */
  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.halt();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    this.splats.dispose();
    this.trees.forEach(({ palette }) => palette?.dispose());
    this.trees.clear();
    const { client } = this;
    this.client = undefined;
    client?.freed(this);
  }

  /** @internal A selector takes the pager: the one it serves from then on */
  serve(client: LodPagerClient) {
    if (this.client && this.client !== client) {
      throw new Error("LodPager: a pager serves one selector");
    }
    this.client = client;
  }

  /** @internal The selector and its worker are gone: every tree goes with them */
  reset(client: LodPagerClient) {
    if (this.client !== client) {
      return;
    }
    this.apply({ type: "reset" });
    this.client = undefined;
    for (const [id, tree] of this.trees) {
      tree.removed = true;
      this.settle(id, tree);
    }
  }

  /** @internal Adds a streamed tree. Its root loads once it is asked for */
  addTree(source: LodSource): number {
    if (this.disposed) {
      throw new Error("LodPager: the pager is disposed");
    }
    if (this.stopped) {
      throw new Error(`LodPager: the pager stopped: ${this.stopped.message}`, {
        cause: this.stopped,
      });
    }
    if (source.chunks !== Math.max(1, Math.ceil(source.count / CHUNK))) {
      throw new Error(
        `LodPager: a source of ${source.count} nodes in ${source.chunks} chunks, where chunks hold ${CHUNK}`,
      );
    }
    const tree = nextTreeId();
    this.trees.set(tree, { source, live: 0, removed: false, failed: false });
    this.touching ||= source.touch !== undefined;
    this.checkRoots = true;
    this.apply({ type: "addTree", tree, chunks: source.chunks });
    return tree;
  }

  /** @internal Removes a tree. Lists that read its chunks keep their slots */
  removeTree(tree: number) {
    const entry = this.trees.get(tree);
    if (!entry || entry.removed) {
      return;
    }
    entry.removed = true;
    this.checkRoots = true;
    if (this.stopped) {
      // The table tells the worker nothing any more
      void this.call("removeTree", { tree });
    }
    this.apply({ type: "removeTree", tree });
    this.settle(tree, entry);
  }

  /** @internal The palette of a tree in a pool that keeps labels, once its root is here */
  paletteOf(tree: number): GpuArrays | undefined {
    return this.trees.get(tree)?.palette;
  }

  /**
   * @internal Asks for the roots of trees: by a viewpoint this far from
   * each, so they load nearest first, or ahead of any cut
   */
  want(trees: readonly number[], distances?: readonly number[]) {
    this.checkRoots ||= !this.warned.rootless;
    this.apply({ type: "want", trees, distances });
  }

  /** @internal No viewpoint asks for these trees any longer: their roots stay while there is room */
  unwant(trees: readonly number[]) {
    this.apply({ type: "unwant", trees });
  }

  /** @internal A cut landed, with the claims of its objects */
  cut(claims: readonly LodClaim[]) {
    if (this.stopped || this.disposed) {
      return;
    }
    for (const { id, tree } of claims) {
      this.live.set(id, tree);
      const entry = this.trees.get(tree);
      if (entry) {
        entry.live += 1;
      }
    }
    this.apply({ type: "cut", claims });
  }

  /** @internal An object was released */
  release(id: number) {
    const tree = this.live.get(id);
    if (tree === undefined) {
      return;
    }
    this.live.delete(id);
    const entry = this.trees.get(tree);
    if (entry) {
      entry.live -= 1;
      this.settle(tree, entry);
    }
    this.apply({ type: "release", id });
  }

  /** @internal Whether a tree's root is in the pool, so a cut draws the tree */
  hasRoot(tree: number): boolean {
    return this.table.stateOf(tree, 0) === "resident";
  }

  /** @internal Whether an object's claim is live, or the pager no longer keeps claims */
  holds(id: number): boolean {
    return (
      this.stopped !== undefined || this.disposed || this.table.hasClaim(id)
    );
  }

  /** @internal Whether the pool is freed */
  get freed(): boolean {
    return this.disposed;
  }

  /**
   * @internal Whether nothing is on its way: no step is due, no chunk is
   * loading, staged or waiting to load, and every retired chunk has left its
   * slot or is overdue in it
   */
  get atRest(): boolean {
    if (this.stopped || this.disposed) {
      return true;
    }
    if (
      this.stepQueued ||
      this.laterTimer !== undefined ||
      this.arrivals.length > 0
    ) {
      return false;
    }
    const { loading, staged, wanted, retiring, overdue } = this.table.stats();
    return loading + staged + wanted === 0 && retiring === overdue;
  }

  /** @internal What the table says is broken, for the selector's checks */
  check(): string | undefined {
    return this.stopped || this.disposed ? undefined : this.table.invariants();
  }

  // A removed tree's palette goes once no live object reads it. A pager that
  // stopped no longer counts the objects, and keeps every palette until it is disposed.
  private settle(id: number, tree: Tree) {
    if (tree.removed && tree.live === 0 && !this.stopped) {
      tree.palette?.dispose();
      this.trees.delete(id);
    }
  }

  private apply(event: LodPageEvent) {
    if (this.stopped || this.disposed) {
      return;
    }
    try {
      this.carry(this.table.apply(event));
    } catch (error) {
      this.fail(error);
    }
  }

  // The clock of the table's waits, which stands still while the page is
  // hidden: a page that draws nothing makes no cut, so a retired chunk that
  // its lists still read would be overdue, and a retry would run unseen
  private now(): number {
    return (this.hiddenAt ?? performance.now()) - this.hiddenMs;
  }

  private readonly onVisibility = () => {
    if (document.hidden) {
      this.hiddenAt ??= performance.now();
      clearTimeout(this.wakeTimer);
      this.wakeTimer = undefined;
    } else if (this.hiddenAt !== undefined) {
      this.hiddenMs += performance.now() - this.hiddenAt;
      this.hiddenAt = undefined;
      this.wake();
    }
  };

  // Steps at wakeAt, on the pager's clock
  private wake() {
    clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    if (
      this.wakeAt === Infinity ||
      this.hiddenAt !== undefined ||
      this.stopped ||
      this.disposed
    ) {
      return;
    }
    this.wakeTimer = setTimeout(
      () => {
        this.wakeAt = Infinity;
        this.wakeTimer = undefined;
        this.step();
      },
      Math.max(0, this.wakeAt - this.now()),
    );
  }

  private step() {
    this.apply({ type: "step", now: this.now() });
    if (this.stopped || this.disposed) {
      return;
    }
    if (this.debug) {
      const problem = this.table.invariants();
      if (problem) {
        this.fail(new Error(`LodPager: ${problem}`));
        return;
      }
    }
    this.client?.stepped();
    if (this.checkRoots) {
      this.checkRoots = false;
      const { rootless } = this.table.stats();
      if (rootless > 0 && !this.warned.rootless) {
        this.warned.rootless = true;
        console.warn(
          `LodPager: ${rootless} trees have no slot for their root in a pool of ${this.pages} pages, and draw nothing`,
        );
      }
    }
  }

  // Stops on an error that is not recovered from. What is drawn stays drawn.
  private fail(error: unknown) {
    if (this.stopped || this.disposed) {
      return;
    }
    const stopped = error instanceof Error ? error : new Error(String(error));
    this.stopped = stopped;
    this.halt();
    const { onError } = this;
    if (onError) {
      guard("LodPager: onError", () => onError(stopped));
    } else {
      console.error("LodPager stopped:", stopped);
    }
    this.client?.failed(stopped);
    if (this.debug) {
      throw stopped;
    }
  }

  private halt() {
    this.loads.forEach(({ controller }) => controller.abort());
    this.loads.clear();
    this.staged.clear();
    this.arrivals = [];
    clearTimeout(this.wakeTimer);
    clearTimeout(this.laterTimer);
    clearTimeout(this.tickTimer);
    this.wakeTimer = this.laterTimer = this.tickTimer = undefined;
    this.wakeAt = Infinity;
  }

  private carry(effects: LodPageEffect[]) {
    // What the selector is told, after every effect is carried: its callbacks
    // may come back with a removal, whose effects must not run in between
    const told: (() => void)[] = [];
    for (const effect of effects) {
      switch (effect.type) {
        case "schedule":
          if (!this.stepQueued) {
            this.stepQueued = true;
            queueMicrotask(() => {
              this.stepQueued = false;
              this.step();
            });
          }
          break;
        case "wake":
          if (effect.at < this.wakeAt) {
            this.wakeAt = effect.at;
            this.wake();
          }
          break;
        case "later":
          this.laterTimer ??= setTimeout(() => {
            this.laterTimer = undefined;
            this.step();
          }, LATER);
          break;
        case "load":
          this.load(effect.tree, effect.chunk, effect.token);
          break;
        case "abort": {
          const key = effect.tree * KEY + effect.chunk;
          const load = this.loads.get(key);
          if (load?.token === effect.token) {
            load.controller.abort();
            this.loads.delete(key);
          }
          this.staged.delete(key);
          break;
        }
        case "stage":
          this.staged.set(effect.tree * KEY + effect.chunk, this.arriving!);
          break;
        case "upload":
          this.upload(effect.tree, effect.chunk, effect.slot);
          break;
        case "tell": {
          const key = effect.tree * KEY + effect.chunk;
          const { lodNodes } = this.staged.get(key)!;
          this.staged.delete(key);
          void this.call("addChunk", {
            tree: effect.tree,
            chunk: effect.chunk,
            slot: effect.slot,
            nodes: lodNodes.bundles.lodNodes.channels.node.data,
          });
          break;
        }
        case "hide": {
          const { tree, chunk, token } = effect;
          this.call("hideChunk", { tree, chunk })?.then(
            () => this.apply({ type: "hidden", tree, chunk, token }),
            () => {},
          );
          break;
        }
        case "show":
          void this.call("showChunk", {
            tree: effect.tree,
            chunk: effect.chunk,
          });
          break;
        case "forget":
          void this.call("forgetChunk", {
            tree: effect.tree,
            chunk: effect.chunk,
          });
          break;
        case "drop": {
          const { tree, token } = effect;
          this.call("removeTree", { tree })?.then(
            () => this.apply({ type: "dropped", tree, token }),
            () => {},
          );
          break;
        }
        case "stale":
          told.push(() => this.client?.stale(effect.ids));
          break;
        case "root":
          told.push(() => this.client?.root(effect.tree));
          break;
        case "overdue":
          if (!this.warned.overdue) {
            this.warned.overdue = true;
            console.warn(
              `LodPager: ${effect.ids.length === 1 ? "an object still reads" : `${effect.ids.length} objects still read`} chunks that were retired ${this.table.overdueAfterMs / 1000} s ago, so their pages stay in use and the pool streams with fewer (stats().overdue counts them). Cut the instances of a view that is drawn again, or take its objects out of their collection.`,
            );
          }
          break;
        case "ranked":
          if (this.touching) {
            const ranked = this.table.ranked();
            for (const [tree, { source, removed }] of this.trees) {
              if (!removed && source.touch) {
                guard("LodPager: a source's touch", () =>
                  source.touch!(ranked.get(tree) ?? []),
                );
              }
            }
          }
          break;
      }
    }
    told.forEach((tell) => tell());
  }

  private call<N extends LodWorkerCall>(name: N, args: LodWorkerArgs<N>) {
    const sent = this.client?.call(name, args);
    // A worker that died is the selector's to report
    sent?.catch(() => {});
    return sent;
  }

  // A loaded chunk is taken at once, up to placeLimit of them in a tick: the
  // rest wait for the next, so that a source that answers at once does not
  // upload everything a cut wants in one task
  private arrive(take: () => void) {
    if (this.stopped || this.disposed) {
      return;
    }
    if (this.arrived < this.table.placeLimit && this.arrivals.length === 0) {
      this.arrived += 1;
      take();
    } else {
      this.arrivals.push(take);
    }
    this.tickTimer ??= setTimeout(this.tick, LATER);
  }

  private readonly tick = () => {
    this.tickTimer = undefined;
    this.arrived = 0;
    const { placeLimit } = this.table;
    while (this.arrived < placeLimit && this.arrivals.length > 0) {
      this.arrived += 1;
      this.arrivals.shift()!();
    }
    // Until a tick takes nothing, so that the count starts again
    if (this.arrived > 0 && !this.stopped && !this.disposed) {
      this.tickTimer ??= setTimeout(this.tick, LATER);
    }
  };

  private load(tree: number, chunk: number, token: number) {
    const entry = this.trees.get(tree);
    // A source's load may have removed the tree, in the middle of the effects
    if (!entry || entry.removed) {
      return;
    }
    const { source } = entry;
    const controller = new AbortController();
    const key = tree * KEY + chunk;
    this.loads.set(key, { token, controller });
    const current = () => this.loads.get(key)?.token === token;
    let loading: Promise<LodChunk>;
    try {
      // A source may answer at once, with the chunk itself, or throw
      loading = Promise.resolve(
        source.load(chunk, {
          signal: controller.signal,
          format: this.format,
        }),
      );
    } catch (error) {
      loading = Promise.reject(error);
    }
    loading.then(
      (data) =>
        this.arrive(() => {
          if (!current()) {
            return;
          }
          this.loads.delete(key);
          let fitted: LodChunk;
          try {
            fitted = this.fit(source, chunk, data);
          } catch (error) {
            // A chunk the pool cannot take is the same at every try
            this.failedLoad(tree, chunk, token, error, true);
            return;
          }
          this.arriving = fitted;
          this.apply({ type: "loaded", tree, chunk, token });
          this.arriving = undefined;
        }),
      (error: unknown) => {
        if (!current()) {
          return;
        }
        this.loads.delete(key);
        this.failedLoad(
          tree,
          chunk,
          token,
          error,
          (error as { fatal?: boolean } | undefined)?.fatal === true,
        );
      },
    );
  }

  // A load failed: its chunk is tried again after a wait, or with final never,
  // and the rest of the pool goes on
  private failedLoad(
    tree: number,
    chunk: number,
    token: number,
    error: unknown,
    final: boolean,
  ) {
    this.apply({
      type: "failed",
      tree,
      chunk,
      token,
      now: this.now(),
      final,
    });
    const entry = this.trees.get(tree);
    if (!entry || this.stopped || this.disposed) {
      return;
    }
    const failures = Math.max(1, this.table.failuresOf(tree, chunk));
    const { onLoadError, warned } = this;
    if (onLoadError) {
      const { source } = entry;
      guard("LodPager: onLoadError", () =>
        onLoadError(error, { source, chunk, failures, final }),
      );
    } else if (final) {
      if (!entry.failed) {
        console.error(
          chunk === 0
            ? "LodPager: a tree's root chunk failed to load for good, so the tree draws nothing (onLoadError is called for every such chunk, and stats().dead counts them):"
            : `LodPager: chunk ${chunk} failed to load for good and is not tried again, so what it holds stays coarse (onLoadError is called for every such chunk, and stats().dead counts them):`,
          error,
        );
      }
    } else if (!warned.failure) {
      warned.failure = true;
      console.warn(
        `LodPager: chunk ${chunk} failed to load and is tried again (onLoadError is called for every failure, and stats().failures counts them):`,
        error,
      );
    } else if (failures >= 4 && !warned.repeated) {
      warned.repeated = true;
      console.warn(
        `LodPager: chunk ${chunk} has failed to load ${failures} times in a row, and is tried again for as long as a view needs it:`,
        error,
      );
    }
    if (final) {
      entry.failed = true;
      this.client?.failed(
        error instanceof Error ? error : new Error(String(error)),
        tree,
      );
    }
  }

  // A loaded chunk in the pool's format, checked against its source's counts
  private fit(source: LodSource, chunk: number, data: LodChunk): LodChunk {
    const count = Math.min(CHUNK, source.count - chunk * CHUNK);
    if (data.splats.count !== count || data.lodNodes.count !== count) {
      throw new Error(
        `LodPager: chunk ${chunk} came with ${data.splats.count} splats and ${data.lodNodes.count} nodes, where it has ${count}`,
      );
    }
    if (data.lodNodes.bundles.lodNodes.channels.node.data.length < count * 5) {
      throw new Error(
        `LodPager: chunk ${chunk} came with nodes that were transferred before: a source that keeps its chunks gives a copy of lodNodes each time`,
      );
    }
    return {
      ...data,
      splats: LodFormats.fit(data.splats, this.format, data.shPalette),
    };
  }

  private upload(tree: number, chunk: number, slot: number) {
    const start = performance.now();
    const { splats, shPalette } = this.staged.get(tree * KEY + chunk)!;
    this.splats.upload(splats, {
      bundles: this.bundles,
      dstStart: slot * CHUNK,
      count: splats.count,
    });
    const entry = this.trees.get(tree);
    if (entry && this.format.sh && this.format.sh.palette && shPalette) {
      entry.palette ??= GpuArrays.fromData(this.renderer, shPalette.data);
    }
    this.placed += 1;
    this.placeMs += performance.now() - start;
  }
}
