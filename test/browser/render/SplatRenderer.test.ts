import * as THREE from "three";
import { MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Encoding,
  GpuArrays,
  GpuShPalette,
  Hdr,
  Sh,
  ShPalette,
  SplatCollection,
  SplatGenerator,
  SplatProjection,
  SplatProjector,
  SplatRenderer,
  TSL,
  WorkerPool,
  createRenderer,
  sortSplatKeys,
  type ExtSplat,
  type ProjectionMethod,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect, vi } from "vitest";
import { backend, onWebGPU, test } from "../fixtures.js";
import {
  H,
  SplatProjectionProgram,
  W,
  bakeSh,
  collectionOf,
  coloredSplat,
  drawMethod,
  drawObjects,
  drawSplats,
  drawWith,
  keyDistance,
  makeCamera,
  makeSplats,
  maxError,
  meanAbsDiff,
  pixelAt,
  project,
  randomSplats,
  readProjection,
  removeProjections,
  renderPixels,
  setCamera,
  shCoefficients,
  shData,
  splat,
  splatData,
  stereoCamera,
  turned,
} from "../helpers.js";

const { vec4 } = TSL;

const SH_COUNT = 1500;
const shValues = shCoefficients(SH_COUNT, 7);
const shSplats = randomSplats(SH_COUNT, 11);
const placementA = new THREE.Matrix4();
const placementB = turned(0.7, 0.6, 0.8);

let offsetCamera: THREE.PerspectiveCamera;
let eye: THREE.Vector3;

test.beforeAll(({ renderer }) => {
  offsetCamera = makeCamera(renderer, [0.2, 0.3, 1]);
  eye = offsetCamera.position.clone();
});

const METHODS = SplatProjectionProgram.BUILTIN;
const scene3000 = randomSplats(3000, 3);
const sortMode = onWebGPU ? ("gpu" as const) : ("cpu" as const);
const pair = [
  splat([0, 0, -6], 0.4, [0, 0, 1], 1),
  splat([0, 0, -3], 0.2, [1, 0, 0], 1),
];

const draw = (
  renderer: WebGPURenderer,
  splats: ExtSplat[],
  method: ProjectionMethod,
  mode: "gpu" | "cpu" = sortMode,
  camera?: THREE.Camera,
  options?: Parameters<typeof drawSplats>[4],
) => drawSplats(renderer, splats, { method, sortMode: mode }, camera, options);

const scene600 = randomSplats(600, 21);

let camera: THREE.PerspectiveCamera;
let arrays: GpuArrays;
test.beforeAll(({ renderer }) => {
  camera = makeCamera(renderer);
  arrays = GpuArrays.fromData(renderer, splatData(scene600));
});
test.afterAll(() => arrays.dispose());

const covered = (pixels: Uint8Array) =>
  pixels.some((v, i) => i % 4 === 3 && v > 0);

const stackedData = () =>
  splatData([
    splat([0, 0, -6], 0.6, [1, 0, 0], 0.95),
    splat([0, 0, -4], 0.4, [0, 0, 1], 0.95),
  ]);

test.afterAll(removeProjections);

test("SH: objectParams.maxShDegree caps the drawn bands", async ({
  renderer,
}) => {
  const data = shData(shSplats, "ext", shValues);
  const arrays = GpuArrays.fromData(renderer, data);
  const ref1 = GpuArrays.fromData(renderer, bakeSh(data, placementA, eye, 1));
  const plain = GpuArrays.fromData(renderer, splatData(shSplats));
  try {
    const capped = await drawObjects(
      renderer,
      [SplatCollection.arrays(arrays)],
      offsetCamera,
      { maxShDegree: 1 },
    );
    const reference = await drawObjects(
      renderer,
      [SplatCollection.arrays(ref1)],
      offsetCamera,
    );
    const off = await drawObjects(
      renderer,
      [SplatCollection.arrays(arrays)],
      offsetCamera,
      { maxShDegree: 0 },
    );
    const none = await drawObjects(
      renderer,
      [SplatCollection.arrays(plain)],
      offsetCamera,
    );
    expect(meanAbsDiff(capped, reference), "degree 1").toBeLessThan(0.5);
    expect(meanAbsDiff(off, none), "degree 0").toBeLessThan(0.01);
  } finally {
    [arrays, ref1, plain].forEach((x) => x.dispose());
  }
});

test.for(["ext", "packed"] as const)(
  "SH: degree 4 per splat (%s) drawn as baked, and maxShDegree 3 draws its degree-3 prefix",
  async (codec, { renderer }) => {
    const data = shData(shSplats, codec, shValues, 4);
    const arrays = GpuArrays.fromData(renderer, data);
    const [ref4, ref3] = [
      GpuArrays.fromData(renderer, bakeSh(data, placementB, eye, 4)),
      GpuArrays.fromData(renderer, bakeSh(data, placementB, eye, 3)),
    ];
    try {
      const full = await drawObjects(
        renderer,
        [SplatCollection.arrays(arrays, { matrixWorld: placementB })],
        offsetCamera,
      );
      const capped = await drawObjects(
        renderer,
        [SplatCollection.arrays(arrays, { matrixWorld: placementB })],
        offsetCamera,
        { maxShDegree: 3 },
      );
      const [want4, want3] = [
        await drawObjects(
          renderer,
          [SplatCollection.arrays(ref4, { matrixWorld: placementB })],
          offsetCamera,
        ),
        await drawObjects(
          renderer,
          [SplatCollection.arrays(ref3, { matrixWorld: placementB })],
          offsetCamera,
        ),
      ];
      expect(meanAbsDiff(full, want4), "degree 4").toBeLessThan(0.5);
      expect(meanAbsDiff(capped, want3), "capped at 3").toBeLessThan(0.5);
      expect(meanAbsDiff(want4, want3), "band 4 changes").toBeGreaterThan(0.5);
    } finally {
      [arrays, ref4, ref3].forEach((x) => x.dispose());
    }
  },
);

