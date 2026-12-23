import {
  ArrayData,
  Splats,
  type ExtSplat,
  type ExtSplats,
} from "@sparkjsdev/radix/core";
import {
  LodBuilder,
  LodCut,
  LodNodes,
  LodRad,
  LodTree,
} from "@sparkjsdev/radix/addons/spark-lod/core";
import { expect, test } from "vitest";
import { RAD_F32, checker, cloud, rng, validTree } from "../helpers.js";

const ext = (data: ArrayData) => data.bundles.extSplats as ExtSplats;

const rowKey = (a: Uint32Array, b: Uint32Array, i: number) =>
  `${a.subarray(i * 4, i * 4 + 4).join(",")}|${b.subarray(i * 4, i * 4 + 4).join(",")}`;

const wordsOf = (data: ArrayData) => {
  const { extA, extB } = data.bundles.extSplats.channels;
  return [extA.data as Uint32Array, extB.data as Uint32Array] as const;
};

// A splat's variances along x, y and z: the diagonal of its covariance
function variances({ scales, quaternion: { x, y, z, w } }: ExtSplat) {
  const rows = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  return rows.map(
    ([a, b, c]) =>
      a * a * scales.x ** 2 + b * b * scales.y ** 2 + c * c * scales.z ** 2,
  );
}

test("LodBuilder.build: the input's splats are the leaves of a tree laid out root first", () => {
  const input = cloud(30000, 4);
  const fractions: number[] = [];
  const { splats, lodNodes } = LodBuilder.build(input, {
    onProgress: (fraction) => fractions.push(fraction),
  });
  expect(fractions.at(-1)).toBe(1);
  expect(fractions.every((f, i) => i === 0 || f >= fractions[i - 1])).toBe(
    true,
  );

  const count = splats.count;
  const tree = LodTree.find(splats)!.channels.node.data;
  expect(validTree(tree, count)).toBeUndefined();
  expect(count).toBeGreaterThan(30000);
  expect(count).toBeLessThan(60000);
  expect(Object.keys(splats.bundles).sort()).toEqual([
    "extSh",
    "extSplats",
    "lodTree",
  ]);
  expect(lodNodes.count).toBe(count);
  expect(
    lodNodes.bundles.lodNodes.channels.node.data.subarray(0, count * 5),
  ).toMatchNodes(
    LodNodes.from(splats).bundles.lodNodes.channels.node.data.subarray(
      0,
      count * 5,
    ),
  );

  // The leaves are the input's rows, each once, with their SH
  const [inA, inB] = wordsOf(input);
  const inSh = input.bundles.extSh.channels;
  const rows = new Map<string, number>();
  for (let i = 0; i < input.count; i += 1) {
    rows.set(rowKey(inA, inB, i), i);
  }
  const [a, b] = wordsOf(splats);
  const outSh = splats.bundles.extSh.channels;
  const centers = new Float32Array(a.buffer);
  const leaves = LodNodes.leaves(lodNodes);
  expect(leaves).toHaveLength(30000);
  const kept = checker();
  for (const leaf of leaves) {
    const row = rows.get(rowKey(a, b, leaf));
    rows.delete(rowKey(a, b, leaf));
    if (row === undefined) {
      kept.that(false, () => `leaf ${leaf} is no row of the input`);
      continue;
    }
    for (const [label, channel] of Object.entries(outSh)) {
      for (let k = 0; k < 4; k += 1) {
        kept.that(
          channel.data[leaf * 4 + k] === inSh[label].data[row * 4 + k],
          () => `leaf ${leaf}: SH ${label}, word ${k}`,
        );
      }
    }
  }
  expect(kept.problem).toBeUndefined();
  expect(rows.size).toBe(0);

  // A merged node lies within its children, spans them and overlaps: opacity above 1 at times
  const s = Splats.makeExtSplat();
  const c = Splats.makeExtSplat();
  let dense = 0;
  const merged = checker();
  for (let node = 0; node < count; node += 1) {
    const children = tree[node * 2];
    if (children === 0) {
      continue;
    }
    merged.that(children > 1, () => `node ${node} has one child`);
    Splats.decodeExt(ext(splats), node, s);
    dense += s.opacity > 1 ? 1 : 0;
    const first = tree[node * 2 + 1];
    for (let k = 0; k < 3; k += 1) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let child = first; child < first + children; child += 1) {
        lo = Math.min(lo, centers[child * 4 + k]);
        hi = Math.max(hi, centers[child * 4 + k]);
      }
      const center = centers[node * 4 + k];
      merged.that(
        center >= lo - 1e-4 && center <= hi + 1e-4,
        () => `node ${node}: its center on axis ${k} is outside its children's`,
      );
    }
    // Its variance along an axis is a weighted mean of its children's about
    // its own center, each a child's variance and its squared distance: no
    // less than the least of them, but for the rounding of the stored splats
    const spread = variances(s);
    const least = [Infinity, Infinity, Infinity];
    for (let child = first; child < first + children; child += 1) {
      Splats.decodeExt(ext(splats), child, c);
      variances(c).forEach((variance, k) => {
        const offset = centers[child * 4 + k] - centers[node * 4 + k];
        least[k] = Math.min(least[k], variance + offset * offset);
      });
    }
    for (let k = 0; k < 3; k += 1) {
      merged.that(
        spread[k] > least[k] * 0.97,
        () =>
          `node ${node} axis ${k}: variance ${spread[k]}, its children's least ${least[k]}`,
      );
    }
  }
  expect(merged.problem).toBeUndefined();
  expect(dense).toBeGreaterThan(100);

  // Every budget gives a cut of that size, down to the root alone
  const words = lodNodes.bundles.lodNodes.channels.node.data;
  const cut = new LodCut();
  for (const budget of [1, 10, 500, 5000, Infinity]) {
    const { selected } = cut.select(
      [{ chunks: [words], origin: [0, 0, 30], facing: [0, 0, -1], scale: 1e6 }],
      { budget },
    );
    expect(selected).toBeLessThanOrEqual(Math.min(budget, 30000));
    expect(selected).toBeGreaterThan(Math.min(budget, 30000) * 0.5);
  }

  // The same input builds the same tree
  const again = LodBuilder.build(input);
  expect(wordsOf(again.splats)[0]).toEqual(a);
  expect(LodTree.find(again.splats)!.channels.node.data).toEqual(tree);
});

