import * as THREE from "three";
import { motionBlur } from "three/examples/jsm/tsl/display/MotionBlur.js";
import {
  BlendMode,
  MeshBasicNodeMaterial,
  RenderPipeline,
  type WebGPURenderer,
} from "three/webgpu";
import {
  GpuArrays,
  GpuEncoding,
  SplatCollection,
  SplatProjection,
  SplatRenderer,
  TSL,
  type SplatBindContext,
  type TslNode,
  type VertexContext,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import {
  AUX,
  H,
  HALF,
  PAIR,
  PLANE_DEPTH,
  SplatProjectionProgram,
  W,
  collectionOf,
  discs,
  drawMethod,
  makeCamera,
  maxError,
  pixelAt,
  readTarget,
  removeProjections,
  shoot,
  splat,
  splatData,
  stage,
  stereoCamera,
  valuesAt,
  watch,
} from "../helpers.js";

const {
  dot,
  float,
  max,
  mrt,
  output,
  pass,
  positionView,
  select,
  uniform,
  vec2,
  vec3,
  vec4,
  velocity,
} = TSL;

const METHODS = SplatProjection.METHODS;
const ewa = SplatProjection.get("ewa");

// What meshes write to each target. viewDepth is not named depth, which three takes for the fragment depth.
const planeOutputs = () => ({
  output,
  viewDepth: vec4(positionView.z.negate(), 0, 0, 1),
  aux: vec4(...AUX),
});
const NAMES = ["output", "viewDepth", "aux"];

const maxDiff = (a?: Float32Array, b?: Float32Array) => {
  let worst = a && b ? 0 : NaN;
  for (let i = 0; a && b && i < W * H * 4; i += 1) {
    worst = Math.max(worst, Math.abs(a[i] - b[i]));
  }
  return worst;
};

// previousClipFromHead is last frame's clip position of this frame's head-space
// point, for the object being dispatched.
const previousClipFromHead = uniform(new THREE.Matrix4());
const previousProjection = new THREE.Matrix4();
interface Motion {
  now: THREE.Matrix4;
  before: THREE.Matrix4;
}

let pair: GpuArrays;

test.beforeAll(({ renderer }) => {
  pair = GpuArrays.fromData(renderer, splatData(PAIR));

  // Color, and the view depth blended as the color is
  SplatProjection.define("t_depth", {
    extends: "ewa",
    varyings: { viewDepth: "float" },
    vertex: {
      placeCorner(ctx) {
        ewa.vertex.placeCorner(ctx);
        ctx.out.get("viewDepth").assign(ctx.out.get("position").w);
      },
    },
    fragment: {
      outputs: ({ varyings: v, alpha }) => ({
        viewDepth: SplatProjection.weighted(v.viewDepth, alpha),
      }),
    },
  });

  // Color, and each splat's NDC step since the last frame, blended as the color is.
  SplatProjection.define("t_gbuffer", {
    extends: "ewa",
    headWords: ewa.headWords + 1,
    varyings: { motion: "vec2" },
    bind(data: Motion | undefined, context: SplatBindContext) {
      data?.now.copy(context.objectToHead);
      (previousClipFromHead.value as THREE.Matrix4)
        .copy(previousProjection)
        .multiply(data?.before ?? context.objectToHead)
        .multiply(context.headToObject);
    },
    project(ctx) {
      const base = ewa.project(ctx);
      const before = previousClipFromHead.mul(vec4(ctx.head.center, 1)).toVar();
      const step = select(
        before.w.greaterThan(0),
        ctx.head.ndc.sub(before.xy.div(before.w)),
        vec2(0),
      );
      return { ...base, head: [...base.head, GpuEncoding.encodeHalf2(step)] };
    },
    vertex: {
      placeCorner(ctx) {
        ewa.vertex.placeCorner(ctx);
        ctx.out
          .get("motion")
          .assign(GpuEncoding.decodeHalf2(ctx.head[ewa.headWords]));
      },
    },
    fragment: {
      outputs: ({ varyings: v, alpha }) => ({
        velocity: SplatProjection.weighted(v.motion, alpha),
      }),
    },
  });
});

test.afterAll(() => {
  pair.dispose();
  removeProjections();
});

// One white splat at a holder's place in front of a camera of its own, drawn alone
async function movingSplat(renderer: WebGPURenderer, scale: number) {
  const eye = makeCamera(renderer);
  const arrays = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, 0], scale, [1, 1, 1], 1)]),
  );
  const holder = new THREE.Object3D();
  holder.position.set(0, 0, -4);
  holder.updateMatrixWorld();
  const motion: Motion = {
    now: new THREE.Matrix4(),
    before: new THREE.Matrix4(),
  };
  const collection = new SplatCollection([
    SplatCollection.arrays(arrays, {
      matrixWorld: holder.matrixWorld,
      projectionData: motion,
    }),
  ]);
  const s = await stage(renderer, eye, { method: "t_gbuffer", collection });
  s.scene.remove(s.plane);
  // After a frame is drawn, it is the last frame
  const next = () => {
    motion.before.copy(motion.now);
    previousProjection.copy(eye.projectionMatrix);
  };
  return {
    eye,
    holder,
    s,
    next,
    dispose: () => (s.dispose(), arrays.dispose()),
  };
}

