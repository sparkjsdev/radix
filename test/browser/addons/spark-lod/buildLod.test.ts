import { Splats, type ArrayData } from "@sparkjsdev/radix";
import {
  LodBuilder,
  LodNodes,
  LodSelector,
  LodTree,
  buildLod,
} from "@sparkjsdev/radix/addons/spark-lod";
import { expect } from "vitest";
import {
  LodWorkers,
  type LodWorker,
} from "../../../../addons/spark-lod/workers.js";
// For the matchers of the core tests
import "../../../unit/addons/spark-lod/helpers.js";
import { test } from "../../fixtures.js";
import { makeCamera, randomSplats, splatData } from "../../helpers.js";

const wordsOf = (data: ArrayData, bundle: string, channel: string) =>
  data.bundles[bundle].channels[channel].data as Uint32Array;

test("buildLod builds on a worker what LodBuilder.build builds here, and leaves its input usable unless it is transferred", async () => {
  const input = splatData(randomSplats(20000, 8));
  const before = wordsOf(input, "extSplats", "extA").slice();
  const here = LodBuilder.build(input);

  const fractions: number[] = [];
  const built = await buildLod(input, {
    onProgress: (fraction) => fractions.push(fraction),
  });
  expect(fractions.at(-1)).toBe(1);
  expect(wordsOf(input, "extSplats", "extA")).toEqual(before);
  expect(built.splats.count).toBe(here.splats.count);
  for (const [bundle, channel] of [
    ["extSplats", "extA"],
    ["extSplats", "extB"],
    ["lodTree", "node"],
  ]) {
    expect(
      wordsOf(built.splats, bundle, channel),
      `${bundle}.${channel}`,
    ).toEqualValues(wordsOf(here.splats, bundle, channel));
  }
  expect(wordsOf(built.lodNodes, "lodNodes", "node")).toEqualValues(
    wordsOf(here.lodNodes, "lodNodes", "node"),
  );
  expect(LodTree.find(built.splats)).toBeDefined();

  const local = await buildLod(input, { worker: false, base: 2 });
  expect(local.splats.count).toBeLessThan(built.splats.count);

  // A packed tree keeps its opacities above 1, and a transfer empties the input
  const packed = await buildLod(input, {
    layout: "packedSplats",
    transfer: true,
  });
  expect(
    Splats.packedEncodingOf(packed.splats.bundles.packedSplats).lodOpacity,
  ).toBe(true);
  expect(wordsOf(input, "extSplats", "extA")).toHaveLength(0);
});

test("buildLod: an abort ends a build before it starts, and one under way with its worker, which the pool replaces", async () => {
  const controller = new AbortController();
  const aborted = buildLod(splatData(randomSplats(20000, 9)), {
    signal: controller.signal,
  });
  controller.abort(new Error("stop"));
  await expect(aborted).rejects.toThrow("stop");

  // An abort while the builder runs terminates its worker, and the pool goes on without it
  const pool = LodWorkers as unknown as { workers: LodWorker[] };
  const midway = new AbortController();
  let during: LodWorker[] = [];
  const stopped = buildLod(splatData(randomSplats(150000, 10)), {
    method: "quality",
    signal: midway.signal,
    onProgress: () => {
      during = [...pool.workers];
      midway.abort(new Error("stop midway"));
    },
  });
  await expect(stopped).rejects.toThrow("stop midway");
  expect(during.filter((worker) => worker.dead)).toHaveLength(1);
  expect(pool.workers.some((worker) => worker.dead)).toBe(false);
  const after = await buildLod(splatData(randomSplats(2000, 11)));
  expect(LodNodes.leaves(after.lodNodes)).toHaveLength(2000);
});

test("what buildLod returns is what a selector takes", async ({ renderer }) => {
  const built = await buildLod(splatData(randomSplats(20000, 8)));
  const selector = new LodSelector({ renderer, debug: true });
  try {
    const leaves = LodNodes.leaves(built.lodNodes).length;
    const tree = selector.addTree(built);
    expect(tree.count).toBe(built.splats.count);
    expect(Object.keys(tree.splats!.bundles)).toEqual(["extSplats"]);
    const camera = makeCamera(renderer, [0, 0, 3]);
    const [all] = (await selector.traverse(camera, [tree], {
      minPixels: 1e-6,
    }))!;
    expect(all!.count).toBe(leaves);
    const [few] = (await selector.traverse(camera, [tree], { budget: 300 }))!;
    expect(few!.count).toBeLessThanOrEqual(300);
    expect(few!.count).toBeGreaterThan(150);
    all!.release!();
    few!.release!();
  } finally {
    selector.dispose();
  }
});
