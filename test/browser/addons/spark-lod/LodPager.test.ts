import * as THREE from "three";
import {
  Sh,
  ShPalette,
  SplatRenderer,
  Splats,
  type AnySplatObject,
  type ArrayData,
  type ShDegree,
  type StoredSplats,
} from "@sparkjsdev/radix";
import {
  LodMemorySource,
  LodNodes,
  LodPager,
  LodRad,
  LodSelector,
  RadSource,
  type LodDirtyOptions,
  type LodInstanceLike,
  type LodSource,
  type LodTreeHandle,
} from "@sparkjsdev/radix/addons/spark-lod";
import type { WebGPURenderer } from "three/webgpu";
import { expect, vi } from "vitest";
import { rng, treeSource } from "../../../unit/addons/spark-lod/helpers.js";
import { onWebGPU, test } from "../../fixtures.js";
import { makeCamera, meanAbsDiff } from "../../helpers.js";
import {
  cutProblem,
  MemorySource,
  referenceCut,
  show,
  sleep,
  SourceRows,
  wordsOf,
} from "./lod.js";

const HEIGHT = 720;
// Ten chunks, and three
const big = treeSource(600000, { seed: 9 });
const bigWords = wordsOf(big);
const bigRows = new SourceRows(big);
const small = treeSource(170000, { seed: 21, size: 5 });
const smallWords = wordsOf(small);
const smallRows = new SourceRows(small);

const sum = (pixels: Uint8Array) =>
  pixels.reduce((total, value) => total + value, 0);

// Cuts and shows, once at least, until the view and the pages are at rest
async function settle(
  selector: LodSelector,
  pager: LodPager,
  camera: THREE.Camera,
  instances: readonly LodInstanceLike[],
  options: LodDirtyOptions,
  shown: (objects: (AnySplatObject | undefined)[]) => Promise<unknown>,
) {
  let objects: (AnySplatObject | undefined)[] = [];
  for (let i = 0; i < 2000; i += 1) {
    if (i === 0 || selector.isDirty(camera, instances, options)) {
      objects = (await selector.traverse(camera, instances, {
        ...options,
        queue: true,
      }))!;
      await shown(objects);
      continue;
    }
    const { loading, staged, wanted } = pager.stats();
    if (loading + staged + wanted === 0) {
      return objects;
    }
    await sleep(2);
  }
  throw new Error("the view did not settle");
}

test("LodPager.pagesFor counts the layout, the SH and the textures' padding", ({
  renderer,
}) => {
  // 2 MB a page of ext splats, in layers of 64 pages once a layer is full
  expect(LodPager.pagesFor(1024)).toBe(512);
  expect(LodPager.pagesFor(100)).toBe(48);
  expect(LodPager.pagesFor(100, { layout: "packedSplats" })).toBe(96);
  expect(LodPager.pagesFor(1)).toBe(0);
  const withSh = LodPager.pagesFor(1024, { sh: { degree: 3 } });
  expect(withSh).toBeLessThan(512);
  expect(LodPager.pagesFor(1024, { sh: { degree: 1 } })).toBeGreaterThan(
    withSh,
  );
  expect(
    LodPager.pagesFor(1024, { sh: { degree: 3, palette: true } }),
  ).toBeGreaterThan(400);
  // A pool of labels keeps two bytes a splat whatever the degree, which it need not give
  expect(LodPager.pagesFor(1024, { sh: { palette: true } })).toBe(
    LodPager.pagesFor(1024, { sh: { degree: 1, palette: true } }),
  );
  const labels = new LodPager({ renderer, pages: 2, sh: { palette: true } });
  expect(labels.format.sh).toEqual({ codec: "ext", degree: 4, palette: true });
  expect(Object.keys(labels.splats.bundles)).toEqual(["extSplats", "shLabel"]);
  labels.dispose();

  expect(() => new LodPager({ renderer, megabytes: 64, pages: 4 })).toThrow(
    "megabytes or pages",
  );
  expect(() => new LodPager({ renderer, megabytes: 1 })).toThrow(
    "does not hold one page",
  );
  // An option that is no count or size is refused by name, before the pool is made
  for (const [options, message] of [
    [{ pages: 2.5 }, "LodPager: pages must be a whole number"],
    [{ pages: 0 }, "LodPager: pages must be a whole number"],
    [{ megabytes: NaN }, "LodPager: megabytes must be a number"],
    [{ pages: 4, retryDelayMs: -1 }, "LodPager: retryDelayMs must be a number"],
    [{ pages: 4, window: NaN }, "window must be a whole number"],
    [{ pages: 4, reserve: 1.5 }, "reserve must be a whole number"],
    [{ pages: 4, placeLimit: 0 }, "placeLimit must be a whole number"],
  ] as const) {
    expect(() => new LodPager({ renderer, ...options }), message).toThrow(
      message,
    );
  }
  const pager = new LodPager({ renderer, megabytes: 100 });
  expect(pager.pages).toBe(48);
  expect(pager.stats()).toMatchObject({
    pages: 48,
    megabytes: 96,
    slots: 48,
    free: 48,
    resident: 0,
  });
  expect([pager.reserve, pager.window, pager.placeLimit]).toEqual([8, 6, 8]);
  expect(pager.format).toEqual({
    layout: "extSplats",
    encoding: undefined,
    sh: false,
  });
  pager.dispose();

  const packed = new LodPager({
    renderer,
    pages: 3,
    layout: "packedSplats",
    encoding: { rgbMin: -0.1, rgbMax: 1.2 },
    sh: { degree: 2 },
  });
  expect(packed.format).toEqual({
    layout: "packedSplats",
    encoding: {
      ...Splats.DEFAULT_PACKED_ENCODING,
      rgbMin: -0.1,
      rgbMax: 1.2,
      lodOpacity: true,
    },
    sh: { codec: "packed", degree: 2, palette: false },
  });
  expect(Object.keys(packed.splats.bundles)).toEqual([
    "packedSplats",
    "packedSh",
  ]);
  expect(packed.reserve).toBe(1);
  packed.dispose();
});

