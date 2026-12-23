/**
 * Where a chunk of a streamed tree is.
 *
 * - absent: nothing is held. A failed chunk waits here for its retry time,
 *   and one whose load failed for good stays here.
 * - loading: its source is fetching and decoding it.
 * - staged: it is decoded and waits for a free slot.
 * - resident: uploaded to a slot, and known to the selector's worker.
 * - retiring: still in its slot for the lists that read it, and hidden from
 *   the worker, so no new cut reads it.
 */
export type LodPageState =
  | "absent"
  | "loading"
  | "staged"
  | "resident"
  | "retiring";

/** Options of a LodPageTable. */
export interface LodPageTableOptions {
  /** The slots of the pool, one chunk each. */
  slots: number;
  /**
   * The slots kept free, or coming free, for chunks that arrive.
   *
   * @default 8, or fewer in a pool of few slots
   */
  reserve?: number;
  /**
   * The most chunks loading or staged at once.
   *
   * @default 6
   */
  window?: number;
  /**
   * The most staged chunks placed in slots by one step.
   *
   * @default 8
   */
  placeLimit?: number;
  /**
   * The factor by which a chunk that is not absent outranks an absent one of
   * the same priority, so near-equal chunks do not swap back and forth.
   *
   * @default 1.5
   */
  hysteresis?: number;
  /**
   * The wait before a chunk that failed loads again, in milliseconds, doubled
   * with each failure in a row up to maxRetryDelayMs.
   *
   * @default 1000
   */
  retryDelayMs?: number;
  /**
   * The longest wait between tries of a chunk that keeps failing, in
   * milliseconds.
   *
   * @default 8000
   */
  maxRetryDelayMs?: number;
  /**
   * How long a retired chunk that a live list still reads counts as coming
   * free, in milliseconds. Then it is overdue: the pool does without its slot
   * until the list is released.
   *
   * @default 2000
   */
  overdueAfterMs?: number;
}

/**
 * What one object of a cut asks of the pages of its tree: a priority for each
 * chunk its cut read or wanted, and which of them its list reads. It lives
 * from the cut that made it to the object's release.
 */
export interface LodClaim {
  /** The object's id, unique among live objects. */
  id: number;
  tree: number;
  /** The chunks the cut gave a priority. */
  chunks: ArrayLike<number>;
  /** Each chunk's priority, above 0. */
  priorities: ArrayLike<number>;
  /** Each chunk's LodPageTable.READ and LodPageTable.MISSING bits. */
  flags: ArrayLike<number>;
}

/** What happened outside a LodPageTable, given to apply. */
export type LodPageEvent =
  /** A tree was added. Nothing of it loads until its root is asked for. */
  | { type: "addTree"; tree: number; chunks: number }
  /** A tree was removed. Lists that read its chunks keep their slots. */
  | { type: "removeTree"; tree: number }
  /**
   * The roots of these trees are asked for, and wanted from now on: by a
   * viewpoint that asked for a cut of them, this far from each, or ahead of
   * any cut, with no distances.
   */
  | { type: "want"; trees: readonly number[]; distances?: readonly number[] }
  /**
   * No viewpoint asks for a cut of these trees any longer. Once no list reads
   * one either, its root stays only while there is room for it.
   */
  | { type: "unwant"; trees: readonly number[] }
  /** A cut landed, with its objects' claims. */
  | { type: "cut"; claims: readonly LodClaim[] }
  /** An object was released. */
  | { type: "release"; id: number }
  /** A load ended, and its chunk is decoded. */
  | { type: "loaded"; tree: number; chunk: number; token: number }
  /**
   * A load failed. With final it failed for good: the chunk is not loaded
   * again, until its tree is removed.
   */
  | {
      type: "failed";
      tree: number;
      chunk: number;
      token: number;
      now: number;
      final?: boolean;
    }
  /** The worker acknowledged that it hid a chunk. */
  | { type: "hidden"; tree: number; chunk: number; token: number }
  /** The worker acknowledged that it dropped a removed tree. */
  | { type: "dropped"; tree: number; token: number }
  /** The planning step, once after the task that asked for it. */
  | { type: "step"; now: number }
  /** The selector and its worker are gone: every tree goes with them. */
  | { type: "reset" };