test("SH: palettes of both codecs in one collection", async ({ renderer }) => {
  const size = 200;
  const palettes = (["ext", "packed"] as const).map((codec) => {
    const palette = ShPalette.create({ codec, degree: 3, size });
    shValues.slice(0, size).forEach((c, n) => palette.set(n, c));
    return palette;
  });
  const data = splatData(shSplats);
  const labels = data.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
    .label.data;
  for (let i = 0; i < SH_COUNT; i += 1) {
    labels[i] = (i * 13) % size;
  }
  const arrays = GpuArrays.fromData(renderer, data);
  const entries = palettes.map((palette) =>
    GpuShPalette.upload(renderer, palette),
  );
  const refs = palettes.map((palette, k) =>
    GpuArrays.fromData(
      renderer,
      bakeSh(data, k ? placementB : placementA, eye, 3, { palette, labels }),
    ),
  );
  try {
    const pixels = await drawObjects(
      renderer,
      [
        SplatCollection.arrays(arrays, {
          matrixWorld: placementA,
          shPalette: entries[0],
        }),
        SplatCollection.arrays(arrays, {
          matrixWorld: placementB,
          shPalette: entries[1],
        }),
      ],
      offsetCamera,
    );
    const reference = await drawObjects(
      renderer,
      [
        SplatCollection.arrays(refs[0], { matrixWorld: placementA }),
        SplatCollection.arrays(refs[1], { matrixWorld: placementB }),
      ],
      offsetCamera,
    );
    expect(meanAbsDiff(pixels, reference), "from baked").toBeLessThan(0.5);
  } finally {
    [arrays, ...entries, ...refs].forEach((x) => x.dispose());
  }
});

test.for(METHODS)(
  "render: one splat is a centered, symmetric falloff (%s)",
  async (method, { renderer }) => {
    const pixels = await draw(
      renderer,
      [splat([0, 0, -4], 0.25, [1, 1, 1], 1)],
      method,
    );
    const cx = W / 2;
    const cy = H / 2;
    const center = pixelAt(pixels, cx, cy)[3];
    const left = pixelAt(pixels, cx - 8, cy)[3];
    const right = pixelAt(pixels, cx + 7, cy)[3];
    const up = pixelAt(pixels, cx, cy - 8)[3];
    const down = pixelAt(pixels, cx, cy + 7)[3];
    expect(center, "center").toBeGreaterThanOrEqual(200);
    expect(left, "left").toBeLessThan(center);
    expect(up, "up").toBeLessThan(center);
    expect(Math.abs(left - right), "left - right").toBeLessThanOrEqual(24);
    expect(Math.abs(up - down), "up - down").toBeLessThanOrEqual(24);
    expect(pixelAt(pixels, 2, 2)[3], "corner").toBe(0);
  },
);

// As a splat 2500 times its size away through a normal lens: a few pixels wide,
// with the rays' whitened origin 2500 long, which a float32 density must survive
test("render: a small, far splat (zoomed in) has the exact Gaussian falloff for every method", async ({
  renderer,
}) => {
  const fov = 0.5;
  const [distance, scale] = [10, 0.004];
  const camera = new THREE.PerspectiveCamera(fov, W / H, 0.1, 100);
  camera.coordinateSystem = renderer.coordinateSystem;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const tanY = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  // exp(-z2 / 2) of the ray through pixel (x, y), from |c x d|^2 / |d|^2 in float64
  const expected = (x: number, y: number) => {
    const [dx, dy] = [
      (((x + 0.5) / W) * 2 - 1) * tanY * (W / H),
      (1 - ((y + 0.5) / H) * 2) * tanY,
    ];
    const z2 =
      (distance * distance * (dx * dx + dy * dy)) /
      (dx * dx + dy * dy + 1) /
      (scale * scale);
    return Math.exp(-z2 / 2);
  };

  for (const method of METHODS) {
    const arrays = GpuArrays.fromData(
      renderer,
      splatData([splat([0, 0, -distance], scale)]),
    );
    const splatRenderer = makeSplats(renderer, {
      method,
      collection: collectionOf(arrays),
      sortMode: "cpu",
      objectParams: { blurAmount: 0 },
    });
    const view = splatRenderer.viewFor(camera);
    // Drawn even if the sort culled it
    view.apply({
      ...(await view.sort(camera)),
      ordering: new Uint32Array([0]),
      visible: 1,
    });
    const pixels = await renderPixels(
      renderer,
      new THREE.Scene().add(splatRenderer),
      camera,
    );
    splatRenderer.dispose();
    arrays.dispose();

    let worst = { error: 0, x: 0, y: 0, got: 0, want: 0 };
    for (let y = H / 2 - 12; y < H / 2 + 12; y += 1) {
      for (let x = W / 2 - 12; x < W / 2 + 12; x += 1) {
        const [got, want] = [pixels[(y * W + x) * 4 + 3] / 255, expected(x, y)];
        if (Math.abs(got - want) > worst.error) {
          worst = { error: Math.abs(got - want), x, y, got, want };
        }
      }
    }
    expect(
      worst.error,
      `${method}: alpha ${worst.got.toFixed(3)} at (${worst.x}, ${worst.y}), expected ${worst.want.toFixed(3)}`,
    ).toBeLessThanOrEqual(0.04);
  }
});