test("LodBuilder.build: a larger base gives a shallower tree, and packed splats keep opacities above 1 or, without lodOpacity, take them as larger splats", () => {
  const input = cloud(8000, 9, false);
  const depth = (data: ArrayData) => {
    const tree = LodTree.find(data)!.channels.node.data;
    const depths = new Uint16Array(data.count);
    let deepest = 0;
    for (let node = 0; node < data.count; node += 1) {
      const first = tree[node * 2 + 1];
      for (let child = first; child < first + tree[node * 2]; child += 1) {
        depths[child] = depths[node] + 1;
        deepest = Math.max(deepest, depths[child]);
      }
    }
    return deepest;
  };
  const fine = LodBuilder.build(input, { base: 1.25 });
  const coarse = LodBuilder.build(input, { base: 3 });
  expect(depth(fine.splats)).toBeGreaterThan(depth(coarse.splats));
  expect(fine.splats.count).toBeGreaterThan(coarse.splats.count);
  // Spark's range
  for (const base of [1, 1.05, 17, NaN]) {
    expect(() => LodBuilder.build(input, { base })).toThrow(
      "base must be from 1.1 to 16",
    );
  }
  expect(() => LodBuilder.build(input, { method: "other" as "quick" })).toThrow(
    'no method "other"',
  );

  const packed = LodBuilder.build(input, { layout: "packedSplats" });
  expect(Object.keys(packed.splats.bundles).sort()).toEqual([
    "lodTree",
    "packedSplats",
  ]);
  expect(
    Splats.packedEncodingOf(packed.splats.bundles.packedSplats).lodOpacity,
  ).toBe(true);
  expect(packed.lodNodes.count).toBe(packed.splats.count);

  // Packed splats without lodOpacity hold no opacity above 1. A node that
  // has one is written larger, by what the renderer's lodInflate grows it,
  // and opaque; the others are as they were.
  const [e, p] = [Splats.makeExtSplat(), Splats.makeExtSplat()];
  // Compares a tree's nodes as packed splats without lodOpacity with its
  // nodes as ext splats, and returns how many grew and the most one grew
  const grown = (source: ArrayData) => {
    const built = LodBuilder.build(source);
    const plain = LodBuilder.build(source, {
      layout: "packedSplats",
      encoding: { lodOpacity: false },
    });
    expect(
      Splats.packedEncodingOf(plain.splats.bundles.packedSplats).lodOpacity,
    ).toBe(false);
    expect(plain.splats.count).toBe(built.splats.count);
    const exact = Splats.decoder(Splats.get(built.splats).bundle);
    const flat = Splats.decoder(Splats.get(plain.splats).bundle);
    const tree = LodTree.find(built.splats)!.channels.node.data;
    let inflated = 0;
    let largest = 1;
    const written = checker();
    for (let i = 0; i < built.splats.count; i += 1) {
      exact(i, e);
      flat(i, p);
      const d = Math.min(e.opacity * 4 - 3, 5);
      const grow = e.opacity > 1 ? Math.exp((d * d - 1) / (3 * Math.E)) : 1;
      written.that(
        Math.abs(p.opacity - Math.min(e.opacity, 1)) <= 1 / 255,
        () => `node ${i}: opacity ${p.opacity} for ${e.opacity}`,
      );
      // Within the steps of the packed scales and of the ext opacity
      for (const axis of ["x", "y", "z"] as const) {
        written.that(
          Math.abs(Math.log(p.scales[axis] / (e.scales[axis] * grow))) < 0.1,
          () => `node ${i}: scale ${axis} ${p.scales[axis]}`,
        );
      }
      if (e.opacity > 1) {
        inflated += 1;
        largest = Math.max(largest, p.scales.x / e.scales.x);
        // Only merged nodes stand for more than themselves
        written.that(tree[i * 2] > 1, () => `node ${i} is a leaf above 1`);
      }
    }
    expect(written.problem).toBeUndefined();
    return { inflated, largest, plain };
  };
  const { inflated, largest, plain } = grown(input);
  expect(inflated).toBeGreaterThan(20);
  expect(largest).toBeGreaterThan(1.12);
  // Splats in one place overlap the most: a node over them is written
  // several times its merged size, which the bounds above hold the formula to
  const one = Splats.makeExtSplat();
  one.scales = { x: 0.1, y: 0.2, z: 0.05 };
  one.opacity = 0.9;
  const heap = new ArrayData({ count: 300 });
  const heaped = Splats.add(heap, { layout: "extSplats" }) as ExtSplats;
  for (let i = 0; i < heap.count; i += 1) {
    Splats.encodeExt(heaped, i, one);
  }
  expect(grown(heap).largest).toBeGreaterThan(5);
  // The nodes are those of the tree with lodOpacity, so the cuts are the same
  expect(plain.lodNodes.bundles.lodNodes.channels.node.data).toMatchNodes(
    packed.lodNodes.bundles.lodNodes.channels.node.data,
  );
  // A packed file without lodOpacity, as a file with no tree is, builds as any input
  const fromPacked = LodBuilder.build(
    Splats.convert(input, {
      layout: "packedSplats",
      encoding: { lodOpacity: false },
    }),
  );
  expect(LodNodes.leaves(fromPacked.lodNodes)).toHaveLength(8000);
  expect(Object.keys(fromPacked.splats.bundles).sort()).toEqual([
    "extSplats",
    "lodTree",
  ]);
});