test("projection stereo: the fragment stage's view is the eye being drawn", async ({
  renderer,
}) => {
  // The left eye sits left of the head, so its matrix from head space moves right
  SplatProjection.define("t_eye", {
    extends: "ewa",
    fragment: {
      color: ({ view, alpha }) => ({
        rgb: select(
          view.fromHead.element(3).x.greaterThan(0.0),
          vec3(1, 0, 0),
          vec3(0, 1, 0),
        ),
        alpha,
      }),
    },
  });
  const { array } = stereoCamera(renderer, 0.03);
  const stereo = await drawMethod(
    renderer,
    [splat([0, 0, -4], 0.5, [1, 1, 1], 1)],
    "t_eye",
    {},
    array,
    { width: 2 * W, height: H },
  );
  const [left, right] = [
    pixelAt(stereo, W / 2, H / 2, 2 * W),
    pixelAt(stereo, W + W / 2, H / 2, 2 * W),
  ];
  expect(left[0], "left eye").toBeGreaterThan(200);
  expect(left[1], "left eye").toBe(0);
  expect(right[1], "right eye").toBeGreaterThan(200);
  expect(right[0], "right eye").toBe(0);
});

test("MRT: every built-in method draws inside a multiple-render-target pass as it does into one target, and leaves blending targets it does not name", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  for (const method of METHODS) {
    const s = await stage(renderer, camera, {
      method,
      collection: collectionOf(pair),
    });
    try {
      const single = await shoot(renderer, camera, s.scene, ["output"]);
      const multi = await shoot(
        renderer,
        camera,
        s.scene,
        NAMES,
        SplatRenderer.blendOutputs(mrt(planeOutputs())),
      );
      const [depth, aux] = [
        valuesAt(multi.textures.viewDepth),
        valuesAt(multi.textures.aux),
      ];
      expect([...single.problems, ...multi.problems], method).toEqual([]);
      expect(
        maxDiff(multi.textures.output, single.textures.output),
        method,
      ).toBeLessThan(2e-3);
      expect(valuesAt(single.textures.output)[2], method).toBeGreaterThan(0.3);
      expect(
        maxError(depth, [PLANE_DEPTH, 0, 0, 1]),
        method,
      ).toBeLessThanOrEqual(0.01);
      expect(maxError(aux, AUX), method).toBeLessThanOrEqual(0.01);
    } finally {
      s.dispose();
    }
  }
});