test("a streamed tree: its chunks land in the pool, and the cut settles to the whole tree's", async ({
  renderer,
}) => {
  const source = new MemorySource(big);
  const pager = new LodPager({ renderer, pages: 24, debug: true });
  const invalidated = new Set<LodTreeHandle>();
  const selector = new LodSelector({
    renderer,
    pager,
    minPixels: 5,
    debug: true,
    onInvalidate: (tree) => invalidated.add(tree),
  });
  const camera = makeCamera(renderer, [0, 0, 12]);
  const sortMode = onWebGPU ? "gpu" : "cpu";
  const splats = new SplatRenderer({ renderer, sortMode, autoSort: false });
  const scene = new THREE.Scene().add(splats);
  try {
    const tree = selector.addTree(source);
    expect(tree.count).toBe(big.count);
    expect(tree.pager).toBe(pager);
    expect(tree.source).toBe(source);
    expect(tree.splats).toBe(pager.splats);
    // A cut before the root has landed draws nothing
    const options = { height: HEIGHT, shownBy: splats };
    expect(tree.ready).toBe(false);
    const early = selector.traverse(camera, [tree], options)!;
    expect(await early).toEqual([undefined]);
    expect(selector.isStale()).toBe(invalidated.has(tree));
    // Not at rest while the tree streams in
    let rested = false;
    const atRest = selector
      .settled(camera, [tree], options)
      .then(() => (rested = true));
    expect(selector.isSettled(camera, [tree], options)).toBe(false);

    let pixels: Uint8Array = new Uint8Array();
    const objects = await settle(
      selector,
      pager,
      camera,
      [tree],
      options,
      async (cut) => {
        pixels = await show(renderer, splats, camera, cut, scene);
        // Every list is a cut of the tree, of the source's own rows
        for (const object of cut) {
          if (object) {
            expect(cutProblem(bigWords, await bigRows.of(object))).toBe(
              undefined,
            );
          }
        }
      },
    );
    expect(invalidated.has(tree)).toBe(true);
    expect(tree.ready).toBe(true);
    expect(selector.isStale()).toBe(false);
    // At rest by the selector's word too: no cut is due and the pager has
    // nothing loading, staged, waiting to load or leaving a slot
    await atRest;
    expect(rested).toBe(true);
    expect(selector.isSettled(camera, [tree], options)).toBe(true);
    expect(selector.isDirty(camera, [tree], options)).toBe(false);
    expect(pager.stats()).toMatchObject({
      loading: 0,
      staged: 0,
      wanted: 0,
      retiring: 0,
    });
    const reference = referenceCut(bigWords, {
      camera,
      height: HEIGHT,
      minPixels: 5,
    });
    expect(reference.length).toBeGreaterThan(50000);
    expect(await bigRows.of(objects[0]!)).toEqualValues(reference);
    expect(sum(pixels)).toBeGreaterThan(10000);

    const stats = pager.stats();
    expect(stats.resident).toBeGreaterThan(3);
    expect(stats).toMatchObject({
      loading: 0,
      staged: 0,
      wanted: 0,
      retiring: 0,
      rootless: 0,
      failures: 0,
      placed: stats.resident,
      free: 24 - stats.resident,
    });
    expect(source.loads).toBe(stats.resident);
    // The source hears the chunks from the least needed to the root
    expect(source.touched.at(-1)).toBe(0);
    expect(source.touched.length).toBeGreaterThanOrEqual(stats.resident);

    // A budget cuts the same pool
    const budgeted = (await selector.traverse(camera, [tree], {
      height: HEIGHT,
      budget: 20000,
    }))!;
    expect(await bigRows.of(budgeted[0]!)).toEqualValues(
      referenceCut(bigWords, {
        camera,
        height: HEIGHT,
        minPixels: 5,
        budget: 20000,
      }),
    );
    budgeted[0]!.release!();

    // Removed, the tree's object still draws from its slots until its release
    tree.remove();
    await vi.waitFor(() => expect(pager.stats().resident).toBe(0));
    expect(pager.stats().held).toBeGreaterThan(0);
    expect(await bigRows.of(objects[0]!)).toEqualValues(reference);
    expect(await selector.traverse(camera, [tree])).toEqual([undefined]);
    await show(renderer, splats, camera, [], scene);
    await vi.waitFor(() =>
      expect(pager.stats()).toMatchObject({ held: 0, free: 24, claims: 0 }),
    );
  } finally {
    splats.dispose();
    selector.dispose();
    pager.dispose();
  }
});

// Each sort mode from two seeds, a test each
const STRESS = (
  onWebGPU ? (["gpu", "cpu"] as const) : (["cpu"] as const)
).flatMap((sortMode) => [11, 12].map((seed) => ({ sortMode, seed })));

test.for(STRESS)(
  "a small pool, late and failing loads, a jumping camera, trees added and removed, the $sortMode sort from seed $seed: every list reads its source's rows",
  // Several seconds here, and more on a CI runner's GPU
  { timeout: 120_000 },
  async ({ sortMode, seed }, { renderer }) => {
    const random = rng(seed);
    // Loads start when the pager plans, so their delays are drawn apart from
    // the camera's path, which the seed alone then gives
    const jitter = rng(seed + 100);
    const source = new MemorySource(big);
    const other = new MemorySource(small);
    for (const each of [source, other]) {
      // Every sixth load fails: by chance, a run could go without a failure
      let loads = 0;
      each.delay = () => jitter() * 12;
      each.fails = () => (loads += 1) % 6 === 0;
    }
    let heard = 0;
    const pager = new LodPager({
      renderer,
      pages: 7,
      retryDelayMs: 10,
      onLoadError: () => (heard += 1),
      debug: true,
    });
    expect(pager.reserve).toBe(3);
    const stale = new Set<LodTreeHandle>();
    const selector = new LodSelector({
      renderer,
      pager,
      minPixels: 4,
      debug: true,
      onInvalidate: (tree) => stale.add(tree),
    });
    const camera = makeCamera(renderer, [0, 0, 12]);
    const splats = new SplatRenderer({ renderer, sortMode, autoSort: false });
    const scene = new THREE.Scene().add(splats);
    const aside = new THREE.Matrix4().makeTranslation(6, 0, 0);
    const info = new Map<LodTreeHandle, [Uint32Array, SourceRows]>();
    const add = (from: MemorySource) => {
      const tree = selector.addTree(from);
      info.set(
        tree,
        from === source ? [bigWords, bigRows] : [smallWords, smallRows],
      );
      return tree;
    };
    // Objects that were cut and never shown, released late
    const loose: AnySplatObject[] = [];
    let drawn = 0;
    try {
      let first: LodTreeHandle | undefined = add(source);
      let second: LodTreeHandle | undefined;
      for (let step = 0; step < 8; step += 1) {
        camera.position.set(
          (random() - 0.5) * 14,
          (random() - 0.5) * 14,
          3 + random() * 16,
        );
        camera.lookAt(random() * 6, random() - 0.5, random() - 0.5);
        if (step === 2) {
          second = add(other);
        }
        if (step === 4) {
          first!.remove();
          first = undefined;
        }
        if (step === 6) {
          first = add(source);
          second!.remove();
          second = undefined;
        }
        const instances = [
          ...(first ? [first] : []),
          ...(second ? [{ tree: second, matrixWorld: aside }] : []),
        ];
        for (let i = 0; i < 6; i += 1) {
          const objects = (await selector.traverse(camera, instances, {
            queue: true,
            height: HEIGHT,
            budget: random() < 0.3 ? 60000 : undefined,
          }))!;
          for (const [at, object] of objects.entries()) {
            if (!object) {
              continue;
            }
            const tree =
              "tree" in instances[at] ? instances[at].tree : instances[at];
            const [words, rows] = info.get(tree as LodTreeHandle)!;
            expect(
              cutProblem(words, await rows.of(object)),
              `step ${step}, cut ${i}, instance ${at}`,
            ).toBe(undefined);
          }
          if (random() < 0.25) {
            loose.push(...objects.filter((object) => object !== undefined));
          } else {
            const pixels = await show(renderer, splats, camera, objects, scene);
            drawn += sum(pixels) > 0 ? 1 : 0;
          }
          while (loose.length > 0 && random() < 0.4) {
            loose.shift()!.release!();
          }
          await sleep(random() * 8);
        }
      }
      loose.splice(0).forEach((object) => object.release!());

      // At rest every wanted chunk is resident and nothing is stale
      const instances = [first!];
      const objects = await settle(
        selector,
        pager,
        camera,
        instances,
        { height: HEIGHT, shownBy: splats },
        (cut) => show(renderer, splats, camera, cut, scene),
      );
      expect(cutProblem(bigWords, await bigRows.of(objects[0]!))).toBe(
        undefined,
      );
      expect(selector.isStale()).toBe(false);
      const stats = pager.stats();
      expect(stats).toMatchObject({
        loading: 0,
        staged: 0,
        wanted: 0,
        rootless: 0,
        claims: selector.stats().objects,
      });
      expect(stats.resident).toBeLessThanOrEqual(7 - pager.reserve);
      expect(stats.retired).toBeGreaterThan(0);
      expect(stats.failures).toBeGreaterThan(0);
      expect(stats.failures).toBeLessThanOrEqual(source.failed + other.failed);
      expect(heard).toBe(stats.failures);
      expect(stale.size).toBeGreaterThan(0);
      expect(drawn).toBeGreaterThan(10);
      expect(pager.error).toBeUndefined();
      expect(selector.error).toBeUndefined();

      // The selector goes: its pager is emptied, and serves the next one
      const kept = objects[0]!;
      selector.dispose();
      await vi.waitFor(() => expect(pager.stats().resident).toBe(0));
      expect(await bigRows.of(kept)).toHaveLength(kept.count);
      await show(renderer, splats, camera, [], scene);
      await vi.waitFor(() =>
        expect(pager.stats()).toMatchObject({ free: 7, held: 0, claims: 0 }),
      );

      const next = new LodSelector({
        renderer,
        pager,
        minPixels: 4,
        debug: true,
      });
      try {
        const tree = next.addTree(source);
        const again = await settle(
          next,
          pager,
          camera,
          [tree],
          { height: HEIGHT, shownBy: splats },
          (cut) => show(renderer, splats, camera, cut, scene),
        );
        expect(cutProblem(bigWords, await bigRows.of(again[0]!))).toBe(
          undefined,
        );
      } finally {
        next.dispose();
      }
    } finally {
      splats.dispose();
      selector.dispose();
      pager.dispose();
    }
  },
);

