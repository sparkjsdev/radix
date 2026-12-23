// The cone foveation follows Spark's lod_tree.rs
import { LodNodes } from "./LodNodes.js";

/** A point or direction as [x, y, z]. */
export type LodPoint = readonly [number, number, number];

/**
 * Cone foveation, with Spark's names: nodes off the view direction count as
 * smaller, so they refine less. Angles are full widths in degrees, up to 360.
 */
export interface LodFoveation {
  /**
   * The cone around the view direction with full detail.
   *
   * @default 90
   */
  coneFov0: number;
  /**
   * The cone at whose edge the factor reaches coneFoveate.
   *
   * @default 120
   */
  coneFov: number;
  /**
   * The factor on a node's size at coneFov's edge and everywhere outside it,
   * from 0 to 1, where 1 turns foveation off.
   *
   * @default 0.4
   */
  coneFoveate: number;
}

/** One instance of a tree as a cut sees it, with the viewpoint in the tree's frame. */
export interface LodCutTree {
  /**
   * The LodNodes words: one array for a whole tree, or one per chunk of 65,536
   * nodes, undefined for a chunk that is not resident.
   */
  chunks: readonly (Uint32Array | undefined)[];
  /** The same words as floats, when the caller keeps them, which saves a lookup per chunk. */
  floats?: readonly (Float32Array | undefined)[];
  /**
   * For a chunked tree, each chunk's slot in the pool, which makes the list's
   * entries positions in the pool. Without it the tree is whole, and the
   * entries are its nodes.
   */
  slots?: ArrayLike<number>;
  /** The viewpoint, in the tree's frame. */
  origin: LodPoint;
  /** The unit view direction, in the tree's frame. */
  facing: LodPoint;
  /**
   * What a node's size over its distance is multiplied by: at a product of 1
   * or below the node is fine as it is.
   */
  scale: number;
  /**
   * Whether the camera is orthographic, so a node's size is not divided by its
   * distance, and there is no foveation: neither would show in the picture.
   *
   * @default false
   */
  ortho?: boolean;
  /** Foveation for this instance, overriding the call's. */
  foveation?: Partial<LodFoveation>;
}

/** Options of LodCut.select. */
export interface LodCutOptions {
  /**
   * The most nodes selected over all the trees, or one per tree if that is more.
   *
   * @default Infinity
   */
  budget?: number;
  /** Foveation settings. Unset ones come from LodCut.DEFAULT_FOVEATION. */
  foveation?: Partial<LodFoveation>;
  /**
   * Whether the budget is expected to stop the refinement, as the last cut of
   * the view did. It only saves the linear pass: the result is the same.
   *
   * @default false
   */
  bound?: boolean;
}

/** One instance's part of a cut. Its arrays are the cut's own until the next select. */
export interface LodCutList {
  /** The selected nodes: positions in the pool for a chunked tree, else nodes. */
  indices: Uint32Array;
  /**
   * For a chunked tree, each chunk's priority: the highest of a node that was
   * refined into it, or wanted to be, and 0 for a chunk no node asked for.
   * Chunk 0 has the root's own.
   */
  priorities?: Float32Array;
  /** For a chunked tree, 1 for each chunk the list reads. */
  reads?: Uint8Array;
  /** Whether the tree's root chunk is not resident, so nothing is selected. */
  rootless: boolean;
}

/** What LodCut.select found. */
export interface LodCutResult {
  /** A list per tree, in the order given. */
  lists: LodCutList[];
  /** The number of nodes selected over all the trees. */
  selected: number;
  /** The number of nodes whose size was checked. */
  visited: number;
  /** Whether the budget stopped the refinement. */
  bound: boolean;
}

const DEFAULT_FOVEATION: Readonly<LodFoveation> = {
  coneFov0: 90,
  coneFov: 120,
  coneFoveate: 0.4,
};
// The traversals below write these as numbers: a bundler turns a module's
// constants into variables, which the hot loops would load again and again.
// 5 words per node (LodNodes.STRIDE), and chunks of 65,536 nodes: a node's
// chunk is index >>> 16, and its row there index & 0xffff
// A root with no size still gives chunk 0 a priority
const LEAST_PRIORITY = 1e-30;
// Buckets by the float32 exponent and top three mantissa bits of a priority above 1:
// eight per octave, found without a logarithm. 0x3f8 are those bits of 1
const BUCKETS = 0x7f8 - 0x3f8 + 2;
const NO_CHUNKS: readonly undefined[] = [];
const scratchBits = new Uint32Array(1);
const scratchFloat = new Float32Array(scratchBits.buffer);

