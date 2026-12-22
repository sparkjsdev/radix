import * as THREE from "three";
import { MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  ArrayFormats,
  GpuArrays,
  GpuArrayWriter,
  GpuEncoding,
  Sh,
  SplatCollection,
  SplatProjection,
  SplatRenderer,
  Splats,
  TSL,
  defineBundle,
  getGpuCaps,
  type AnySplatObject,
  type ArrayFormat,
  type BundleDef,
  type CovSplatNode,
  type ExtSplat,
  type ProjectionMethod,
  type Quat,
  type ScalarType,
  type ShCodecName,
  type ShDegree,
  type ShPalette,
  type SplatLayout,
  type SplatNode,
  type SplatProjectionDef,
  type SplatRendererOptions,
  type SplatView,
  type TslNode,
  type TypedArray,
  type Vec3,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { SplatCamera } from "../../src/render/splatCamera.js";
import { SplatProjectionProgram } from "../../src/render/SplatProjectionProgram.js";
import {
  projectCollection,
  readSortKeys,
} from "../../src/render/SplatProjector.js";

export { SplatCamera, SplatProjectionProgram, readSortKeys };

const { If, bool, dot, float, max, select, uint, vec3, vec4 } = TSL;

// Rows of 512 bytes: WebGPU reads render targets back in rows aligned to 256
export const W = 128;
export const H = 64;

// Deterministic random numbers (mulberry32)
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function splat(
  center: [number, number, number],
  scale: number | [number, number, number],
  rgb: [number, number, number] = [1, 1, 1],
  opacity = 1,
): ExtSplat {
  const s = Splats.makeExtSplat();
  const scales = typeof scale === "number" ? [scale, scale, scale] : scale;
  s.center = { x: center[0], y: center[1], z: center[2] };
  s.scales = { x: scales[0], y: scales[1], z: scales[2] };
  s.rgb = { r: rgb[0], g: rgb[1], b: rgb[2] };
  s.opacity = opacity;
  return s;
}

// In front of a camera at the origin looking down -z
export function randomSplats(count: number, seed: number): ExtSplat[] {
  const random = rng(seed);
  return Array.from({ length: count }, () => {
    const s = splat(
      [(random() - 0.5) * 4, (random() - 0.5) * 3, -2 - random() * 6],
      [0.01 + random() * 0.1, 0.01 + random() * 0.1, 0.01 + random() * 0.05],
      [random(), random(), random()],
      0.2 + random() * 0.8,
    );
    const axis = new THREE.Vector3(
      random() - 0.5,
      random() - 0.5,
      random() - 0.5,
    ).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(
      axis,
      random() * Math.PI * 2,
    );
    s.quaternion = { x: q.x, y: q.y, z: q.z, w: q.w };
    return s;
  });
}

export function splatData(
  splats: ExtSplat[],
  layout: SplatLayout = "extSplats",
) {
  const data = new ArrayData({ count: splats.length });
  const encode = Splats.encoder(Splats.add(data, { layout }));
  splats.forEach((s, i) => encode(i, s));
  return data;
}

export function makeCamera(
  renderer: WebGPURenderer,
  position: [number, number, number] = [0, 0, 0],
  aspect = W / H,
) {
  const camera = new THREE.PerspectiveCamera(60, aspect, 0.1, 100);
  camera.coordinateSystem = renderer.coordinateSystem;
  camera.position.set(...position);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

export function setCamera(
  renderer: WebGPURenderer,
  eyes: THREE.PerspectiveCamera[],
  head = eyes[0],
) {
  SplatCamera.setViews({
    head: head.matrixWorldInverse,
    eyes: eyes.map((eye) => ({
      view: eye.matrixWorldInverse,
      projection: eye.projectionMatrix,
    })),
    size: new THREE.Vector2(W, H),
    ndcZMin:
      renderer.coordinateSystem === THREE.WebGPUCoordinateSystem ? 0 : -1,
  });
}

export const collectionOf = (
  ...objects: (GpuArrays | [GpuArrays, THREE.Matrix4])[]
) =>
  new SplatCollection(
    objects.map((e) =>
      e instanceof GpuArrays
        ? SplatCollection.arrays(e)
        : SplatCollection.arrays(e[0], { matrixWorld: e[1] }),
    ),
  );

export const webgpuOf = (renderer: WebGPURenderer) =>
  getGpuCaps(renderer).backend === "webgpu";

export const makeSplats = (
  renderer: WebGPURenderer,
  options: Partial<SplatRendererOptions> = {},
) => new SplatRenderer({ renderer, autoSort: false, ...options });

// For the camera set last by setCamera
export function project(
  renderer: WebGPURenderer,
  splats: SplatRenderer,
  collection: SplatCollection,
  { cullKeys = false, view }: { cullKeys?: boolean; view?: SplatView } = {},
) {
  const arrays = new GpuArrays({
    renderer,
    bundles: SplatProjectionProgram.of(splats.method).outputs(SplatCamera.eyes),
    storage: webgpuOf(renderer),
  });
  projectCollection({
    renderer,
    settings: splats.settingsOf(view),
    collection,
    arrays,
    pass: "full",
    cullKeys,
  });
  return arrays;
}

export async function readProjection(
  arrays: GpuArrays,
  method: ProjectionMethod,
  eyes: number,
) {
  const data = await arrays.read();
  const n = SplatProjectionProgram.of(method).words(eyes);
  const channels = Object.keys(data.bundles.projected.channels)
    .sort()
    .map((name) => data.bundles.projected.channels[name].data as Uint32Array);
  const words = (i: number) => {
    const out: number[] = [];
    for (const channel of channels) {
      const components = channel.length / data.capacity;
      out.push(...channel.subarray(i * components, (i + 1) * components));
    }
    return out.slice(0, n);
  };
  const bytes = data.bundles.sortKeys.channels.key
    .data as Uint8Array<ArrayBuffer>;
  return {
    words,
    keys: new Uint32Array(bytes.buffer, 0, data.count),
    count: data.count,
  };
}

// Each eye's words follow the head words
export function eyeWords(method: ProjectionMethod, words: number[], v: number) {
  const { headWords: head, eyeWords: eye } = SplatProjectionProgram.of(method);
  return words.slice(head + v * eye, head + (v + 1) * eye);
}
export const headWords = (method: ProjectionMethod, words: number[]) =>
  words.slice(0, SplatProjectionProgram.of(method).headWords);
export const eyeCulled = (method: ProjectionMethod, eye: number[]) =>
  method === "ewa" ? (eye[3] & 0xff) === 0 : eye[1] === 0;

// The bound decodes of render/projection.tsl.ts, on the CPU
const fixed16 = (code: number) => (code / 65535) * 4 - 2;
const logScale = (code: number, bits: number) =>
  2 ** (((code - 1) / (2 ** bits - 2)) * 16 - 4);
export function decodeBound(method: ProjectionMethod, eye: number[]) {
  if (method === "ewa") {
    return {
      ndc: [fixed16(eye[0] & 0xffff), fixed16(eye[0] >>> 16)],
      angle: ((eye[1] >>> 20) / 4096) * Math.PI,
      scales: [
        logScale((eye[3] >>> 8) & 0xfff, 12),
        logScale(eye[3] >>> 20, 12),
      ],
    };
  }
  return {
    ndc: [fixed16(eye[0] & 0xffff), fixed16(eye[0] >>> 16)],
    angle: ((eye[1] & 1023) / 1024) * Math.PI,
    scales: [
      logScale((eye[1] >>> 10) & 0x7ff, 11),
      logScale(eye[1] >>> 21, 11),
    ],
  };
}

// 32-bit keys only
export const keyDistance = (key: number) =>
  new Float32Array(new Uint32Array([~key >>> 0]).buffer)[0];

export async function renderPixels(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width = W,
  height = H,
) {
  const target = new THREE.RenderTarget(width, height, {
    type: THREE.UnsignedByteType,
  });
  try {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    return (await renderer.readRenderTargetPixelsAsync(
      target,
      0,
      0,
      width,
      height,
    )) as Uint8Array;
  } finally {
    target.dispose();
  }
}

export const meanAbsDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
};

export const pixelAt = (
  pixels: Uint8Array,
  x: number,
  y: number,
  width = W,
) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

// In cpu mode the first render draws nothing, as the view has no order yet
export async function drawWith(
  renderer: WebGPURenderer,
  splats: SplatRenderer,
  camera: THREE.Camera,
  {
    width = W,
    height = H,
    order,
  }: {
    width?: number;
    height?: number;
    order?: (sorted: Uint32Array<ArrayBuffer>) => Uint32Array<ArrayBuffer>;
  } = {},
) {
  const scene = new THREE.Scene().add(splats);
  try {
    let pixels = await renderPixels(renderer, scene, camera, width, height);
    if (splats.sortMode === "cpu") {
      const view = splats.viewFor(camera);
      const sorted = await view.sort(camera);
      view.apply(
        order
          ? {
              ...sorted,
              ordering: order(sorted.ordering.slice(0, sorted.visible)),
            }
          : sorted,
      );
      pixels = await renderPixels(renderer, scene, camera, width, height);
    }
    return pixels;
  } finally {
    scene.remove(splats);
  }
}

export async function drawSplats(
  renderer: WebGPURenderer,
  splats: ExtSplat[],
  options: Partial<SplatRendererOptions>,
  camera: THREE.Camera = makeCamera(renderer),
  draw?: Parameters<typeof drawWith>[3],
) {
  const arrays = GpuArrays.fromData(renderer, splatData(splats));
  const splatRenderer = makeSplats(renderer, {
    collection: collectionOf(arrays),
    ...options,
  });
  try {
    return await drawWith(renderer, splatRenderer, camera, draw);
  } finally {
    splatRenderer.dispose();
    arrays.dispose();
  }
}

// Half-float bits of a small non-negative integer (exact below 2048)
export function halfBits(value: number) {
  if (value === 0) {
    return 0;
  }
  const exponent = Math.floor(Math.log2(value));
  return (
    ((exponent + 15) << 10) | Math.round((value / 2 ** exponent - 1) * 1024)
  );
}

export function pattern(scalar: ScalarType, i: number, c: number) {
  const k = i * 3 + c;
  switch (scalar) {
    case "uint8":
    case "unorm8":
      return k & 0xff;
    case "sint8":
    case "snorm8":
      return (k & 0xff) - 128;
    case "uint16":
      return k & 0xffff;
    case "sint16":
      return (k & 0xffff) - 32768;
    case "float16":
      return halfBits(k & 1023);
    case "uint32":
      return (i * 2654435761 + c) >>> 0;
    case "sint32":
      return (i * 7 + c - 50000) | 0;
    case "float32":
      return k * 0.25;
  }
}

function filled(
  format: ArrayFormat,
  count: number,
  value: (i: number, c: number) => number,
): TypedArray {
  const { components, array } = ArrayFormats.info(format);
  const data = new array(count * components);
  for (let i = 0; i < count; i += 1) {
    for (let c = 0; c < components; c += 1) {
      data[i * components + c] = value(i, c);
    }
  }
  return data as TypedArray;
}

export function dataOf(def: BundleDef, count: number, offset = 0) {
  const data = new ArrayData({ bundles: { b: def }, count });
  for (const [label, format] of Object.entries(def.channels)) {
    data.bundles.b.channels[label].data.set(
      filled(format, count, (i, c) =>
        pattern(ArrayFormats.info(format).scalar, i + offset, c),
      ) as never,
    );
  }
  return data;
}

export function channelOf(data: ArrayData, count: number) {
  const { format, data: values } = data.bundles.b.channels.v;
  return values.subarray(0, count * ArrayFormats.info(format).components);
}

export function randomUnit(random: () => number): Vec3 {
  for (;;) {
    const v = { x: random() * 2 - 1, y: random() * 2 - 1, z: random() * 2 - 1 };
    const length = Math.hypot(v.x, v.y, v.z);
    if (length > 0.1 && length <= 1) {
      return { x: v.x / length, y: v.y / length, z: v.z / length };
    }
  }
}

export function randomExtSplats(count: number, seed: number) {
  const random = rng(seed);
  const splats = Array.from({ length: count }, (): ExtSplat => {
    const axis = randomUnit(random);
    const angle = random() * Math.PI * 2;
    return {
      center: {
        x: (random() - 0.5) * 20,
        y: (random() - 0.5) * 20,
        z: (random() - 0.5) * 20,
      },
      scales: {
        x: Math.exp(random() * 8 - 6),
        y: Math.exp(random() * 8 - 6),
        z: Math.exp(random() * 8 - 6),
      },
      quaternion: {
        x: axis.x * Math.sin(angle / 2),
        y: axis.y * Math.sin(angle / 2),
        z: axis.z * Math.sin(angle / 2),
        w: Math.cos(angle / 2),
      },
      rgb: { r: random(), g: random(), b: random() },
      opacity: random(),
      normal: randomUnit(random),
      roughness: random(),
      metallic: random(),
    };
  });
  return { splats, random };
}

export const degrees = (radians: number) => (radians * 180) / Math.PI;

// 4 asin(|a - b| / 2) for q and -q alike, since acos of the dot product magnifies f32 rounding
export function quatAngle(a: Quat, b: Quat) {
  const la = Math.hypot(a.x, a.y, a.z, a.w);
  const lb = Math.hypot(b.x, b.y, b.z, b.w);
  const distance = (sign: number) =>
    Math.hypot(
      a.x / la - (sign * b.x) / lb,
      a.y / la - (sign * b.y) / lb,
      a.z / la - (sign * b.z) / lb,
      a.w / la - (sign * b.w) / lb,
    );
  return degrees(
    4 * Math.asin(Math.min(1, Math.min(distance(1), distance(-1)) / 2)),
  );
}

// 2 asin(|a - b| / 2), for the same reason
export function vecAngle(a: Vec3, b: Vec3) {
  const la = Math.hypot(a.x, a.y, a.z);
  const lb = Math.hypot(b.x, b.y, b.z);
  return degrees(
    2 *
      Math.asin(
        Math.min(
          1,
          Math.hypot(
            a.x / la - b.x / lb,
            a.y / la - b.y / lb,
            a.z / la - b.z / lb,
          ) / 2,
        ),
      ),
  );
}

export const lnError = (a: number, b: number) =>
  Math.abs(Math.log(a) - Math.log(b));

// The most one writer pass holds: four channels, 64 bytes per texel
export const FLOATS = defineBundle({
  a: "float32x4",
  b: "float32x4",
  c: "float32x4",
  d: "float32x4",
});

export async function writeFloats(
  renderer: WebGPURenderer,
  count: number,
  write: (index: TslNode) => TslNode[],
) {
  const out = new GpuArrays({
    renderer,
    bundles: { out: FLOATS },
    capacity: count,
  });
  const writer = new GpuArrayWriter({
    outputs: { out: FLOATS },
    write: (index, o) => {
      const values = write(index);
      (["a", "b", "c", "d"] as const).forEach((label, i) => {
        if (values[i]) {
          o.out[label].assign(values[i]);
        }
      });
    },
  });
  try {
    out.write(writer, { count });
    const data = await out.read();
    const c = data.bundles.out.channels;
    const at = (label: string, i: number) =>
      Array.from((c[label].data as Float32Array).subarray(i * 4, i * 4 + 4));
    return {
      a: (i: number) => at("a", i),
      b: (i: number) => at("b", i),
      c: (i: number) => at("c", i),
      d: (i: number) => at("d", i),
    };
  } finally {
    writer.dispose();
    out.dispose();
  }
}

export function expectWithin(
  elements: number | readonly number[],
  label: string,
  measure: (i: number) => [error: number, tolerance: number],
) {
  const indices =
    typeof elements === "number"
      ? Array.from({ length: elements }, (_, i) => i)
      : elements;
  let worst: { index: number; error: number; tolerance: number } | undefined;
  for (const index of indices) {
    const [error, tolerance] = measure(index);
    if (!worst || !(error - tolerance <= worst.error - worst.tolerance)) {
      worst = { index, error, tolerance };
    }
    if (Number.isNaN(error)) {
      break;
    }
  }
  if (worst) {
    expect(worst.error, `${label} ${worst.index}`).toBeLessThanOrEqual(
      worst.tolerance,
    );
  }
}

export function shCoefficients(count: number, seed: number) {
  const random = rng(seed);
  return Array.from({ length: count }, (_, i) =>
    Float32Array.from(
      { length: Sh.VALUES },
      () => (random() - 0.5) * (i % 97 === 0 ? 6 : 0.5),
    ),
  );
}

export function shData(
  splats: ExtSplat[],
  codec: ShCodecName,
  values: Float32Array[],
  degree: ShDegree = 3,
) {
  const data = splatData(splats);
  Sh.add(data, codec, degree);
  const encode = Sh.encoder(data);
  values.forEach((c, i) => encode(i, c));
  return data;
}

// The SH color seen from eye, in world space, baked into rgb
export function bakeSh(
  data: ArrayData,
  matrix: THREE.Matrix4,
  eye: THREE.Vector3,
  degree = 3,
  palette?: { palette: ShPalette; labels: ArrayLike<number> },
) {
  const out = splatData(
    Array.from({ length: data.count }, () => Splats.makeExtSplat()),
  );
  const decode = Splats.decoder(Splats.get(data).bundle);
  const encode = Splats.encoder(Splats.get(out).bundle);
  const decodeSh = palette
    ? (i: number, c: Float32Array) => palette.palette.get(palette.labels[i], c)
    : Sh.decoder(data);
  const origin = eye.clone().applyMatrix4(matrix.clone().invert());
  const s = Splats.makeExtSplat();
  const coeffs = new Float32Array(Sh.VALUES);
  const color = [0, 0, 0];
  const dir = new THREE.Vector3();
  for (let i = 0; i < data.count; i += 1) {
    decode(i, s);
    dir.set(s.center.x, s.center.y, s.center.z).sub(origin).normalize();
    Sh.evaluate(decodeSh(i, coeffs), dir, degree, color);
    s.rgb.r = Math.max(0, s.rgb.r + color[0]);
    s.rgb.g = Math.max(0, s.rgb.g + color[1]);
    s.rgb.b = Math.max(0, s.rgb.b + color[2]);
    encode(i, s);
  }
  return out;
}

export const turned = (angle: number, scale: number, x: number) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, 0.1, -0.5),
    new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0.3, 1, 0.2).normalize(),
      angle,
    ),
    new THREE.Vector3(scale, scale, scale),
  );