test("a pager serves one selector, a load that fails for good leaves its tree out while the others stream on, and more trees than slots wait without a root", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const errors: Error[] = [];
  const loadErrors: {
    error: unknown;
    chunk: number;
    failures: number;
    final: boolean;
  }[] = [];
  const pager = new LodPager({
    renderer,
    pages: 3,
    onError: (error) => errors.push(error),
    onLoadError: (error, { chunk, failures, final }) =>
      loadErrors.push({ error, chunk, failures, final }),
  });
  const selector = new LodSelector({ renderer, pager });
  const second = new LodSelector({ renderer });
  const camera = makeCamera(renderer, [0, 0, 12]);
  try {
    expect(() => second.addTree(new MemorySource(small))).toThrow(
      "needs a pager",
    );
    const trees = [0, 1, 2].map(() =>
      selector.addTree(new MemorySource(small)),
    );
    expect(() => second.addTree(new MemorySource(small), { pager })).toThrow(
      "serves one selector",
    );
    // A cut's objects are released when the next one comes, as a renderer would
    let held: (AnySplatObject | undefined)[] = [];
    const swap = (cut: (AnySplatObject | undefined)[]) => {
      held.forEach((object) => object?.release!());
      held = cut;
      return Promise.resolve();
    };
    // Two slots outside the reserve: the third tree has no root
    const objects = await settle(selector, pager, camera, trees, {}, swap);
    expect(objects.map((object) => object !== undefined)).toEqual([
      true,
      true,
      false,
    ]);
    expect(pager.stats()).toMatchObject({ rootless: 1, resident: 2 });
    expect(warned.mock.calls.map(([text]) => String(text))).toEqual([
      "LodPager: 1 trees have no slot for their root in a pool of 3 pages, and draw nothing",
    ]);
    trees[0].remove();
    objects[0]!.release!();
    const after = await settle(
      selector,
      pager,
      camera,
      trees.slice(1),
      {},
      swap,
    );
    expect(after.map((object) => object !== undefined)).toEqual([true, true]);
    expect(pager.stats().rootless).toBe(0);

    // A chunk of the wrong size is the same at every try: it fails for good
    trees[1].remove();
    after[0]!.release!();
    const bad = new MemorySource(small);
    const load = bad.load.bind(bad);
    bad.load = async (chunk, options) => {
      const loaded = await load(chunk, options);
      loaded.splats.count -= 1;
      return loaded;
    };
    // Nothing of a tree loads before a traverse call is given it, or preload
    const added = selector.addTree(bad);
    await sleep(10);
    expect(bad.loads).toBe(0);
    expect(added.error).toBeUndefined();
    selector.preload([added]);
    // A view of the tree never comes to rest, and settled says why
    await expect(selector.settled(camera, [added, trees[2]])).rejects.toThrow(
      /came with 65535 splats/,
    );
    expect(added.error?.message).toMatch(/came with 65535 splats/);
    expect(added.ready).toBe(false);
    expect(loadErrors).toEqual([
      { error: added.error, chunk: 0, failures: 1, final: true },
    ]);
    // The pager goes on: only the tree's root is left out, with no slot kept for it
    expect(errors).toEqual([]);
    expect(pager.error).toBeUndefined();
    expect(pager.stats()).toMatchObject({ dead: 1, failing: 0, rootless: 0 });
    // It is not loaded again. A cut draws nothing of it, and the tree beside it as before.
    const still = (await selector.traverse(camera, [added, trees[2]], {
      queue: true,
    }))!;
    await swap(still);
    expect(still[0]).toBeUndefined();
    expect(await smallRows.of(still[1]!)).toHaveLength(still[1]!.count);
    await sleep(20);
    expect(bad.loads).toBe(1);
    await expect(selector.settled(camera, [added])).rejects.toBe(added.error);
    // Another tree streams into the slot the failed one never took
    const next = selector.addTree(new MemorySource(small));
    const last = await settle(
      selector,
      pager,
      camera,
      [added, trees[2], next],
      {},
      swap,
    );
    expect(last.map((object) => object !== undefined)).toEqual([
      false,
      true,
      true,
    ]);
    expect(await smallRows.of(last[2]!)).toHaveLength(last[2]!.count);
    expect(bad.loads).toBe(1);
    // Removed, the tree's failure is forgotten, and a view without it comes to rest
    added.remove();
    expect(pager.stats().dead).toBe(0);
    await settle(selector, pager, camera, [trees[2], next], {}, swap);
    await selector.settled(camera, [trees[2], next], {
      signal: AbortSignal.timeout(5000),
    });
    expect(errors).toEqual([]);
  } finally {
    warned.mockRestore();
    selector.dispose();
    second.dispose();
    pager.dispose();
  }
});