const coneDot = (fov: number) =>
  Math.cos((0.5 * Math.min(Math.max(fov, 0), 360) * Math.PI) / 180);

// The factor at a cosine from the view direction: 1 within dot0, down to cone at dot1 and past it
function foveate(cos: number, dot0: number, dot1: number, cone: number) {
  if (cos >= dot0) {
    return 1;
  }
  if (cos > dot1) {
    return cone + ((1 - cone) * (cos - dot1)) / (dot0 - dot1);
  }
  return cone;
}

const floatsOf = new WeakMap<Uint32Array, Float32Array>();
function floatView(words: Uint32Array) {
  let floats = floatsOf.get(words);
  if (!floats) {
    floats = new Float32Array(words.buffer, words.byteOffset, words.length);
    floatsOf.set(words, floats);
  }
  return floats;
}

// A growable list of indices
class IndexList {
  values = new Uint32Array(4096);
  count = 0;

  push(value: number) {
    if (this.count === this.values.length) {
      const grown = new Uint32Array(this.count * 2);
      grown.set(this.values);
      this.values = grown;
    }
    this.values[this.count++] = value;
  }

  // Room for more values, which the caller writes from count on
  room(more: number) {
    if (this.count + more > this.values.length) {
      const grown = new Uint32Array(
        Math.max(this.values.length * 2, this.count + more),
      );
      grown.set(this.values.subarray(0, this.count));
      this.values = grown;
    }
    return this.values;
  }
}

// One instance's state for a cut, kept between cuts
class Tree {
  words: readonly (Uint32Array | undefined)[] = [];
  floats: readonly (Float32Array | undefined)[] = [];
  private ownFloats: (Float32Array | undefined)[] = [];
  slots?: ArrayLike<number>;
  // A whole tree is one chunk of any size: every index shifts to 0
  shift = 31;
  ox = 0;
  oy = 0;
  oz = 0;
  fx = 0;
  fy = 0;
  fz = 0;
  dot0 = 1;
  dot1 = 1;
  cone = 1;
  // Whether the factor is 1 everywhere
  flat = true;
  scale = 1;
  ortho = false;
  rootless = false;
  readonly out = new IndexList();
  priority = new Float32Array(1);
  reads = new Uint8Array(1);

  set(tree: LodCutTree, foveation: LodFoveation) {
    const { chunks, slots } = tree;
    this.words = chunks;
    if (tree.floats) {
      this.floats = tree.floats;
    } else {
      const floats = this.ownFloats;
      floats.length = chunks.length;
      for (let c = 0; c < chunks.length; c += 1) {
        const words = chunks[c];
        floats[c] = words && floatView(words);
      }
      this.floats = floats;
    }
    this.slots = slots;
    this.shift = slots ? 16 : 31;
    [this.ox, this.oy, this.oz] = tree.origin;
    [this.fx, this.fy, this.fz] = tree.facing;
    const { coneFov0, coneFov, coneFoveate } = {
      ...foveation,
      ...tree.foveation,
    };
    this.dot0 = coneDot(coneFov0);
    this.dot1 = Math.min(coneDot(coneFov), this.dot0);
    this.cone = Math.min(Math.max(coneFoveate, 0), 1);
    this.ortho = tree.ortho === true;
    // An orthographic view has no eye to measure an angle from
    this.flat = this.cone === 1 || this.ortho;
    this.scale = tree.scale;
    this.rootless = false;
    this.out.count = 0;
    if (slots) {
      if (this.priority.length !== chunks.length) {
        this.priority = new Float32Array(chunks.length);
        this.reads = new Uint8Array(chunks.length);
      } else {
        this.priority.fill(0);
        this.reads.fill(0);
      }
    }
  }

