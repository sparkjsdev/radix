import * as THREE from "three";
import {
  GpuArrays,
  SplatCollection,
  SplatProjection,
  SplatProjector,
  SplatRenderer,
  TSL,
  type BuiltinSplatProjection,
  type SplatBindContext,
  type SplatProjectionDef,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { programOf } from "../../../src/render/SplatProjector.js";
import { onWebGPU, test } from "../fixtures.js";
import {
  H,
  PAIR,
  SplatProjectionProgram,
  W,
  collectionOf,
  discs,
  drawMethod,
  drawWith,
  makeCamera,
  makeSplats,
  meanAbsDiff,
  pixelAt,
  removeProjections,
  splat,
  splatData,
  stereoCamera,
} from "../helpers.js";

const { float, length, select, uint, uniform, vec3, vec4 } = TSL;

const METHODS = SplatProjection.METHODS;
const sortMode = onWebGPU ? ("gpu" as const) : ("cpu" as const);

test.afterAll(removeProjections);

test("projection: one that extends ewa unchanged draws ewa's image with ewa's programs; get returns the frozen definition with its defaults", async ({
  renderer,
}) => {
  const same = SplatProjection.define("t_same", { extends: "ewa" });
  const base = await drawMethod(renderer, PAIR, "ewa");
  const programs = SplatProjector.programs;
  const image = await drawMethod(renderer, PAIR, "t_same");
  expect(meanAbsDiff(image, base)).toBe(0);
  expect(pixelAt(image, W / 2, H / 2)[3]).toBeGreaterThanOrEqual(100);
  expect(SplatProjector.programs).toBe(programs);

  const ewa = SplatProjection.get("ewa");
  expect(same).toMatchObject({
    name: "t_same",
    input: "cov",
    project: ewa.project,
    sortDistance: SplatProjection.sortDistance,
  });
  expect(typeof same.vertex).toBe("object");
  expect(same.vertex).toMatchObject({
    quadSize: SplatProjection.gaussianQuadSize,
    placeCorner: ewa.vertex.placeCorner,
  });
  expect(ewa.fragment).toMatchObject({
    alpha: SplatProjection.gaussianAlpha,
    color: expect.any(Function),
    outputs: expect.any(Function),
  });

  expect(Object.isFrozen(same)).toBe(true);
  expect(Object.isFrozen(same.vertex)).toBe(true);
  expect(Object.isFrozen(same.varyings)).toBe(true);
  expect(SplatProjection.get("t_same")).toBe(same);

  expect(SplatProjection.names().slice(0, 4)).toEqual(METHODS);
  expect(SplatProjection.names()).toContain("t_same");
});

test("projection from scratch: its own words, whole vertex and fragment stages and a flat uint varying draw discs, in mono and in stereo", async ({
  renderer,
}) => {
  SplatProjection.define("t_discs", discs);
  // 4.2 px in radius, 11.1 px either side of the center
  const two = [
    splat([-0.8, 0, -4], 0.3, [1, 0, 0], 1),
    splat([0.8, 0, -4], 0.3, [1, 0, 0], 1),
  ];
  const image = await drawMethod(renderer, two, "t_discs");
  const [left, right] = [W / 2 - 11, W / 2 + 11];
  const [red, green] = [
    pixelAt(image, left, H / 2),
    pixelAt(image, right, H / 2),
  ];
  expect(red[0], "index 0, red").toBeGreaterThanOrEqual(250);
  expect(red[1], "index 0, red").toBe(0);
  expect(green[1], "index 1, green").toBeGreaterThanOrEqual(250);
  expect(green[0], "index 1, green").toBe(0);
  expect(pixelAt(image, left + 3, H / 2)[3]).toBeGreaterThanOrEqual(250);
  expect(pixelAt(image, left + 3, H / 2 + 3)[3]).toBe(0);

  const { eyes, array } = stereoCamera(renderer, 0.03);
  const stereo = await drawMethod(renderer, two, "t_discs", {}, array, {
    width: 2 * W,
    height: H,
  });
  for (let v = 0; v < 2; v += 1) {
    const mono = await drawMethod(renderer, two, "t_discs", {}, eyes[v]);
    const half = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y += 1) {
      half.set(
        stereo.subarray((y * 2 * W + v * W) * 4, (y * 2 * W + v * W + W) * 4),
        y * W * 4,
      );
    }
    expect(meanAbsDiff(half, mono), `eye ${v}`).toBeLessThanOrEqual(1.5);
    expect(
      meanAbsDiff(mono, new Uint8Array(mono.length)),
      `eye ${v}`,
    ).toBeGreaterThanOrEqual(0.5);
  }
});