test("a load whose error a source marks fatal is not tried again, the tree beside it streams on, and the pager logs it once", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer, [0, 0, 12]);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const stopped: Error[] = [];
  const quiet = new LodPager({
    renderer,
    pages: 3,
    onError: (error) => stopped.push(error),
  });
  const source = new MemorySource(small);
  let tries = 0;
  source.load = () => {
    tries += 1;
    return Promise.reject(
      Object.assign(new Error("no such file"), { fatal: true }),
    );
  };
  const other = new LodSelector({ renderer, pager: quiet });
  let shown: (AnySplatObject | undefined)[] = [];
  try {
    const missing = other.addTree(source);
    const good = other.addTree(new MemorySource(small));
    other.preload();
    await expect(other.settled(camera, [missing, good])).rejects.toThrow(
      "no such file",
    );
    expect(missing.error?.message).toBe("no such file");
    expect(good.error).toBeUndefined();
    const cut = await settle(
      other,
      quiet,
      camera,
      [missing, good],
      {},
      (to) => {
        shown.forEach((object) => object?.release!());
        shown = to;
        return Promise.resolve();
      },
    );
    expect(cut.map((object) => object !== undefined)).toEqual([false, true]);
    expect(tries).toBe(1);
    expect([quiet.error, other.error]).toEqual([undefined, undefined]);
    expect(stopped).toEqual([]);
    // At rest by isSettled, which only says that nothing more is coming
    await vi.waitFor(() =>
      expect(other.isSettled(camera, [missing, good])).toBe(true),
    );
    // Without onLoadError the pager logs it, once for the tree
    expect(
      logged.mock.calls.filter(([text]) =>
        String(text).includes("failed to load for good"),
      ),
    ).toHaveLength(1);
  } finally {
    shown.forEach((object) => object?.release!());
    other.dispose();
    quiet.dispose();
    logged.mockRestore();
  }
});

test("failed loads reach onLoadError, callbacks that throw stop nothing, and a pager disposed first takes its trees along", async ({
  renderer,
}) => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const camera = makeCamera(renderer, [0, 0, 12]);
  let held: (AnySplatObject | undefined)[] = [];
  const swap = (cut: (AnySplatObject | undefined)[]) => {
    held.forEach((object) => object?.release!());
    held = cut;
    return Promise.resolve();
  };
  // A source whose first loads fail
  const failing = (failures: number) => {
    const source = new MemorySource(small);
    source.fails = () => failures-- > 0;
    return source;
  };

  const source = failing(3);
  const touch = source.touch.bind(source);
  source.touch = (chunks) => {
    touch(chunks);
    throw new Error("the app's touch threw");
  };
  const heard: [number, number, string][] = [];
  const from: LodSource[] = [];
  const errors: Error[] = [];
  const invalidated: LodTreeHandle[] = [];
  const pager = new LodPager({
    renderer,
    pages: 6,
    retryDelayMs: 4,
    onLoadError: (error, load) => {
      from.push(load.source);
      heard.push([load.chunk, load.failures, (error as Error).message]);
      throw new Error("the app's onLoadError threw");
    },
    onError: (error) => errors.push(error),
  });
  const selector = new LodSelector({
    renderer,
    pager,
    onInvalidate: (tree) => {
      invalidated.push(tree);
      throw new Error("the app's onInvalidate threw");
    },
    onError: (error) => errors.push(error),
  });
  try {
    const tree = selector.addTree(source);
    const objects = await settle(selector, pager, camera, [tree], {}, swap);
    // Every failure of the root, counted in a row, and then it loaded
    expect(heard).toEqual(
      [1, 2, 3].map((failures) => [
        0,
        failures,
        "MemorySource: chunk 0 failed on purpose",
      ]),
    );
    expect(from).toEqual([source, source, source]);
    expect(await smallRows.of(objects[0]!)).toHaveLength(objects[0]!.count);
    expect(pager.stats()).toMatchObject({ failures: 3, failing: 0 });
    expect(invalidated).toContain(tree);
    expect(source.touched.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    expect([pager.error, selector.error]).toEqual([undefined, undefined]);
    const threw = new Set(logged.mock.calls.map(([text]) => text as string));
    expect([...threw].sort()).toEqual([
      "LodPager: a source's touch threw:",
      "LodPager: onLoadError threw:",
      "LodSelector: onInvalidate threw:",
    ]);
    expect(warned).not.toHaveBeenCalled();

    // The pager goes first: its trees leave the selector, whose cuts draw
    // nothing of them, and the view comes to rest
    pager.dispose();
    expect(tree.removed).toBe(true);
    expect(selector.stats().trees).toBe(0);
    await swap((await selector.traverse(camera, [tree], { queue: true }))!);
    expect(held).toEqual([undefined]);
    expect(selector.isDirty(camera, [tree])).toBe(false);
    expect(selector.stats().objects).toBe(0);
    expect(selector.error).toBeUndefined();
    // The selector goes on with another pager's trees
    const next = new LodPager({ renderer, pages: 6 });
    try {
      const again = selector.addTree(new MemorySource(small), { pager: next });
      const drawn = await settle(selector, next, camera, [again], {}, swap);
      expect(drawn[0]!.count).toBeGreaterThan(0);
      await swap([]);
    } finally {
      next.dispose();
    }
  } finally {
    selector.dispose();
    pager.dispose();
    logged.mockRestore();
    warned.mockRestore();
  }
});

test("without onLoadError a pager warns at a chunk's first failure, and once more when it has failed four times in a row", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const camera = makeCamera(renderer, [0, 0, 12]);
  let held: (AnySplatObject | undefined)[] = [];
  const swap = (cut: (AnySplatObject | undefined)[]) => {
    held.forEach((object) => object?.release!());
    held = cut;
    return Promise.resolve();
  };
  // The root's first five loads fail
  let failures = 5;
  const source = new MemorySource(small);
  source.fails = () => failures-- > 0;
  const quiet = new LodPager({ renderer, pages: 6, retryDelayMs: 2 });
  const other = new LodSelector({ renderer, pager: quiet });
  try {
    const tree = other.addTree(source);
    await settle(other, quiet, camera, [tree], {}, swap);
    await swap([]);
    expect(quiet.stats().failures).toBe(5);
    expect(warned.mock.calls.map(([text]) => text as string)).toEqual([
      expect.stringContaining("chunk 0 failed to load and is tried again"),
      expect.stringContaining("chunk 0 has failed to load 4 times in a row"),
    ]);
  } finally {
    other.dispose();
    quiet.dispose();
    warned.mockRestore();
  }
});

