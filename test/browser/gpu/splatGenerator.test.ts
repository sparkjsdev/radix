import type * as THREE from "three";
import {
  GpuArrays,
  SplatCollection,
  SplatGenerator,
  SplatProjector,
  TSL,
  type SplatNode,
  type SplatRendererOptions,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import {
  collectionOf,
  eyeWords,
  makeCamera,
  projectionOf,
  randomSplats,
  splatData,
  tint,
} from "../helpers.js";

const { float, fract, uint, vec3 } = TSL;

const scene = randomSplats(600, 21);

let camera: THREE.PerspectiveCamera;
let arrays: GpuArrays;
test.beforeAll(({ renderer }) => {
  camera = makeCamera(renderer);
  arrays = GpuArrays.fromData(renderer, splatData(scene));
});
test.afterAll(() => arrays.dispose());

// Type checks only, never called
export function typedEntries(splats: GpuArrays) {
  const stored = SplatGenerator.fromSplats();
  SplatCollection.object({ generator: stored, data: { splats }, count: 1 });
  SplatCollection.object({
    generator: stored,
    // @ts-expect-error: a fromSplats generator's data is { splats, indices? }
    data: { colors: splats },
    count: 1,
  });
  // @ts-expect-error: and not bare arrays
  SplatCollection.object({ generator: stored, data: splats, count: 1 });
}

test("SplatGenerator.fromSplats: an index list or a TSL remap equals reading those splats; new index lists compile nothing; splat.index stays the source's; modifiers in order", async ({
  renderer,
}) => {
  const projectWith = (
    collection: SplatCollection,
    options?: Partial<SplatRendererOptions>,
  ) => projectionOf(renderer, [camera], collection, options);
  const listed = SplatGenerator.fromSplats({ remap: "indices" });
  const pick = Array.from({ length: 150 }, (_, k) => (k * 37) % scene.length);
  const collections = [
    SplatGenerator.indices(renderer, pick),
    SplatGenerator.indices(renderer, pick.slice().reverse()),
  ];
  const expected = GpuArrays.fromData(
    renderer,
    splatData(pick.map((i) => scene[i])),
  );
  try {
    const want = await projectWith(collectionOf(expected));
    const got = await projectWith(
      new SplatCollection([
        {
          generator: listed,
          data: { splats: arrays, indices: collections[0] },
          count: pick.length,
        },
      ]),
    );
    expect(got.count).toBe(pick.length);
    const listedDiffers = pick.findIndex((_, k) =>
      got.words(k).some((w, j) => w !== want.words(k)[j]),
    );
    expect(listedDiffers, "the first listed splat that differs").toBe(-1);
    const programs = SplatProjector.programs;
    await projectWith(
      new SplatCollection([
        {
          generator: listed,
          data: { splats: arrays, indices: collections[1] },
          count: pick.length,
        },
      ]),
    );
    expect(SplatProjector.programs, "programs after a new index list").toBe(
      programs,
    );

    const evens = GpuArrays.fromData(
      renderer,
      splatData(scene.filter((_, i) => i % 2 === 0)),
    );
    const even = await projectWith(collectionOf(evens));
    const mapped = await projectWith(
      new SplatCollection([
        {
          generator: SplatGenerator.fromSplats({
            remap: (i) => i.mul(uint(2)),
          }),
          data: { splats: arrays },
          count: evens.count,
        },
      ]),
    );
    evens.dispose();
    const mappedDiffers = Array.from(
      { length: even.count },
      (_, k) => k,
    ).findIndex((k) => mapped.words(k).some((w, j) => w !== even.words(k)[j]));
    expect(mappedDiffers, "the first remapped splat that differs").toBe(-1);

    const hashed = tint<SplatNode>((s) =>
      vec3(fract(float(s.get("index")).mul(0.618))),
    );
    const full = await projectWith(collectionOf(arrays), {
      modifier: hashed,
    });
    const subset = await projectWith(
      new SplatCollection([
        {
          generator: listed,
          data: { splats: arrays, indices: collections[0] },
          count: pick.length,
        },
      ]),
      { modifier: hashed },
    );
    const moved = pick.findIndex(
      (i, k) =>
        eyeWords("ewa", subset.words(k), 0)[2] !==
        eyeWords("ewa", full.words(i), 0)[2],
    );
    expect(moved, "the first subset splat colored unlike its source").toBe(-1);

    // The second modifier sees the first's rgb
    const red = tint<SplatNode>(() => vec3(1, 0, 0));
    const plusBlue = tint<SplatNode>((s) => s.get("rgb").add(vec3(0, 0, 1)));
    const both = await projectWith(
      new SplatCollection([
        {
          generator: SplatGenerator.fromSplats({
            modifiers: [red, plusBlue],
          }),
          data: { splats: arrays },
          count: arrays.count,
        },
      ]),
    );
    const magenta = await projectWith(collectionOf(arrays), {
      modifier: tint<SplatNode>(() => vec3(1, 0, 1)),
      modifierSpace: "object",
    });
    const at = scene.findIndex(
      (_, i) =>
        eyeWords("ewa", both.words(i), 0)[2] !==
        eyeWords("ewa", magenta.words(i), 0)[2],
    );
    expect(at, "the first splat the modifiers did not run in turn on").toBe(-1);
  } finally {
    [...collections, expected].forEach((x) => x.dispose());
  }
});