/** What a LodPageTable asks its pager to do, returned by apply in order. */
export type LodPageEffect =
  /** Run a step after the current task. */
  | { type: "schedule" }
  /** Run a step at a time: a failed chunk may load again then, or a retired one is overdue. */
  | { type: "wake"; at: number }
  /** Run a step after a frame's time: staged chunks wait past placeLimit. */
  | { type: "later" }
  /** Start loading a chunk. Its result carries the token. */
  | { type: "load"; tree: number; chunk: number; token: number }
  /** Stop a chunk's load, or drop its staged data. */
  | { type: "abort"; tree: number; chunk: number; token: number }
  /** Keep a loaded chunk's data for its slot. */
  | { type: "stage"; tree: number; chunk: number; token: number }
  /** Upload a staged chunk's splats to a slot. */
  | { type: "upload"; tree: number; chunk: number; slot: number }
  /** Give the worker a chunk's nodes and slot, after its upload. */
  | { type: "tell"; tree: number; chunk: number; slot: number }
  /** Tell the worker to stop reading a chunk, and to acknowledge with the token. */
  | { type: "hide"; tree: number; chunk: number; token: number }
  /** Tell the worker to read a hidden chunk again. */
  | { type: "show"; tree: number; chunk: number }
  /** Tell the worker to free a hidden chunk's nodes: its slot is free. */
  | { type: "forget"; tree: number; chunk: number }
  /** Tell the worker to drop a removed tree, and to acknowledge with the token. */
  | { type: "drop"; tree: number; token: number }
  /** These objects are out of date: a chunk they wanted arrived, or one they read was retired. */
  | { type: "stale"; ids: number[] }
  /** These objects still read chunks retired overdueAfterMs ago, which are overdue from now on. */
  | { type: "overdue"; ids: number[] }
  /** A tree's root is resident. */
  | { type: "root"; tree: number }
  /** The priorities were computed again. */
  | { type: "ranked" };

/** Counts of a LodPageTable's chunks and slots. */
export interface LodPageStats {
  /** Slots in the pool, one chunk each. */
  slots: number;
  /** Slots that hold no chunk. */
  free: number;
  /** Chunks in a slot and available to new cuts. */
  resident: number;
  /**
   * Chunks being removed that still hold a slot, because a live object reads them or the worker has
   * not confirmed the removal.
   */
  retiring: number;
  /**
   * Retiring chunks that live objects have read for longer than overdueAfterMs, 2 seconds by
   * default. Their slots stay taken until those objects are released.
   */
  overdue: number;
  /** Decoded chunks waiting for a free slot. */
  staged: number;
  /** Chunks being fetched or decoded. */
  loading: number;
  /** Chunks that should be in the pool but are neither loaded nor loading. */
  wanted: number;
  /** Chunks that should be in the pool but whose latest load failed. */
  failing: number;
  /** Chunks that failed to load for good and are not tried again. */
  dead: number;
  /**
   * Trees that were asked for but cannot be drawn, since the pool has no slot for their root chunk.
   */
  rootless: number;
  /** Slots of removed trees that live objects still read. */
  held: number;
  /** Live objects with a claim on the chunks they read or want. */
  claims: number;
  /** Loads started so far. */
  loads: number;
  /** Loads that failed so far. */
  failures: number;
  /** Chunks removed so far to make room for others. */
  retired: number;
}

/** One chunk of a table, as its snapshot lists it. */
export interface LodPageEntry {
  tree: number;
  /** The chunk's index in its tree. */
  chunk: number;
  /** The chunk's stage, such as "loading" or "resident". */
  state: LodPageState;
  /** Its slot in the pool, or -1 while it holds none. */
  slot: number;
  /**
   * How much the chunk is needed, as of the last planning step. Higher ones load first and stay
   * longer. It is the highest that any live object gives the chunk, or Infinity for the root of a
   * tree that is asked for or drawn.
   */
  priority: number;
  /** The number of live objects that read it. */
  readers: number;
  /** Whether a list that still reads it keeps its slot from the pool. */
  overdue: boolean;
}

interface Page {
  tree: number;
  chunk: number;
  state: LodPageState;
  slot: number;
  // The highest priority of a live claim, Infinity for a root that is wanted,
  // and LEFT for one that only stays while there is room
  priority: number;
  // The rebuild that last gave it a priority
  needed: number;
  // In the set that should be resident, as of the last ranking
  wanted: boolean;
  // Live objects whose lists read it, and those whose cuts found it missing
  readers: Set<number>;
  missers: Set<number>;
  // The token of its load, and of its hide
  token: number;
  // Whether the worker acknowledged the hide
  acked: boolean;
  failures: number;
  retryAt: number;
  // Its load failed for good: it stays absent
  dead: boolean;
  // Of a removed tree: it only waits for its lists
  gone: boolean;
  // When a list that still reads it makes it overdue, once it is retiring, and whether one did
  overdueAt: number;
  overdue: boolean;
}

interface Tree {
  chunks: number;
  // Whether its root is asked for, by a viewpoint or ahead of one
  asked: boolean;
  // How far the viewpoint that last asked was, until the root is here, and
  // the order trees were added in: what ranks the roots that are still to come
  distance: number;
  order: number;
}

interface Claim {
  claim: LodClaim;
  // The slot of each chunk its list reads, when the cut landed
  slots: Map<number, number>;
  stale: boolean;
}

const READ = 1;
const MISSING = 2;
// The priority of a root that nothing asks for or draws, below every claim's
const LEFT = 1e-300;
// Chunks per tree in a page's key, far above any tree's
const KEY = 2 ** 24;

// An option that counts slots or chunks
function whole(name: string, value: number, least: number) {
  if (!(Number.isInteger(value) && value >= least)) {
    throw new Error(
      `LodPageTable: ${name} must be a whole number of at least ${least}, and is ${value}`,
    );
  }
}

// An option that is a time or a factor, which may be Infinity
function atLeast(name: string, value: number, least: number) {
  if (!(value >= least)) {
    throw new Error(
      `LodPageTable: ${name} must be a number of at least ${least}, and is ${value}`,
    );
  }
}

