import * as THREE from "three";
import {
  GpuArrays,
  GpuArrayWriter,
  GpuSplatReader,
  GpuSplats,
  SplatCollection,
  SplatGenerator,
  SplatProjection,
  SplatProjector,
  TSL,
  type CovSplatNode,
  type ProjectionMethod,
  type SplatLayout,
  type SplatNode,
  type SplatRendererOptions,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { programOf } from "../../../src/render/SplatProjector.js";
import { onWebGPU, test } from "../fixtures.js";
import {
  H,
  PAIR,
  SplatProjectionProgram,
  W,
  bakeSh,
  collectionOf,
  drawObjects,
  drawWith,
  eyeCulled,
  eyeWords,
  makeCamera,
  makeSplats,
  meanAbsDiff,
  pixelAt,
  project,
  projectionOf,
  randomSplats,
  readProjection,
  removeProjections,
  setCamera,
  shCoefficients,
  shData,
  splat,
  splatData,
  stereoEyes,
  tint,
  turned,
} from "../helpers.js";

const { length, vec3 } = TSL;

const SH_COUNT = 1500;
const shValues = shCoefficients(SH_COUNT, 7);
const shSplats = randomSplats(SH_COUNT, 11);

const METHODS = SplatProjectionProgram.BUILTIN;
const LAYOUTS: SplatLayout[] = ["extSplats", "covSplats", "packedSplats"];
const scene3000 = randomSplats(3000, 3);

const sortMode = onWebGPU ? "gpu" : "cpu";
const scene600 = randomSplats(600, 21);

let camera: THREE.PerspectiveCamera;
let arrays: GpuArrays;
let white: GpuArrays;
test.beforeAll(({ renderer }) => {
  camera = makeCamera(renderer);
  arrays = GpuArrays.fromData(renderer, splatData(scene600));
  white = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, -4], 0.25, [1, 1, 1], 1)]),
  );
});
test.afterAll(() => {
  white.dispose();
  arrays.dispose();
});

test.afterAll(removeProjections);

test("SH: the projection adds each object's SH seen from its view origin (two placements)", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer, [0.2, 0.3, 1]);
  const eye = camera.position.clone();
  const a = new THREE.Matrix4();
  const b = turned(0.7, 0.6, 0.8);
  const data = shData(shSplats, "ext", shValues);
  const arrays = GpuArrays.fromData(renderer, data);
  const refA = GpuArrays.fromData(renderer, bakeSh(data, a, eye));
  const refB = GpuArrays.fromData(renderer, bakeSh(data, b, eye));
  try {
    const pixels = await drawObjects(
      renderer,
      [
        SplatCollection.arrays(arrays, { matrixWorld: a }),
        SplatCollection.arrays(arrays, { matrixWorld: b }),
      ],
      camera,
    );
    const reference = await drawObjects(
      renderer,
      [
        SplatCollection.arrays(refA, { matrixWorld: a }),
        SplatCollection.arrays(refB, { matrixWorld: b }),
      ],
      camera,
    );
    const plain = await drawObjects(
      renderer,
      [
        SplatCollection.arrays(arrays, { matrixWorld: a, sh: false }),
        SplatCollection.arrays(arrays, { matrixWorld: b, sh: false }),
      ],
      camera,
    );
    expect(meanAbsDiff(pixels, reference), "from baked").toBeLessThan(0.5);
    expect(meanAbsDiff(plain, reference), "SH changes").toBeGreaterThan(2);
  } finally {
    [arrays, refA, refB].forEach((x) => x.dispose());
  }
});

test("projection: every method and layout with 1 and 2 eyes draws most splats in view", async ({
  renderer,
}) => {
  const [cam0, cam1] = stereoEyes(renderer);
  for (const layout of LAYOUTS) {
    const splats = GpuArrays.fromData(renderer, splatData(scene3000, layout));
    try {
      for (const method of METHODS) {
        for (const eyes of [1, 2]) {
          const { words, count } = await projectionOf(
            renderer,
            eyes === 1 ? [cam0] : [cam0, cam1],
            collectionOf(splats),
            { method },
          );
          for (let v = 0; v < eyes; v += 1) {
            let drawn = 0;
            for (let i = 0; i < count; i += 1) {
              drawn += eyeCulled(method, eyeWords(method, words(i), v)) ? 0 : 1;
            }
            expect(
              drawn,
              `${layout} ${method} ${eyes} eyes: eye ${v}`,
            ).toBeGreaterThanOrEqual(count * 0.5);
          }
        }
      }
    } finally {
      splats.dispose();
    }
  }
}, 30_000);

