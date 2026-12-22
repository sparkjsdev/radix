import {
  RdxFile,
  Sh,
  Splats,
  writeSplats,
  type ArrayData,
} from "@sparkjsdev/radix";
import {
  LodNodes,
  LodRad,
  LodTree,
  loadLodSplats,
} from "@sparkjsdev/radix/addons/spark-lod";
import { expect, test } from "vitest";
import { RAD_F32, treeSource } from "../../../unit/addons/spark-lod/helpers.js";

const COUNT = 90000;

const wordsOf = (nodes: ArrayData) =>
  (nodes.bundles.lodNodes.channels.node.data as Uint32Array).subarray(
    0,
    nodes.count * 5,
  );

test("loadLodSplats on a worker and on this thread: the splats without a lodTree bundle, and the nodes", async () => {
  const source = treeSource(COUNT, { seed: 5 });
  Sh.add(source, "ext", 1);
  const expected = wordsOf(LodNodes.from(source));
  const rad = await LodRad.write(source, { radEncodings: RAD_F32 });
  const rdx = await RdxFile.encode(source);

  for (const worker of [true, false]) {
    for (const [name, file] of [
      ["tree.rad", rad],
      ["tree.rdx", rdx],
    ] as const) {
      const label = `${name}, worker ${worker}`;
      let reported = 0;
      const { splats, lodNodes } = await loadLodSplats(file.slice(), {
        name,
        worker,
        onProgress: (fraction) => (reported = Math.max(reported, fraction)),
      });
      expect(splats.count, label).toBe(COUNT);
      expect(LodTree.find(splats), label).toBeUndefined();
      expect(Object.keys(splats.bundles).sort(), label).toEqual([
        "extSh",
        "extSplats",
      ]);
      expect(lodNodes.count, label).toBe(COUNT);
      expect(wordsOf(lodNodes), label).toMatchNodes(expected);
      expect(reported, `${label}: progress`).toBe(1);
    }
  }

  const url = URL.createObjectURL(new Blob([rad]));
  try {
    const stages = new Set<string>();
    const { splats, lodNodes } = await loadLodSplats(url, {
      name: "tree.rad",
      layout: "packedSplats",
      sh: false,
      onProgress: (_, stage) => stages.add(stage),
    });
    expect(Object.keys(splats.bundles)).toEqual(["packedSplats"]);
    expect(
      Splats.packedEncodingOf(splats.bundles.packedSplats).lodOpacity,
    ).toBe(true);
    expect(lodNodes.count).toBe(COUNT);
    expect([...stages]).toContain("decoding");
  } finally {
    URL.revokeObjectURL(url);
  }
});

test("loadLodSplats rejects a file without a tree at its first bytes and leaves the caller its bytes, or loads it as plain splats where a tree is optional", async () => {
  const plain = Splats.make(3000);
  const s = Splats.makeExtSplat();
  for (let i = 0; i < plain.count; i += 1) {
    Splats.encodeExt(plain.bundles.extSplats, i, s);
  }
  for (const format of ["rad", "rdx", "ply", "spz"] as const) {
    const bytes = await writeSplats(plain, format, { worker: false });
    await expect(
      loadLodSplats(bytes, { name: `plain.${format}` }),
      format,
    ).rejects.toThrow("has no LoD tree");
    expect(bytes.byteLength, `${format}: not transferred`).toBeGreaterThan(0);

    const url = URL.createObjectURL(new Blob([bytes]));
    try {
      await expect(
        loadLodSplats(url, { name: `plain.${format}` }),
        `${format} from a URL`,
      ).rejects.toThrow("has no LoD tree");

      // Where a tree is optional the file loads as its splats, with no nodes
      for (const [label, source, worker] of [
        ["from a URL", url, true],
        ["from bytes", bytes.slice(), true],
        ["on this thread", bytes.slice(), false],
      ] as const) {
        const loaded = await loadLodSplats(source, {
          name: `plain.${format}`,
          tree: "optional",
          worker,
        });
        expect(loaded.lodNodes, `${format} ${label}`).toBeUndefined();
        expect(loaded.splats.count, `${format} ${label}`).toBe(3000);
        expect(Splats.get(loaded.splats).name).toBe("extSplats");
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  // And a file with a tree comes with its nodes all the same
  const tree = treeSource(5000, { seed: 2 });
  const withTree = await loadLodSplats(await LodRad.write(tree), {
    name: "tree.rad",
    tree: "optional",
  });
  expect(withTree.lodNodes?.count).toBe(5000);
  await expect(
    loadLodSplats(new Uint8Array(64), { name: "nothing.bin" }),
  ).rejects.toThrow("Unknown splat file format");

  const controller = new AbortController();
  controller.abort(new Error("stopped"));
  await expect(
    loadLodSplats(new Uint8Array(64), { signal: controller.signal }),
  ).rejects.toThrow("stopped");
});
