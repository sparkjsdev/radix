import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  ArrayFormats,
  GpuArrays,
  GpuArrayWriter,
  Sh,
  SplatCollection,
  SplatRenderer,
  Splats,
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
  type SplatLayout,
  type SplatNode,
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