  // Lets go of the tree's nodes, which a cut's lists do not read: a tree
  // removed since would stay in memory for as long as this state held them
  forget() {
    this.words = NO_CHUNKS;
    this.floats = NO_CHUNKS;
    this.ownFloats.length = 0;
    this.slots = undefined;
  }

  // The error of the node at word o of a chunk
  error(w: Uint32Array, f: Float32Array, o: number, expHalf: Float32Array) {
    const x = f[o] - this.ox;
    const y = f[o + 1] - this.oy;
    const z = f[o + 2] - this.oz;
    const d = Math.sqrt(Math.max(x * x + y * y + z * z, 1e-12));
    const factor = this.flat
      ? 1
      : foveate(
          (this.fx * x + this.fy * y + this.fz * z) / d,
          this.dot0,
          this.dot1,
          this.cone,
        );
    return (
      (this.scale * expHalf[w[o + 3] >>> 16] * factor) / (this.ortho ? 1 : d)
    );
  }

  // Selects a node of a chunked tree: its place in the pool
  emit(index: number) {
    const c = index >>> 16;
    this.reads[c] = 1;
    this.out.push(this.slots![c] * 65536 + (index & 0xffff));
  }
}

// Nodes waiting to be refined, by bucket of priority (highest first, last in first out within one)
class BucketQueue {
  private nodes: Uint32Array[] = [];
  private priorities: Float32Array[] = [];
  private counts = new Uint32Array(BUCKETS);
  private top = -1;
  size = 0;
  // The entry peek found
  tree = 0;
  node = 0;
  priority = 0;

  clear() {
    this.counts.fill(0);
    this.top = -1;
    this.size = 0;
  }

  // priority is 1 or above, as a float32
  push(tree: number, node: number, priority: number) {
    scratchFloat[0] = priority;
    const bucket = Math.min((scratchBits[0] >>> 20) - 0x3f8, 0x401);
    const n = this.counts[bucket];
    let nodes = this.nodes[bucket];
    if (!nodes || 2 * n + 2 > nodes.length) {
      const grown = new Uint32Array(Math.max(64, 4 * n + 4));
      const grownPriorities = new Float32Array(grown.length / 2);
      if (nodes) {
        grown.set(nodes.subarray(0, 2 * n));
        grownPriorities.set(this.priorities[bucket].subarray(0, n));
      }
      nodes = this.nodes[bucket] = grown;
      this.priorities[bucket] = grownPriorities;
    }
    nodes[2 * n] = tree;
    nodes[2 * n + 1] = node;
    this.priorities[bucket][n] = priority;
    this.counts[bucket] = n + 1;
    this.size += 1;
    if (bucket > this.top) {
      this.top = bucket;
    }
  }

  // Sets tree, node and priority to the top entry's; size must be above 0
  peek() {
    while (this.counts[this.top] === 0) {
      this.top -= 1;
    }
    const at = this.counts[this.top] - 1;
    const nodes = this.nodes[this.top];
    this.tree = nodes[2 * at];
    this.node = nodes[2 * at + 1];
    this.priority = this.priorities[this.top][at];
  }

  pop() {
    this.counts[this.top] -= 1;
    this.size -= 1;
  }

  forEach(visit: (tree: number, node: number) => void) {
    for (let bucket = 0; bucket <= this.top; bucket += 1) {
      const nodes = this.nodes[bucket];
      for (let i = 0; i < this.counts[bucket]; i += 1) {
        visit(nodes[2 * i], nodes[2 * i + 1]);
      }
    }
  }
}

interface Run {
  // Nodes in the cut so far, the ones waiting included
  total: number;
  visited: number;
  bound: boolean;
  // The most children of a node that the linear pass left for a missing chunk
  blocked: number;
}

/**
 * Cuts through LoD trees: which nodes of each instance a view draws. A node's
 * error is its size over its distance, foveated, times its instance's scale;
 * at 1 or below the node is fine as it is. Its priority is its error, never
 * above its parent's, so priorities fall down a tree.
 *
 * A LodCut keeps its arrays between cuts, so a warm cut grows none of them.
 */
export class LodCut {
  /** Spark's cones: full detail within 90 degrees, 0.4 at 120, and here past it too. */
  static readonly DEFAULT_FOVEATION = DEFAULT_FOVEATION;