/**
 * The page table of a pool of slots, as one state machine with no waiting
 * inside: where every chunk is, the slot it holds, which live objects read or
 * want it, its priority, and when a failed load may be tried again. It reads
 * no node and no splat.
 *
 * Its state changes only through apply, which takes what happened outside and
 * returns what to do about it. Results of loads and acknowledgements of the
 * worker carry the token they were asked for with, and one whose token is no
 * longer current changes nothing.
 *
 * - A chunk's priority is the highest over the live claims, computed again by
 *   the next step after a cut or a release, and above every claim for the
 *   root of a tree that is asked for or that a live list reads.
 * - The root of any other tree keeps its slot, or goes on loading, for as long
 *   as the claims leave room for it. The one needed longest ago goes first,
 *   and it is not loaded again until its tree is asked for.
 * - Among roots, one that has a slot or is on its way keeps its place. The
 *   others come nearest first, by the distance of the viewpoint that last
 *   asked for a cut of their tree, and then in the order they were added.
 * - The chunks that should be resident are the highest priorities, as many as
 *   the slots less the reserve.
 * - A slot is written only when it is free, and a chunk a live list reads keeps
 *   its slot.
 * - A chunk whose load failed for good is not loaded again and takes no place
 *   among those that should be resident, so the rest go on without it.
 * - A retired chunk that a list still reads after overdueAfterMs is overdue: its slot
 *   no longer counts as coming free, and one chunk fewer should be resident,
 *   so the rest of the pool goes on as a smaller one.
 */
export class LodPageTable {
  /** A claim flag: the object's list reads the chunk. */
  static readonly READ = READ;
  /** A claim flag: the cut wanted the chunk and it was not resident. */
  static readonly MISSING = MISSING;

  /** The pool's slots, a chunk each. */
  readonly slots: number;
  /** Slots kept free for chunks to arrive in, at most half the slots. */
  readonly reserve: number;
  /** The most chunks loading at once. */
  readonly window: number;
  /** The most staged chunks given slots in one step. */
  readonly placeLimit: number;
  /** The factor by which a chunk that is not absent outranks an absent one. */
  readonly hysteresis: number;
  /** The wait before a failed chunk's next try, in milliseconds, doubled per failure in a row. */
  readonly retryDelayMs: number;
  /** The longest wait between tries, in milliseconds. */
  readonly maxRetryDelayMs: number;
  /** How long a retired chunk that a list still reads counts as coming free, in milliseconds. */
  readonly overdueAfterMs: number;

  private pages = new Map<number, Page>();
  private trees = new Map<number, Tree>();
  private claims = new Map<number, Claim>();
  private free: number[] = [];
  // Removed trees whose worker has not acknowledged the drop, by token
  private dropping = new Map<number, number>();
  private dirty = false;
  private stepWanted = false;
  private clock = 0;
  private nextToken = 1;
  private nextOrder = 0;
  private counts = { loads: 0, failures: 0, retired: 0 };

  /** Makes a table of free slots. */
  constructor({
    slots,
    reserve,
    window = 6,
    placeLimit = 8,
    hysteresis = 1.5,
    retryDelayMs = 1000,
    maxRetryDelayMs = 8000,
    overdueAfterMs = 2000,
  }: LodPageTableOptions) {
    if (!(slots >= 1)) {
      throw new Error("LodPageTable: a pool needs at least one slot");
    }
    whole("slots", slots, 1);
    if (reserve !== undefined) {
      whole("reserve", reserve, 0);
    }
    whole("window", window, 1);
    whole("placeLimit", placeLimit, 1);
    atLeast("hysteresis", hysteresis, 1);
    atLeast("retryDelayMs", retryDelayMs, 0);
    atLeast("maxRetryDelayMs", maxRetryDelayMs, 0);
    atLeast("overdueAfterMs", overdueAfterMs, 0);
    this.slots = slots;
    // A pool of few slots keeps most of them for chunks
    this.reserve =
      reserve === undefined
        ? Math.min(8, Math.floor((slots - 1) / 2))
        : Math.min(reserve, slots - 1);
    this.window = window;
    this.placeLimit = placeLimit;
    this.hysteresis = hysteresis;
    this.retryDelayMs = retryDelayMs;
    this.maxRetryDelayMs = maxRetryDelayMs;
    this.overdueAfterMs = overdueAfterMs;
    for (let slot = slots - 1; slot >= 0; slot -= 1) {
      this.free.push(slot);
    }
  }

  /** A chunk's state. */
  stateOf(tree: number, chunk: number): LodPageState {
    return this.pages.get(tree * KEY + chunk)?.state ?? "absent";
  }

  /** The slot of a chunk that is resident or retiring. */
  slotOf(tree: number, chunk: number): number | undefined {
    const page = this.pages.get(tree * KEY + chunk);
    return page && page.slot >= 0 ? page.slot : undefined;
  }

  /** A chunk's priority, as of the last step. */
  priorityOf(tree: number, chunk: number): number {
    return this.pages.get(tree * KEY + chunk)?.priority ?? 0;
  }

