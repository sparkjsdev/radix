// The quick method and the chunk layout follow Spark's tiny_lod.rs and chunk_tree.rs
import {
  ArrayData,
  Encoding,
  Sh,
  Splats,
  type ExtSplats,
  type PackedEncoding,
  type Quat,
  type SplatLayout,
  type Vec3,
} from "@sparkjsdev/radix/core";
import {
  BuildNodes,
  MAX_CHILDREN,
  NONE,
  bySize,
  inflate,
  scaledAxes,
  scalesOf,
} from "./buildNodes.js";
import { LodNodes, cutSize, type LodNodesData } from "./LodNodes.js";
import { quality } from "./lodQuality.js";
import { LodTree } from "./LodTree.js";

const CHUNK = 65536;
// A batch of the layout ends at a chunk's end, the next one when less than this is left
const MIN_BATCH = 8192;
// The box of a splat, in standard deviations
const BOX_STD_DEVS = 1.5;
const scales: Vec3 = { x: 0, y: 0, z: 0 };
const quat: Quat = { x: 0, y: 0, z: 0, w: 1 };
const axes = new Float64Array(9);

/** How LodBuilder.build merges splats into a tree. */
export type LodBuildMethod = "quick" | "quality";

/** Options of LodBuilder.build. */
export interface LodBuildOptions {
  /**
   * "quick" merges the nodes whose centers share a grid cell, level by level.
   * "quality" merges each node with the neighbor most like it and keeps the
   * parents that are larger than what they stand for, which takes longer.
   *
   * @default "quick"
   */
  method?: LodBuildMethod;
  /**
   * The quick method's growth of the grid cell per level, or how much larger
   * than the nodes below it a parent of the quality method is, from 1.1 to 16.
   *
   * @default 1.5 for "quick", 1.75 for "quality"
   */
  base?: number;
  /**
   * The layout of the tree's splats.
   *
   * @default "extSplats"
   */
  layout?: SplatLayout;
  /**
   * A packed layout's encoding, with lodOpacity on unless it is set. With
   * lodOpacity false the splats hold no opacity above 1: a node that has one
   * is written larger and opaque, as the renderer's lodInflate draws it.
   */
  encoding?: Partial<PackedEncoding>;
  /**
   * Whether a merged node gets the mean of its children's roughness and
   * metalness and of the normals of those that have one, weighted as its
   * color is. Without it a merged node has no normal, roughness 1 and
   * metalness 0. Only ext splats hold these.
   *
   * @default false
   */
  pbr?: boolean;
  /** Called with the fraction of the build done. */
  onProgress?: (fraction: number) => void;
}

/** A built tree. */
export interface LodBuilt {
  /**
   * The tree's splats, root first, with their lodTree bundle and the input's
   * SH: what LodRad.write saves.
   */
  splats: ArrayData;
  /** The tree's nodes, a row per splat, for LodSelector.addTree. */
  lodNodes: LodNodesData;
}

// Groups nodes by the grid cell of their centers, without sorting them
class CellGroups {
  // The nodes, each group's together, and where each group ends
  nodes: Uint32Array;
  ends: Uint32Array;
  groups = 0;
  // The range of the cells, in cells
  extent = 0;
  private table: Int32Array;
  private readonly groupOf: Uint32Array;
  private readonly cells: Float64Array;

  constructor(capacity: number) {
    this.nodes = new Uint32Array(capacity);
    this.ends = new Uint32Array(capacity);
    this.groupOf = new Uint32Array(capacity);
    this.cells = new Float64Array(capacity * 3);
    this.table = new Int32Array(1024);
  }