  private readonly states: Tree[] = [];
  private readonly queue = new BucketQueue();
  private stack = new Uint32Array(1024);
  private stackPriorities = new Float32Array(1024);
  // Each root's priority when it is to be refined, else 0
  private roots = new Float64Array(16);
  private readonly lists: LodCutList[] = [];

  /**
   * Selects a cut through each tree from one viewpoint. Without a budget, or
   * while it holds, every node above an error of 1 is refined. Once the budget
   * would be passed, the waiting node of highest priority is refined first,
   * until the budget is reached. A node whose children's chunks are not all
   * resident stays in the cut, and those chunks get its priority.
   *
   * @return The lists, which are valid until the next select.
   */
  select(
    trees: readonly LodCutTree[],
    { budget = Infinity, foveation, bound = false }: LodCutOptions = {},
  ): LodCutResult {
    const expHalf = LodNodes.expHalf();
    const fov = { ...DEFAULT_FOVEATION, ...foveation };
    const { states } = this;
    while (states.length < trees.length) {
      states.push(new Tree());
    }
    const reset = () => {
      for (let i = 0; i < trees.length; i += 1) {
        states[i].set(trees[i], fov);
      }
    };
    reset();
    let run: Run = { total: 0, visited: 0, bound: false, blocked: 0 };
    // The linear pass is for perspective cameras: an orthographic one takes the general pass
    const linear =
      (!bound || budget === Infinity) && !trees.some((tree) => tree.ortho);
    if (!linear || !this.linear(trees.length, budget, expHalf, run)) {
      if (linear) {
        reset();
        run = { total: 0, visited: 0, bound: false, blocked: 0 };
      }
      this.priorityFirst(trees.length, budget, expHalf, run);
    }

    const { lists } = this;
    lists.length = trees.length;
    let selected = 0;
    for (let i = 0; i < trees.length; i += 1) {
      const t = states[i];
      selected += t.out.count;
      lists[i] = {
        indices: t.out.values.subarray(0, t.out.count),
        priorities: t.slots ? t.priority : undefined,
        reads: t.slots ? t.reads : undefined,
        rootless: t.rootless,
      };
      t.forget();
    }
    return { lists, selected, visited: run.visited, bound: run.bound };
  }

  /**
   * The foveation factor at a cosine from the view direction: 1 within
   * coneFov0, down to coneFoveate at coneFov's edge and past it.
   */
  static foveationFactor(
    foveation: Partial<LodFoveation>,
    cos: number,
  ): number {
    const { coneFov0, coneFov, coneFoveate } = {
      ...DEFAULT_FOVEATION,
      ...foveation,
    };
    const dot0 = coneDot(coneFov0);
    return foveate(
      cos,
      dot0,
      Math.min(coneDot(coneFov), dot0),
      Math.min(Math.max(coneFoveate, 0), 1),
    );
  }

  /**
   * The scale at which a node is refined until it is about `pixels` across,
   * for a perspective camera.
   *
   * @param fov The camera's vertical field of view, in degrees.
   * @param height The viewport's height, in pixels.
   * @param [detail=1] A factor on every node's size.
   */
  static scaleFor(
    pixels: number,
    fov: number,
    height: number,
    detail = 1,
  ): number {
    return (detail * height) / (pixels * 2 * Math.tan((fov * Math.PI) / 360));
  }

  // Chunk 0's priority, and the root's when it is to be refined: else 0, the root taken or missing
  private enter(t: Tree, expHalf: Float32Array, run: Run): number {
    const w = t.words[0];
    if (!w) {
      t.rootless = true;
      return 0;
    }
    const priority = t.error(w, t.floats[0]!, 0, expHalf);
    if (t.slots) {
      // Also for an error that is not a number, as from a matrix with no inverse
      t.priority[0] = priority > LEAST_PRIORITY ? priority : LEAST_PRIORITY;
    }
    run.visited += 1;
    run.total += 1;
    if ((w[3] & 0xffff) === 0 || !(priority > 1)) {
      if (t.slots) {
        t.emit(0);
      } else {
        t.out.push(0);
      }
      return 0;
    }
    return priority;
  }