export async function drawObjects(
  renderer: WebGPURenderer,
  objects: AnySplatObject[],
  camera: THREE.PerspectiveCamera,
  objectParams = {},
) {
  const splats = makeSplats(renderer, {
    collection: new SplatCollection(objects),
    objectParams,
  });
  try {
    return await drawWith(renderer, splats, camera);
  } finally {
    splats.dispose();
  }
}

export const stereoEyes = (
  renderer: WebGPURenderer,
): [THREE.PerspectiveCamera, THREE.PerspectiveCamera] => [
  makeCamera(renderer, [-0.03, 0, 0]),
  makeCamera(renderer, [0.03, 0, 0]),
];

export type Projection = Awaited<ReturnType<typeof readProjection>>;

export async function projectionOf(
  renderer: WebGPURenderer,
  eyes: THREE.PerspectiveCamera[],
  collection: SplatCollection,
  {
    head,
    cullKeys,
    ...options
  }: Partial<SplatRendererOptions> & {
    head?: THREE.PerspectiveCamera;
    cullKeys?: boolean;
  } = {},
) {
  const splats = makeSplats(renderer, options);
  setCamera(renderer, eyes, head);
  const projected = project(renderer, splats, collection, { cullKeys });
  try {
    return await readProjection(projected, splats.method, eyes.length);
  } finally {
    projected.dispose();
    splats.dispose();
  }
}

