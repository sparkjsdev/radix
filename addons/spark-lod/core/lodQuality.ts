// LodBuilder's quality method, after Spark's bhatt_lod.rs
import {
  Encoding,
  type Quat,
  type Rgb,
  type Vec3,
} from "@sparkjsdev/radix/core";
import {
  areaOf,
  type BuildNodes,
  bySize,
  lnHalf,
  MAX_CHILDREN,
  NONE,
  rawOpacity,
  scaledAxes,
  scalesOf,
} from "./buildNodes.js";

// The grid's cell doubles per level
const MERGE_BASE = 2;

const scales: Vec3 = { x: 0, y: 0, z: 0 };
const quat: Quat = { x: 0, y: 0, z: 0, w: 1 };
const rgb: Rgb = { r: 0, g: 0, b: 0 };
const axes = new Float64Array(9);

// What a comparison reads of a node, computed once: its covariance (xx, yy,
// zz, xy, xz, yz), the logarithm of its determinant, its trace and its color
class Shapes {
  readonly cov: Float32Array;
  readonly lnDet: Float32Array;
  readonly trace: Float32Array;
  readonly rgb: Float32Array;
  private readonly nodes: BuildNodes;

  constructor(nodes: BuildNodes, capacity: number) {
    this.nodes = nodes;
    this.cov = new Float32Array(capacity * 6);
    this.lnDet = new Float32Array(capacity);
    this.trace = new Float32Array(capacity);
    this.rgb = new Float32Array(capacity * 3);
  }

  set(i: number) {
    const { b } = this.nodes;
    const { cov } = this;
    const m = scaledAxes(
      Encoding.decodeQuatOct32(b[i * 4 + 3], quat),
      scalesOf(b, i, scales),
      axes,
    );
    const o = i * 6;
    cov[o] = m[0] * m[0] + m[3] * m[3] + m[6] * m[6];
    cov[o + 1] = m[1] * m[1] + m[4] * m[4] + m[7] * m[7];
    cov[o + 2] = m[2] * m[2] + m[5] * m[5] + m[8] * m[8];
    cov[o + 3] = m[0] * m[1] + m[3] * m[4] + m[6] * m[7];
    cov[o + 4] = m[0] * m[2] + m[3] * m[5] + m[6] * m[8];
    cov[o + 5] = m[1] * m[2] + m[4] * m[5] + m[7] * m[8];
    this.trace[i] = cov[o] + cov[o + 1] + cov[o + 2];
    // The determinant is the squared product of the scales
    this.lnDet[i] =
      2 *
      (lnHalf[b[i * 4 + 1] & 0xffff] +
        lnHalf[b[i * 4 + 1] >>> 16] +
        lnHalf[b[i * 4 + 2] & 0xffff]);
    Encoding.decodeExtRgb(b[i * 4], rgb);
    this.rgb[i * 3] = rgb.r;
    this.rgb[i * 3 + 1] = rgb.g;
    this.rgb[i * 3 + 2] = rgb.b;
  }
}

// A min-heap of nodes by size
class SmallestFirst {
  private data = new Uint32Array(1024);
  length = 0;
  private readonly sizes: Float32Array;

  constructor(sizes: Float32Array) {
    this.sizes = sizes;
  }

  // The nodes in no order, for a pass over all of them
  get nodes(): Uint32Array {
    return this.data.subarray(0, this.length);
  }

  push(node: number) {
    if (this.length === this.data.length) {
      const grown = new Uint32Array(this.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const { data, sizes } = this;
    const size = sizes[node];
    let i = this.length++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (sizes[data[up]] <= size) {
        break;
      }
      data[i] = data[up];
      i = up;
    }
    data[i] = node;
  }

  pop(): number {
    const { data, sizes } = this;
    const top = data[0];
    const last = data[--this.length];
    const size = sizes[last];
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= this.length) {
        break;
      }
      if (
        child + 1 < this.length &&
        sizes[data[child + 1]] < sizes[data[child]]
      ) {
        child += 1;
      }
      if (size <= sizes[data[child]]) {
        break;
      }
      data[i] = data[child];
      i = child;
    }
    data[i] = last;
    return top;
  }
}

// The active nodes of a level by grid cell: a hash table of cells, each a
// chain through next. A node that merged stays in its chain until a search
// passes it.
class Cells {
  private heads = new Int32Array(1024);
  private keys = new Float64Array(1024 * 3);
  private mask = 1023;
  readonly next: Int32Array;

  constructor(capacity: number) {
    this.next = new Int32Array(capacity);
  }

  clear(count: number) {
    let size = this.heads.length;
    while (size < count * 2) {
      size *= 2;
    }
    if (size !== this.heads.length) {
      this.heads = new Int32Array(size);
      this.keys = new Float64Array(size * 3);
      this.mask = size - 1;
    }
    this.heads.fill(-1);
  }