test("settled rejects when a pager stops, for the trees it holds, and the selector goes on", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer, [0, 0, 12]);
  // A pager whose upload throws stops, and tells the views that wait for it
  const errors: Error[] = [];
  const pager = new LodPager({
    renderer,
    pages: 6,
    onError: (error) => errors.push(error),
  });
  const selector = new LodSelector({ renderer, pager });
  try {
    const tree = selector.addTree(new MemorySource(small));
    pager.splats.upload = () => {
      throw new Error("the upload failed");
    };
    const waiting = selector.settled(camera, [tree]).then(
      () => undefined,
      (error: Error) => error,
    );
    expect(await selector.traverse(camera, [tree])).toEqual([undefined]);
    const failed = await waiting;
    expect(failed?.message).toBe("the upload failed");
    expect(errors).toEqual([failed]);
    expect(pager.error).toBe(failed);
    // The selector goes on, and a later wait for the tree rejects at once
    expect(selector.error).toBeUndefined();
    await expect(selector.settled(camera, [tree])).rejects.toBe(failed);
    expect(await selector.traverse(camera, [tree], { queue: true })).toEqual([
      undefined,
    ]);
  } finally {
    selector.dispose();
    pager.dispose();
  }
});

test("settled resolves when a pager is disposed while a view waits for its tree, which leaves the selector", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer, [0, 0, 12]);
  const slow = new MemorySource(small);
  slow.load = () => new Promise(() => {});
  const next = new LodPager({ renderer, pages: 6 });
  const other = new LodSelector({ renderer, pager: next });
  try {
    const tree = other.addTree(slow);
    expect(await other.traverse(camera, [tree])).toEqual([undefined]);
    let rested = false;
    const waiting = other.settled(camera, [tree]).then(() => (rested = true));
    await vi.waitFor(() => expect(next.stats().loading).toBe(1));
    expect(rested).toBe(false);
    next.dispose();
    await waiting;
    expect(tree.removed).toBe(true);
    expect(other.isSettled(camera, [tree])).toBe(true);
    expect(other.error).toBeUndefined();
  } finally {
    other.dispose();
    next.dispose();
  }
});

