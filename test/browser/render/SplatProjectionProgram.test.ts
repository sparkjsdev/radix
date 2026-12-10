import {
  GpuArrays,
  SortKeys,
  SplatProjection,
  TSL,
  type SortKeyBits,
  type VertexContext,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import {
  SplatProjectionProgram,
  collectionOf,
  discs,
  eyeCulled,
  eyeWords,
  makeCamera,
  maxError,
  projectionOf,
  randomSplats,
  removeProjections,
  shoot,
  splat,
  splatData,
  stage,
  stereoEyes,
  valuesAt,
} from "../helpers.js";

const { dot, float, select, vec3 } = TSL;

const METHODS = SplatProjectionProgram.BUILTIN;
const BITS: SortKeyBits[] = [16, 24, 32];
const scene = randomSplats(3000, 3);

test.afterAll(removeProjections);

test("projection: culling behind, off screen and under minAlpha; keys invalid only with cullKeys", async ({
  renderer,
}) => {
  const [cam0] = stereoEyes(renderer);
  const cases = [
    splat([0, 0, -3], 0.1),
    splat([0, 0, 3], 0.1),
    splat([40, 0, -3], 0.1),
    splat([0, 0, -3], 0.1, [1, 1, 1], 0.001),
  ];
  const arrays = GpuArrays.fromData(renderer, splatData(cases));
  try {
    for (const method of METHODS) {
      for (const cullKeys of [true, false]) {
        const { words, keys } = await projectionOf(
          renderer,
          [cam0],
          collectionOf(arrays),
          { method, cullKeys, sortBits: 32 },
        );
        const culled = cases.map((_, i) =>
          eyeCulled(method, eyeWords(method, words(i), 0)),
        );
        expect(culled, `${method}: culled`).toEqual([false, true, true, true]);
        const invalid = [...keys].map((key) => key === SortKeys.invalid(32));
        expect(invalid, `${method} cullKeys ${cullKeys}: invalid keys`).toEqual(
          cullKeys ? [false, true, true, true] : [false, false, false, true],
        );
      }
    }
  } finally {
    arrays.dispose();
  }
});

test("projection: keys equal SortKeys.compute at 16, 24 and 32 bits, switched by the uniform", async ({
  renderer,
}) => {
  const [cam0] = stereoEyes(renderer);
  const splats = scene.slice(0, 500);
  const arrays = GpuArrays.fromData(renderer, splatData(splats));
  try {
    for (const bits of BITS) {
      const { keys } = await projectionOf(
        renderer,
        [cam0],
        collectionOf(arrays),
        { method: "ewa", sortBits: bits },
      );
      let worst = { difference: 0, splat: 0 };
      for (let i = 0; i < splats.length; i += 1) {
        const c = splats[i].center;
        const distance = Math.hypot(
          c.x - cam0.position.x,
          c.y - cam0.position.y,
          c.z - cam0.position.z,
        );
        const difference = Math.abs(keys[i] - SortKeys.compute(distance, bits));
        if (difference > worst.difference) {
          worst = { difference, splat: i };
        }
      }
      expect(
        worst.difference,
        `${bits} bits, splat ${worst.splat}`,
      ).toBeLessThanOrEqual(bits === 32 ? 4 : 1);
    }
  } finally {
    arrays.dispose();
  }
});

test("projection: objectParams.sortGuard drops the keys of splats beyond the widened view, behind the head too", async ({
  renderer,
}) => {
  // Ahead, just past the right edge (NDC 1.2 at a 2:1 aspect), far to the side, behind
  const splats = [
    splat([0, 0, -4], 0.05, [1, 1, 1], 1),
    splat([5.5, 0, -4], 0.05, [1, 1, 1], 1),
    splat([20, 0, -4], 0.05, [1, 1, 1], 1),
    splat([0, 0, 4], 0.05, [1, 1, 1], 1),
  ];
  const arrays = GpuArrays.fromData(renderer, splatData(splats));
  const valid = async (guard: number) => {
    const { keys } = await projectionOf(
      renderer,
      [makeCamera(renderer)],
      collectionOf(arrays),
      { method: "ewa", sortBits: 24, objectParams: { sortGuard: guard } },
    );
    return [...keys].map((key) => key !== SortKeys.invalid(24));
  };
  try {
    const all = await valid(0);
    const guarded = await valid(0.5);
    expect(all, "guard 0: valid").toEqual([true, true, true, true]);
    expect(guarded, "guard 0.5: valid").toEqual([true, true, false, false]);
  } finally {
    arrays.dispose();
  }
});

test("vertex stage: placeCorner may assign rgb and opacity itself, and a whole stage's negative color is clamped at 0", async ({
  renderer,
}) => {
  const ewa = SplatProjection.get("ewa");
  SplatProjection.define("t_cornerColor", {
    extends: "ewa",
    vertex: {
      placeCorner(ctx) {
        ewa.vertex.placeCorner(ctx);
        ctx.out.get("rgb").assign(vec3(-0.5, 1, 0));
        ctx.out.get("opacity").assign(0.5);
      },
    },
    fragment: { alpha: ({ varyings: v }) => v.opacity },
  });
  SplatProjection.define("t_negative", {
    ...discs,
    vertex(ctx) {
      (discs.vertex as (ctx: VertexContext) => void)(ctx);
      ctx.out.get("rgb").assign(vec3(-0.5, 1, 0));
    },
    fragment: ({ varyings: v }) =>
      SplatProjection.output(
        v.rgb,
        select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
      ),
  });
  const camera = makeCamera(renderer);
  const white = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, -4], 0.5, [1, 1, 1], 1)]),
  );
  try {
    // Into a linear float target, where a negative color decodes to NaN or stays negative.
    // Half the opacity over nothing is premultiplied green and its alpha.
    for (const [method, expected] of [
      ["t_cornerColor", [0, 0.5, 0, 0.5]],
      ["t_negative", [0, 1, 0, 1]],
    ] as [string, number[]][]) {
      const s = await stage(renderer, camera, {
        method,
        collection: collectionOf(white),
      });
      s.scene.remove(s.plane);
      const shot = await shoot(renderer, camera, s.scene, ["output"]);
      s.dispose();
      const color = valuesAt(shot.textures.output);
      expect(shot.problems, method).toEqual([]);
      expect(maxError(color, expected), method).toBeLessThanOrEqual(0.02);
    }
  } finally {
    white.dispose();
  }
});