test("MRT named outputs: a weighted view depth is the mix of depths the color shows, for any order of the targets; one target and one renderer drawn both ways show ewa's image", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const reference = await stage(renderer, camera, {
    collection: collectionOf(pair),
  });
  const ewaImage = (await shoot(renderer, camera, reference.scene, ["output"]))
    .textures.output;
  reference.dispose();
  const s = await stage(renderer, camera, {
    method: "t_depth",
    collection: collectionOf(pair),
  });
  try {
    // The plane is green, the back splat red and the front one blue, so the color holds each one's weight
    for (const names of [
      ["output", "viewDepth"],
      ["viewDepth", "aux", "output"],
      ["output"],
      NAMES,
    ]) {
      const targets = `targets ${names.join(",")}`;
      const shot = await shoot(
        renderer,
        camera,
        s.scene,
        names,
        names.length > 1
          ? SplatRenderer.blendOutputs(mrt(planeOutputs()))
          : null,
      );
      const color = valuesAt(shot.textures.output);
      expect(shot.problems, targets).toEqual([]);
      expect(maxDiff(shot.textures.output, ewaImage), targets).toBeLessThan(
        2e-3,
      );
      if (names.includes("viewDepth")) {
        const depth = valuesAt(shot.textures.viewDepth);
        const want = PLANE_DEPTH * color[1] + 6 * color[0] + 4 * color[2];
        expect(Math.abs(depth[0] - want), targets).toBeLessThanOrEqual(
          0.02 * want,
        );
        expect(Math.abs(depth[3] - 1), targets).toBeLessThanOrEqual(0.01);
        expect(
          maxError(valuesAt(shot.textures.viewDepth, 2, 2), [
            PLANE_DEPTH,
            0,
            0,
            1,
          ]),
          `${targets}, corner`,
        ).toBeLessThanOrEqual(0.01);
      }
      if (names.includes("aux")) {
        expect(
          maxError(valuesAt(shot.textures.aux), AUX),
          targets,
        ).toBeLessThanOrEqual(0.01);
      }
    }
  } finally {
    s.dispose();
  }
});

test("MRT blending: an output left without a blend mode is overwritten under the splats, and blendOutputs keeps the modes already set", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const s = await stage(renderer, camera, {
    method: "t_depth",
    collection: collectionOf(pair),
  });
  try {
    // three's default: only output blends
    const plain = await shoot(
      renderer,
      camera,
      s.scene,
      NAMES,
      mrt(planeOutputs()),
    );
    const color = valuesAt(plain.textures.output);
    const [depth, aux, corner] = [
      valuesAt(plain.textures.viewDepth),
      valuesAt(plain.textures.aux),
      valuesAt(plain.textures.aux, 2, 2),
    ];
    expect(plain.problems).toEqual([]);
    // The front splat's premultiplied value alone, and zero where the projection names nothing
    expect(
      maxError(depth, [4 * color[2], 4 * color[2], 4 * color[2], color[2]]),
    ).toBeLessThanOrEqual(0.02);
    expect(maxError(aux, [0, 0, 0, 0])).toBeLessThanOrEqual(0.01);
    expect(maxError(corner, AUX)).toBeLessThanOrEqual(0.01);

    const additive = new BlendMode(THREE.AdditiveBlending);
    const node = SplatRenderer.blendOutputs(
      mrt(planeOutputs()).setBlendMode("aux", additive),
    );
    const modes = node.blendModes as Record<string, BlendMode>;
    expect(modes.aux).toBe(additive);
    expect(modes.viewDepth.blending).toBe(THREE.MaterialBlending);
    expect(modes.output.blending).toBe(THREE.MaterialBlending);
  } finally {
    s.dispose();
  }
});

test("MRT color: it goes to the target named output wherever that is, encoded for that texture, and a pass without one is warned about once", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  // Mid gray, which differs between sRGB and linear
  const gray = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, -4], 0.5, [0.5, 0.5, 0.5], 1)]),
  );
  const s = await stage(renderer, camera, { collection: collectionOf(gray) });
  try {
    const single = valuesAt(
      (await shoot(renderer, camera, s.scene, ["output"])).textures.output,
    );
    // The first texture is 8-bit, which alone would be drawn in sRGB
    const outputs = () => ({ aux: vec4(...AUX), output });
    const second = await shoot(
      renderer,
      camera,
      s.scene,
      ["aux", "output"],
      SplatRenderer.blendOutputs(mrt(outputs())),
      { types: [THREE.UnsignedByteType, HALF] },
    );
    expect(second.problems).toEqual([]);
    expect(
      maxError(valuesAt(second.textures.output), single),
    ).toBeLessThanOrEqual(0.01);
    expect(single[0]).toBeGreaterThan(0.15);
    expect(single[0]).toBeLessThan(0.3);

    const unnamed = () =>
      shoot(
        renderer,
        camera,
        s.scene,
        ["color", "aux"],
        SplatRenderer.blendOutputs(mrt({ color: output, aux: vec4(...AUX) })),
      );
    const [first, again] = [await unnamed(), await unnamed()];
    expect(first.problems).toEqual([
      expect.stringContaining('no target named "output"'),
    ]);
    expect(again.problems).toEqual([]);
    // Only the plane's green is there
    expect(
      maxError(valuesAt(first.textures.color), [0, 1, 0, 1]),
    ).toBeLessThanOrEqual(0.02);
  } finally {
    s.dispose();
    gray.dispose();
  }
});