test("a view that is never cut again leaves the chunks its list reads overdue, with one warning, and the pool goes on as a smaller one", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // 6 chunks should be resident, and 2 slots stay free
  const pager = new LodPager({ renderer, pages: 8, reserve: 2 });
  // The table's wait before a chunk is overdue, 2 seconds by default, which its own
  // checks hold it to: short here, so that the test waits for no clock
  const { table } = pager as unknown as { table: { overdueAfterMs: number } };
  expect(table.overdueAfterMs).toBe(2000);
  table.overdueAfterMs = 50;
  const selector = new LodSelector({ renderer, pager, minPixels: 1 });
  const camera = makeCamera(renderer, [0, 0, 12]);
  let frozen: (AnySplatObject | undefined)[] = [];
  let drawn: (AnySplatObject | undefined)[] = [];
  try {
    // Every node is refined, so each view wants every chunk of its tree
    const stillSource = new MemorySource(small);
    const still = [{ tree: selector.addTree(stillSource), detail: 50 }];
    const moving = [
      { tree: selector.addTree(new MemorySource(big)), detail: 50 },
    ];
    // One view is cut until its 3 chunks are resident, and then never again
    await settle(selector, pager, camera, still, { key: "frozen" }, (cut) => {
      frozen.forEach((object) => object?.release!());
      frozen = cut;
      return Promise.resolve();
    });
    expect(pager.stats()).toMatchObject({ resident: 3, free: 5, overdue: 0 });

    // The other view, wanted 100 times as much, is drawn: each cut's objects
    // take the place of the last one's
    const options = { key: "drawn", weight: 100 };
    const draw = () =>
      settle(selector, pager, camera, moving, options, (cut) => {
        drawn.forEach((object) => object?.release!());
        drawn = cut;
        return Promise.resolve();
      });
    await draw();
    // Its chunks retired two of the frozen list's, which keep their slots
    expect(pager.stats().retiring).toBe(2);
    // Once they are overdue, 4 chunks should be resident, in a pool that is
    // two slots smaller, and 2 slots are free again
    await vi.waitFor(() => expect(pager.stats().overdue).toBe(2));
    await draw();
    expect(pager.stats()).toMatchObject({
      overdue: 2,
      retiring: 2,
      resident: 4,
      free: 2,
      staged: 0,
      wanted: 0,
    });
    expect(drawn[0]!.count).toBeGreaterThan(0);
    // A snapshot names them: two chunks of the frozen view's source, each
    // read by its one list, in slots of their own
    const pool = pager.snapshot();
    expect(pool).toHaveLength(6);
    const overdue = pool.filter((entry) => entry.overdue);
    expect(overdue.map(({ state, readers }) => [state, readers])).toEqual([
      ["retiring", 1],
      ["retiring", 1],
    ]);
    expect(overdue.every(({ source }) => source === stillSource)).toBe(true);
    expect(
      pool.filter(({ source }) => source !== stillSource).map((e) => e.state),
    ).toEqual(["resident", "resident", "resident"]);
    expect(new Set(pool.map(({ slot }) => slot)).size).toBe(6);
    // The frozen list still draws what it read
    expect(await smallRows.of(frozen[0]!)).toHaveLength(frozen[0]!.count);
    const warnings = warned.mock.calls
      .map(([text]) => String(text))
      .filter((text) => text.startsWith("LodPager:"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("still reads chunks that were retired");

    // Released at last, its slots come back
    frozen.forEach((object) => object?.release!());
    frozen = [];
    await draw();
    expect(pager.stats()).toMatchObject({
      overdue: 0,
      retiring: 0,
      resident: 6,
      free: 2,
    });
    expect([pager.error, selector.error]).toEqual([undefined, undefined]);
  } finally {
    warned.mockRestore();
    selector.dispose();
    pager.dispose();
  }
});

test("a source that answers at once with the chunks it keeps: a plain value is a load, and the splats it gives stay as they were", async ({
  renderer,
}) => {
  const errors: Error[] = [];
  // A pool with SH, which the source's splats lack: every chunk is fitted
  const pager = new LodPager({
    renderer,
    pages: 6,
    sh: { degree: 1 },
    onError: (error) => errors.push(error),
  });
  const selector = new LodSelector({ renderer, pager });
  const camera = makeCamera(renderer, [0, 0, 12]);
  const memory = new MemorySource(small);
  const wanted = {
    signal: new AbortController().signal,
    format: pager.format,
  };
  const kept = await Promise.all(
    [0, 1, 2].map((chunk) => memory.load(chunk, wanted)),
  );
  let loads = 0;
  const source: LodSource = {
    count: memory.count,
    chunks: memory.chunks,
    // The nodes are the pager's to transfer, so each load gives a copy
    load: (chunk) => {
      loads += 1;
      return {
        splats: kept[chunk].splats,
        lodNodes: kept[chunk].lodNodes.clone(),
      };
    },
  };
  let held: (AnySplatObject | undefined)[] = [];
  const swap = (cut: (AnySplatObject | undefined)[]) => {
    held.forEach((object) => object?.release!());
    held = cut;
    return Promise.resolve();
  };
  try {
    const instances = [{ tree: selector.addTree(source), detail: 50 }];
    const objects = await settle(selector, pager, camera, instances, {}, swap);
    expect(await smallRows.of(objects[0]!)).toHaveLength(objects[0]!.count);
    expect(pager.stats()).toMatchObject({ resident: 3, failures: 0 });
    expect(loads).toBe(3);
    for (const { splats } of kept) {
      expect(Object.keys(splats.bundles)).toEqual(["extSplats"]);
    }
    // Dropped and loaded again, the same tables fit as they did
    await swap([]);
    instances[0].tree.remove();
    const again = [{ tree: selector.addTree(source), detail: 50 }];
    const next = await settle(selector, pager, camera, again, {}, swap);
    expect(await smallRows.of(next[0]!)).toHaveLength(next[0]!.count);
    expect(loads).toBe(6);
    expect(errors).toEqual([]);
    expect([pager.error, selector.error]).toEqual([undefined, undefined]);
  } finally {
    held.forEach((object) => object?.release!());
    selector.dispose();
    pager.dispose();
  }
});

test("roots load nearest to the camera first, and a pool of fewer slots than trees leaves the farthest without one", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // Room for three roots, loaded one at a time
  const pager = new LodPager({ renderer, pages: 4, window: 1 });
  const selector = new LodSelector({ renderer, pager });
  const camera = makeCamera(renderer, [0, 0, 12]);
  const loaded: number[] = [];
  let held: (AnySplatObject | undefined)[] = [];
  try {
    // Along x: the third is nearest to the camera, then the second and the fourth
    const instances = [40, 10, 0, 20].map((x, i) => {
      const source = new MemorySource(small);
      const load = source.load.bind(source);
      source.load = (chunk, options) => {
        loaded.push(i);
        return load(chunk, options);
      };
      return {
        tree: selector.addTree(source),
        matrixWorld: new THREE.Matrix4().makeTranslation(x, 0, 0),
      };
    });
    const objects = await settle(
      selector,
      pager,
      camera,
      instances,
      {},
      (cut) => {
        held.forEach((object) => object?.release!());
        held = cut;
        return Promise.resolve();
      },
    );
    expect(loaded).toEqual([2, 1, 3]);
    expect(objects.map((object) => object !== undefined)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(pager.stats()).toMatchObject({ rootless: 1, resident: 3 });
    expect(warned.mock.calls.map(([text]) => String(text))).toEqual([
      "LodPager: 1 trees have no slot for their root in a pool of 4 pages, and draw nothing",
    ]);
  } finally {
    warned.mockRestore();
    held.forEach((object) => object?.release!());
    selector.dispose();
    pager.dispose();
  }
});

// The small tree with clustered SH: labels, and a palette of 40 entries
function labeledTree(degree: ShDegree) {
  const labeled = treeSource(170000, { seed: 21, size: 5 }) as ArrayData;
  const palette = ShPalette.create({ codec: "ext", degree, size: 40 });
  const random = rng(4);
  for (let n = 0; n < 40; n += 1) {
    palette.set(
      n,
      Float32Array.from({ length: Sh.VALUES }, (_, k) =>
        k < Sh.COEFFICIENTS[degree] * 3 ? random() - 0.5 : 0,
      ),
    );
  }
  const labels = labeled.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
    .label.data as Uint16Array;
  labels.forEach((_, i) => (labels[i] = (i * 13) % 40));
  return { labeled, palette };
}

// The pools a file with clustered SH is drawn from, and each one's picture
// once, for the tests that compare them
const POOLS = {
  "ext splats with SH per splat": { sh: { degree: 4, codec: "ext" } },
  // No degree: a pool of labels draws each palette at its own
  "ext splats with labels and a palette": {
    sh: { codec: "ext", palette: true },
  },
  "packed splats with SH per splat": {
    layout: "packedSplats",
    sh: { degree: 4 },
  },
  "packed splats without SH": { layout: "packedSplats", sh: false },
} as const;
type Pool = keyof typeof POOLS;
const pictures = new Map<Pool, Promise<Uint8Array>>();
let clustered: Promise<Uint8Array<ArrayBuffer>> | undefined;

function pictureOf(renderer: WebGPURenderer, pool: Pool) {
  let picture = pictures.get(pool);
  if (!picture) {
    picture = drawPool(renderer, pool);
    pictures.set(pool, picture);
  }
  return picture;
}

async function drawPool(renderer: WebGPURenderer, pool: Pool) {
  clustered ??= (async () => {
    const { labeled, palette } = labeledTree(4);
    return LodRad.write(labeled, { shPalette: palette });
  })();
  const file = await clustered;
  const options = POOLS[pool];
  const camera = makeCamera(renderer, [0, 0, 9]);
  const pager = new LodPager({ renderer, pages: 12, debug: true, ...options });
  const selector = new LodSelector({
    renderer,
    pager,
    minPixels: 3,
    debug: true,
  });
  const splats = new SplatRenderer({
    renderer,
    sortMode: onWebGPU ? "gpu" : "cpu",
    autoSort: false,
  });
  const scene = new THREE.Scene().add(splats);
  try {
    const tree = selector.addTree(await RadSource.open(file.slice()));
    let pixels: Uint8Array = new Uint8Array();
    const objects = await settle(
      selector,
      pager,
      camera,
      [tree],
      { height: HEIGHT, shownBy: splats },
      async (cut) => {
        pixels = await show(renderer, splats, camera, cut, scene);
      },
    );
    // A pool of labels draws through the file's palette, which is no part of
    // the pool's memory
    const { shPalette } = objects[0]!.data as StoredSplats;
    const withPalette = options.sh !== false && "palette" in options.sh;
    expect(shPalette !== undefined).toBe(withPalette);
    expect(tree.shPalette).toBe(shPalette);
    expect(pager.stats().paletteBytes > 0).toBe(withPalette);
    expect(pager.stats().resident).toBe(3);
    expect(sum(pixels)).toBeGreaterThan(10000);
    return pixels;
  } finally {
    splats.dispose();
    selector.dispose();
    pager.dispose();
  }
}

test.for(Object.keys(POOLS) as Pool[])(
  "a RAD file with clustered SH in a pool of %s",
  async (pool, { renderer }) => {
    const pixels = await pictureOf(renderer, pool);
    const perSplat = await pictureOf(renderer, "ext splats with SH per splat");
    const packed = await pictureOf(renderer, "packed splats with SH per splat");
    if (pool === "ext splats with labels and a palette") {
      // The palette draws what SH per splat draws
      expect(meanAbsDiff(perSplat, pixels)).toBeLessThan(0.5);
    } else if (pool === "packed splats with SH per splat") {
      expect(meanAbsDiff(perSplat, pixels)).toBeLessThan(2);
    } else if (pool === "packed splats without SH") {
      // Without SH the picture differs by more than the packing does
      expect(meanAbsDiff(perSplat, pixels)).toBeGreaterThan(
        meanAbsDiff(perSplat, packed),
      );
    }
  },
);

test("LodMemorySource pages a tree from memory: each chunk a copy of its rows, with the palette of clustered SH", async ({
  renderer,
}) => {
  const nodes = LodNodes.from(small);
  const source = new LodMemorySource({ splats: small, lodNodes: nodes });
  expect([source.count, source.chunks]).toEqual([170000, 3]);
  const words = (data: ArrayData) =>
    data.bundles.extSplats.channels.extA.data as Uint32Array;
  const last = await source.load(2);
  const rows = 170000 - 2 * 65536;
  expect([last.splats.count, last.lodNodes.count]).toEqual([rows, rows]);
  expect(Object.keys(last.splats.bundles)).toEqual(["extSplats"]);
  expect(words(last.splats).subarray(0, rows * 4)).toEqual(
    words(small).subarray(2 * 65536 * 4, 170000 * 4),
  );
  expect(
    last.lodNodes.bundles.lodNodes.channels.node.data.subarray(0, rows * 5),
  ).toEqual(smallWords.subarray(2 * 65536 * 5));
  // A copy: the pager's selector takes a chunk's nodes, and the tree keeps its own
  expect(words(last.splats).buffer).not.toBe(words(small).buffer);
  expect(last.shPalette).toBeUndefined();
  // A chunk that is not there, and a tree whose nodes addTree took, are refused for good
  const caught = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error as Error & { fatal?: boolean };
    }
    return undefined;
  };
  expect(caught(() => source.load(3))).toMatchObject({
    message: "LodMemorySource: no chunk 3 of 3",
    fatal: true,
  });
  const whole = new LodSelector({ renderer });
  const taken = LodNodes.from(small);
  const late = new LodMemorySource({ splats: small, lodNodes: taken });
  whole.addTree({ lodNodes: taken });
  whole.dispose();
  expect(caught(() => late.load(0))).toMatchObject({ fatal: true });
  expect(
    caught(() => new LodMemorySource({ splats: small, lodNodes: taken }))
      ?.message,
  ).toContain("lodNodes is empty");

  // Clustered SH: the labels and the palette come with every chunk, for a
  // pool of labels and for one of SH per splat, which draw alike
  const { labeled, palette } = labeledTree(2);
  const camera = makeCamera(renderer, [0, 0, 9]);
  const sortMode = onWebGPU ? "gpu" : "cpu";
  const images: Uint8Array[] = [];
  for (const sh of [
    { degree: 2, codec: "ext" },
    { codec: "ext", palette: true },
  ] as const) {
    const pager = new LodPager({ renderer, pages: 12, debug: true, sh });
    const selector = new LodSelector({
      renderer,
      pager,
      minPixels: 3,
      debug: true,
    });
    const splats = new SplatRenderer({ renderer, sortMode, autoSort: false });
    const scene = new THREE.Scene().add(splats);
    try {
      const tree = selector.addTree(
        new LodMemorySource({
          splats: labeled,
          lodNodes: LodNodes.from(labeled),
          shPalette: palette,
        }),
      );
      let pixels: Uint8Array = new Uint8Array();
      const objects = await settle(
        selector,
        pager,
        camera,
        [tree],
        { height: HEIGHT, shownBy: splats },
        async (cut) => {
          pixels = await show(renderer, splats, camera, cut, scene);
        },
      );
      const { shPalette } = objects[0]!.data as StoredSplats;
      expect(shPalette !== undefined).toBe("palette" in sh);
      expect(pager.stats()).toMatchObject({ resident: 3, failures: 0 });
      images.push(pixels);
      expect(sum(pixels)).toBeGreaterThan(10000);
    } finally {
      splats.dispose();
      selector.dispose();
      pager.dispose();
    }
  }
  expect(meanAbsDiff(images[0], images[1])).toBeLessThan(0.5);
});