test("LodBuilder.build: splats without a size, an opacity or finite values are left out, and one splat, one place and one cell all end in a root", () => {
  const input = cloud(500, 2, false);
  const s = Splats.makeExtSplat();
  const bundle = ext(input);
  const spoil = (row: number, change: () => void) => {
    Splats.decodeExt(bundle, row, s);
    change();
    Splats.encodeExt(bundle, row, s);
  };
  spoil(3, () => (s.opacity = 0));
  spoil(7, () => (s.center.x = Infinity));
  spoil(11, () => (s.center.z = NaN));
  spoil(40, () => (s.scales = { x: 0, y: 0, z: 0 }));
  spoil(41, () => (s.scales.y = Infinity));
  spoil(42, () => (s.scales.x = NaN));
  const left = [3, 7, 11, 40, 41, 42];
  for (const method of ["quick", "quality"] as const) {
    const built = LodBuilder.build(input, { method });
    const leaves = LodNodes.leaves(built.lodNodes);
    expect(leaves, method).toHaveLength(500 - left.length);
    expect(
      validTree(
        LodTree.find(built.splats)!.channels.node.data,
        built.splats.count,
      ),
    ).toBeUndefined();
    // The leaves are the rows that were not left out, and every node is finite
    const [inA, inB] = wordsOf(input);
    const [a, b] = wordsOf(built.splats);
    const kept = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      if (!left.includes(i)) {
        kept.add(rowKey(inA, inB, i));
      }
    }
    const sound = checker();
    for (const leaf of leaves) {
      sound.that(
        kept.delete(rowKey(a, b, leaf)),
        () => `${method} leaf ${leaf} is none of the rows kept`,
      );
    }
    expect(kept.size).toBe(0);
    for (let node = 0; node < built.splats.count; node += 1) {
      Splats.decodeExt(ext(built.splats), node, s);
      const { center, scales } = s;
      sound.that(
        Number.isFinite(
          center.x + center.y + center.z + scales.x + scales.y + scales.z,
        ),
        () => `${method} node ${node} is not finite`,
      );
    }
    expect(sound.problem).toBeUndefined();
  }

  const one = LodBuilder.build(cloud(1, 3, false));
  expect(one.splats.count).toBe(1);
  expect([
    ...LodTree.find(one.splats)!.channels.node.data.subarray(0, 2),
  ]).toEqual([0, 0]);

  // Every splat at one center merges into one parent
  const same = cloud(300, 5, false);
  for (let i = 0; i < 300; i += 1) {
    Splats.decodeExt(ext(same), i, s);
    s.center = { x: 1, y: 2, z: 3 };
    Splats.encodeExt(ext(same), i, s);
  }
  const merged = LodBuilder.build(same);
  expect(LodNodes.leaves(merged.lodNodes)).toHaveLength(300);
  expect(
    validTree(
      LodTree.find(merged.splats)!.channels.node.data,
      merged.splats.count,
    ),
  ).toBeUndefined();

  const none = cloud(4, 6, false);
  for (let i = 0; i < 4; i += 1) {
    Splats.decodeExt(ext(none), i, s);
    s.opacity = 0;
    Splats.encodeExt(ext(none), i, s);
  }
  expect(() => LodBuilder.build(none)).toThrow("no splats with a size");
});