test("varying names: keywords of WGSL (type, target) and of GLSL (sample, output) reach the fragment stage, from parts and from a whole vertex stage", async ({
  renderer,
}) => {
  const varyings = {
    type: "float",
    target: "float",
    sample: "float",
    output: "float",
  } as const;
  const assign = ({ out }: VertexContext) => {
    out.get("type").assign(0.25);
    out.get("target").assign(0.5);
    out.get("sample").assign(0.75);
    out.get("output").assign(1);
  };
  SplatProjection.define("t_keywords", {
    extends: "ewa",
    varyings,
    vertex: {
      placeCorner(ctx) {
        ewa.vertex.placeCorner(ctx);
        assign(ctx);
      },
    },
    fragment: {
      color: ({ varyings: v, alpha }) => ({
        rgb: vec3(v.type, v.target, v.sample).mul(v.output),
        alpha,
      }),
    },
  });
  SplatProjection.define("t_keywordsWhole", {
    ...discs,
    varyings: { ...discs.varyings, ...varyings },
    vertex(ctx) {
      (discs.vertex as (ctx: VertexContext) => void)(ctx);
      assign(ctx);
    },
    fragment: ({ varyings: v }) =>
      SplatProjection.output(
        vec3(v.type, v.target, v.sample).mul(v.output),
        select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
      ),
  });

  const white = [splat([0, 0, -4], 0.5, [1, 1, 1], 1)];
  for (const method of ["t_keywords", "t_keywordsWhole"]) {
    const color = pixelAt(
      await drawMethod(renderer, white, method),
      W / 2,
      H / 2,
    );
    expect(maxError(color, [64, 128, 191, 255]), method).toBeLessThanOrEqual(2);
  }

  const out = SplatProjectionProgram.of("t_keywords").vertexOutputs({
    get: (member: string) => member,
  } as unknown as TslNode);
  expect(() => out.get("typo")).toThrow(
    '"typo" is not one of its vertex outputs',
  );
});

test("MRT: multisampled targets, with and without an MRT, show the single-sample image", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const s = await stage(renderer, camera, {
    method: "t_depth",
    collection: collectionOf(pair),
  });
  try {
    const plain = (await shoot(renderer, camera, s.scene, ["output"])).textures
      .output;
    for (const names of [["output"], NAMES]) {
      const targets = `${names.length} targets`;
      const shot = await shoot(
        renderer,
        camera,
        s.scene,
        names,
        names.length > 1
          ? SplatRenderer.blendOutputs(mrt(planeOutputs()))
          : null,
        { samples: 4 },
      );
      expect(shot.problems, targets).toEqual([]);
      expect(
        maxError(valuesAt(shot.textures.output), valuesAt(plain)),
        targets,
      ).toBeLessThanOrEqual(0.02);
      if (names.length > 1) {
        expect(
          maxError(valuesAt(shot.textures.aux), AUX),
          targets,
        ).toBeLessThanOrEqual(0.01);
      }
    }
  } finally {
    s.dispose();
  }
});