test.skipIf(!onWebGPU)(
  "projection: compute and fragment writers give the same words and keys",
  async ({ renderer }) => {
    const [cam0, cam1] = stereoEyes(renderer);
    const splats = GpuArrays.fromData(renderer, splatData(scene3000));
    const collection = collectionOf(splats);
    const generator = collection.objects[0].object.generator;
    try {
      for (const method of METHODS) {
        for (const eyes of [1, 2]) {
          const splatRenderer = makeSplats(renderer, { method, sortBits: 24 });
          setCamera(renderer, eyes === 1 ? [cam0] : [cam0, cam1]);
          // The fragment writer reuses the uniforms the compute pass sets
          const computed = project(renderer, splatRenderer, collection, {
            cullKeys: true,
          });
          const outputs = SplatProjectionProgram.of(method).outputs(eyes);
          const drawn = new GpuArrays({
            renderer,
            bundles: outputs,
            capacity: splats.count,
          });
          const fragment = programOf(generator, {
            pass: "full",
            method,
            eyes,
            webgpu: false,
          }) as GpuArrayWriter;
          drawn.write(fragment, { at: 0, count: splats.count });

          const a = await readProjection(computed, method, eyes);
          const b = await readProjection(drawn, method, eyes);
          [computed, drawn, splatRenderer].forEach((x) => x.dispose());
          let differ = 0;
          for (let i = 0; i < a.count; i += 1) {
            const wa = a.words(i);
            const wb = b.words(i);
            differ +=
              wa.some((w, k) => w !== wb[k]) || a.keys[i] !== b.keys[i] ? 1 : 0;
          }
          expect(differ, `${method} ${eyes} eyes: splats that differ`).toBe(0);
        }
      }
    } finally {
      splats.dispose();
    }
  },
);

test("projection: a TSL generator (either form) projects like the same splats from arrays", async ({
  renderer,
}) => {
  const [cam0] = stereoEyes(renderer);
  const splats = GpuArrays.fromData(renderer, splatData(scene3000));
  const reader = GpuSplatReader.from(splats);
  // One form each, which the pipeline converts to the one it reads
  const generators: [string, SplatGenerator][] = [
    ["splat", { generateSplat: (i) => reader.loadSplat(i) }],
    ["cov", { generateCovSplat: (i) => reader.loadCovSplat(i) }],
  ];
  try {
    for (const method of METHODS) {
      const a = await projectionOf(renderer, [cam0], collectionOf(splats), {
        method,
      });
      for (const [form, generator] of generators) {
        const b = await projectionOf(
          renderer,
          [cam0],
          new SplatCollection([{ generator, count: splats.count }]),
          { method },
        );
        // The arrays' path also gives ewa a covariance and the others a splat, so
        // those match bit for bit. A covariance diagonalized back sorts its axes,
        // so it keeps only the keys and nearly every cull.
        const exact = method === "ewa" || form === "splat";
        let differ = 0;
        let keys = 0;
        for (let i = 0; i < a.count; i += 1) {
          const wa = a.words(i);
          const wb = b.words(i);
          differ += exact
            ? wa.some((w, k) => w !== wb[k])
              ? 1
              : 0
            : eyeCulled(method, eyeWords(method, wa, 0)) !==
                eyeCulled(method, eyeWords(method, wb, 0))
              ? 1
              : 0;
          keys += a.keys[i] !== b.keys[i] ? 1 : 0;
        }
        const name = `${method} from ${form}`;
        expect(b.count, `${name}: count`).toBe(a.count);
        expect(keys, `${name}: keys that differ`).toBe(0);
        expect(differ, `${name}: splats that differ`).toBeLessThanOrEqual(
          exact ? 0 : a.count * 0.01,
        );
      }
    }
  } finally {
    splats.dispose();
  }
});