// A task of its own, which no fake timer holds back
const nextTask = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });

test("a source that answers at once is taken placeLimit chunks in a frame's time, and the rest in the next", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer, [0, 0, 12]);
  const pager = new LodPager({
    renderer,
    pages: 16,
    window: 8,
    placeLimit: 2,
  });
  const selector = new LodSelector({ renderer, pager });
  // LodMemorySource answers in the call: nothing of a load waits for a task
  const source = new LodMemorySource({
    splats: big,
    lodNodes: LodNodes.from(big),
  });
  let cut: (AnySplatObject | undefined)[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // Every node is refined, so a cut wants every chunk below the ones it reads
    const instances = [{ tree: selector.addTree(source), detail: 50 }];
    // The first cut asks for the root, which is there when the cut lands
    expect(await selector.traverse(camera, instances, { queue: true })).toEqual(
      [undefined],
    );
    await nextTask();
    expect(pager.stats()).toMatchObject({ placed: 1, resident: 1 });

    // The next one finds the chunks below the root missing, and the source
    // answers for each at once. One more is taken in this frame's time, the
    // root being the first, and the others wait for the next.
    cut = (await selector.traverse(camera, instances, { queue: true }))!;
    await nextTask();
    const wanted = pager.stats().loading + pager.stats().placed - 1;
    expect(wanted).toBeGreaterThanOrEqual(3);
    expect(pager.stats()).toMatchObject({ placed: 2, loading: wanted - 1 });
    // Not at rest: chunks are on their way
    expect(selector.isSettled(camera, instances)).toBe(false);
    for (const placed of [4, 6]) {
      if (placed - 1 > wanted) {
        break;
      }
      vi.advanceTimersByTime(16);
      await nextTask();
      expect(pager.stats().placed).toBe(placed);
    }
    for (let frame = 0; frame < 20 && pager.stats().loading > 0; frame += 1) {
      vi.advanceTimersByTime(16);
      await nextTask();
    }
    expect(pager.stats()).toMatchObject({
      placed: wanted + 1,
      resident: wanted + 1,
      loading: 0,
      staged: 0,
    });
    expect([pager.error, selector.error]).toEqual([undefined, undefined]);
  } finally {
    vi.useRealTimers();
    cut.forEach((object) => object?.release!());
    selector.dispose();
    pager.dispose();
  }
});

test("a pager's waits stand still while the page is hidden: a failed load is tried again once the page shows", async ({
  renderer,
}) => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const shows = () => document.dispatchEvent(new Event("visibilitychange"));
  let failures = 0;
  // Made while the page is hidden
  const pager = new LodPager({
    renderer,
    pages: 6,
    retryDelayMs: 30,
    onLoadError: () => (failures += 1),
  });
  const selector = new LodSelector({ renderer, pager });
  const source = new MemorySource(small);
  source.fails = () => source.loads === 1;
  try {
    const tree = selector.addTree(source);
    selector.preload();
    await vi.waitFor(() => expect(failures).toBe(1));
    // Long past the retry's time on a clock that runs: the load is not tried
    // again, and no timer waits for it
    await sleep(150);
    expect(source.loads).toBe(1);
    expect(pager.stats()).toMatchObject({ failures: 1, resident: 0 });
    expect(
      (pager as unknown as { wakeTimer?: unknown }).wakeTimer,
    ).toBeUndefined();

    hidden.mockReturnValue(false);
    shows();
    await vi.waitFor(() => expect(tree.ready).toBe(true));
    expect(source.loads).toBe(2);
    // Hidden again and shown again, with nothing to wait for
    hidden.mockReturnValue(true);
    shows();
    hidden.mockReturnValue(false);
    shows();
    expect(pager.error).toBeUndefined();

    // A disposed pager no longer listens
    const removed = vi.spyOn(document, "removeEventListener");
    pager.dispose();
    expect(removed).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
    removed.mockRestore();
  } finally {
    hidden.mockRestore();
    selector.dispose();
    pager.dispose();
  }
});