test("MRT through pass() and RenderPipeline: the canvas shows ewa's image, and the pass's targets hold the weighted depth", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer);
  const size = renderer.getSize(new THREE.Vector2());
  const ratio = renderer.getPixelRatio();
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  const canvas = async (method: string, through: boolean) => {
    const s = await stage(renderer, camera, {
      method,
      collection: collectionOf(pair),
    });
    const scenePass = pass(s.scene, camera);
    scenePass.setMRT(SplatRenderer.blendOutputs(mrt(planeOutputs())));
    const pipeline = new RenderPipeline(renderer as never);
    pipeline.outputNode = scenePass
      .getTextureNode("output")
      .add(scenePass.getTextureNode("viewDepth").mul(0))
      .add(scenePass.getTextureNode("aux").mul(0));
    const { value, problems } = await watch(renderer, async () => {
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 1);
      if (through) {
        pipeline.render();
      } else {
        renderer.render(s.scene, camera);
      }
      const copy = Object.assign(document.createElement("canvas"), {
        width: W,
        height: H,
      });
      const context = copy.getContext("2d")!;
      context.drawImage(renderer.domElement, 0, 0);
      const pixels = Float32Array.from(
        context.getImageData(0, 0, W, H).data,
        (v) => v / 255,
      );
      const target = scenePass.renderTarget as THREE.RenderTarget;
      const depth = through
        ? await readTarget(
            renderer,
            target,
            target.textures.findIndex(
              (texture) => texture.name === "viewDepth",
            ),
          )
        : undefined;
      const color = through
        ? await readTarget(
            renderer,
            target,
            target.textures.findIndex((texture) => texture.name === "output"),
          )
        : undefined;
      return { pixels, depth, color };
    });
    pipeline.dispose();
    s.dispose();
    return { ...value, problems };
  };
  try {
    const plain = await canvas("ewa", false);
    for (const method of ["ewa", "t_depth"]) {
      const direct = await canvas(method, false);
      const piped = await canvas(method, true);
      const onCanvas = `${method} on the canvas`;
      expect([...direct.problems, ...piped.problems], onCanvas).toEqual([]);
      expect(maxDiff(direct.pixels, plain.pixels), onCanvas).toBeLessThan(2e-3);
      expect(valuesAt(direct.pixels)[2], onCanvas).toBeGreaterThan(0.3);

      const throughPass = `${method} through a pass`;
      const [color, depth] = [valuesAt(piped.color), valuesAt(piped.depth)];
      const want =
        method === "ewa"
          ? PLANE_DEPTH
          : PLANE_DEPTH * color[1] + 6 * color[0] + 4 * color[2];
      expect(color[2], throughPass).toBeGreaterThan(0.3);
      expect(Math.abs(depth[0] - want), throughPass).toBeLessThanOrEqual(
        0.02 * want,
      );
      expect(valuesAt(piped.pixels)[2], throughPass).toBeGreaterThan(0.3);
    }
  } finally {
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x, size.y, false);
  }
});

test("G-buffer velocity: a splat's NDC step since the last frame, zero at rest, for a moved object and a moved camera, equal to three's velocity for a mesh moved with it", async ({
  renderer,
}) => {
  const { eye, holder, s, next, dispose } = await movingSplat(renderer, 0.4);
  // A mesh at the splat's place, in a scene of its own, writing three's velocity
  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new MeshBasicNodeMaterial({ color: 0xffffff }),
  );
  const meshScene = new THREE.Scene().add(quad);
  // Cleared to no coverage: three's WebGPU backend otherwise clears targets after the first to opaque black
  const splatMrt = SplatRenderer.blendOutputs(
    mrt({ output, velocity: vec4(0) }).setClearColor("velocity", 0x000000, 0),
  );
  const meshMrt = mrt({
    output,
    velocity: vec4(velocity, 0, 1),
  }).setClearColor("velocity", 0x000000, 0);

  // One frame of both scenes: the step at the splat's center, from its weighted sum, and the mesh's
  const frame = async () => {
    holder.updateMatrixWorld();
    eye.updateMatrixWorld();
    quad.position.copy(holder.position);
    await s.sort();
    const splatShot = await shoot(
      renderer,
      eye,
      s.scene,
      ["output", "velocity"],
      splatMrt,
    );
    const meshShot = await shoot(
      renderer,
      eye,
      meshScene,
      ["output", "velocity"],
      meshMrt,
    );
    next();
    const ndc = holder.position.clone().project(eye);
    const [x, y] = [
      Math.floor((ndc.x * 0.5 + 0.5) * W),
      Math.floor((ndc.y * 0.5 + 0.5) * H),
    ];
    // Rows may run top down, so look in both
    const best = (pixels: Float32Array | undefined) =>
      [valuesAt(pixels, x, y), valuesAt(pixels, x, H - 1 - y)].sort(
        (a, b) => b[3] - a[3],
      )[0];
    const [sum, mesh] = [
      best(splatShot.textures.velocity),
      best(meshShot.textures.velocity),
    ];
    return {
      splat: [sum[0] / sum[3], sum[1] / sum[3]],
      mesh: [mesh[0], mesh[1]],
      coverage: sum[3],
      problems: [...splatShot.problems, ...meshShot.problems],
      ndc,
    };
  };
  try {
    await frame();
    const rest = await frame();
    // The mesh is compared where its step is the same all over it and three's camera history plays no part
    const steps: [string, () => void, boolean][] = [
      [
        "the object moved right and up",
        () => holder.position.add(new THREE.Vector3(0.4, 0.2, 0)),
        true,
      ],
      [
        "the camera moved right",
        () => eye.position.add(new THREE.Vector3(0.2, 0, 0)),
        false,
      ],
      [
        "the object moved away",
        () => holder.position.add(new THREE.Vector3(0, 0, -1)),
        false,
      ],
    ];
    expect(rest.problems, "at rest").toEqual([]);
    expect(maxError(rest.splat, [0, 0]), "at rest").toBeLessThanOrEqual(1e-4);
    expect(rest.coverage, "at rest").toBeGreaterThan(0.5);
    let last = rest.ndc;
    for (const [what, move, withMesh] of steps) {
      move();
      const moved = await frame();
      const want = [moved.ndc.x - last.x, moved.ndc.y - last.y];
      last = moved.ndc;
      expect(moved.problems, what).toEqual([]);
      expect(maxError(moved.splat, want), what).toBeLessThanOrEqual(2e-3);
      if (withMesh) {
        expect(maxError(moved.mesh, want), `${what}, mesh`).toBeLessThanOrEqual(
          2e-3,
        );
      }
    }
  } finally {
    quad.geometry.dispose();
    quad.material.dispose();
    dispose();
  }
});