test("render: two splats blend back to front, and a reversed order blends the other way", async ({
  renderer,
}) => {
  for (const method of METHODS) {
    for (const mode of onWebGPU
      ? (["gpu", "cpu"] as const)
      : (["cpu"] as const)) {
      const [r, , b] = pixelAt(
        await draw(renderer, pair, method, mode),
        W / 2,
        H / 2,
      );
      expect(r, `${method} ${mode} order: center red`).toBeGreaterThanOrEqual(
        200,
      );
      expect(b, `${method} ${mode} order: center blue`).toBeLessThanOrEqual(40);
    }
    const [r, , b] = pixelAt(
      await draw(renderer, pair, method, "cpu", undefined, {
        order: (sorted) => sorted.slice().reverse(),
      }),
      W / 2,
      H / 2,
    );
    expect(b, `${method} reversed: center blue`).toBeGreaterThanOrEqual(200);
    expect(r, `${method} reversed: center red`).toBeLessThanOrEqual(40);
  }
});

test.skipIf(!onWebGPU)(
  "render: GPU and CPU orders give the same image",
  async ({ renderer }) => {
    for (const method of METHODS) {
      const diff = meanAbsDiff(
        await draw(renderer, scene3000, method, "gpu"),
        await draw(renderer, scene3000, method, "cpu"),
      );
      expect(diff, `${method}: mean difference`).toBeLessThanOrEqual(0.01);
    }
  },
);

// Through three's output pass into a target, as it goes to the canvas
test("render: under Hdr tone mapping, a frame below the knee is the one without it (splats blend as trained)", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const arrays = GpuArrays.fromData(renderer, splatData(scene3000));
  const splatRenderer = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode,
  });
  const scene3 = new THREE.Scene().add(splatRenderer);
  const target = new THREE.RenderTarget(W, H, {
    type: THREE.UnsignedByteType,
  });
  const frame = async () => {
    renderer.setOutputRenderTarget(target);
    renderer.render(scene3, camera);
    renderer.setOutputRenderTarget(null);
    return (await renderer.readRenderTargetPixelsAsync(
      target,
      0,
      0,
      W,
      H,
    )) as Uint8Array;
  };
  // Three's framebuffer target takes the canvas size: the same as the
  // output's, so its output pass copies texel for texel
  const [size, ratio] = [
    renderer.getSize(new THREE.Vector2()),
    renderer.getPixelRatio(),
  ];
  const [clearColor, clearAlpha] = [
    renderer.getClearColor(new THREE.Color()),
    renderer.getClearAlpha(),
  ];
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);

  try {
    // Opaque, as a page's background: three's output pass blends what it copies
    renderer.setClearColor(0x000000, 1);
    await frame();
    if (!onWebGPU) {
      const view = splatRenderer.viewFor(camera);
      view.apply(await view.sort(camera));
    }
    const plain = await frame();
    Hdr.useToneMapping(renderer, { headroom: 16, knee: 0.9 });
    const mapped = await frame();

    // The plain frame blends in 8 bits, the mapped one in a half-float target,
    // so overlaps drift a few steps apart
    let worst = 0;
    for (let i = 0; i < plain.length; i += 1) {
      if (i % 4 !== 3) {
        worst = Math.max(worst, Math.abs(plain[i] - mapped[i]));
      }
    }
    expect(
      worst,
      `largest rgb difference (mean ${meanAbsDiff(plain, mapped).toFixed(2)})`,
    ).toBeLessThanOrEqual(4);
  } finally {
    Hdr.useToneMapping(renderer, { enabled: false });
    renderer.setOutputRenderTarget(null);
    renderer.setClearColor(clearColor, clearAlpha);
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x, size.y, false);
    target.dispose();
    splatRenderer.dispose();
    arrays.dispose();
  }
});

// A float target makes the draw decode sRGB, where a negative channel
// would give NaN, and blends without clamping
test("render: a negative color draws as black into a half-float target, never NaN", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const arrays = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, -4], 0.25, [-0.5, 0.2, 0.2], 1)]),
  );
  const splatRenderer = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode,
  });
  const scene3 = new THREE.Scene().add(splatRenderer);
  const target = new THREE.RenderTarget(W, H, {
    type: THREE.HalfFloatType,
  });
  const frame = async () => {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x808080, 1);
    renderer.clear();
    renderer.render(scene3, camera);
    renderer.setRenderTarget(null);
    const data = (await renderer.readRenderTargetPixelsAsync(
      target,
      0,
      0,
      W,
      H,
    )) as Uint16Array | Float32Array;
    return data instanceof Uint16Array
      ? Float32Array.from(data, (h) => Encoding.decodeHalf(h))
      : data;
  };
  try {
    await frame();
    if (!onWebGPU) {
      const view = splatRenderer.viewFor(camera);
      view.apply(await view.sort(camera));
    }
    const pixels = await frame();
    let notFinite = 0;
    let lowestRed = 0;
    pixels.forEach((v, i) => {
      if (!Number.isFinite(v)) {
        notFinite += 1;
      } else if (i % 4 === 0) {
        lowestRed = Math.min(lowestRed, v);
      }
    });
    expect(notFinite, "values not finite").toBe(0);
    expect(lowestRed, "lowest red").toBeGreaterThanOrEqual(-1e-3);
    const red = (x: number, y: number) => pixels[(y * W + x) * 4];
    const [center, background] = [red(W / 2, H / 2), red(2, 2)];
    expect(center, "center red").toBeLessThan(background * 0.5);
  } finally {
    renderer.setRenderTarget(null);
    target.dispose();
    splatRenderer.dispose();
    arrays.dispose();
  }
});