  /** The loads of a chunk that failed in a row, 0 once one succeeded. */
  failuresOf(tree: number, chunk: number): number {
    return this.pages.get(tree * KEY + chunk)?.failures ?? 0;
  }

  /** Whether a chunk's load failed for good, so it is not loaded again. */
  isDead(tree: number, chunk: number): boolean {
    return this.pages.get(tree * KEY + chunk)?.dead ?? false;
  }

  /** The live lists that read a chunk. */
  holdsOf(tree: number, chunk: number): number {
    return this.pages.get(tree * KEY + chunk)?.readers.size ?? 0;
  }

  /** Whether an object is out of date. An object that was released is not. */
  isStale(id: number): boolean {
    return this.claims.get(id)?.stale ?? false;
  }

  /** Whether an object's claim is live. */
  hasClaim(id: number): boolean {
    return this.claims.has(id);
  }

  /** Whether a tree is in the table. */
  hasTree(tree: number): boolean {
    return this.trees.has(tree);
  }

  /**
   * Each tree's chunks that have a priority, from the lowest to the highest,
   * as of the last step.
   */
  ranked(): Map<number, number[]> {
    const pages: Page[] = [];
    for (const page of this.pages.values()) {
      if (page.priority > 0 && !page.gone) {
        pages.push(page);
      }
    }
    pages.sort((a, b) => a.priority - b.priority || b.chunk - a.chunk);
    const trees = new Map<number, number[]>();
    for (const { tree, chunk } of pages) {
      let chunks = trees.get(tree);
      if (!chunks) {
        chunks = [];
        trees.set(tree, chunks);
      }
      chunks.push(chunk);
    }
    return trees;
  }

  /**
   * Takes what happened and returns what to do, in order.
   *
   * @return The effects, which the caller carries out before the next event.
   */
  apply(event: LodPageEvent): LodPageEffect[] {
    const effects: LodPageEffect[] = [];
    switch (event.type) {
      case "addTree":
        if (this.trees.has(event.tree)) {
          throw new Error(`LodPageTable: tree ${event.tree} was added twice`);
        }
        this.trees.set(event.tree, {
          chunks: event.chunks,
          asked: false,
          distance: Infinity,
          order: this.nextOrder++,
        });
        this.changed(effects);
        break;
      case "removeTree":
        this.removeTree(event.tree, effects, true);
        break;
      case "want":
        event.trees.forEach((id, i) => {
          const tree = this.trees.get(id);
          // A root that never comes is not asked for
          if (!tree || this.isDead(id, 0)) {
            return;
          }
          if (!tree.asked) {
            tree.asked = true;
            this.changed(effects);
          }
          if (this.stateOf(id, 0) === "resident") {
            return;
          }
          const distance = event.distances?.[i];
          if (distance !== undefined && distance !== tree.distance) {
            tree.distance = distance;
            this.wantStep(effects);
          }
        });
        break;
      case "unwant":
        for (const id of event.trees) {
          const tree = this.trees.get(id);
          if (tree?.asked) {
            tree.asked = false;
            tree.distance = Infinity;
            this.changed(effects);
          }
        }
        break;
      case "cut":
        this.cut(event.claims, effects);
        break;
      case "release":
        this.release(event.id, effects);
        break;
      case "loaded": {
        const page = this.pages.get(event.tree * KEY + event.chunk);
        if (page?.state === "loading" && this.current(page, event.token)) {
          page.state = "staged";
          page.failures = 0;
          page.retryAt = 0;
          effects.push({
            type: "stage",
            tree: event.tree,
            chunk: event.chunk,
            token: event.token,
          });
          this.wantStep(effects);
        }
        break;
      }
      case "failed": {
        const page = this.pages.get(event.tree * KEY + event.chunk);
        if (page?.state === "loading" && this.current(page, event.token)) {
          page.state = "absent";
          page.failures += 1;
          page.dead = event.final === true;
          page.retryAt = page.dead
            ? 0
            : event.now +
              Math.min(
                this.retryDelayMs * 2 ** (page.failures - 1),
                this.maxRetryDelayMs,
              );
          this.counts.failures += 1;
          this.wantStep(effects);
        }
        break;
      }
      case "hidden": {
        const page = this.pages.get(event.tree * KEY + event.chunk);
        if (page?.state === "retiring" && this.current(page, event.token)) {
          page.acked = true;
          this.wantStep(effects);
        }
        break;
      }
      case "dropped":
        if (this.dropping.get(event.tree) === event.token) {
          this.dropping.delete(event.tree);
          for (const page of this.pages.values()) {
            if (page.tree === event.tree && page.gone) {
              page.acked = true;
            }
          }
          this.wantStep(effects);
        }
        break;
      case "step":
        this.step(event.now, effects);
        break;
      case "reset":
        for (const tree of [...this.trees.keys()]) {
          this.removeTree(tree, effects, false);
        }
        // No worker is left to answer
        this.dropping.clear();
        for (const page of this.pages.values()) {
          page.acked = true;
        }
        this.wantStep(effects);
        break;
    }
    return effects;
  }

