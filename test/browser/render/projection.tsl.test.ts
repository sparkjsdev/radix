import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  SplatProjection,
  SplatRenderer,
  TSL,
  defineBundle,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import {
  decodeAngle12,
  decodeCenter,
  decodeDepth20,
  encodeAngle12,
  encodeCenter,
  encodeDepth20,
} from "../../../src/render/projection.tsl.js";
import { test } from "../fixtures.js";
import {
  AUX,
  H,
  W,
  collectionOf,
  degrees,
  drawMethod,
  expectWithin,
  makeCamera,
  maxError,
  pixelAt,
  randomExtSplats,
  randomUnit,
  removeProjections,
  shoot,
  splat,
  splatData,
  stage,
  valuesAt,
  vecAngle,
  writeFloats,
} from "../helpers.js";

const {
  dot,
  exp2,
  float,
  mix,
  mrt,
  output,
  select,
  uint,
  uintBitsToFloat,
  vec3,
  vec4,
} = TSL;

const N = 3000;
const { random } = randomExtSplats(N, 777);
const units = Array.from({ length: N }, () => randomUnit(random));

test.afterAll(removeProjections);

test("projection codecs: depth20 within 2^-16 of the depth (clamped to 2^-14..2^18), angle12 within pi / 8192", async ({
  renderer,
}) => {
  const out = await writeFloats(renderer, N + 2, (index) => {
    const i = uint(index).toVar();
    const t = float(i)
      .div(N - 1)
      .toVar();
    const sweep = exp2(mix(float(Math.log2(1e-3)), float(Math.log2(1e5)), t));
    const depth = select(
      i.equal(uint(N)),
      float(1e-6),
      select(i.equal(uint(N + 1)), float(1e7), sweep),
    ).toVar();
    const angle = t.mul(Math.PI).toVar();
    return [
      vec4(
        depth,
        decodeDepth20(encodeDepth20(depth.negate())).negate(),
        angle,
        decodeAngle12(encodeAngle12(angle)),
      ),
    ];
  });

  expectWithin(N + 2, "depth of element", (i) => {
    const [depth, back] = out.a(i);
    const expected = Math.min(Math.max(depth, 2 ** -14), 2 ** 18);
    return [Math.abs(back / expected - 1), 2 ** -16 * 1.01];
  });
  expectWithin(N, "angle of element", (i) => {
    const [, , angle, angleBack] = out.a(i);
    const turn = Math.abs(angleBack - angle) % Math.PI;
    return [Math.min(turn, Math.PI - turn), (Math.PI / 8192) * 1.01];
  });
});

test("projection codecs: the ray methods' center keeps its direction within 5e-6 rad (20 + 20 bits) and its distance", async ({
  renderer,
}) => {
  const corners = [-1, 1].flatMap((x) =>
    [-1, 1].flatMap((y) => [-1, 1].map((z) => ({ x, y, z }))),
  );
  const axes = [
    { x: 1, y: 0, z: 0 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0, y: 0, z: -1 },
  ];
  // Either side of the octahedral fold (z = 0)
  const fold = [
    { x: 0.6, y: -0.4, z: 1e-4 },
    { x: 0.6, y: -0.4, z: -1e-4 },
    { x: -0.3, y: 0.7, z: -1e-6 },
  ];
  const directions = [...corners, ...axes, ...fold, ...units];
  const values = new Float32Array(directions.length * 4);
  directions.forEach((d, i) => {
    const length = Math.hypot(d.x, d.y, d.z);
    values.set(
      [
        d.x / length,
        d.y / length,
        d.z / length,
        1e-3 * 1e8 ** (i / directions.length),
      ],
      i * 4,
    );
  });
  const INPUT = defineBundle({ v: "float32x4" });
  const arrays = GpuArrays.fromData(
    renderer,
    new ArrayData({ count: directions.length }).addBundle("input", INPUT, {
      data: { v: values },
    }),
  );
  const reader = new GpuArrayReader(INPUT).bind(arrays, "input");
  try {
    const out = await writeFloats(renderer, directions.length, (index) => {
      const v = reader.load("v", index).toVar();
      const [dir, distance, low] = encodeCenter(v.xyz.mul(v.w));
      // The last head word holds other fields below bit 24
      return [
        vec4(
          decodeCenter(dir, distance, low.bitOr(uint(0xabcdef))),
          uintBitsToFloat(distance),
        ),
      ];
    });
    const input = (i: number) => values.subarray(i * 4, i * 4 + 4);

    expectWithin(directions.length, "turn of direction", (i) => {
      const [x, y, z] = out.a(i);
      const [dx, dy, dz] = input(i);
      return [vecAngle({ x, y, z }, { x: dx, y: dy, z: dz }), degrees(5e-6)];
    });
    expectWithin(directions.length, "distance of direction", (i) => [
      Math.abs(out.a(i)[3] / input(i)[3] - 1),
      1e-6,
    ]);
    expectWithin(directions.length, "length of direction", (i) => {
      const [x, y, z] = out.a(i);
      return [Math.abs(Math.hypot(x, y, z) / input(i)[3] - 1), 1e-6];
    });
  } finally {
    arrays.dispose();
  }
});