test("render: an opaque mesh in front of a splat hides it and one behind does not, with and without a logarithmic depth buffer", async ({
  renderer,
}) => {
  const logRenderer = await createRenderer({
    backend,
    canvas: document.createElement("canvas"),
    logarithmicDepthBuffer: true,
  });
  try {
    for (const r of [renderer, logRenderer]) {
      for (const [z, expected] of [
        [-3, "mesh"],
        [-5, "splat"],
      ] as const) {
        const arrays = GpuArrays.fromData(
          r,
          splatData([splat([0, 0, -4], 0.25, [0, 0, 1], 1)]),
        );
        const splatRenderer = makeSplats(r, {
          collection: collectionOf(arrays),
          sortMode,
        });
        const plane = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new MeshBasicNodeMaterial({ color: 0xff0000 }),
        );
        plane.position.z = z;
        const camera = makeCamera(r);
        const scene3 = new THREE.Scene().add(plane, splatRenderer);
        try {
          await renderPixels(r, scene3, camera);
          if (!onWebGPU) {
            const view = splatRenderer.viewFor(camera);
            view.apply(await view.sort(camera));
          }
          const [red, , blue] = pixelAt(
            await renderPixels(r, scene3, camera),
            W / 2,
            H / 2,
          );
          const shown =
            red > 200 && blue < 40
              ? "mesh"
              : blue > red
                ? "splat"
                : `rgb ${red}, ${blue}`;
          expect(
            shown,
            `${r === renderer ? "standard" : "logarithmic"} depth, plane at z ${z}`,
          ).toBe(expected);
        } finally {
          splatRenderer.dispose();
          arrays.dispose();
          plane.geometry.dispose();
          plane.material.dispose();
        }
      }
    }
  } finally {
    logRenderer.dispose();
  }
});

test("render: a renderer that drew nothing before its splats arrived draws them like a new one (CPU order)", async ({
  renderer,
}) => {
  for (const method of METHODS) {
    const camera = makeCamera(renderer);
    const splatRenderer = makeSplats(renderer, { method, sortMode: "cpu" });
    const scene3 = new THREE.Scene().add(splatRenderer);
    await renderPixels(renderer, scene3, camera);
    const arrays = GpuArrays.fromData(renderer, splatData(scene3000));
    splatRenderer.collection = collectionOf(arrays);
    await renderPixels(renderer, scene3, camera);
    const view = splatRenderer.viewFor(camera);
    view.apply(await view.sort(camera));
    const late = await renderPixels(renderer, scene3, camera);
    splatRenderer.dispose();
    arrays.dispose();
    const diff = meanAbsDiff(
      late,
      await draw(renderer, scene3000, method, "cpu"),
    );
    expect(diff, `${method}: mean difference`).toBeLessThanOrEqual(0.01);
  }
});

test.for(METHODS)(
  "render: a two-eye ArrayCamera matches the mono renders of each eye (%s)",
  async (method, { renderer }) => {
    const eyes = [
      makeCamera(renderer, [-0.03, 0, 0]),
      makeCamera(renderer, [0.03, 0, 0]),
    ];
    eyes.forEach((eye, v) =>
      Object.assign(eye, { viewport: new THREE.Vector4(v * W, 0, W, H) }),
    );
    const array = new THREE.ArrayCamera(eyes);
    array.coordinateSystem = renderer.coordinateSystem;
    array.updateMatrixWorld();

    const stereo = await draw(renderer, scene3000, method, sortMode, array, {
      width: 2 * W,
      height: H,
    });
    for (let v = 0; v < 2; v += 1) {
      const mono = await draw(renderer, scene3000, method, sortMode, eyes[v]);
      const half = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y += 1) {
        half.set(
          stereo.subarray((y * 2 * W + v * W) * 4, (y * 2 * W + v * W + W) * 4),
          y * W * 4,
        );
      }
      const diff = meanAbsDiff(half, mono);
      expect(diff, `eye ${v}: mean difference`).toBeLessThanOrEqual(1.5);
    }
  },
);