// Small splats on a jittered grid, 160 of their scales apart and far from the origin
function sparseCloud(count: number, seed: number): ArrayData {
  const random = rng(seed);
  const data = new ArrayData({ count });
  Splats.add(data, { layout: "extSplats" });
  const side = Math.ceil(Math.cbrt(count));
  const s = Splats.makeExtSplat();
  for (let i = 0; i < count; i += 1) {
    const cell = [
      i % side,
      Math.floor(i / side) % side,
      Math.floor(i / side ** 2),
    ];
    const [x, y, z] = cell.map((c) => (c + 0.3 * random()) * 1.6);
    s.center = { x: x + 500, y: y - 300, z: z + 800 };
    s.scales = { x: 0.01, y: 0.01, z: 0.01 };
    s.rgb = { r: random(), g: random(), b: random() };
    s.opacity = 0.3 + 0.7 * random();
    Splats.encodeExt(ext(data), i, s);
  }
  return data;
}

test("LodBuilder.build on splats far apart: parents weigh what they stand for, so every leaf is reached", () => {
  const input = sparseCloud(20000, 21);
  for (const method of ["quick", "quality"] as const) {
    const { splats, lodNodes } = LodBuilder.build(input, { method });
    const count = splats.count;
    const tree = LodTree.find(splats)!.channels.node.data;
    expect(validTree(tree, count)).toBeUndefined();
    const centers = new Float32Array(wordsOf(splats)[0].buffer);
    const s = Splats.makeExtSplat();
    let faint = 0;
    const merged = checker();
    for (let node = 0; node < count; node += 1) {
      const children = tree[node * 2];
      if (children === 0) {
        continue;
      }
      // Within its children, and no smaller than half the space between two splats
      const first = tree[node * 2 + 1];
      for (let k = 0; k < 3; k += 1) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let child = first; child < first + children; child += 1) {
          lo = Math.min(lo, centers[child * 4 + k]);
          hi = Math.max(hi, centers[child * 4 + k]);
        }
        const center = centers[node * 4 + k];
        merged.that(
          center >= lo - 1e-3 && center <= hi + 1e-3,
          () =>
            `${method} node ${node}: its center on axis ${k} is outside its children's`,
        );
      }
      Splats.decodeExt(ext(splats), node, s);
      merged.that(
        Math.max(s.scales.x, s.scales.y, s.scales.z) > 0.3,
        () => `${method} node ${node} is smaller than the space between splats`,
      );
      // An opacity below one step of its byte is stored as none
      faint += s.opacity === 0 ? 1 : 0;
    }
    expect(merged.problem).toBeUndefined();
    expect(faint, method).toBeGreaterThan(0);

    // A cut that refines every node that can be refined ends at the leaves
    const { lists } = new LodCut().select([
      {
        chunks: [lodNodes.bundles.lodNodes.channels.node.data],
        origin: [520, -280, 820],
        facing: [0, 0, -1],
        scale: 1e9,
      },
    ]);
    expect(
      [...lists[0].indices].sort((x, y) => x - y),
      method,
    ).toEqual([...LodNodes.leaves(lodNodes)]);
    expect(lists[0].indices, method).toHaveLength(20000);
  }
});