test("projection: two objects at offsets of one collection equal one object of both", async ({
  renderer,
}) => {
  const [cam0] = stereoEyes(renderer);
  const half = scene3000.length / 2;
  const first = GpuArrays.fromData(
    renderer,
    splatData(scene3000.slice(0, half)),
  );
  const second = GpuArrays.fromData(renderer, splatData(scene3000.slice(half)));
  const whole = GpuArrays.fromData(renderer, splatData(scene3000));
  try {
    for (const method of METHODS) {
      const expected = await projectionOf(
        renderer,
        [cam0],
        collectionOf(whole),
        { method },
      );
      const actual = await projectionOf(
        renderer,
        [cam0],
        collectionOf(first, second),
        { method },
      );
      expect(actual.count, `${method}: count`).toBe(scene3000.length);
      const words = (projection: typeof actual) =>
        scene3000.map((_, i) => projection.words(i));
      expect(words(actual), `${method}: words`).toEqual(words(expected));
      expect(actual.keys, `${method}: keys`).toEqual(expected.keys);
    }
  } finally {
    [first, second, whole].forEach((x) => x.dispose());
  }
});

test("static uniforms: one program dispatched twice in a frame with two matrices equals each alone", async ({
  renderer,
}) => {
  const m1 = new THREE.Matrix4().makeTranslation(0.3, 0, 0);
  const m2 = new THREE.Matrix4()
    .makeRotationZ(0.4)
    .setPosition(-0.2, 0.1, -0.5);
  for (const method of ["ewa", "htgs"] as ProjectionMethod[]) {
    const both = await projectionOf(
      renderer,
      [camera],
      collectionOf([arrays, m1], [arrays, m2]),
      { method },
    );
    const one = await projectionOf(
      renderer,
      [camera],
      collectionOf([arrays, m1]),
      { method },
    );
    const two = await projectionOf(
      renderer,
      [camera],
      collectionOf([arrays, m2]),
      { method },
    );
    const differs = scene600.findIndex(
      (_, i) =>
        both.words(i).some((w, k) => w !== one.words(i)[k]) ||
        both.words(scene600.length + i).some((w, k) => w !== two.words(i)[k]),
    );
    expect(differs, `${method}: the first splat that differs`).toBe(-1);
  }
});

test("program cache: one program per generator over frames and renderers; modifiers 2 then none; data, space and frame none; disposed ones rebuilt", async ({
  renderer,
}) => {
  const generator = SplatGenerator.fromSplats();
  const other = GpuArrays.fromData(renderer, splatData(scene600.slice(0, 100)));
  const listFor = (splats: GpuArrays) =>
    new SplatCollection([{ generator, data: { splats }, count: splats.count }]);
  const projectWith = (
    collection: SplatCollection,
    options?: Partial<SplatRendererOptions>,
  ) => projectionOf(renderer, [camera], collection, options);
  const programs = SplatProjector.programs;
  const delta = () => SplatProjector.programs - programs;
  try {
    await projectWith(listFor(arrays));
    await projectWith(listFor(arrays));
    await projectWith(listFor(arrays), { objectParams: { blurAmount: 0 } });
    expect(delta(), "programs for one generator").toBe(1);

    const red = tint<SplatNode>(() => vec3(1, 0, 0));
    const green = tint<SplatNode>(() => vec3(0, 1, 0));
    for (const modifier of [red, green, red, green]) {
      await projectWith(listFor(arrays), { modifier });
    }
    expect(delta(), "programs with two modifiers").toBe(3);

    const frame = new THREE.Matrix4().makeTranslation(1, 2, 3);
    await projectWith(listFor(other), { modifier: red });
    for (const modifierSpace of ["world", "object", frame] as const) {
      await projectWith(listFor(arrays), { modifier: red, modifierSpace });
    }
    frame.makeRotationY(1);
    await projectWith(listFor(arrays), {
      modifier: red,
      modifierSpace: frame,
    });
    expect(delta(), "programs after new data, spaces and a frame").toBe(3);

    SplatProjector.dispose(generator);
    await projectWith(listFor(arrays));
    expect(delta(), "programs after the generator's dispose").toBe(4);
  } finally {
    other.dispose();
  }
});