test("static uniforms: two SplatRenderers in one render each draw their own", async ({
  renderer,
}) => {
  const left = GpuArrays.fromData(
    renderer,
    splatData([splat([-1, 0, -4], 0.3, [1, 0, 0], 1)]),
  );
  const right = GpuArrays.fromData(
    renderer,
    splatData([splat([1, 0, -4], 0.3, [0, 0, 1], 1)]),
  );
  const ra = makeSplats(renderer, {
    collection: collectionOf(left),
    sortMode,
    method: "3dgut",
  });
  const rb = makeSplats(renderer, {
    collection: collectionOf(right),
    sortMode,
    method: "ewa",
    params: { falloff: 0 },
  });
  const both = new THREE.Scene().add(ra, rb);
  try {
    if (sortMode === "cpu") {
      for (const r of [ra, rb]) {
        const view = r.viewFor(camera);
        view.apply(await view.sort(camera));
      }
    }
    const pixels = await renderPixels(renderer, both, camera);
    const alone = await renderPixels(
      renderer,
      new THREE.Scene().add(rb),
      camera,
    );
    const at = (p: Uint8Array, x: number) =>
      pixelAt(p, Math.round((x * 0.5 + 0.5) * W), H / 2);
    const xl = new THREE.Vector3(-1, 0, -4).project(camera).x;
    const xr = new THREE.Vector3(1, 0, -4).project(camera).x;
    const [red, blue, blueAlone] = [
      at(pixels, xl),
      at(pixels, xr),
      at(alone, xr),
    ];
    expect(red[0], "the left splat's red").toBeGreaterThanOrEqual(150);
    expect(red[2], "the left splat's blue").toBeLessThanOrEqual(30);
    expect(blue[2], "the right splat's blue").toBeGreaterThanOrEqual(150);
    expect(blue[0], "the right splat's red").toBeLessThanOrEqual(30);
    const drift = Math.max(...blue.map((c, k) => Math.abs(c - blueAlone[k])));
    expect(drift, "the right splat against it alone").toBeLessThanOrEqual(2);
  } finally {
    [ra, rb, left, right].forEach((x) => x.dispose());
  }
});

test("viewKey: renders from cameras made anew share the view of their key; by default each camera makes one (cpu mode)", async ({
  renderer,
}) => {
  const red = coloredSplat(renderer, [1, 0, 0]);
  const splats = makeSplats(renderer, {
    collection: collectionOf(red),
    sortMode: "cpu",
    viewKey: () => "main",
  });
  const drawn = new THREE.Scene().add(splats);
  try {
    for (let k = 0; k < 3; k += 1) {
      await renderPixels(renderer, drawn, camera.clone());
    }
    const keys = [...splats.views.keys()];
    splats.viewKey = (each) => each;
    await renderPixels(renderer, drawn, camera.clone());
    expect(keys).toEqual(["main"]);
    expect(splats.views.size).toBe(2);
  } finally {
    [splats, red].forEach((x) => x.dispose());
  }
});

test("SplatCollection: objects in order at their offsets, with undefined entries left out", () => {
  const generator = SplatGenerator.fromSplats();
  const [a, b] = [
    { generator, count: 3 },
    { generator, count: 5 },
  ];
  const collection = new SplatCollection([undefined, a, undefined, b]);
  expect(collection.count).toBe(8);
  expect(
    collection.objects.map(({ object, offset }) => [object === a, offset]),
  ).toEqual([
    [true, 0],
    [false, 3],
  ]);
  expect(collection.objects[1].object).toBe(b);
  expect(new SplatCollection([undefined]).count).toBe(0);
  // An object's count is locked once it is in a collection
  expect(() => {
    (a as { count: number }).count = 4;
  }).toThrow(TypeError);
});

test("an object whose release ran is warned about once when it enters a collection again", ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // The warning is made once for the page
  (SplatRenderer as unknown as { warnedReleased: boolean }).warnedReleased =
    false;
  const generator = SplatGenerator.fromSplats();
  let released = 0;
  const object = { generator, count: 1, release: () => (released += 1) };
  // One without a release is not watched: nothing of it is freed
  const plain = { generator, count: 1 };
  const splats = makeSplats(renderer);
  try {
    splats.collection = new SplatCollection([object, plain]);
    splats.collection = new SplatCollection([object]);
    splats.collection = new SplatCollection([plain]);
    expect(released).toBe(1);
    expect(warned).not.toHaveBeenCalled();
    splats.collection = new SplatCollection([object]);
    splats.collection = new SplatCollection([plain]);
    splats.collection = new SplatCollection([object, plain]);
    const warnings = warned.mock.calls.map(([text]) => String(text));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "an object is in a collection again after its release ran",
    );
    // Its release runs again when it leaves again, as for any object
    expect(released).toBe(2);
  } finally {
    warned.mockRestore();
    splats.dispose();
  }
});