export const tint =
  <N extends SplatNode | CovSplatNode>(rgb: (s: N) => unknown) =>
  (s: N): N => {
    const out = (s as SplatNode).toVar();
    out.get("rgb").assign(rgb(s) as never);
    return out as N;
  };

export const coloredSplat = (
  renderer: WebGPURenderer,
  rgb: [number, number, number],
) => GpuArrays.fromData(renderer, splatData([splat([0, 0, -4], 0.3, rgb, 1)]));

function extents({ ndc, angle, scales }: ReturnType<typeof decodeBound>) {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return {
    ndc,
    half: [
      Math.hypot(c * scales[0], s * scales[1]),
      Math.hypot(s * scales[0], c * scales[1]),
    ],
  };
}

// Differences beyond rounding, where 1% of culls may flip at the edges
export function differ(
  method: ProjectionMethod,
  a: Projection,
  b: Projection,
): string | undefined {
  let flips = 0;
  for (let i = 0; i < a.count; i += 1) {
    const [ea, eb] = [
      eyeWords(method, a.words(i), 0),
      eyeWords(method, b.words(i), 0),
    ];
    const [ca, cb] = [eyeCulled(method, ea), eyeCulled(method, eb)];
    if (ca !== cb) {
      flips += 1;
      continue;
    }
    const [da, db] = [keyDistance(a.keys[i]), keyDistance(b.keys[i])];
    if (Math.abs(da - db) > 1e-3 * Math.max(da, 1e-6)) {
      return `splat ${i}: distance ${da} vs ${db}`;
    }
    if (ca || method === "raygs") {
      continue;
    }
    // Half extents along x and y, since a near-round splat's axes may swap
    const [xa, xb] = [
      extents(decodeBound(method, ea)),
      extents(decodeBound(method, eb)),
    ];
    const pixel = 2 / W;
    const far = (k: number) =>
      Math.abs(xa.half[k] - xb.half[k]) >
      0.03 * Math.max(xa.half[k], xb.half[k]) + 0.05;
    if (
      Math.abs(xa.ndc[0] - xb.ndc[0]) > 1.5 * pixel ||
      Math.abs(xa.ndc[1] - xb.ndc[1]) > 1.5 * pixel ||
      far(0) ||
      far(1)
    ) {
      return `splat ${i}: ndc ${xa.ndc.map((x) => x.toFixed(4)).join(",")} / ${xb.ndc.map((x) => x.toFixed(4)).join(",")}, extents ${xa.half.map((x) => x.toFixed(2)).join(",")} / ${xb.half.map((x) => x.toFixed(2)).join(",")}`;
    }
  }
  return flips > a.count * 0.01
    ? `${flips} of ${a.count} culls differ`
    : undefined;
}