  // With whole, every node is in one group
  group(
    centers: Float32Array,
    active: Uint32Array,
    count: number,
    step: number,
    whole: boolean,
  ) {
    const { groupOf, cells, ends, nodes } = this;
    if (whole) {
      nodes.set(active.subarray(0, count));
      ends[0] = count;
      this.groups = 1;
      this.extent = 0;
      return;
    }
    let size = this.table.length;
    while (size < count * 2) {
      size *= 2;
    }
    if (size !== this.table.length) {
      this.table = new Int32Array(size);
    }
    const table = this.table.fill(-1);
    const mask = size - 1;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    let groups = 0;
    for (let i = 0; i < count; i += 1) {
      const at = active[i] * 4;
      const gx = Math.floor(centers[at] / step);
      const gy = Math.floor(centers[at + 1] / step);
      const gz = Math.floor(centers[at + 2] / step);
      let h =
        (Math.imul(gx | 0, 73856093) ^
          Math.imul(gy | 0, 19349663) ^
          Math.imul(gz | 0, 83492791)) &
        mask;
      let group = table[h];
      while (
        group >= 0 &&
        (cells[group * 3] !== gx ||
          cells[group * 3 + 1] !== gy ||
          cells[group * 3 + 2] !== gz)
      ) {
        h = (h + 1) & mask;
        group = table[h];
      }
      if (group < 0) {
        group = groups++;
        table[h] = group;
        cells[group * 3] = gx;
        cells[group * 3 + 1] = gy;
        cells[group * 3 + 2] = gz;
        ends[group] = 0;
        lo[0] = Math.min(lo[0], gx);
        lo[1] = Math.min(lo[1], gy);
        lo[2] = Math.min(lo[2], gz);
        hi[0] = Math.max(hi[0], gx);
        hi[1] = Math.max(hi[1], gy);
        hi[2] = Math.max(hi[2], gz);
      }
      groupOf[i] = group;
      ends[group] += 1;
    }
    // Counts to starts, which the placing turns into ends
    for (let g = 0, sum = 0; g < groups; g += 1) {
      const n = ends[g];
      ends[g] = sum;
      sum += n;
    }
    for (let i = 0; i < count; i += 1) {
      nodes[ends[groupOf[i]]++] = active[i];
    }
    this.groups = groups;
    this.extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  }
}

// Spark's tiny-lod: leaves join by size, and at each level the nodes whose
// centers share a cell of the level's step merge into one parent. Returns the root.
function quick(
  nodes: BuildNodes,
  base: number,
  progress: (fraction: number) => void,
): number {
  const { leaves, sizes, centers } = nodes;
  const order = bySize(sizes, leaves);
  let level = Math.ceil(
    Math.log(Math.max(sizes[order[0]], 1e-6)) / Math.log(base),
  );
  const groups = new CellGroups(leaves);
  let active = new Uint32Array(leaves);
  let next = new Uint32Array(leaves);
  let numActive = 0;
  let frontier = 0;
  let whole = false;
  for (;;) {
    const step = base ** level;
    while (frontier < leaves && sizes[order[frontier]] <= step) {
      active[numActive++] = order[frontier++];
    }
    groups.group(centers, active, numActive, step, whole);
    let numNext = 0;
    for (let g = 0, start = 0; g < groups.groups; g += 1) {
      const end = groups.ends[g];
      // A crowded cell merges in runs
      for (let s = start; s < end; s += MAX_CHILDREN) {
        const e = Math.min(end, s + MAX_CHILDREN);
        next[numNext++] =
          e - s > 1 ? nodes.merge(groups.nodes, s, e) : groups.nodes[s];
      }
      start = end;
    }
    [active, next] = [next, active];
    numActive = numNext;
    level += 1;
    progress(frontier / leaves);
    if (frontier < leaves) {
      continue;
    }
    if (numActive === 1) {
      return active[0];
    }
    // Everything is within neighboring cells: the next level merges it all
    if (groups.extent <= 1) {
      whole = true;
    }
  }
}

// The children of every node, from the parents
function childrenOf(nodes: BuildNodes) {
  const { count, parent } = nodes;
  const counts = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) {
    if (parent[i] !== NONE) {
      counts[parent[i]] += 1;
    }
  }
  const starts = new Uint32Array(count + 1);
  for (let i = 0; i < count; i += 1) {
    if (counts[i] > MAX_CHILDREN) {
      throw new Error(
        `LodBuilder: ${counts[i]} children, more than ${MAX_CHILDREN}`,
      );
    }
    starts[i + 1] = starts[i] + counts[i];
  }
  const children = new Uint32Array(starts[count]);
  const at = starts.slice(0, count);
  for (let i = 0; i < count; i += 1) {
    if (parent[i] !== NONE) {
      children[at[parent[i]]++] = i;
    }
  }
  return { counts, starts, children };
}

// A max-heap of nodes by size
class SizeHeap {
  data = new Uint32Array(1024);
  length = 0;
  private readonly sizes: Float32Array;

  constructor(sizes: Float32Array) {
    this.sizes = sizes;
  }

  push(node: number) {
    if (this.length === this.data.length) {
      const grown = new Uint32Array(this.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const { data } = this;
    let i = this.length++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.before(data[up], node)) {
        break;
      }
      data[i] = data[up];
      i = up;
    }
    data[i] = node;
  }