test("LodBuilder.build with pbr: a merged node gets its children's roughness, metalness and normals by weight", () => {
  // Three splats of one size and opacity in one place: equal weights
  const data = new ArrayData({ count: 3 });
  Splats.add(data, { layout: "extSplats" });
  const s = Splats.makeExtSplat();
  const pbr: [number, number, { x: number; y: number; z: number }][] = [
    [0.2, 1, { x: 1, y: 0, z: 0 }],
    [0.4, 0.5, { x: 0, y: 1, z: 0 }],
    [0.9, 0, { x: 0, y: 0, z: 0 }],
  ];
  pbr.forEach(([roughness, metallic, normal], i) => {
    s.center = { x: 1 + i * 1e-3, y: 2, z: 3 };
    s.scales = { x: 0.1, y: 0.1, z: 0.1 };
    s.opacity = 0.5;
    Object.assign(s, { roughness, metallic, normal });
    Splats.encodeExt(ext(data), i, s);
  });
  for (const method of ["quick", "quality"] as const) {
    const merged = LodBuilder.build(data, { method, pbr: true }).splats;
    // The quality method merges pairs: its root stands for all three all the same
    Splats.decodeExt(ext(merged), 0, s);
    expect(s.roughness, method).toBeCloseTo(0.5, 2);
    expect(s.metallic, method).toBeCloseTo(0.5, 2);
    // The mean of the two normals there are, a unit vector again
    expect(s.normal.x, method).toBeCloseTo(Math.SQRT1_2, 2);
    expect(s.normal.y, method).toBeCloseTo(Math.SQRT1_2, 2);
    expect(s.normal.z, method).toBeCloseTo(0, 2);

    const plain = LodBuilder.build(data, { method }).splats;
    Splats.decodeExt(ext(plain), 0, s);
    expect([s.roughness, s.metallic, s.normal], method).toEqual([
      1,
      0,
      { x: 0, y: 0, z: 0 },
    ]);
    // Leaves keep theirs either way
    for (const tree of [merged, plain]) {
      const kept = [...LodNodes.leaves(LodNodes.from(tree))].map((leaf) => {
        Splats.decodeExt(ext(tree), leaf, s);
        return Math.round(s.roughness * 10) / 10;
      });
      expect(kept.sort(), method).toEqual([0.2, 0.4, 0.9]);
    }
  }
});

test("a built tree is laid out in chunks of nearby nodes, and LodRad writes and reads it", async () => {
  const input = cloud(150000, 12, false);
  const { splats, lodNodes } = LodBuilder.build(input);
  const count = splats.count;
  expect(count).toBeGreaterThan(3 * 65536);
  const tree = LodTree.find(splats)!.channels.node.data;
  expect(validTree(tree, count)).toBeUndefined();

  // Past the first chunks, a chunk's nodes span a part of the box, not all of it
  const centers = new Float32Array(
    (splats.bundles.extSplats.channels.extA.data as Uint32Array).buffer,
  );
  const spans: number[] = [];
  for (let chunk = 0; chunk * 65536 < count; chunk += 1) {
    let lo = Infinity;
    let hi = -Infinity;
    const end = Math.min(count, (chunk + 1) * 65536);
    for (let node = chunk * 65536; node < end; node += 1) {
      lo = Math.min(lo, centers[node * 4]);
      hi = Math.max(hi, centers[node * 4]);
    }
    spans.push(hi - lo);
  }
  expect(spans[0]).toBeGreaterThan(19);
  expect(Math.min(...spans)).toBeLessThan(12);

  const file = await LodRad.write(splats, { radEncodings: RAD_F32 });
  const read = await LodRad.read(file);
  expect(read.splats.count).toBe(count);
  expect(
    read.lodNodes.bundles.lodNodes.channels.node.data.subarray(0, count * 5),
  ).toMatchNodes(
    lodNodes.bundles.lodNodes.channels.node.data.subarray(0, count * 5),
  );
});