  /**
   * Lists the chunks that are in a slot, on their way to one or wanted, for
   * tools that draw a pool. The list is a copy.
   */
  snapshot(): LodPageEntry[] {
    const entries: LodPageEntry[] = [];
    for (const page of this.pages.values()) {
      if (page.state !== "absent" || page.wanted) {
        entries.push({
          tree: page.tree,
          chunk: page.chunk,
          state: page.state,
          slot: page.slot,
          priority: page.priority,
          readers: page.readers.size,
          overdue: page.overdue,
        });
      }
    }
    return entries;
  }

  /** Counts of chunks and slots. */
  stats(): LodPageStats {
    const stats: LodPageStats = {
      slots: this.slots,
      free: this.free.length,
      resident: 0,
      retiring: 0,
      overdue: 0,
      staged: 0,
      loading: 0,
      wanted: 0,
      failing: 0,
      dead: 0,
      rootless: 0,
      held: 0,
      claims: this.claims.size,
      ...this.counts,
    };
    for (const page of this.pages.values()) {
      if (page.gone) {
        stats.held += 1;
      } else if (page.state === "absent") {
        stats.wanted += page.wanted ? 1 : 0;
      } else {
        stats[page.state] += 1;
      }
      stats.overdue += page.overdue ? 1 : 0;
      stats.failing += page.failures > 0 && page.wanted ? 1 : 0;
      stats.dead += page.dead ? 1 : 0;
    }
    for (const [id, tree] of this.trees) {
      const root = this.pages.get(id * KEY);
      // A root that never comes waits for no slot
      stats.rootless +=
        tree.asked &&
        (!root || (root.state === "absent" && !root.wanted && !root.dead))
          ? 1
          : 0;
    }
    return stats;
  }

  /**
   * Checks what must always be true of the table: every slot is free or holds
   * exactly one resident or retiring chunk; chunks elsewhere hold no slot and
   * no list reads them; every hold is a live object's, of a chunk in the slot
   * it had when the object's cut landed; and no more than `window` chunks are
   * loading or staged.
   *
   * @return The first that is broken, or undefined.
   */
  invariants(): string | undefined {
    const used = new Set<number>();
    const use = (slot: number, what: string) => {
      if (!(slot >= 0 && slot < this.slots) || used.has(slot)) {
        return `slot ${slot} (${what}) is out of range or used twice`;
      }
      used.add(slot);
      return undefined;
    };
    let busy = 0;
    for (const page of this.pages.values()) {
      const name = `${page.tree}:${page.chunk}`;
      if (page.state === "resident" || page.state === "retiring") {
        const problem = use(page.slot, name);
        if (problem) {
          return problem;
        }
      } else if (page.slot !== -1 || page.readers.size !== 0) {
        return `${name} is ${page.state} with slot ${page.slot} and ${page.readers.size} lists`;
      }
      if (page.gone && page.state !== "retiring") {
        return `${name} of a removed tree is ${page.state}`;
      }
      if (page.dead && page.state !== "absent") {
        return `${name} is ${page.state} after its load failed for good`;
      }
      if (page.overdue && (page.state !== "retiring" || page.gone)) {
        return `${name} is overdue while ${page.gone ? "its tree is removed" : page.state}`;
      }
      if (!page.gone && !this.trees.has(page.tree)) {
        return `${name} belongs to no tree`;
      }
      for (const id of page.readers) {
        const claim = this.claims.get(id);
        if (!claim) {
          return `${name} is read by ${id}, which is not live`;
        }
        if (claim.slots.get(page.chunk) !== page.slot) {
          return `${name} moved from slot ${String(claim.slots.get(page.chunk))} to ${page.slot} under object ${id}`;
        }
      }
      for (const id of page.missers) {
        if (!this.claims.has(id)) {
          return `${name} is wanted by ${id}, which is not live`;
        }
      }
      busy += page.state === "loading" || page.state === "staged" ? 1 : 0;
    }
    for (const slot of this.free) {
      const problem = use(slot, "free");
      if (problem) {
        return problem;
      }
    }
    if (used.size !== this.slots) {
      return `${used.size} slots are accounted for, of ${this.slots}`;
    }
    for (const [id, { claim, slots }] of this.claims) {
      for (const chunk of slots.keys()) {
        const page = this.pages.get(claim.tree * KEY + chunk);
        if (!page?.readers.has(id)) {
          return `object ${id} reads ${claim.tree}:${chunk}, which does not hold it`;
        }
      }
    }
    return busy > this.window
      ? `${busy} chunks are loading or staged, past the window of ${this.window}`
      : undefined;
  }

  private wantStep(effects: LodPageEffect[]) {
    if (!this.stepWanted) {
      this.stepWanted = true;
      effects.push({ type: "schedule" });
    }
  }

  // The claims or the trees changed: the priorities are out of date
  private changed(effects: LodPageEffect[]) {
    this.dirty = true;
    this.wantStep(effects);
  }