  pop() {
    const { data } = this;
    const top = data[0];
    const last = data[--this.length];
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= this.length) {
        break;
      }
      if (
        child + 1 < this.length &&
        this.before(data[child + 1], data[child])
      ) {
        child += 1;
      }
      if (this.before(last, data[child])) {
        break;
      }
      data[i] = data[child];
      i = child;
    }
    data[i] = last;
    return top;
  }

  // The larger first, then the higher index, so the order is fixed
  private before(x: number, y: number) {
    const sx = this.sizes[x];
    const sy = this.sizes[y];
    return sx > sy || (sx === sy && x >= y);
  }
}

// The order of the nodes in the tree's table, after Spark's chunk_tree_size:
// the root first and every node's children together, after their parent. A
// batch of waiting nodes refines its largest first, by the size that a cut
// compares, until a chunk is full, and what still waits is split in space into
// the next batches, so a chunk holds the nodes of one region at one range of
// sizes.
function layout(
  nodes: BuildNodes,
  root: number,
  tree: ReturnType<typeof childrenOf>,
) {
  const { count, centers, a, b } = nodes;
  const { counts, starts, children } = tree;
  const sizes = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const { x, y, z } = scalesOf(b, i, scales);
    const opacity = Encoding.decodeLodOpacity(a[i * 4 + 3] >>> 24);
    sizes[i] = cutSize(x, y, z, opacity);
  }
  // order[new] is the old index, and first[old] the new index of its first child
  const order = new Uint32Array(count);
  const first = new Uint32Array(count);
  let top = 0;
  order[top++] = root;
  const heap = new SizeHeap(sizes);
  const batches: (Uint32Array | undefined)[] = [Uint32Array.of(root)];
  const half = new Float64Array(3);
  for (let head = 0; head < batches.length; head += 1) {
    const batch = batches[head]!;
    batches[head] = undefined;
    for (const node of batch) {
      if (counts[node] > 0) {
        heap.push(node);
      }
    }
    if (heap.length === 0) {
      continue;
    }
    let end = Math.ceil((top + MIN_BATCH) / CHUNK) * CHUNK;
    // A batch refines one node at least
    if (top + counts[heap.data[0]] > end) {
      end += CHUNK;
    }
    while (heap.length > 0 && top + counts[heap.data[0]] <= end) {
      const node = heap.pop();
      first[node] = top;
      for (let c = starts[node]; c < starts[node + 1]; c += 1) {
        const child = children[c];
        order[top++] = child;
        if (counts[child] > 0) {
          heap.push(child);
        }
      }
    }
    if (heap.length === 0) {
      continue;
    }

    // What waits goes on in batches by place: halves of a long box, else octants
    const waiting = heap.data.slice(0, heap.length);
    heap.length = 0;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const node of waiting) {
      scalesOf(b, node, scales);
      scales.x = Math.max(scales.x, 1e-3) * BOX_STD_DEVS;
      scales.y = Math.max(scales.y, 1e-3) * BOX_STD_DEVS;
      scales.z = Math.max(scales.z, 1e-3) * BOX_STD_DEVS;
      const m = scaledAxes(
        Encoding.decodeQuatOct32(b[node * 4 + 3], quat),
        scales,
        axes,
      );
      half[0] = Math.abs(m[0]) + Math.abs(m[3]) + Math.abs(m[6]);
      half[1] = Math.abs(m[1]) + Math.abs(m[4]) + Math.abs(m[7]);
      half[2] = Math.abs(m[2]) + Math.abs(m[5]) + Math.abs(m[8]);
      for (let k = 0; k < 3; k += 1) {
        lo[k] = Math.min(lo[k], centers[node * 4 + k] - half[k]);
        hi[k] = Math.max(hi[k], centers[node * 4 + k] + half[k]);
      }
    }
    const extent = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    const middle = [
      (lo[0] + hi[0]) / 2,
      (lo[1] + hi[1]) / 2,
      (lo[2] + hi[2]) / 2,
    ];
    const longest = extent.indexOf(Math.max(...extent));
    const parts: number[][] = [];
    if (extent[longest] >= 3 * Math.min(...extent)) {
      parts.push([], []);
      for (const node of waiting) {
        parts[centers[node * 4 + longest] < middle[longest] ? 0 : 1].push(node);
      }
      parts.sort((x, y) => y.length - x.length);
    } else {
      for (let k = 0; k < 8; k += 1) {
        parts.push([]);
      }
      // Octants in an order that keeps neighbors together
      const place = [0, 1, 3, 2, 7, 6, 4, 5];
      for (const node of waiting) {
        const octant =
          (centers[node * 4] < middle[0] ? 0 : 1) +
          (centers[node * 4 + 1] < middle[1] ? 0 : 2) +
          (centers[node * 4 + 2] < middle[2] ? 0 : 4);
        parts[place[octant]].push(node);
      }
    }
    for (const part of parts) {
      if (part.length > 0) {
        batches.push(Uint32Array.from(part));
      }
    }
  }
  if (top !== count) {
    throw new Error(`LodBuilder: ${top} of ${count} nodes were laid out`);
  }
  return { order, first };
}