  // The slot of a cell, the one it has or the free one it would take
  slot(x: number, y: number, z: number): number {
    const { heads, keys, mask } = this;
    let h =
      (Math.imul(x | 0, 73856093) ^
        Math.imul(y | 0, 19349663) ^
        Math.imul(z | 0, 83492791)) &
      mask;
    while (
      heads[h] !== -1 &&
      (keys[h * 3] !== x || keys[h * 3 + 1] !== y || keys[h * 3 + 2] !== z)
    ) {
      h = (h + 1) & mask;
    }
    return h;
  }

  head(slot: number): number {
    return this.heads[slot];
  }

  setHead(slot: number, node: number) {
    this.heads[slot] = node;
  }

  add(node: number, x: number, y: number, z: number) {
    const slot = this.slot(x, y, z);
    if (this.heads[slot] === -1) {
      this.keys[slot * 3] = x;
      this.keys[slot * 3 + 1] = y;
      this.keys[slot * 3 + 2] = z;
      // An emptied chain ends in -2, so its cell keeps its slot
      this.next[node] = -2;
    } else {
      this.next[node] = this.heads[slot];
    }
    this.heads[slot] = node;
  }
}

// Builds a binary tree over the nodes by merging each, smallest first, with
// its most similar neighbor, then thins it: a parent stays when its area times
// opacity is at least base times that of the largest node kept below it.
// Returns the root and which nodes the thinned tree keeps, their parents set.
export function quality(
  nodes: BuildNodes,
  base: number,
  progress: (fraction: number) => void,
): { root: number; keep: Uint8Array } {
  const { leaves, sizes, centers, b } = nodes;
  const capacity = sizes.length;
  const shapes = new Shapes(nodes, capacity);
  for (let i = 0; i < leaves; i += 1) {
    shapes.set(i);
  }
  const { cov, lnDet, trace } = shapes;
  const colors = shapes.rgb;
  const active = new Uint8Array(capacity).fill(1, 0, leaves);
  const order = bySize(sizes, leaves);
  const heap = new SmallestFirst(sizes);
  const cells = new Cells(capacity);
  const { next } = cells;
  const pair = new Uint32Array(2);
  let waiting: number[] = [];
  let level = Math.ceil(
    Math.log(Math.max(sizes[order[0]], 1e-6)) / Math.log(MERGE_BASE),
  );
  let frontier = 0;
  let merged = 0;

  for (;;) {
    const step = MERGE_BASE ** level;
    while (frontier < leaves && sizes[order[frontier]] <= step) {
      heap.push(order[frontier++]);
    }
    cells.clear(heap.length);
    for (const node of heap.nodes) {
      if (active[node] === 1) {
        cells.add(
          node,
          Math.floor(centers[node * 4] / step),
          Math.floor(centers[node * 4 + 1] / step),
          Math.floor(centers[node * 4 + 2] / step),
        );
      }
    }

    waiting = [];
    while (heap.length > 0) {
      const index = heap.pop();
      if (active[index] === 0) {
        continue;
      }
      const cx = centers[index * 4];
      const cy = centers[index * 4 + 1];
      const cz = centers[index * 4 + 2];
      const gx = Math.floor(cx / step);
      const gy = Math.floor(cy / step);
      const gz = Math.floor(cz / step);
      const io = index * 6;
      const r = colors[index * 3];
      const g = colors[index * 3 + 1];
      const bl = colors[index * 3 + 2];
      const traceI = trace[index];
      const lnDetI = lnDet[index];

      // The neighbor of the least distance: the Bhattacharyya distance of the
      // two Gaussians plus the squared color difference, which orders as
      // Spark's similarity does
      let best = -1;
      let bestDistance = Infinity;
      for (let z = gz - 1; z <= gz + 1; z += 1) {
        for (let y = gy - 1; y <= gy + 1; y += 1) {
          for (let x = gx - 1; x <= gx + 1; x += 1) {
            const slot = cells.slot(x, y, z);
            let previous = -1;
            for (let other = cells.head(slot); other >= 0;) {
              const following = next[other];
              if (active[other] === 0) {
                // Merged since it joined: out of the chain
                if (previous < 0) {
                  cells.setHead(slot, following);
                } else {
                  next[previous] = following;
                }
                other = following;
                continue;
              }
              previous = other;
              if (other !== index) {
                const dr = colors[other * 3] - r;
                const dg = colors[other * 3 + 1] - g;
                const db = colors[other * 3 + 2] - bl;
                const color = dr * dr + dg * dg + db * db;
                // Both terms of the Bhattacharyya distance are at least 0
                if (best < 0 || color < bestDistance) {
                  const dx = centers[other * 4] - cx;
                  const dy = centers[other * 4 + 1] - cy;
                  const dz = centers[other * 4 + 2] - cz;
                  const d2 = dx * dx + dy * dy + dz * dz;
                  // The mean covariance's largest eigenvalue is below its trace
                  const least = color + (0.25 * d2) / (traceI + trace[other]);
                  if (best < 0 || least < bestDistance) {
                    const oo = other * 6;
                    const xx = 0.5 * (cov[io] + cov[oo]);
                    const yy = 0.5 * (cov[io + 1] + cov[oo + 1]);
                    const zz = 0.5 * (cov[io + 2] + cov[oo + 2]);
                    const xy = 0.5 * (cov[io + 3] + cov[oo + 3]);
                    const xz = 0.5 * (cov[io + 4] + cov[oo + 4]);
                    const yz = 0.5 * (cov[io + 5] + cov[oo + 5]);
                    const c0 = yy * zz - yz * yz;
                    const c1 = xz * yz - xy * zz;
                    const c2 = xy * yz - xz * yy;
                    const det = xx * c0 + xy * c1 + xz * c2;
                    let distance = color;
                    // A mean that cannot be inverted counts as no distance, as in Spark
                    if (det > 0 && Number.isFinite(det)) {
                      const quad =
                        (dx * dx * c0 +
                          dy * dy * (xx * zz - xz * xz) +
                          dz * dz * (xx * yy - xy * xy) +
                          2 * dx * dy * c1 +
                          2 * dx * dz * c2 +
                          2 * dy * dz * (xy * xz - xx * yz)) /
                        det;
                      distance +=
                        0.125 * quad +
                        0.5 * (Math.log(det) - 0.5 * (lnDetI + lnDet[other]));
                    }
                    if (best < 0 || distance < bestDistance) {
                      best = other;
                      // A distance that is no number is the farthest
                      bestDistance =
                        distance === distance ? distance : Infinity;
                    }
                  }
                }
              }
              other = following;
            }
          }
        }
      }

      if (best < 0) {
        // No neighbor yet: again at the next level
        waiting.push(index);
        continue;
      }
      pair[0] = index;
      pair[1] = best;
      const parent = nodes.merge(pair, 0, 2);
      active[index] = 0;
      active[best] = 0;
      active[parent] = 1;
      shapes.set(parent);
      merged += 1;
      if ((merged & 0xffff) === 0) {
        progress(merged / leaves);
      }
      if (sizes[parent] > step) {
        waiting.push(parent);
      } else {
        cells.add(
          parent,
          Math.floor(centers[parent * 4] / step),
          Math.floor(centers[parent * 4 + 1] / step),
          Math.floor(centers[parent * 4 + 2] / step),
        );
        heap.push(parent);
      }
    }

    level += 1;
    for (const node of waiting) {
      heap.push(node);
    }
    if (frontier === leaves && heap.length <= 1) {
      break;
    }
  }
  const root = nodes.count - 1;

  // Thinning, children before parents, which is the order they were made in.
  // Each node hands up the nodes kept below it, as a chain, with the largest
  // weight among them.
  const { count, parent } = nodes;
  const keep = new Uint8Array(count).fill(1, 0, leaves);
  const weight = new Float64Array(count);
  const largest = new Float64Array(count);
  const head = new Int32Array(count);
  const tail = new Int32Array(count);
  const kept = new Uint32Array(count);
  const chain = new Int32Array(count).fill(-1);
  // The two children of each merged node
  const left = new Int32Array(count).fill(-1);
  const right = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i += 1) {
    weight[i] = areaOf(b, i) * rawOpacity(nodes.opacities[i]);
    const up = parent[i];
    if (up !== NONE) {
      if (left[up] < 0) {
        left[up] = i;
      } else {
        right[up] = i;
      }
    }
    parent[i] = NONE;
  }
  for (let i = 0; i < count; i += 1) {
    if (i < leaves) {
      largest[i] = weight[i];
      head[i] = tail[i] = i;
      kept[i] = 1;
      continue;
    }
    const l = left[i];
    const r = right[i];
    const below = Math.max(largest[l], largest[r]);
    chain[tail[l]] = head[r];
    const total = kept[l] + kept[r];
    // A node also stays when the next one up would have too many children
    if (i === root || weight[i] >= below * base || total > MAX_CHILDREN / 2) {
      keep[i] = 1;
      for (let child = head[l]; child >= 0; child = chain[child]) {
        parent[child] = i;
      }
      largest[i] = weight[i];
      head[i] = tail[i] = i;
      kept[i] = 1;
      chain[i] = -1;
    } else {
      largest[i] = below;
      head[i] = head[l];
      tail[i] = tail[r];
      kept[i] = total;
    }
  }
  return { root, keep };
}