  private page(tree: number, chunk: number): Page {
    const key = tree * KEY + chunk;
    let page = this.pages.get(key);
    if (!page) {
      page = {
        tree,
        chunk,
        state: "absent",
        slot: -1,
        priority: 0,
        needed: 0,
        wanted: false,
        readers: new Set(),
        missers: new Set(),
        token: 0,
        acked: false,
        failures: 0,
        retryAt: 0,
        dead: false,
        gone: false,
        overdueAt: Infinity,
        overdue: false,
      };
      this.pages.set(key, page);
    }
    return page;
  }

  private removeTree(tree: number, effects: LodPageEffect[], drop: boolean) {
    if (!this.trees.delete(tree)) {
      return;
    }
    let held = false;
    for (const [key, page] of this.pages) {
      if (page.tree !== tree) {
        continue;
      }
      page.missers.clear();
      page.priority = 0;
      page.wanted = false;
      if (page.state === "loading" || page.state === "staged") {
        effects.push({
          type: "abort",
          tree,
          chunk: page.chunk,
          token: page.token,
        });
      }
      if (page.state === "resident" || page.state === "retiring") {
        // Lists may still read it, and a cut in flight may yet return one that
        // does. A chunk the worker reads waits for the drop's answer, and one
        // it was told to hide for that hide's or the drop's.
        if (page.state === "resident") {
          page.token = 0;
          page.acked = false;
        }
        page.state = "retiring";
        page.gone = true;
        page.overdueAt = Infinity;
        page.overdue = false;
        held = true;
      } else {
        this.pages.delete(key);
      }
    }
    if (drop) {
      const token = this.nextToken++;
      if (held) {
        this.dropping.set(tree, token);
      }
      effects.push({ type: "drop", tree, token });
    }
    this.changed(effects);
  }

  private cut(claims: readonly LodClaim[], effects: LodPageEffect[]) {
    const stale: number[] = [];
    for (const claim of claims) {
      if (this.claims.has(claim.id)) {
        throw new Error(`LodPageTable: object ${claim.id} landed twice`);
      }
      const entry: Claim = { claim, slots: new Map(), stale: false };
      const live = this.trees.has(claim.tree);
      for (let i = 0; i < claim.chunks.length; i += 1) {
        const chunk = claim.chunks[i];
        const flags = claim.flags[i];
        if (flags & READ) {
          const page = this.pages.get(claim.tree * KEY + chunk);
          if (
            !page ||
            (page.state !== "resident" && page.state !== "retiring")
          ) {
            throw new Error(
              `LodPageTable: a list reads ${claim.tree}:${chunk}, which is ${page?.state ?? "absent"}`,
            );
          }
          page.readers.add(claim.id);
          entry.slots.set(chunk, page.slot);
          // Retired since the cut ran
          entry.stale ||= page.state === "retiring";
        } else if (flags & MISSING && live) {
          const page = this.page(claim.tree, chunk);
          page.missers.add(claim.id);
          // Arrived since the cut ran
          entry.stale ||= page.state === "resident";
        }
      }
      this.claims.set(claim.id, entry);
      if (entry.stale) {
        stale.push(claim.id);
      }
    }
    if (stale.length > 0) {
      effects.push({ type: "stale", ids: stale });
    }
    this.changed(effects);
  }

  private release(id: number, effects: LodPageEffect[]) {
    const entry = this.claims.get(id);
    if (!entry) {
      throw new Error(`LodPageTable: object ${id} is not live`);
    }
    const { claim } = entry;
    this.claims.delete(id);
    for (let i = 0; i < claim.chunks.length; i += 1) {
      const page = this.pages.get(claim.tree * KEY + claim.chunks[i]);
      page?.readers.delete(id);
      page?.missers.delete(id);
    }
    this.changed(effects);
  }

  // The priority of every chunk from the live claims, the roots that are
  // wanted above them, and those that only stay while there is room below
  private rebuild() {
    this.clock += 1;
    const drawn = new Set<number>();
    for (const page of this.pages.values()) {
      page.priority = 0;
    }
    for (const { claim } of this.claims.values()) {
      if (!this.trees.has(claim.tree)) {
        continue;
      }
      drawn.add(claim.tree);
      for (let i = 0; i < claim.chunks.length; i += 1) {
        const priority = claim.priorities[i];
        if (priority > 0) {
          const page = this.page(claim.tree, claim.chunks[i]);
          if (priority > page.priority) {
            page.priority = priority;
          }
        }
      }
    }
    for (const [id, tree] of this.trees) {
      if (this.wantsRoot(tree, drawn.has(id))) {
        this.page(id, 0).priority = Infinity;
      } else {
        const root = this.pages.get(id * KEY);
        if (root && root.state !== "absent") {
          root.priority = LEFT;
        }
      }
    }
    for (const page of this.pages.values()) {
      if (page.priority > LEFT) {
        page.needed = this.clock;
      }
    }
    this.dirty = false;
  }

  private effective(page: Page) {
    return page.state === "absent"
      ? page.priority
      : page.priority * this.hysteresis;
  }