test("form selection: a covariance-only generator never diagonalizes under ewa; 3dgut does", async ({
  renderer,
}) => {
  const reader = GpuSplatReader.from(arrays);
  const fromCov = GpuSplats.fromCov;
  let calls = 0;
  (GpuSplats as { fromCov: typeof fromCov }).fromCov = (c) => {
    calls += 1;
    return fromCov(c);
  };
  try {
    const counts: Record<string, number> = {};
    for (const method of ["ewa", "3dgut"] as ProjectionMethod[]) {
      calls = 0;
      await projectionOf(
        renderer,
        [camera],
        new SplatCollection([
          {
            generator: { generateCovSplat: (i) => reader.loadCovSplat(i) },
            count: scene600.length,
          },
        ]),
        { method },
      );
      counts[method] = calls;
    }
    expect(counts.ewa, "fromCov calls under ewa").toBe(0);
    expect(counts["3dgut"], "fromCov calls under 3dgut").toBeGreaterThan(0);
  } finally {
    (GpuSplats as { fromCov: typeof fromCov }).fromCov = fromCov;
  }
});

test("modifiers: the one matching the form runs (cov for ewa, splat for 3dgut); a view-space depth modifier colors by depth", async ({
  renderer,
}) => {
  const center = async (options: Partial<SplatRendererOptions>) => {
    const splats = makeSplats(renderer, {
      collection: collectionOf(white),
      sortMode,
      ...options,
    });
    try {
      return pixelAt(await drawWith(renderer, splats, camera), W / 2, H / 2);
    } finally {
      splats.dispose();
    }
  };
  const modifier = tint<SplatNode>(() => vec3(1, 0, 0));
  const covModifier = tint<CovSplatNode>(() => vec3(0, 1, 0));
  const [ewa, gut] = [
    await center({ method: "ewa", modifier, covModifier }),
    await center({ method: "3dgut", modifier, covModifier }),
  ];
  expect(ewa[1], "ewa's green").toBeGreaterThanOrEqual(200);
  expect(ewa[0], "ewa's red").toBeLessThanOrEqual(20);
  expect(gut[0], "3dgut's red").toBeGreaterThanOrEqual(200);
  expect(gut[1], "3dgut's green").toBeLessThanOrEqual(20);

  const depth = await center({
    method: "htgs",
    modifier: tint<SplatNode>((s) => vec3(s.get("center").z.negate().div(10))),
  });
  expect(
    Math.abs(depth[0] - 102),
    `depth 4 colors ${depth[0]}`,
  ).toBeLessThanOrEqual(10);
});

test("keys program: a covariance generator under a ray method with its own sort distance is never diagonalized for the CPU sort's keys", async ({
  renderer,
}) => {
  SplatProjection.define("t_gutSort", {
    extends: "3dgut",
    sortDistance: ({ head }) => length(head.center).mul(2.0),
  });
  const camera = makeCamera(renderer);
  const pair = GpuArrays.fromData(renderer, splatData(PAIR));
  const reader = GpuSplatReader.from(pair);
  const collection = new SplatCollection([
    {
      generator: {
        generateCovSplat: (i: TslNode) => reader.loadCovSplat(i),
      },
      count: pair.count,
    },
  ]);
  const splats = makeSplats(renderer, {
    method: "t_gutSort",
    collection,
    sortMode: "cpu",
    sortBits: 32,
  });
  const fromCov = GpuSplats.fromCov;
  let calls = 0;
  (GpuSplats as { fromCov: typeof fromCov }).fromCov = (c) => {
    calls += 1;
    return fromCov(c);
  };
  try {
    const { ordering, visible } = await splats.viewFor(camera).sort(camera);
    expect(calls).toBe(0);
    expect(visible).toBe(2);
    // Back to front by twice the distance: the splat at depth 6 first
    expect(ordering[0]).toBe(0);
  } finally {
    (GpuSplats as { fromCov: typeof fromCov }).fromCov = fromCov;
    splats.dispose();
    pair.dispose();
  }
});
