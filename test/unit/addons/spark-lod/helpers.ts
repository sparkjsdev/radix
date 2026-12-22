import { expect } from "vitest";
import {
  ArrayData,
  Sh,
  Splats,
  type ExtSplats,
  type ShDegree,
} from "@sparkjsdev/radix/core";
import { LodTree } from "@sparkjsdev/radix/addons/spark-lod/core";

// The core tests' matchers, and their encodings for a read-back that is compared with its source
export { RAD_F32 } from "../../core/helpers.js";

// Deterministic random numbers (mulberry32)
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Splats in a box, most of them small, with SH unless its degree is false
export function cloud(
  count: number,
  seed: number,
  sh: ShDegree | false = 1,
): ArrayData {
  const random = rng(seed);
  const data = new ArrayData({ count });
  Splats.add(data, { layout: "extSplats" });
  const bundle = data.bundles.extSplats as ExtSplats;
  const s = Splats.makeExtSplat();
  for (let i = 0; i < count; i += 1) {
    s.center = {
      x: (random() - 0.5) * 20,
      y: (random() - 0.5) * 6,
      z: (random() - 0.5) * 12,
    };
    const size = 0.01 * 20 ** random();
    s.scales = {
      x: size * (0.5 + random()),
      y: size * (0.5 + random()),
      z: size * (0.2 + 0.3 * random()),
    };
    const q = [random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5];
    const length = Math.hypot(...q);
    s.quaternion = {
      x: q[0] / length,
      y: q[1] / length,
      z: q[2] / length,
      w: q[3] / length,
    };
    s.rgb = { r: random(), g: random(), b: random() };
    s.opacity = 0.3 + 0.7 * random();
    Splats.encodeExt(bundle, i, s);
  }
  if (sh) {
    Sh.add(data, "ext", sh);
    const encode = Sh.encoder(data);
    const coeffs = new Float32Array(Sh.VALUES);
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < Sh.COEFFICIENTS[sh] * 3; k += 1) {
        coeffs[k] = random() - 0.5;
      }
      encode(i, coeffs);
    }
  }
  return data;
}

// A tree of `count` nodes in file order: row 0 is the root, and each node's
// children are consecutive rows, after the children of every node before it.
// A child is smaller than its parent and lies within it, and merged nodes have
// opacities above 1.
export function treeSource(
  count: number,
  {
    seed = 1,
    maxChildren = 5,
    size = 8,
    leafChance = 0.1,
  }: {
    seed?: number;
    maxChildren?: number;
    size?: number;
    leafChance?: number;
  } = {},
) {
  const random = rng(seed);
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT, lodTree: LodTree.BUNDLE },
    count,
  });
  const tree = data.bundles.lodTree.channels.node.data;
  const centers = new Float64Array(count * 3);
  const sizes = new Float64Array(count);
  sizes[0] = size;
  let next = 1;
  for (let node = 0; node < count; node += 1) {
    const left = count - next;
    // The last node waiting keeps the tree growing
    const leaf =
      left === 0 || (node > 0 && node < next - 1 && random() < leafChance);
    const children = leaf
      ? 0
      : Math.min(left, 2 + Math.floor(random() * (maxChildren - 1)));
    tree[node * 2] = children;
    tree[node * 2 + 1] = children > 0 ? next : 0;
    for (let c = 0; c < children; c += 1, next += 1) {
      sizes[next] = sizes[node] * (0.45 + 0.25 * random());
      for (let k = 0; k < 3; k += 1) {
        centers[next * 3 + k] =
          centers[node * 3 + k] + (random() - 0.5) * sizes[node];
      }
    }
    const s = Splats.makeExtSplat();
    s.center = {
      x: centers[node * 3],
      y: centers[node * 3 + 1],
      z: centers[node * 3 + 2],
    };
    const scale = sizes[node] / 2;
    s.scales = {
      x: scale * (0.6 + 0.8 * random()),
      y: scale * (0.6 + 0.8 * random()),
      z: scale * (0.6 + 0.8 * random()),
    };
    s.rgb = { r: random(), g: random(), b: random() };
    s.opacity = children > 0 ? 1 + 0.9 * random() : 0.2 + 0.8 * random();
    Splats.encodeExt(data.bundles.extSplats, node, s);
  }
  return data;
}

// Whether every node but the root is the child of exactly one node before it
export function validTree(tree: Uint32Array, count: number) {
  const parents = new Uint8Array(count);
  for (let node = 0; node < count; node += 1) {
    const children = tree[node * 2];
    const first = tree[node * 2 + 1];
    for (let child = first; child < first + children; child += 1) {
      if (child <= node || child >= count) {
        return `node ${node} has child ${child}`;
      }
      parents[child] += 1;
    }
  }
  for (let node = 1; node < count; node += 1) {
    if (parents[node] !== 1) {
      return `node ${node} has ${parents[node]} parents`;
    }
  }
  return parents[0] === 0 ? undefined : "the root has a parent";
}

// The first node whose words differ: centers and children exactly, and the
// size's half float by more than one step, which a file's float32 columns may cost
export function nodesDiffer(
  actual: Uint32Array,
  expected: Uint32Array,
): string | undefined {
  if (actual.length !== expected.length) {
    return `${actual.length} words, expected ${expected.length}`;
  }
  for (let o = 0; o < expected.length; o += 5) {
    const [a, e] = [actual[o + 3], expected[o + 3]];
    if (
      actual[o] !== expected[o] ||
      actual[o + 1] !== expected[o + 1] ||
      actual[o + 2] !== expected[o + 2] ||
      actual[o + 4] !== expected[o + 4] ||
      (a & 0xffff) !== (e & 0xffff) ||
      Math.abs((a >>> 16) - (e >>> 16)) > 1
    ) {
      return `node ${o / 5}: ${actual.subarray(o, o + 5).join(" ")}, expected ${expected.subarray(o, o + 5).join(" ")}`;
    }
  }
  return undefined;
}

declare module "vitest" {
  // Vitest's own type parameters, which an augmentation must repeat exactly
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > {
    toMatchNodes(expected: Uint32Array): R;
  }
}

expect.extend({
  toMatchNodes(received: Uint32Array, expected: Uint32Array) {
    const detail = nodesDiffer(received, expected);
    return {
      pass: detail === undefined,
      message: () => detail ?? "the nodes match",
    };
  },
});

// Keeps the first thing that is wrong in a loop over many values, for one
// expect after it: an expect per value is many times slower
export function checker() {
  let first: string | undefined;
  return {
    that(ok: boolean, what: () => string) {
      if (!ok) {
        first ??= what();
      }
    },
    get problem() {
      return first;
    },
  };
}