/** Builds LoD trees from splats, on the calling thread. buildLod runs it on a worker. */
export class LodBuilder {
  /**
   * Builds a tree over a table's splats: the splats are its leaves, and merged nodes stand above
   * them up to one root.
   *
   * - The result is a new table with the root first and every node's children together, so that it
   *   reads in chunks of 65,536.
   * - Splats without a size or an opacity, or with a center or scale that is not finite, are left
   *   out.
   * - The input's SH is merged with the splats. Its other bundles are not kept.
   * - The input may be in any layout and encoding.
   *
   * @param data A table with splats of any layout.
   */
  static build(
    data: ArrayData,
    {
      method = "quick",
      base = method === "quality" ? 1.75 : 1.5,
      layout: target = "extSplats",
      encoding,
      pbr = false,
      onProgress,
    }: LodBuildOptions = {},
  ): LodBuilt {
    // Spark's range: nearer 1 the levels are too many to build
    if (!(base >= 1.1 && base <= 16)) {
      throw new Error(
        `LodBuilder.build: base must be from 1.1 to 16, and is ${base}`,
      );
    }
    if (method !== "quick" && method !== "quality") {
      throw new Error(`LodBuilder.build: no method "${String(method)}"`);
    }
    const nodes = new BuildNodes(data, { pbr });
    const progress = (fraction: number) => onProgress?.(0.8 * fraction);
    let root = 0;
    if (nodes.leaves > 1 && method === "quality") {
      const built = quality(nodes, base, progress);
      root = nodes.compact(built.keep)[built.root];
    } else if (nodes.leaves > 1) {
      root = quick(nodes, base, progress);
    }
    const tree = childrenOf(nodes);
    const { order, first } = layout(nodes, root, tree);
    onProgress?.(0.9);

    const { count, a, b, sh, shDegree, shStride } = nodes;
    let out: ArrayData = new ArrayData({ count, meta: { ...data.meta } });
    const ext = Splats.add(out, { layout: "extSplats" }) as ExtSplats;
    const outA = ext.channels.extA.data;
    const outB = ext.channels.extB.data;
    const node = out.addBundle("lodTree", LodTree.BUNDLE).bundles.lodTree
      .channels.node.data;
    for (let i = 0; i < count; i += 1) {
      const old = order[i];
      for (let k = 0; k < 4; k += 1) {
        outA[i * 4 + k] = a[old * 4 + k];
        outB[i * 4 + k] = b[old * 4 + k];
      }
      node[i * 2] = tree.counts[old];
      node[i * 2 + 1] = tree.counts[old] > 0 ? first[old] : 0;
    }
    if (sh && shDegree) {
      const bundle = Sh.add(out, "ext", shDegree);
      Object.values(bundle.channels).forEach((channel, t) => {
        const words = channel.data as Uint32Array;
        for (let i = 0; i < count; i += 1) {
          const at = order[i] * shStride + t * 4;
          for (let k = 0; k < 4; k += 1) {
            words[i * 4 + k] = sh[at + k];
          }
        }
      });
      // In the input's codec
      out = Sh.convert(out, Sh.find(data.bundles)!.codec);
    }
    const lodNodes = LodNodes.from(out);
    // Packed splats that hold no opacity above 1 take each node that has one
    // larger and opaque. The nodes, made before, cut as any tree's.
    if (target === "packedSplats" && encoding?.lodOpacity === false) {
      const { extA, extB } = (out.bundles.extSplats as ExtSplats).channels;
      for (let i = 0; i < count; i += 1) {
        inflate(extA.data, extB.data, i, nodes.opacities[order[i]]);
      }
    }
    onProgress?.(1);
    return {
      splats:
        target === "extSplats"
          ? out
          : (Splats.convert(out, {
              layout: target,
              encoding:
                target === "packedSplats"
                  ? { ...encoding, lodOpacity: encoding?.lodOpacity ?? true }
                  : encoding,
            }) as unknown as ArrayData),
      lodNodes,
    };
  }
}