test("object release: once, when no live collection of any renderer holds the object; kept objects and other renderers hold; a view's collection, shown and in-flight collections hold; a release may change renderers", async ({
  renderer,
}) => {
  const released = new Map<string, number>();
  const releases = (name: string) => released.get(name) ?? 0;
  const generator = SplatGenerator.fromSplats();
  const objectOf = (name: string) => ({
    generator,
    count: 1,
    release: () => released.set(name, releases(name) + 1),
  });
  const [a, b] = [makeSplats(renderer), makeSplats(renderer)];
  const owners = [a, b];
  try {
    const x = objectOf("x");
    a.collection = new SplatCollection([x]);
    expect(releases("x"), "while a renderer holds it").toBe(0);
    a.collection = SplatCollection.EMPTY;
    a.collection = new SplatCollection([{ generator, count: 1 }]);
    expect(releases("x"), "once retired").toBe(1);

    const [y, other] = [objectOf("y"), objectOf("other")];
    a.collection = new SplatCollection([y, other]);
    a.collection = new SplatCollection([y]);
    expect(releases("y"), "a kept object").toBe(0);
    expect(releases("other"), "a dropped object").toBe(1);

    b.collection = a.collection;
    a.collection = SplatCollection.EMPTY;
    expect(releases("y"), "while another renderer holds it").toBe(0);
    b.collection = SplatCollection.EMPTY;
    expect(releases("y"), "once no renderer holds it").toBe(1);

    const w = objectOf("w");
    const c = makeSplats(renderer, {
      collection: new SplatCollection([w]),
    });
    c.dispose();
    expect(releases("w"), "after the renderer's dispose").toBe(1);

    const view = a.viewFor("own", {
      collection: new SplatCollection([objectOf("own")]),
    });
    expect(releases("own"), "while a view holds it").toBe(0);
    view.dispose();
    expect(releases("own"), "after the view's dispose").toBe(1);

    const next = new SplatCollection([objectOf("next")]);
    a.collection = new SplatCollection([
      { ...objectOf("reentrant"), release: () => (b.collection = next) },
    ]);
    a.collection = SplatCollection.EMPTY;
    expect(b.collection, "the collection a release set").toBe(next);
    b.collection = SplatCollection.EMPTY;

    const held = GpuArrays.fromData(renderer, splatData(scene600.slice(0, 10)));
    let gone = false;
    const d = makeSplats(renderer, {
      collection: new SplatCollection([
        SplatCollection.arrays(held, { release: () => (gone = true) }),
      ]),
      sortMode: "cpu",
    });
    owners.push(d);
    const dv = d.viewFor(camera);
    const pending = dv.sort(camera);
    d.collection = collectionOf(arrays);
    expect(gone, "released while being sorted").toBe(false);
    dv.apply(await pending);
    expect(gone, "released while shown").toBe(false);
    dv.apply(await dv.sort(camera));
    held.dispose();
    expect(gone, "released once its order was replaced").toBe(true);
  } finally {
    owners.forEach((owner) => owner.dispose());
  }
});

test("sort workers: cpu renderers and their views share SplatRenderer.sortPool (4 workers), in parallel; gpu mode refuses; a given pool is used instead; both outlive their renderers", async ({
  renderer,
}) => {
  const pool = new WorkerPool({ size: 1 });
  const [a, b] = [
    makeSplats(renderer, {
      collection: collectionOf(arrays),
      sortMode: "cpu",
    }),
    makeSplats(renderer, {
      collection: collectionOf(arrays),
      sortMode: "cpu",
      sortWorker: pool,
    }),
  ];
  const c = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode: "cpu",
  });
  const g = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode: "gpu",
  });
  const shared = SplatRenderer.sortPool;
  const sortOf = (splats: SplatRenderer, key: unknown = camera) =>
    splats.viewFor(key).sort(camera);
  try {
    const [oa, ob, oc, od] = await Promise.all([
      sortOf(a),
      sortOf(b),
      sortOf(a, "second"),
      sortOf(c),
    ]);
    expect(oa.visible).not.toBe(0);
    expect([ob.visible, oc.visible, od.visible]).toEqual([
      oa.visible,
      oa.visible,
      oa.visible,
    ]);
    // Three sorts on the shared pool start as many workers as overlapped, b's on its own
    expect(SplatRenderer.sortPool).toBe(shared);
    expect(shared.size).toBe(4);
    expect(shared.workerCount).toBeGreaterThanOrEqual(1);
    expect(shared.workerCount).toBeLessThanOrEqual(shared.size);
    expect(pool.workerCount, "the given pool's workers").toBe(1);
    await expect(sortOf(g), "a gpu-mode renderer's CPU sort").rejects.toThrow();
    const workers = shared.workerCount;
    c.sortMode = "gpu";
    a.dispose();
    b.dispose();
    const after = await sortSplatKeys(new Uint32Array([3, 1, 2]), {
      bits: 32,
      worker: pool,
    });
    const again = await sortSplatKeys(new Uint32Array([3, 1, 2]), {
      bits: 32,
      worker: shared,
    });
    expect(shared.workerCount, "the shared pool's workers").toBe(workers);
    expect(after.visible, "the given pool's sort").toBe(3);
    expect(again.visible, "the shared pool's sort").toBe(3);
  } finally {
    [c, g].forEach((splats) => splats.dispose());
    pool.dispose();
  }
});

test("dispose during a sort: the sort rejects, keeps no key arrays and no views, and leaves the shared sort pool working", async ({
  renderer,
}) => {
  const splatRenderer = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode: "cpu",
  });
  const view = splatRenderer.viewFor(camera);
  const pending = view.sort(camera);
  splatRenderer.dispose();
  await expect(pending).rejects.toThrow();
  const keyArrays = (view as unknown as { keyArrays: GpuArrays[] }).keyArrays;
  const shared = await sortSplatKeys(new Uint32Array([3, 1, 2]), {
    bits: 32,
    worker: SplatRenderer.sortPool,
  });
  expect(keyArrays, "key arrays").toEqual([]);
  expect(splatRenderer.views.size, "views").toBe(0);
  expect(shared.visible, "the shared pool's sort").toBe(3);
});