  // The cut of a budget that does not bind, a tree at a time and depth first,
  // for perspective cameras: the set and the chunk priorities that
  // priorityFirst gives, in less time, since the order only matters once the
  // budget stops the refinement. Returns false as soon as the cut passes the budget.
  private linear(
    count: number,
    budget: number,
    expHalf: Float32Array,
    run: Run,
  ): boolean {
    if (this.roots.length < count) {
      this.roots = new Float64Array(2 * count);
    }
    const { roots } = this;
    // Every root counts before any tree is refined, as in priorityFirst
    for (let ti = 0; ti < count; ti += 1) {
      roots[ti] = this.enter(this.states[ti], expHalf, run);
    }
    for (let ti = 0; ti < count; ti += 1) {
      const t = this.states[ti];
      const rootPriority = roots[ti];
      if (rootPriority === 0) {
        continue;
      }
      if (
        !(t.slots
          ? this.linearChunked(t, rootPriority, budget, expHalf, run)
          : t.flat
            ? this.linearWholeFlat(t, budget, expHalf, run)
            : this.linearWhole(t, budget, expHalf, run))
      ) {
        return false;
      }
    }
    // priorityFirst stops at a node whose children would pass the budget, also
    // one it would then leave for a missing chunk, and only it knows how full
    // the cut is at that node's turn: with room for any of them this pass stands
    return !(run.blocked > 0 && run.total + run.blocked - 1 > budget);
  }

  // Room on the stack for this many runs, each two words and a priority. Every
  // pass grows both arrays, since the next tree's pass may be another one.
  private grow(runs: number): Uint32Array<ArrayBuffer> {
    const stack = new Uint32Array(4 * runs);
    stack.set(this.stack);
    const priorities = new Float32Array(2 * runs);
    priorities.set(this.stackPriorities);
    this.stack = stack;
    this.stackPriorities = priorities;
    return stack;
  }

  // The stack holds runs of siblings, so a node is read once, when its run is
  // visited: its error, and with it the run of its own children
  private linearChunked(
    t: Tree,
    rootPriority: number,
    budget: number,
    expHalf: Float32Array,
    run: Run,
  ): boolean {
    const { words, floats, out, ox, oy, oz, fx, fy, fz, scale } = t;
    const { dot0, dot1, cone, flat, priority: chunkPriority, reads } = t;
    const slots = t.slots!;
    let { stack, stackPriorities } = this;
    let { total, visited, blocked } = run;
    let values = out.values;
    let n = out.count;
    // The root again, as a run of one
    let top = 1;
    stack[0] = 0;
    stack[1] = 1;
    stackPriorities[0] = rootPriority;
    while (top > 0) {
      top -= 1;
      const first = stack[2 * top];
      const count = stack[2 * top + 1];
      const above = stackPriorities[top];
      if (n + count > values.length) {
        out.count = n;
        values = out.room(count);
      }
      if (2 * (top + count) > stack.length) {
        stack = this.grow(top + count);
        stackPriorities = this.stackPriorities;
      }
      const firstChunk = first >>> 16;
      const lastChunk = (first + count - 1) >>> 16;
      for (let c = firstChunk, child = first; c <= lastChunk; c += 1) {
        const w = words[c]!;
        const f = floats[c]!;
        const end = Math.min(first + count, (c + 1) * 65536);
        // One slot lookup for the run of children in this chunk
        const base = slots[c] * 65536 - c * 65536;
        const before = n;
        for (let o = (child & 0xffff) * 5; child < end; child += 1, o += 5) {
          const packed = w[o + 3];
          const children = packed & 0xffff;
          if (children === 0) {
            values[n++] = base + child;
            continue;
          }
          const x = f[o] - ox;
          const y = f[o + 1] - oy;
          const z = f[o + 2] - oz;
          const d2 = Math.max(x * x + y * y + z * z, 1e-12);
          const s = scale * expHalf[packed >>> 16];
          // The foveation factor is at most 1, so this error is at most 1
          if (s * s <= d2) {
            values[n++] = base + child;
            continue;
          }
          const d = Math.sqrt(d2);
          const error = flat
            ? s / d
            : (s * foveate((fx * x + fy * y + fz * z) / d, dot0, dot1, cone)) /
              d;
          if (!(error > 1)) {
            values[n++] = base + child;
            continue;
          }
          // Its children's chunks get its priority, and must all be resident
          const priority = error < above ? error : above;
          const start = w[o + 4];
          const lastOf = (start + children - 1) >>> 16;
          let resident = true;
          for (let k = start >>> 16; k <= lastOf; k += 1) {
            if (priority > chunkPriority[k]) {
              chunkPriority[k] = priority;
            }
            resident &&= words[k] !== undefined;
          }
          if (!resident) {
            values[n++] = base + child;
            if (children > blocked) {
              blocked = children;
            }
            continue;
          }
          total += children - 1;
          visited += children;
          if (total > budget) {
            return false;
          }
          stack[2 * top] = start;
          stack[2 * top + 1] = children;
          stackPriorities[top] = priority;
          top += 1;
        }
        if (n > before) {
          reads[c] = 1;
        }
      }
    }
    out.count = n;
    run.total = total;
    run.visited = visited;
    run.blocked = blocked;
    return true;
  }