// Depths 6 and 4 with the same size in pixels
export const PAIR = [
  splat([0, 0, -6], 0.6, [1, 0, 0], 0.5),
  splat([0, 0, -4], 0.4, [0, 0, 1], 0.5),
];

export const drawMethod = (
  renderer: WebGPURenderer,
  splats: ExtSplat[],
  method: ProjectionMethod,
  options: Partial<SplatRendererOptions> = {},
  camera: THREE.Camera = makeCamera(renderer),
  draw?: Parameters<typeof drawWith>[3],
) =>
  drawSplats(
    renderer,
    splats,
    {
      method,
      sortMode: webgpuOf(renderer) ? "gpu" : "cpu",
      objectParams: { blurAmount: 0 },
      ...options,
    },
    camera,
    draw,
  );

export function stereoCamera(renderer: WebGPURenderer, x: number) {
  const eyes = [
    makeCamera(renderer, [-x, 0, 0]),
    makeCamera(renderer, [x, 0, 0]),
  ];
  eyes.forEach((eye, v) =>
    Object.assign(eye, { viewport: new THREE.Vector4(v * W, 0, W, H) }),
  );
  const array = new THREE.ArrayCamera(eyes);
  array.coordinateSystem = renderer.coordinateSystem;
  array.updateMatrixWorld();
  return { eyes, array };
}