test("a disposed renderer left in the scene draws nothing, makes no textures and throws nothing, prepare too; its sortKeys and a disposed pool reject", async ({
  renderer,
}) => {
  for (const mode of onWebGPU
    ? (["gpu", "cpu"] as const)
    : (["cpu"] as const)) {
    const splatRenderer = makeSplats(renderer, {
      collection: collectionOf(arrays),
      sortMode: mode,
    });
    const drawn = new THREE.Scene().add(splatRenderer);
    await renderPixels(renderer, drawn, camera);
    if (mode === "cpu") {
      const view = splatRenderer.viewFor(camera);
      view.apply(await view.sort(camera));
    }
    expect(
      covered(await renderPixels(renderer, drawn, camera)),
      `${mode}: drawn before dispose`,
    ).toBe(true);
    splatRenderer.dispose();
    const textures = renderer.info.memory.textures;
    splatRenderer.prepare(camera);
    let pixels: Uint8Array = new Uint8Array(0);
    for (let frame = 0; frame < 3; frame += 1) {
      pixels = await renderPixels(renderer, drawn, camera);
    }
    expect(covered(pixels), `${mode}: drawn after dispose`).toBe(false);
    expect(renderer.info.memory.textures, `${mode}: textures`).toBe(textures);
    await expect(
      splatRenderer.sortKeys(new Uint32Array(4), 24),
      `${mode}: sortKeys after dispose`,
    ).rejects.toThrow();
    expect(
      await splatRenderer.readSortedCount(),
      `${mode}: readSortedCount after dispose`,
    ).toBe(0);
  }
  const pool = new WorkerPool({ size: 1 });
  pool.dispose();
  await expect(
    sortSplatKeys(new Uint32Array([3, 1, 2]), { bits: 32, worker: pool }),
    "a disposed pool's call",
  ).rejects.toThrow();
  expect(pool.workerCount, "a disposed pool's workers").toBe(0);
});

test("SplatRenderer: a view of another renderer is refused; a render not following its prepare projects anew", async ({
  renderer,
}) => {
  const [red, blue] = [
    coloredSplat(renderer, [1, 0, 0]),
    coloredSplat(renderer, [0, 0, 1]),
  ];
  const splatRenderer = makeSplats(renderer, {
    collection: collectionOf(red),
    sortMode,
  });
  const other = makeSplats(renderer);
  splatRenderer.view = other.viewFor("foreign");
  const drawn = new THREE.Scene().add(splatRenderer);
  try {
    expect(
      () => splatRenderer.prepare(camera),
      "a view of another renderer",
    ).toThrow();
    splatRenderer.view = undefined;
    if (!onWebGPU) {
      return;
    }
    splatRenderer.prepare(camera);
    await renderPixels(renderer, new THREE.Scene(), camera);
    splatRenderer.collection = collectionOf(blue);
    const [r, , b] = pixelAt(
      await renderPixels(renderer, drawn, camera),
      W / 2,
      H / 2,
    );
    expect(b, "blue, not the earlier frame's projection").toBeGreaterThan(150);
    expect(r, "red, not the earlier frame's projection").toBeLessThan(30);
  } finally {
    [splatRenderer, other, red, blue].forEach((x) => x.dispose());
  }
});

test("sortRadial: false sorts every method by depth plus sortDepthBias, also behind the head's plane, with no new program; the draw follows", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  // B is nearer in depth and further in distance than A, and C is behind the head
  const centers: [number, number, number][] = [
    [0, 0, -4],
    [2, 0, -3.9],
    [0, 0, 0.5],
  ];
  const arrays = GpuArrays.fromData(
    renderer,
    splatData(centers.map((c) => splat(c, 0.2))),
  );
  const collection = collectionOf(arrays);
  try {
    for (const method of SplatProjection.METHODS) {
      const splats = makeSplats(renderer, {
        method,
        sortBits: 32,
        sortDepthBias: 2,
      });
      const distances = async () => {
        setCamera(renderer, [camera]);
        const projected = project(renderer, splats, collection);
        const { keys } = await readProjection(projected, method, 1);
        projected.dispose();
        return [...keys].map(keyDistance);
      };
      try {
        const radial = await distances();
        const programs = SplatProjector.programs;
        splats.sortRadial = false;
        const depth = await distances();
        splats.sortRadial = true;
        const again = await distances();
        expect(
          maxError(
            radial,
            centers.map((c) => Math.hypot(...c)),
          ),
          `${method}, radial`,
        ).toBeLessThan(1e-4);
        expect(
          maxError(
            depth,
            centers.map((c) => -c[2] + 2),
          ),
          `${method}, depth`,
        ).toBeLessThan(1e-4);
        expect(maxError(again, radial), `${method}, radial again`).toBeLessThan(
          1e-4,
        );
        expect(SplatProjector.programs, method).toBe(programs);
      } finally {
        splats.dispose();
      }
    }
  } finally {
    arrays.dispose();
  }

  // Between the two centers each covers about 0.43: the later one drawn shows more
  const overlapping = [
    splat([0, 0, -4], 0.8, [1, 0, 0], 0.95),
    splat([2, 0, -3.9], 0.8, [0, 0, 1], 0.95),
  ];
  const [radial, depth] = [
    pixelAt(await drawMethod(renderer, overlapping, "ewa"), 78, H / 2),
    pixelAt(
      await drawMethod(renderer, overlapping, "ewa", { sortRadial: false }),
      78,
      H / 2,
    ),
  ];
  expect(radial[0]).toBeGreaterThan(radial[2] + 20);
  expect(depth[2]).toBeGreaterThan(depth[0] + 20);
});