test("G-buffer velocity through three's motionBlur: an NDC step times (0.5, -0.5) is the step in a pass's texture coordinates", async ({
  renderer,
}) => {
  const size = renderer.getSize(new THREE.Vector2());
  const ratio = renderer.getPixelRatio();
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  // 6.9 px per standard deviation
  const { eye, holder, s, next, dispose } = await movingSplat(renderer, 0.5);
  // The blurred image's correlation of x and y, rows running down: below 0 for
  // a smear up and to the right. A pass draws its scene once per frame of
  // three's, so each image has a pass of its own.
  const smear = (v: number) => {
    const scenePass = pass(s.scene, eye);
    scenePass.setMRT(
      SplatRenderer.blendOutputs(
        mrt({ output, velocity: vec4(0) }).setClearColor(
          "velocity",
          0x000000,
          0,
        ),
      ),
    );
    const moved = scenePass.getTextureNode("velocity");
    const pipeline = new RenderPipeline(renderer as never);
    pipeline.outputNode = motionBlur(
      scenePass.getTextureNode("output"),
      moved.xy.div(max(moved.a, 1e-3)).mul(vec2(0.5, v)).mul(2.0),
    );
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    pipeline.render();
    const copy = Object.assign(document.createElement("canvas"), {
      width: W,
      height: H,
    });
    const context = copy.getContext("2d")!;
    context.drawImage(renderer.domElement, 0, 0);
    const { data } = context.getImageData(0, 0, W, H);
    pipeline.dispose();
    const sums = [0, 0, 0, 0, 0, 0];
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const w = data[(y * W + x) * 4] / 255;
        [w, w * x, w * y, w * x * x, w * y * y, w * x * y].forEach(
          (value, k) => (sums[k] += value),
        );
      }
    }
    const [n, mx, my] = [sums[0], sums[1] / sums[0], sums[2] / sums[0]];
    return (
      (sums[5] / n - mx * my) /
      Math.sqrt((sums[3] / n - mx * mx) * (sums[4] / n - my * my))
    );
  };
  try {
    smear(-0.5);
    next();
    // 8.3 px right and 4.2 px up
    holder.position.add(new THREE.Vector3(0.6, 0.3, 0));
    holder.updateMatrixWorld();
    const [down, up] = [smear(-0.5), smear(0.5)];
    expect(down, "with v flipped").toBeLessThan(-0.05);
    expect(up, "without").toBeGreaterThan(0.05);
  } finally {
    dispose();
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x, size.y, false);
  }
});