  // linear for a tree in one array, whose root is to be refined: it has no
  // chunk priorities, so a node far above the limit needs no error
  private linearWhole(
    t: Tree,
    budget: number,
    expHalf: Float32Array,
    run: Run,
  ): boolean {
    const w = t.words[0]!;
    const f = t.floats[0]!;
    const { ox, oy, oz, fx, fy, fz, dot0, dot1, cone, scale, out } = t;
    const least2 = cone * cone;
    let { stack } = this;
    let { total, visited } = run;
    let values = out.values;
    let n = out.count;
    let top = 0;
    let first = w[4];
    let count = w[3] & 0xffff;
    total += count - 1;
    visited += count;
    if (total > budget) {
      return false;
    }
    for (;;) {
      if (n + count > values.length) {
        out.count = n;
        values = out.room(count);
      }
      if (top + 2 * count > stack.length) {
        stack = this.grow(top / 2 + count);
      }
      const end = first + count;
      for (let child = first, o = first * 5; child < end; child += 1, o += 5) {
        const packed = w[o + 3];
        const children = packed & 0xffff;
        if (children !== 0) {
          const x = f[o] - ox;
          const y = f[o + 1] - oy;
          const z = f[o + 2] - oz;
          const d2 = Math.max(x * x + y * y + z * z, 1e-12);
          const s = scale * expHalf[packed >>> 16];
          const s2 = s * s;
          let refine = false;
          if (s2 > d2) {
            // Above the limit at the smallest factor: no direction needed
            if (s2 * least2 > d2) {
              refine = true;
            } else {
              const d = Math.sqrt(d2);
              const factor = foveate(
                (fx * x + fy * y + fz * z) / d,
                dot0,
                dot1,
                cone,
              );
              refine = s2 * factor * factor > d2;
            }
          }
          if (refine) {
            total += children - 1;
            visited += children;
            if (total > budget) {
              return false;
            }
            stack[top++] = w[o + 4];
            stack[top++] = children;
            continue;
          }
        }
        values[n++] = child;
      }
      if (top === 0) {
        out.count = n;
        run.total = total;
        run.visited = visited;
        return true;
      }
      count = stack[--top];
      first = stack[--top];
    }
  }

  // linearWhole without foveation, a loop of its own: one that also holds the
  // foveation is slower even where it takes none of it
  private linearWholeFlat(
    t: Tree,
    budget: number,
    expHalf: Float32Array,
    run: Run,
  ): boolean {
    const w = t.words[0]!;
    const f = t.floats[0]!;
    const { ox, oy, oz, scale, out } = t;
    let { stack } = this;
    let { total, visited } = run;
    let values = out.values;
    let n = out.count;
    let top = 0;
    let first = w[4];
    let count = w[3] & 0xffff;
    total += count - 1;
    visited += count;
    if (total > budget) {
      return false;
    }
    for (;;) {
      if (n + count > values.length) {
        out.count = n;
        values = out.room(count);
      }
      if (top + 2 * count > stack.length) {
        stack = this.grow(top / 2 + count);
      }
      const end = first + count;
      for (let child = first, o = first * 5; child < end; child += 1, o += 5) {
        const packed = w[o + 3];
        const children = packed & 0xffff;
        if (children !== 0) {
          const x = f[o] - ox;
          const y = f[o + 1] - oy;
          const z = f[o + 2] - oz;
          const s = scale * expHalf[packed >>> 16];
          if (s * s > Math.max(x * x + y * y + z * z, 1e-12)) {
            total += children - 1;
            visited += children;
            if (total > budget) {
              return false;
            }
            stack[top++] = w[o + 4];
            stack[top++] = children;
            continue;
          }
        }
        values[n++] = child;
      }
      if (top === 0) {
        out.count = n;
        run.total = total;
        run.visited = visited;
        return true;
      }
      count = stack[--top];
      first = stack[--top];
    }
  }