  // Below zero when a ranks before b: roots, then the higher priority, then a
  // chunk that is held, then the one needed most recently. Among roots, one
  // that is held keeps its place, so roots do not swap as a camera moves in a
  // pool of fewer slots than trees; then the nearest to a viewpoint, then the
  // first added.
  private order(a: Page, b: Page) {
    const [ea, eb] = [this.effective(a), this.effective(b)];
    if (ea !== eb) {
      return eb - ea;
    }
    const [ha, hb] = [a.state !== "absent", b.state !== "absent"];
    if (ha !== hb) {
      return ha ? -1 : 1;
    }
    if (ea === Infinity) {
      const [ta, tb] = [this.trees.get(a.tree)!, this.trees.get(b.tree)!];
      return ta.distance !== tb.distance
        ? ta.distance - tb.distance
        : ta.order - tb.order;
    }
    return b.needed - a.needed || a.tree - b.tree || a.chunk - b.chunk;
  }

  // The chunks that should be resident, highest rank first; marks each page's
  // `wanted`. The slots that lists of removed trees hold, and the overdue
  // ones, are not there to fill, and a chunk that never loads takes no place,
  // nor does a root that nothing wants once it has left the pool.
  private rank(): Page[] {
    const ranked: Page[] = [];
    let lost = 0;
    for (const page of this.pages.values()) {
      page.wanted = false;
      lost += page.gone || page.overdue ? 1 : 0;
      const loads = page.priority > (page.state === "absent" ? LEFT : 0);
      if (!page.gone && loads && this.loads(page)) {
        ranked.push(page);
      }
    }
    ranked.sort((a, b) => this.order(a, b));
    let room = Math.max(0, this.slots - this.reserve - lost);
    let count = 0;
    for (
      ;
      count < ranked.length && this.fits(ranked[count], count < room);
      count += 1
    ) {
      // An overdue chunk that is wanted again is read from the slot it kept
      room += ranked[count].overdue ? 1 : 0;
    }
    ranked.length = count;
    for (const page of ranked) {
      page.wanted = true;
    }
    return ranked;
  }

  // Retiring chunks that a live list still reads once their time is up are
  // overdue. Returns when the next one's time is up.
  private expire(now: number, effects: LodPageEffect[]): number {
    let next = Infinity;
    const ids = new Set<number>();
    for (const page of this.pages.values()) {
      if (page.state !== "retiring" || page.gone) {
        continue;
      }
      // Released since: its slot is coming free again
      if (this.holds(page) === 0) {
        page.overdue = false;
        continue;
      }
      if (page.overdue) {
        continue;
      }
      if (this.isOverdue(page, now)) {
        page.overdue = true;
        page.readers.forEach((id) => ids.add(id));
      } else if (page.overdueAt > now) {
        next = Math.min(next, page.overdueAt);
      }
    }
    if (ids.size > 0) {
      effects.push({ type: "overdue", ids: [...ids] });
    }
    return next;
  }

  // Marks the live objects of a set stale
  private markStale(ids: Set<number>, stale: Set<number>) {
    for (const id of ids) {
      const entry = this.claims.get(id);
      if (entry && !entry.stale) {
        entry.stale = true;
        stale.add(id);
      }
    }
  }

  // A chunk the worker can read, again or for the first time: the cuts that missed it are stale
  private arrived(page: Page, stale: Set<number>, effects: LodPageEffect[]) {
    this.markStale(page.missers, stale);
    page.missers.clear();
    if (page.chunk === 0) {
      this.trees.get(page.tree)!.distance = Infinity;
      effects.push({ type: "root", tree: page.tree });
    }
  }