test("projection extends: words appended after ewa's and after 3dgut's and a merged varying reach the fragment; bind gets each object's projectionData and context", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const arrays = [-0.8, 0, 0].map((x) =>
    GpuArrays.fromData(
      renderer,
      splatData([splat([x, 0, -4], 0.3, [1, 0, 0], 1)]),
    ),
  );
  try {
    for (const baseName of ["ewa", "3dgut"] as const) {
      const base = SplatProjection.get(baseName) as BuiltinSplatProjection;
      const layer = uniform(0, "uint");
      const seen: { layer?: number; x: number }[] = [];
      const layered = SplatProjection.define(`t_layer_${baseName}`, {
        extends: baseName as string,
        headWords: base.headWords + 1,
        varyings: { layer: "uint" },
        bind(data: { layer: number } | undefined, context: SplatBindContext) {
          layer.value = data?.layer ?? 0;
          seen.push({
            layer: data?.layer,
            x: context.objectToWorld.elements[12],
          });
        },
        project(ctx) {
          const words = base.project(ctx as never);
          return { ...words, head: [...words.head, layer] };
        },
        vertex: {
          placeCorner(ctx) {
            base.vertex.placeCorner(ctx);
            ctx.out.get("layer").assign(ctx.head[base.headWords]);
          },
        },
        fragment: {
          color: ({ varyings: v, rgb, alpha }) => ({
            rgb: select(
              v.layer.equal(uint(1)),
              vec3(0, 1, 0),
              select(v.layer.equal(uint(2)), vec3(0, 0, 1), rgb),
            ),
            alpha,
          }),
        },
      });
      expect(Object.keys(layered.varyings), baseName).toEqual([
        ...Object.keys(base.varyings),
        "layer",
      ]);

      // Layer 1 on the left, none in the middle, and layer 2 moved to the right by its matrix
      const collection = new SplatCollection([
        SplatCollection.arrays(arrays[0], { projectionData: { layer: 1 } }),
        SplatCollection.arrays(arrays[1]),
        SplatCollection.arrays(arrays[2], {
          projectionData: { layer: 2 },
          matrixWorld: new THREE.Matrix4().makeTranslation(0.8, 0, 0),
        }),
      ]);
      const splats = makeSplats(renderer, {
        method: layered.name,
        collection,
        sortMode,
        objectParams: { blurAmount: 0 },
      });
      try {
        const image = await drawWith(renderer, splats, camera);
        const colors = [-11, 0, 11].map((dx) =>
          pixelAt(image, W / 2 + dx, H / 2),
        );
        const brightest = colors.map(
          (c) => "rgb"[c.indexOf(Math.max(c[0], c[1], c[2]))],
        );
        expect(brightest, baseName).toEqual(["g", "r", "b"]);
        expect(
          Math.min(...colors.map((c) => c[3])),
          baseName,
        ).toBeGreaterThanOrEqual(200);
        const last = seen.slice(-3);
        expect(last.map((s) => s.layer).join(), baseName).toBe("1,,2");
        expect(last.map((s) => s.x).join(), baseName).toBe("0,0,0.8");
      } finally {
        splats.dispose();
      }
    }
  } finally {
    arrays.forEach((a) => a.dispose());
  }
});

test("projection sort: a sortDistance of its own orders the draw", async ({
  renderer,
}) => {
  // Nearer splats first: the reverse of the default
  SplatProjection.define("t_reverse", {
    extends: "ewa",
    sortDistance: ({ head }) => float(100).sub(length(head.center)),
  });
  const stacked = [
    splat([0, 0, -6], 0.6, [1, 0, 0], 0.95),
    splat([0, 0, -4], 0.4, [0, 0, 1], 0.95),
  ];
  const [front, back] = [
    pixelAt(await drawMethod(renderer, stacked, "ewa"), W / 2, H / 2),
    pixelAt(await drawMethod(renderer, stacked, "t_reverse"), W / 2, H / 2),
  ];
  expect(front[2]).toBeGreaterThan(200);
  expect(front[0]).toBeLessThan(40);
  expect(back[0]).toBeGreaterThan(200);
  expect(back[2]).toBeLessThan(40);
});

test("projection names: defined again it is drawn at the next render and its programs are freed unless shared; remove frees them; a removed or unknown method throws", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const ewa = SplatProjection.get("ewa");
  const color = (rgb: [number, number, number]): SplatProjectionDef<"cov"> => ({
    extends: "ewa",
    // A project of its own, so a program of its own
    project: (ctx) => ewa.project(ctx),
    fragment: { color: ({ alpha }) => ({ rgb: vec3(...rgb), alpha }) },
  });
  const white = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, -4], 0.5, [1, 1, 1], 1)]),
  );
  const collection = collectionOf(white);
  const generator = collection.objects[0].object.generator;
  const splats = makeSplats(renderer, {
    collection,
    sortMode,
    objectParams: { blurAmount: 0 },
  });
  // The program of a registered name for this generator, with a flag set when it is disposed
  const watched = (method: string) => {
    const writer = programOf(generator, {
      pass: "full",
      method,
      eyes: 1,
      webgpu: onWebGPU,
    }) as unknown as { dispose(): void; freed?: boolean };
    const dispose = writer.dispose.bind(writer);
    writer.dispose = () => {
      writer.freed = true;
      dispose();
    };
    return writer;
  };
  try {
    SplatProjection.define("t_again", color([1, 0, 0]));
    splats.method = "t_again";
    const first = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    const old = watched("t_again");
    SplatProjection.define("t_again", color([0, 1, 0]));
    const second = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    expect(first[0]).toBeGreaterThanOrEqual(200);
    expect(first[1]).toBe(0);
    expect(second[1]).toBeGreaterThanOrEqual(200);
    expect(second[0]).toBe(0);
    expect(old.freed).toBe(true);

    // t_child differs only in the draw, so it shares t_again's program
    SplatProjection.define("t_child", {
      extends: "t_again",
      fragment: { color: ({ alpha }) => ({ rgb: vec3(0, 0, 1), alpha }) },
    });
    const shared = watched("t_again");
    expect(
      programOf(generator, {
        pass: "full",
        method: "t_child",
        eyes: 1,
        webgpu: onWebGPU,
      }),
    ).toBe(shared);
    SplatProjection.remove("t_again");
    expect(shared.freed).not.toBe(true);
    expect(() => splats.prepare(camera)).toThrow("t_again");
    splats.method = "t_child";
    const third = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    SplatProjection.remove("t_child");
    expect(shared.freed).toBe(true);
    expect(third[2]).toBeGreaterThanOrEqual(200);
    expect(SplatProjection.names()).not.toContain("t_child");

    expect(() => (splats.method = "t_nope")).toThrow("t_nope");
    expect(() => new SplatRenderer({ renderer, method: "t_nope" })).toThrow(
      "t_nope",
    );
    expect(splats.method).toBe("t_child");
  } finally {
    splats.dispose();
    white.dispose();
  }
});

