import { expect, test, vi } from "vitest";
import { Splats } from "@sparkjsdev/radix/core";
import { LodNodes } from "@sparkjsdev/radix/addons/spark-lod/core";
import { checker, treeSource, validTree } from "../helpers.js";

const wordsOf = (nodes: {
  bundles: { lodNodes: { channels: { node: { data: Uint32Array } } } };
}) => nodes.bundles.lodNodes.channels.node.data;

test("treeSource makes a tree in file order", () => {
  for (const count of [1, 2, 7, 5000]) {
    const source = treeSource(count, { seed: count });
    expect(
      validTree(source.bundles.lodTree.channels.node.data, count),
      `${count} nodes`,
    ).toBeUndefined();
  }
});

test("LodNodes.from: the same children and centers from ext, cov and packed tables, sizes within their codecs; leaves", () => {
  const count = 4000;
  const source = treeSource(count);
  const tree = source.bundles.lodTree.channels.node.data;
  const ext = LodNodes.from(source);
  expect(ext.count).toBe(count);
  expect(Object.keys(ext.bundles)).toEqual(["lodNodes"]);
  expect(LodNodes.BUNDLE.serialize).toBe(false);

  const s = Splats.makeSplat();
  const words = wordsOf(ext);
  const floats = new Float32Array(words.buffer);
  const exact = checker();
  for (let i = 0; i < count; i += 1) {
    Splats.load(source.bundles.extSplats, i, s);
    exact.that(
      floats[i * 5] === s.center.x && floats[i * 5 + 2] === s.center.z,
      () => `center of node ${i}`,
    );
    exact.that(
      LodNodes.childCount(ext, i) === tree[i * 2] &&
        LodNodes.childStart(ext, i) === tree[i * 2 + 1],
      () => `children of node ${i}`,
    );
    const mean = (s.scales.x + s.scales.y + s.scales.z) / 3;
    // After Spark: an opacity above 1 stands for 1 to 5, each step 0.7 of the size
    const expected =
      2 * mean * (s.opacity > 1 ? 1 + 0.7 * (s.opacity * 4 - 4) : 1);
    exact.that(
      Math.abs(Math.log(LodNodes.nodeSize(ext, i) / expected)) < 2 ** -9,
      () => `size of node ${i}: ${LodNodes.nodeSize(ext, i)} for ${expected}`,
    );
  }
  expect(exact.problem).toBeUndefined();

  const leaves = LodNodes.leaves(ext);
  const expected = Array.from({ length: count }, (_, i) => i).filter(
    (i) => tree[i * 2] === 0,
  );
  expect([...leaves]).toEqual(expected);
  expect(leaves.length).toBeGreaterThan(count / 2);

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const cov = LodNodes.from(Splats.convert(source, { layout: "covSplats" }));
    const packed = LodNodes.from(
      Splats.convert(source, { layout: "packedSplats" }),
    );
    expect(warn).not.toHaveBeenCalled();
    for (const [name, other, ln, center] of [
      ["cov", cov, 0.02, 0],
      // 8-bit ln scales and opacities, half-float centers
      ["packed", packed, 0.06, 2e-3],
    ] as const) {
      const got = wordsOf(other);
      const gotFloats = new Float32Array(got.buffer);
      const close = checker();
      for (let i = 0; i < count; i += 1) {
        close.that(
          (got[i * 5 + 3] & 0xffff) === tree[i * 2] &&
            got[i * 5 + 4] === tree[i * 2 + 1],
          () => `${name} children of node ${i}`,
        );
        close.that(
          Math.abs(gotFloats[i * 5 + 1] - floats[i * 5 + 1]) <=
            center * (1 + Math.abs(floats[i * 5 + 1])),
          () => `${name} center of node ${i}`,
        );
        close.that(
          Math.abs(
            Math.log(LodNodes.nodeSize(other, i) / LodNodes.nodeSize(ext, i)),
          ) < ln,
          () => `${name} size of node ${i}`,
        );
      }
      expect(close.problem).toBeUndefined();
    }
    // Without lodOpacity, merged nodes lose what their opacity adds
    LodNodes.from(
      Splats.convert(source, {
        layout: "packedSplats",
        encoding: { lodOpacity: false },
      }),
    );
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }

  expect(() => LodNodes.from(Splats.make(10))).toThrow("no lodTree bundle");
  const wide = treeSource(10);
  wide.bundles.lodTree.channels.node.data[0] = 70000;
  expect(() => LodNodes.from(wide)).toThrow("70000 children");
});