// A stand-in for an XR session: what Radix reads of three's XR manager. As
// three keeps them while it presents: eyes without a parent, whose world
// matrices it sets under the app camera's parent (the rig) and which no
// update moves, in an ArrayCamera with the first eye's pose and lens, left as
// an update leaves a camera without a parent: where the headset is in its
// own space.
export function presentXr(
  renderer: WebGPURenderer,
  rig: THREE.Object3D,
  eyes: THREE.PerspectiveCamera[],
) {
  const xr = renderer.xr as unknown as {
    isPresenting: boolean;
    getCamera: () => THREE.ArrayCamera;
  };
  const getCamera = xr.getCamera;
  const place = () => {
    rig.updateMatrixWorld();
    for (const eye of eyes) {
      eye.updateMatrix();
      eye.matrixWorldAutoUpdate = false;
      eye.matrixWorld.multiplyMatrices(rig.matrixWorld, eye.matrix);
      eye.matrixWorldInverse.copy(eye.matrixWorld).invert();
    }
  };
  place();
  const headset = new THREE.ArrayCamera(eyes);
  headset.position.copy(eyes[0].position);
  headset.quaternion.copy(eyes[0].quaternion);
  headset.projectionMatrix.copy(eyes[0].projectionMatrix);
  headset.updateMatrixWorld();
  xr.isPresenting = true;
  xr.getCamera = () => headset;
  return {
    headset,
    // After the rig or an eye moved
    place,
    end() {
      xr.isPresenting = false;
      xr.getCamera = getCamera;
    },
  };
}