test("projection parts: a color part tints, an alpha part replaces the falloff, and fixedQuadSize keeps the quad a faint splat would shrink", async ({
  renderer,
}) => {
  SplatProjection.define("t_tint", {
    extends: "ewa",
    fragment: {
      color: ({ rgb, alpha }) => ({ rgb: rgb.mul(vec3(1, 0, 0)), alpha }),
    },
  });
  SplatProjection.define("t_disc", {
    extends: "ewa",
    fragment: {
      alpha: ({ varyings: v }) =>
        select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
    },
  });
  SplatProjection.define("t_flat", {
    extends: "ewa",
    fragment: { alpha: ({ varyings: v }) => v.opacity },
  });
  SplatProjection.define("t_flatFixed", {
    extends: "t_flat",
    vertex: { quadSize: SplatProjection.fixedQuadSize },
  });

  // 3.46 px per standard deviation
  const white = [splat([0, 0, -4], 0.25, [1, 1, 1], 1)];
  const tinted = pixelAt(
    await drawMethod(renderer, white, "t_tint"),
    W / 2,
    H / 2,
  );
  expect(tinted[0]).toBeGreaterThanOrEqual(240);
  expect(tinted[1]).toBe(0);
  expect(tinted[2]).toBe(0);
  const [gauss, disc] = [
    await drawMethod(renderer, white, "ewa"),
    await drawMethod(renderer, white, "t_disc"),
  ];
  expect(pixelAt(disc, W / 2 + 2, H / 2)[3]).toBeGreaterThanOrEqual(250);
  expect(pixelAt(disc, W / 2 + 7, H / 2)[3]).toBe(0);
  expect(pixelAt(gauss, W / 2 + 7, H / 2)[3]).toBeGreaterThanOrEqual(20);

  // 13.9 px per standard deviation: the quad shrinks to 2.55 of them at this opacity, 35 px, where the bound has 2.83, 39 px
  const faint = [splat([0, 0, -4], 1, [1, 1, 1], 0.05)];
  const at = async (method: string) =>
    pixelAt(await drawMethod(renderer, faint, method), W / 2 + 37, H / 2)[3];
  const [shrunk, kept] = [await at("t_flat"), await at("t_flatFixed")];
  expect(shrunk).toBe(0);
  expect(kept).toBeGreaterThanOrEqual(10);
});

test("fragment alpha above 1 is drawn as 1, in the color and in what the outputs part gets; a whole fragment stage's too", async ({
  renderer,
}) => {
  SplatProjection.define("t_over", {
    extends: "ewa",
    fragment: {
      alpha: ({ varyings: v }) =>
        select(dot(v.uv, v.uv).lessThan(1.0), float(3), float(0)),
      outputs: ({ alpha }) => ({
        aux: SplatProjection.weighted(float(1), alpha),
      }),
    },
  });
  SplatProjection.define("t_overWhole", {
    extends: "ewa",
    fragment: ({ varyings: v }) =>
      SplatProjection.output(
        v.rgb,
        select(dot(v.uv, v.uv).lessThan(1.0), float(3), float(0)),
      ),
  });
  const camera = makeCamera(renderer);
  const white = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, -4], 0.5, [1, 1, 1], 1)]),
  );
  try {
    for (const method of ["t_over", "t_overWhole"]) {
      const s = await stage(renderer, camera, {
        method,
        collection: collectionOf(white),
      });
      // Unclamped, the plane's green would be taken away twice over
      const shot = await shoot(
        renderer,
        camera,
        s.scene,
        ["output", "aux"],
        SplatRenderer.blendOutputs(mrt({ output, aux: vec4(...AUX) })),
      );
      s.dispose();
      const [color, aux] = [
        valuesAt(shot.textures.output),
        valuesAt(shot.textures.aux),
      ];
      expect(shot.problems, method).toEqual([]);
      expect(maxError(color, [1, 1, 1, 1]), method).toBeLessThanOrEqual(0.01);
      expect(
        maxError(aux, method === "t_over" ? [1, 1, 1, 1] : AUX),
        method,
      ).toBeLessThanOrEqual(0.01);
    }
  } finally {
    white.dispose();
  }
});