test("a request's weight is a factor on the priorities of its chunks", async ({
  renderer,
}) => {
  const pager = new LodPager({ renderer, pages: 12 });
  const selector = new LodSelector({ renderer, pager });
  const camera = makeCamera(renderer, [0, 0, 12]);
  let held: (AnySplatObject | undefined)[] = [];
  const swap = (cut: (AnySplatObject | undefined)[]) => {
    held.forEach((object) => object?.release!());
    held = cut;
    return Promise.resolve();
  };
  // Each chunk's priority as of the pager's last step, but the root's, which is above every claim
  const priorities = () =>
    new Map(
      pager
        .snapshot()
        .filter(({ chunk }) => chunk > 0)
        .map(({ chunk, priority }) => [chunk, priority]),
    );
  try {
    const instances = [selector.addTree(new MemorySource(small))];
    await settle(selector, pager, camera, instances, {}, swap);
    await nextTask();
    const plain = priorities();
    expect(plain.size).toBe(2);
    await swap(
      (await selector.traverse(camera, instances, {
        weight: 100,
        queue: true,
      }))!,
    );
    await nextTask();
    const weighted = priorities();
    for (const [chunk, priority] of plain) {
      expect(priority).toBeGreaterThan(0);
      expect(weighted.get(chunk)! / priority, `chunk ${chunk}`).toBeCloseTo(
        100,
        3,
      );
    }
  } finally {
    held.forEach((object) => object?.release!());
    selector.dispose();
    pager.dispose();
  }
});

test("a page that shows one world after another: a tree that no view asks for gives its root's page up when the pool needs it, and not before", async ({
  renderer,
}) => {
  // Room for 4 chunks: one world of 3, and one more root
  const pager = new LodPager({ renderer, pages: 6, debug: true });
  expect(pager.reserve).toBe(2);
  const selector = new LodSelector({ renderer, pager, debug: true });
  const camera = makeCamera(renderer, [0, 0, 12]);
  let held: (AnySplatObject | undefined)[] = [];
  const swap = (cut: (AnySplatObject | undefined)[]) => {
    held.forEach((object) => object?.release!());
    held = cut;
    return Promise.resolve();
  };
  const rooted = () => trees.map((tree) => tree.ready);
  const sources = Array.from({ length: 6 }, () => new MemorySource(small));
  const trees = sources.map((source) => selector.addTree(source));
  try {
    for (const tree of trees) {
      const instances = [{ tree, detail: 50 }];
      const [object] = await settle(
        selector,
        pager,
        camera,
        instances,
        {},
        swap,
      );
      expect(await smallRows.of(object!)).toHaveLength(object!.count);
      expect(pager.stats()).toMatchObject({ rootless: 0, wanted: 0 });
    }
    // The last world, whole, and the root of the one before it
    expect(rooted()).toEqual([false, false, false, false, true, true]);
    const loads = sources.map((source) => source.loads);
    // A view that is removed lets its tree go: with room for them, the roots stay
    selector.removeView();
    await swap([]);
    await sleep(20);
    expect(pager.snapshot().every(({ priority }) => priority < 1e-30)).toBe(
      true,
    );
    expect(rooted()).toEqual([false, false, false, false, true, true]);
    expect(pager.stats()).toMatchObject({ loading: 0, claims: 0 });
    expect(sources.map((source) => source.loads)).toEqual(loads);
    // One whose root is here still draws from its first cut on
    const [again] = (await selector.traverse(camera, [trees[4]], {
      queue: true,
    }))!;
    expect(again?.count).toBeGreaterThan(0);
    await swap([again]);
    // And one whose root is gone loads it again
    await settle(selector, pager, camera, [trees[0]], {}, swap);
    expect(trees[0].ready).toBe(true);
    expect(sources[0].loads).toBeGreaterThan(loads[0]);

    // Requests that queue under one key, each for another tree, keep every
    // root until they have landed
    const some = trees.slice(0, 4);
    selector.preload(some);
    await vi.waitFor(() => expect(some.every((tree) => tree.ready)).toBe(true));
    const cuts = await Promise.all(
      some.map((tree) =>
        selector.traverse(camera, [tree], { queue: true, minPixels: 1e4 }),
      ),
    );
    await swap(cuts.flat());
    expect(held.map((object) => object !== undefined)).toEqual([
      true,
      true,
      true,
      true,
    ]);

    // Removed with a request still out, a view lets that one's tree go too
    await swap([]);
    const out = selector.traverse(camera, [trees[0]], { queue: true });
    selector.removeView();
    expect(await out).toEqual([undefined]);
    await vi.waitFor(() =>
      expect(pager.snapshot().every(({ priority }) => priority < 1e-30)).toBe(
        true,
      ),
    );
  } finally {
    held.forEach((object) => object?.release!());
    selector.dispose();
    pager.dispose();
  }
});

test("isDirty asks about the trees it is given: a stale object of another tree under the key asks for no cut of them", async ({
  renderer,
}) => {
  const pager = new LodPager({ renderer, pages: 12 });
  const selector = new LodSelector({ renderer, pager });
  const camera = makeCamera(renderer, [0, 0, 12]);
  const live: AnySplatObject[] = [];
  try {
    const [a, b] = [0, 1].map(() => selector.addTree(new MemorySource(small)));
    selector.preload();
    await vi.waitFor(() => expect(a.ready && b.ready).toBe(true));
    // A cut of both, made before the chunks below their roots are there:
    // each object turns stale as they come
    const both = (await selector.traverse(camera, [a, b], { queue: true }))!;
    let first = both[0];
    const second = both[1];
    live.push(second!);
    await vi.waitFor(() => expect(selector.isStale(second)).toBe(true));

    // The loop goes on with the first tree alone, each cut's object taking
    // the place of the last one's. It comes to rest while the other tree's
    // object, which no cut of the first replaces, is still stale.
    let cuts = 0;
    while (selector.isDirty(camera, [a]) && cuts < 20) {
      const [next] = (await selector.traverse(camera, [a], { queue: true }))!;
      first!.release!();
      first = next;
      cuts += 1;
    }
    live.push(first!);
    expect(cuts).toBeGreaterThan(0);
    expect(cuts).toBeLessThan(20);
    expect(selector.isDirty(camera, [a])).toBe(false);
    await vi.waitFor(() => expect(selector.isSettled(camera, [a])).toBe(true));
    // The key's own answer counts every live object, and asked about both
    // trees the loop would cut again
    expect(selector.isStale(second)).toBe(true);
    expect(selector.isStale()).toBe(true);
    expect(selector.isDirty(camera, [a, b])).toBe(true);
    // A removed tree's object is replaced by no cut, so it is not stale
    b.remove();
    expect(selector.isStale(second)).toBe(false);
    expect(selector.isStale()).toBe(false);
  } finally {
    live.forEach((object) => object.release!());
    selector.dispose();
    pager.dispose();
  }
});