  private step(now: number, effects: LodPageEffect[]) {
    this.stepWanted = false;
    if (this.dirty) {
      this.rebuild();
      effects.push({ type: "ranked" });
    }
    const stale = new Set<number>();

    // The slots of removed trees come free first, since each makes room in the set
    this.leave(true, effects);
    let wake = this.expire(now, effects);
    const ranked = this.rank();
    // Retiring chunks that are wanted again are read again, from the slots they kept
    for (const page of ranked) {
      if (page.state === "retiring") {
        page.state = "resident";
        page.overdueAt = Infinity;
        page.overdue = false;
        // The answer to its hide, if it is still to come, is no longer about it
        page.token = 0;
        effects.push({ type: "show", tree: page.tree, chunk: page.chunk });
        this.arrived(page, stale, effects);
      }
    }
    let emptied = this.leave(false, effects);

    // Staged chunks take free slots: uploaded first, then told to the worker
    let placed = 0;
    let waiting = 0;
    for (const page of ranked) {
      if (page.state !== "staged") {
        continue;
      }
      if (placed === this.placeLimit || this.free.length === 0) {
        waiting += 1;
        continue;
      }
      page.slot = this.free.pop()!;
      page.state = "resident";
      placed += 1;
      effects.push(...this.placing(page.tree, page.chunk, page.slot));
      this.arrived(page, stale, effects);
    }
    if (waiting > 0 && this.free.length > 0) {
      effects.push({ type: "later" });
    }

    // The lowest chunks outside the set are retired, to keep the reserve free
    // or coming free. The slot of an overdue chunk is not coming, nor that of a
    // removed tree's chunk while a list reads it.
    let coming = this.free.length;
    const outside: Page[] = [];
    for (const page of this.pages.values()) {
      if (page.state === "retiring") {
        coming += page.overdue || (page.gone && this.holds(page) > 0) ? 0 : 1;
      } else if (page.state === "resident" && !page.wanted) {
        outside.push(page);
      }
    }
    const short = this.reserve + waiting - coming;
    if (short > 0 && outside.length > 0) {
      outside.sort((a, b) => this.order(b, a));
      for (const page of outside.slice(0, short)) {
        page.state = "retiring";
        page.token = this.nextToken++;
        page.acked = false;
        page.overdueAt = now + this.overdueAfterMs;
        if (this.holds(page) > 0) {
          wake = Math.min(wake, page.overdueAt);
        }
        this.counts.retired += 1;
        effects.push({
          type: "hide",
          tree: page.tree,
          chunk: page.chunk,
          token: page.token,
        });
        this.markStale(page.readers, stale);
      }
    }

    // Loads of chunks outside the set stop, and absent chunks of the set load, a window at a time
    let busy = 0;
    for (const page of this.pages.values()) {
      if (page.state !== "loading" && page.state !== "staged") {
        continue;
      }
      if (page.wanted) {
        busy += 1;
        continue;
      }
      effects.push({
        type: "abort",
        tree: page.tree,
        chunk: page.chunk,
        token: page.token,
      });
      page.state = "absent";
      emptied = true;
    }
    for (const page of ranked) {
      if (page.state !== "absent") {
        continue;
      }
      if (page.retryAt > now) {
        wake = Math.min(wake, page.retryAt);
      } else if (busy < this.window) {
        busy += 1;
        page.state = "loading";
        page.token = this.nextToken++;
        this.counts.loads += 1;
        effects.push({
          type: "load",
          tree: page.tree,
          chunk: page.chunk,
          token: page.token,
        });
      }
    }
    if (wake < Infinity) {
      effects.push({ type: "wake", at: wake });
    }

    // Chunks nothing asks for are forgotten, but for those that never load
    for (const [key, page] of this.pages) {
      if (
        page.state === "absent" &&
        page.priority <= LEFT &&
        page.missers.size === 0 &&
        page.retryAt <= now &&
        !page.dead
      ) {
        this.pages.delete(key);
      }
    }
    if (stale.size > 0) {
      effects.push({ type: "stale", ids: [...stale] });
    }
    // A chunk that left ranks lower now that it is absent, so one that is
    // overdue may be the next in line, and be shown again
    if (emptied) {
      for (const page of this.pages.values()) {
        if (page.overdue && page.priority > 0) {
          this.wantStep(effects);
          break;
        }
      }
    }
  }

  // Retiring chunks that no live list reads and the worker has let go of leave
  // their slots. Returns whether any did.
  private leave(gone: boolean, effects: LodPageEffect[]): boolean {
    let left = false;
    for (const [key, page] of this.pages) {
      if (
        page.state !== "retiring" ||
        page.gone !== gone ||
        this.holds(page) > 0 ||
        !this.released(page)
      ) {
        continue;
      }
      if (!gone) {
        effects.push({ type: "forget", tree: page.tree, chunk: page.chunk });
      }
      left = true;
      this.free.push(page.slot);
      page.slot = -1;
      page.state = "absent";
      page.overdueAt = Infinity;
      page.overdue = false;
      if (gone) {
        this.pages.delete(key);
      }
    }
    return left;
  }

  // The rules, one method each, so a subclass can break one

  /**
   * @internal Whether the worker has let go of a retiring chunk: it
   * acknowledged the hide, or the drop of a removed tree
   */
  protected released(page: { acked: boolean }): boolean {
    return page.acked;
  }

  /** @internal The live lists that read a chunk */
  protected holds(page: { readers: Set<number> }): number {
    return page.readers.size;
  }

  /** @internal Whether a chunk may be loaded: not one whose load failed for good */
  protected loads(page: { dead: boolean }): boolean {
    return !page.dead;
  }

  /**
   * @internal Whether the next chunk of the ranking should be resident: while
   * there is room, and past that one that is overdue, which is in a slot
   * already
   */
  protected fits(page: { overdue: boolean }, room: boolean): boolean {
    return room || page.overdue;
  }

  /**
   * @internal Whether a tree's root comes before every claim: while a
   * viewpoint asks for the tree or a live list reads it
   */
  protected wantsRoot(tree: { asked: boolean }, drawn: boolean): boolean {
    return tree.asked || drawn;
  }

  /**
   * @internal Whether a retiring chunk that a list still reads has been read
   * for long enough to be overdue
   */
  protected isOverdue(page: { overdueAt: number }, now: number): boolean {
    return now >= page.overdueAt;
  }

  /** @internal Whether a result's token is the one its chunk was last asked with */
  protected current(page: { token: number }, token: number): boolean {
    return page.token === token;
  }

  /** @internal A staged chunk takes a slot: uploaded first, then told to the worker */
  protected placing(
    tree: number,
    chunk: number,
    slot: number,
  ): LodPageEffect[] {
    return [
      { type: "upload", tree, chunk, slot },
      { type: "tell", tree, chunk, slot },
    ];
  }
}