test("a chunk is filled in the order that a cut refines: the largest node by the cut's size first", () => {
  const input = cloud(20000, 21, false);
  // Every other splat long and thin, so the longest side orders them otherwise
  const splat = Splats.makeExtSplat();
  const decode = Splats.decoder(ext(input));
  const encode = Splats.encoder(ext(input));
  for (let i = 0; i < input.count; i += 2) {
    decode(i, splat);
    splat.scales.x *= 8;
    splat.scales.y /= 8;
    encode(i, splat);
  }
  for (const method of ["quick", "quality"] as const) {
    const { lodNodes } = LodBuilder.build(input, { method });
    expect(lodNodes.count, method).toBeLessThan(65536);
    const refined: { row: number; childStart: number; size: number }[] = [];
    for (let i = 0; i < lodNodes.count; i += 1) {
      if (LodNodes.childCount(lodNodes, i) > 0) {
        refined.push({
          row: i,
          childStart: LodNodes.childStart(lodNodes, i),
          size: LodNodes.nodeSize(lodNodes, i),
        });
      }
    }
    refined.sort((x, y) => x.childStart - y.childStart);
    // A node that waited while the one before it was refined is no larger
    const early = refined.filter(
      ({ row, size }, k) =>
        k > 0 && row < refined[k - 1].childStart && size > refined[k - 1].size,
    );
    expect(refined.length, method).toBeGreaterThan(1000);
    expect(early, method).toEqual([]);
  }
});

test("LodBuilder.build with method quality: the same leaves under parents that outweigh what they stand for", () => {
  const input = cloud(20000, 4, false);
  const { splats, lodNodes } = LodBuilder.build(input, { method: "quality" });
  const count = splats.count;
  const tree = LodTree.find(splats)!.channels.node.data;
  expect(validTree(tree, count)).toBeUndefined();
  expect(lodNodes.count).toBe(count);
  expect(count).toBeGreaterThan(20000);
  expect(count).toBeLessThan(40000);

  // The leaves are the input's rows, each once
  const [inA, inB] = wordsOf(input);
  const rows = new Set<string>();
  for (let i = 0; i < input.count; i += 1) {
    rows.add(rowKey(inA, inB, i));
  }
  const [a, b] = wordsOf(splats);
  const leaves = LodNodes.leaves(lodNodes);
  expect(leaves).toHaveLength(20000);
  const sound = checker();
  for (const leaf of leaves) {
    sound.that(
      rows.delete(rowKey(a, b, leaf)),
      () => `leaf ${leaf} is no row of the input`,
    );
  }

  // A parent stands for two nodes or more, and for what the format can count
  let parents = 0;
  for (let node = 0; node < count; node += 1) {
    const children = tree[node * 2];
    if (children > 0) {
      parents += 1;
      sound.that(
        children > 1 && children <= 65535,
        () => `node ${node} has ${children} children`,
      );
    }
  }
  expect(sound.problem).toBeUndefined();
  expect(parents).toBe(count - 20000);

  const words = lodNodes.bundles.lodNodes.channels.node.data;
  const cut = new LodCut();
  for (const budget of [1, 100, 5000]) {
    const { selected } = cut.select(
      [{ chunks: [words], origin: [0, 0, 30], facing: [0, 0, -1], scale: 1e6 }],
      { budget },
    );
    expect(selected).toBeLessThanOrEqual(budget);
    expect(selected).toBeGreaterThan(budget * 0.3);
  }

  // A larger base keeps fewer parents, and the same input builds the same tree
  const fine = LodBuilder.build(input, { method: "quality", base: 1.2 });
  const coarse = LodBuilder.build(input, { method: "quality", base: 4 });
  expect(fine.splats.count).toBeGreaterThan(count);
  expect(coarse.splats.count).toBeLessThan(count);
  const again = LodBuilder.build(input, { method: "quality" });
  expect(wordsOf(again.splats)[0]).toEqual(a);
  expect(LodTree.find(again.splats)!.channels.node.data).toEqual(tree);

  // One place, and two splats
  const same = cloud(300, 5, false);
  const s = Splats.makeExtSplat();
  for (let i = 0; i < 300; i += 1) {
    Splats.decodeExt(ext(same), i, s);
    s.center = { x: 1, y: 2, z: 3 };
    Splats.encodeExt(ext(same), i, s);
  }
  const merged = LodBuilder.build(same, { method: "quality" });
  expect(LodNodes.leaves(merged.lodNodes)).toHaveLength(300);
  expect(
    validTree(
      LodTree.find(merged.splats)!.channels.node.data,
      merged.splats.count,
    ),
  ).toBeUndefined();
  expect(
    LodBuilder.build(cloud(2, 8, false), { method: "quality" }).splats.count,
  ).toBe(3);
});