test("projection validation: define and remove throw where a definition is wrong, and a stereo render where its words pass 12", () => {
  const ewa = SplatProjection.get("ewa");
  const whole = {
    input: "splat",
    headWords: 1,
    eyeWords: 1,
    project: discs.project,
    vertex: discs.vertex,
    fragment: discs.fragment,
  } as SplatProjectionDef;
  const cases: [string, () => unknown][] = [
    ["built-in", () => SplatProjection.define("ewa", { extends: "ewa" })],
    ["built-in", () => SplatProjection.remove("3dgut")],
    [
      'no projection named "t_missing"',
      () => SplatProjection.define("t_bad", { extends: "t_missing" }),
    ],
    [
      'no projection named "t_missing"',
      () => SplatProjection.remove("t_missing"),
    ],
    ["needs an input", () => SplatProjection.define("t_bad", {})],
    ["needs a name", () => SplatProjection.define("", { extends: "ewa" })],
    [
      "every projection has",
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          varyings: { rgb: "vec3" },
        }),
    ],
    [
      '"a__b" is not a varying name',
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          varyings: { a__b: "float" },
        }),
    ],
    [
      '"2d" is not a varying name',
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          varyings: { "2d": "float" },
        }),
    ],
    [
      'has the type "mat3"',
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          varyings: { m: "mat3" as never },
        }),
    ],
    [
      "vertex parts need decode",
      () =>
        SplatProjection.define("t_bad", {
          ...whole,
          vertex: { placeCorner: ewa.vertex.placeCorner },
        }),
    ],
    [
      "need distanceSquared",
      () =>
        SplatProjection.define("t_bad", {
          ...whole,
          fragment: { color: ewa.fragment.color },
        }),
    ],
    [
      "center is not a function",
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          vertex: { center: 1 as never },
        }),
    ],
    [
      "needs project",
      () => SplatProjection.define("t_bad", { ...whole, project: undefined }),
    ],
    [
      "13 words for one eye",
      () => SplatProjection.define("t_bad", { ...whole, headWords: 12 }),
    ],
    [
      "not a whole number",
      () => SplatProjection.define("t_bad", { ...whole, eyeWords: 1.5 }),
    ],
    [
      "0 head words (headWords is 2)",
      () => SplatProjection.define("t_bad", { extends: "ewa", headWords: 2 }),
    ],
    [
      "4 words for eye 0 (eyeWords is 5)",
      () => SplatProjection.define("t_bad", { extends: "ewa", eyeWords: 5 }),
    ],
    [
      '"depth" cannot name an output',
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          fragment: { outputs: () => ({ depth: vec4(0) }) },
        }),
    ],
    [
      '"output" cannot name an output',
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          fragment: { outputs: () => ({ output: vec4(0) }) },
        }),
    ],
    [
      "returned no color",
      () =>
        SplatProjection.define("t_bad", {
          extends: "ewa",
          fragment: () => undefined,
        }),
    ],
  ];
  for (const [want, run] of cases) {
    expect(run).toThrow(want);
  }
  expect(SplatProjection.names()).not.toContain("t_bad");

  // 4 + 5 words in mono, 14 in stereo
  SplatProjection.define("t_wide", {
    extends: "ewa",
    headWords: 4,
    eyeWords: 5,
    project(ctx) {
      const words = ewa.project(ctx);
      return {
        ...words,
        head: [uint(0), uint(0), uint(0), uint(0)],
        eyes: words.eyes.map((eye) => [...eye, uint(0)]),
      };
    },
  });
  expect(() => SplatProjectionProgram.of("t_wide").outputs(2)).toThrow(
    "14 words for 2 eyes",
  );
  expect(SplatProjectionProgram.of("t_wide").words(1)).toBe(9);
});