test("projection material: its callback changes the draw's state, and the next method starts from Radix's again", async ({
  renderer,
}) => {
  SplatProjection.define("t_add", {
    extends: "ewa",
    material(material) {
      material.blendDst = THREE.OneFactor;
      material.blendDstAlpha = THREE.OneFactor;
      // State Radix does not set itself
      material.polygonOffset = true;
      material.toneMapped = false;
    },
  });
  const camera = makeCamera(renderer);
  const stacked = GpuArrays.fromData(renderer, stackedData());
  const splats = makeSplats(renderer, {
    method: "t_add",
    collection: collectionOf(stacked),
    sortMode,
    objectParams: { blurAmount: 0 },
  });
  try {
    const added = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    expect(splats.material.blendDst).toBe(THREE.OneFactor);
    expect(splats.material.polygonOffset).toBe(true);
    expect(added[0]).toBeGreaterThan(200);
    expect(added[2]).toBeGreaterThan(200);

    splats.method = "ewa";
    const over = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    expect(splats.material).toMatchObject({
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: false,
      toneMapped: true,
      name: "radix_splatDraw",
    });
    expect(over[0]).toBeLessThan(40);
    expect(over[2]).toBeGreaterThan(200);
  } finally {
    splats.dispose();
    stacked.dispose();
  }
});

test("app material: a change to the renderer's material lasts through the first render and a change of eye count, which do not run the callback again, and a change of projection resets it", async ({
  renderer,
}) => {
  let calls = 0;
  SplatProjection.define("t_counted", {
    extends: "ewa",
    material() {
      calls += 1;
    },
  });
  const camera = makeCamera(renderer);
  const stacked = GpuArrays.fromData(renderer, stackedData());
  const splats = makeSplats(renderer, {
    method: "t_counted",
    collection: collectionOf(stacked),
    sortMode,
    objectParams: { blurAmount: 0 },
  });
  const { array } = stereoCamera(renderer, 0.03);
  try {
    // Additive, and a state Radix does not set itself
    const material = splats.material;
    material.blendDst = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneFactor;
    material.depthTest = false;
    const expectEdited = (when: string) => {
      expect(splats.material, when).toBe(material);
      expect(material, when).toMatchObject({
        blendDst: THREE.OneFactor,
        blendDstAlpha: THREE.OneFactor,
        depthTest: false,
      });
    };
    const built = calls;
    expect(built).toBe(1);

    const mono = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    expectEdited("after the first render");
    expect(mono[0]).toBeGreaterThan(200);
    expect(mono[2]).toBeGreaterThan(200);
    const stereo = pixelAt(
      await drawWith(renderer, splats, array, { width: 2 * W, height: H }),
      W / 2,
      H / 2,
      2 * W,
    );
    expectEdited("in stereo");
    expect(stereo[0]).toBeGreaterThan(200);
    expect(stereo[2]).toBeGreaterThan(200);
    expect(calls - built).toBe(0);

    splats.method = "ewa";
    const over = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    expect(splats.material).toMatchObject({
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      depthTest: true,
    });
    expect(over[0]).toBeLessThan(40);
    expect(over[2]).toBeGreaterThan(200);
  } finally {
    splats.dispose();
    stacked.dispose();
  }
});

test("material callback: one that replaces vertexNode or fragmentNode throws where a renderer is made with it and where one changes to it, and the renderer draws again with the method it had", async ({
  renderer,
}) => {
  SplatProjection.define("t_add2", {
    extends: "ewa",
    material(material) {
      material.blendDst = THREE.OneFactor;
      material.blendDstAlpha = THREE.OneFactor;
    },
  });
  SplatProjection.define("t_wrapVertex", {
    extends: "ewa",
    material(material) {
      material.depthTest = false;
      const position: TslNode = material.vertexNode;
      material.vertexNode = position.mul(vec4(0.5, 0.5, 1, 1));
    },
  });
  SplatProjection.define("t_wrapFragment", {
    extends: "ewa",
    material(material) {
      const color: TslNode = material.fragmentNode;
      material.fragmentNode = color.mul(0.5);
    },
  });
  const camera = makeCamera(renderer);
  const stacked = GpuArrays.fromData(renderer, stackedData());
  const options = {
    collection: collectionOf(stacked),
    sortMode,
    objectParams: { blurAmount: 0 },
  };
  const splats = makeSplats(renderer, { method: "t_add2", ...options });
  try {
    // With an order, which the CPU sort needs before it builds a draw
    await drawWith(renderer, splats, camera);
    for (const method of ["t_wrapVertex", "t_wrapFragment"]) {
      const message = `"${method}": its material callback replaced`;
      expect(
        () => makeSplats(renderer, { method, ...options }).dispose(),
        `${method}, made`,
      ).toThrow(message);
      splats.method = method;
      expect(() => splats.prepare(camera), `${method}, changed`).toThrow(
        message,
      );
    }

    // The callback of the method it had runs again, on Radix's state
    splats.method = "t_add2";
    const added = pixelAt(
      await drawWith(renderer, splats, camera),
      W / 2,
      H / 2,
    );
    expect(splats.material.depthTest).toBe(true);
    expect(added[0]).toBeGreaterThan(200);
    expect(added[2]).toBeGreaterThan(200);
  } finally {
    splats.dispose();
    stacked.dispose();
  }
});