export function removeProjections() {
  const builtIn: readonly string[] = SplatProjection.METHODS;
  for (const name of SplatProjection.names().reverse()) {
    if (!builtIn.includes(name)) {
      SplatProjection.remove(name);
    }
  }
}

// Billboard discs from scratch: 5 head words, 1 word per eye, a whole vertex and fragment stage
export const discs: SplatProjectionDef<"splat"> = {
  input: "splat",
  headWords: 5,
  eyeWords: 1,
  varyings: { uv: "vec2", id: "uint" },

  project({ splat: s, head, eyes, params }) {
    const ok = SplatProjection.cullInvisible(s, params).not().toVar();
    const visible = bool(false).toVar();
    const perEye: TslNode[][] = [];
    for (let v = 0; v < eyes; v += 1) {
      const eye = SplatProjection.splatInView(
        s,
        SplatProjection.eyeFrame(v),
        params,
      );
      const word = uint(0).toVar();
      If(ok.and(SplatProjection.cullDepth(eye).not()), () => {
        word.assign(uint(1));
        visible.assign(true);
      });
      perEye.push([word]);
    }
    const scales = s.splat.get("scales");
    const [dir, distance, low] = SplatProjection.encodeCenter(head.center);
    const last = GpuEncoding.encodeHalf(max(scales.x, max(scales.y, scales.z)))
      .bitOr(SplatProjection.encodeOpacity(s.opacity).shiftLeft(uint(16)))
      .bitOr(low);
    return {
      head: [
        dir,
        distance,
        GpuEncoding.encodeExtRgb(s.splat.get("rgb")),
        last,
        s.splat.get("index"),
      ],
      eyes: perEye,
      visible,
    };
  },

  vertex({ head, eye, view, corner, out }) {
    If(eye[0].notEqual(uint(0)), () => {
      const center = view.fromHead
        .mul(vec4(SplatProjection.decodeCenter(head[0], head[1], head[3]), 1.0))
        .xyz.toVar();
      const radius = GpuEncoding.decodeHalf(head[3].bitAnd(uint(0xffff)));
      out
        .get("position")
        .assign(
          view.projection.mul(
            vec4(center.add(vec3(corner.mul(radius), 0.0)), 1.0),
          ),
        );
      out.get("uv").assign(corner);
      out.get("id").assign(head[4]);
      out.get("rgb").assign(GpuEncoding.decodeExtRgb(head[2]));
      out
        .get("opacity")
        .assign(
          SplatProjection.decodeOpacity(
            head[3].shiftRight(uint(16)).bitAnd(uint(0xff)),
          ),
        );
    });
  },

  // Odd splats are green, so the flat id reaches the fragment
  fragment({ varyings: v }) {
    const rgb = select(
      v.id.bitAnd(uint(1)).equal(uint(1)),
      vec3(0, 1, 0),
      v.rgb,
    );
    return SplatProjection.output(
      rgb,
      select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
    );
  },
};