  // Refines the waiting node of highest priority, until it is 1 or below or the budget is reached
  private priorityFirst(
    count: number,
    budget: number,
    expHalf: Float32Array,
    run: Run,
  ) {
    const { states, queue } = this;
    queue.clear();
    for (let ti = 0; ti < count; ti += 1) {
      const priority = this.enter(states[ti], expHalf, run);
      if (priority > 0) {
        queue.push(ti, 0, priority);
      }
    }
    let { total, visited } = run;
    let bound = false;

    while (queue.size > 0) {
      queue.peek();
      const ti = queue.tree;
      const index = queue.node;
      const priority = queue.priority;
      const t = states[ti];
      const { words, floats, shift, out, slots } = t;
      const chunk = index >>> shift;
      const at = (index - chunk * 65536) * 5;
      const children = words[chunk]![at + 3] & 0xffff;
      if (total - 1 + children > budget) {
        bound = true;
        break;
      }
      queue.pop();
      const start = words[chunk]![at + 4];
      const firstChunk = start >>> shift;
      const lastChunk = (start + children - 1) >>> shift;
      if (slots) {
        let resident = true;
        for (let c = firstChunk; c <= lastChunk; c += 1) {
          if (priority > t.priority[c]) {
            t.priority[c] = priority;
          }
          resident &&= words[c] !== undefined;
        }
        if (!resident) {
          t.emit(index);
          continue;
        }
      }
      total += children - 1;
      visited += children;
      const { ox, oy, oz, fx, fy, fz, dot0, dot1, cone, flat, scale, ortho } =
        t;
      for (let c = firstChunk, child = start; c <= lastChunk; c += 1) {
        const w = words[c]!;
        const f = floats[c]!;
        const end = slots
          ? Math.min(start + children, (c + 1) * 65536)
          : start + children;
        const base = slots ? slots[c] * 65536 - c * 65536 : 0;
        let selected = false;
        for (let o = (child - c * 65536) * 5; child < end; child += 1, o += 5) {
          const packed = w[o + 3];
          if ((packed & 0xffff) === 0) {
            out.push(base + child);
            selected = true;
            continue;
          }
          const x = f[o] - ox;
          const y = f[o + 1] - oy;
          const z = f[o + 2] - oz;
          const d2 = Math.max(x * x + y * y + z * z, 1e-12);
          const s = scale * expHalf[packed >>> 16];
          const q2 = ortho ? 1 : d2;
          // The foveation factor is at most 1, so this error is at most 1
          if (s * s <= q2) {
            out.push(base + child);
            selected = true;
            continue;
          }
          let error: number;
          if (flat) {
            error = s / Math.sqrt(q2);
          } else {
            const d = Math.sqrt(d2);
            error =
              (s * foveate((fx * x + fy * y + fz * z) / d, dot0, dot1, cone)) /
              (ortho ? 1 : d);
          }
          // Its own error says whether it is refined, as in the linear passes.
          // Its priority is never above its parent's, so priorities fall down a tree.
          if (error > 1) {
            queue.push(ti, child, error < priority ? error : priority);
          } else {
            out.push(base + child);
            selected = true;
          }
        }
        if (selected && slots) {
          t.reads[c] = 1;
        }
      }
    }
    queue.forEach((ti, index) => {
      const t = states[ti];
      if (t.slots) {
        t.emit(index);
      } else {
        t.out.push(index);
      }
    });
    run.total = total;
    run.visited = visited;
    run.bound = bound;
  }
}