// Half-float targets, so that weighted values above 1 survive
export const HALF = THREE.HalfFloatType;
export const PLANE_DEPTH = 10;
export const AUX = [0.25, 0.5, 0.75, 1];

// What three, WebGPU or WebGL complain about during a step
export async function watch<T>(
  renderer: WebGPURenderer,
  run: () => Promise<T>,
): Promise<{ value?: T; problems: string[] }> {
  const problems: string[] = [];
  const logged: string[] = [];
  const levels = ["error", "warn"] as const;
  const originals = levels.map((level) => console[level]);
  levels.forEach((level, k) => {
    console[level] = (...args: unknown[]) => {
      logged.push(
        args.map(String).join(" ").replace(/\s+/g, " ").slice(0, 200),
      );
      originals[k].apply(console, args);
    };
  });
  const { device, gl } = renderer.backend as unknown as {
    device?: GPUDevice;
    gl?: WebGL2RenderingContext;
  };
  while (gl && gl.getError() !== gl.NO_ERROR) {
    /* earlier errors */
  }
  device?.pushErrorScope("validation");
  let value: T | undefined;
  try {
    value = await run();
  } catch (error) {
    problems.push(`threw ${String(error).slice(0, 200)}`);
  }
  const scoped = await device?.popErrorScope();
  if (scoped) {
    problems.push(scoped.message.replace(/\s+/g, " ").slice(0, 200));
  }
  const glError = gl?.getError() ?? 0;
  if (glError !== 0) {
    problems.push(`GL error 0x${glError.toString(16)}`);
  }
  levels.forEach((level, k) => (console[level] = originals[k]));
  return { value, problems: [...problems, ...logged] };
}

// A scene of an opaque green plane behind a renderer's splats, with its CPU order ready
export async function stage(
  renderer: WebGPURenderer,
  eye: THREE.Camera,
  options: Partial<SplatRendererOptions>,
) {
  const splats = makeSplats(renderer, {
    objectParams: { blurAmount: 0 },
    ...options,
  });
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new MeshBasicNodeMaterial({ color: 0x00ff00 }),
  );
  plane.position.z = -PLANE_DEPTH;
  const scene = new THREE.Scene().add(plane, splats);
  const sort = async () => {
    if (splats.sortMode === "cpu") {
      const view = splats.viewFor(eye);
      view.apply(await view.sort(eye));
    }
  };
  await sort();
  return {
    scene,
    splats,
    plane,
    sort,
    dispose: () => (
      splats.dispose(),
      plane.geometry.dispose(),
      plane.material.dispose()
    ),
  };
}

export async function readTarget(
  renderer: WebGPURenderer,
  target: THREE.RenderTarget,
  index: number,
) {
  const raw = (await renderer.readRenderTargetPixelsAsync(
    target as never,
    0,
    0,
    W,
    H,
    index,
  )) as ArrayLike<number>;
  return raw instanceof Uint16Array
    ? Float32Array.from(raw, (v) => THREE.DataUtils.fromHalfFloat(v))
    : Float32Array.from(raw);
}

// Renders into half-float textures of these names, with an MRT when there is more than one
export async function shoot(
  renderer: WebGPURenderer,
  eye: THREE.Camera,
  scene: THREE.Scene,
  names: string[],
  mrtNode: TslNode = null,
  { samples = 0, types = [] as THREE.TextureDataType[] } = {},
) {
  const target = new THREE.RenderTarget(W, H, {
    count: names.length,
    type: HALF,
    samples,
  });
  names.forEach((name, i) =>
    Object.assign(target.textures[i], { name, type: types[i] ?? HALF }),
  );
  const { value, problems } = await watch(renderer, async () => {
    renderer.setRenderTarget(target as never);
    renderer.setMRT(mrtNode);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, eye);
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    const textures: Record<string, Float32Array> = {};
    for (let i = 0; i < names.length; i += 1) {
      textures[names[i]] = await readTarget(renderer, target, i);
    }
    return textures;
  });
  renderer.setRenderTarget(null);
  renderer.setMRT(null);
  target.dispose();
  return { textures: value ?? {}, problems };
}

export const valuesAt = (
  pixels: Float32Array | undefined,
  x = W / 2,
  y = H / 2,
) =>
  pixels
    ? [...pixels.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)]
    : [NaN, NaN, NaN, NaN];

export const maxError = (got: ArrayLike<number>, want: ArrayLike<number>) =>
  Math.max(...Array.from(got, (v, k) => Math.abs(v - want[k])));
