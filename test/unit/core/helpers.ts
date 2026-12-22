import { beforeEach, expect } from "vitest";
import {
  ArrayData,
  Sh,
  Splats,
  defineBundle,
  type ExtSplat,
  type Quat,
  type RadEncodings,
  type ShDegree,
  type Vec3,
} from "@sparkjsdev/radix/core";

// Deterministic random numbers (mulberry32)
const SEED = 12345;
let seed = SEED;
export function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

beforeEach(() => {
  seed = SEED;
});

export function compare(
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
) {
  if (actual.length !== expected.length) {
    return `length ${actual.length}, expected ${expected.length}`;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (actual[i] !== expected[i]) {
      return `value ${i}: got ${actual[i]}, expected ${expected[i]}`;
    }
  }
  return undefined;
}

export function randomUnit(): Vec3 {
  while (true) {
    const v = { x: random() * 2 - 1, y: random() * 2 - 1, z: random() * 2 - 1 };
    const length = Math.hypot(v.x, v.y, v.z);
    if (length > 0.1 && length <= 1) {
      return { x: v.x / length, y: v.y / length, z: v.z / length };
    }
  }
}

export function randomQuat(): Quat {
  const axis = randomUnit();
  const angle = random() * Math.PI * 2;
  const s = Math.sin(angle / 2);
  return {
    x: axis.x * s,
    y: axis.y * s,
    z: axis.z * s,
    w: Math.cos(angle / 2),
  };
}

export function randomSplat(): ExtSplat {
  return {
    center: {
      x: (random() - 0.5) * 200,
      y: (random() - 0.5) * 200,
      z: (random() - 0.5) * 200,
    },
    scales: {
      x: Math.exp(random() * 9 - 6),
      y: Math.exp(random() * 9 - 6),
      z: Math.exp(random() * 9 - 6),
    },
    quaternion: randomQuat(),
    rgb: { r: random() * 4 - 1, g: random() * 4 - 1, b: random() * 4 - 1 },
    opacity: random() * (255 / 128),
    normal: randomUnit(),
    roughness: random(),
    metallic: random(),
  };
}

export const degrees = (radians: number) => (radians * 180) / Math.PI;
export const vecAngle = (a: Vec3, b: Vec3) =>
  Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z)));
// Angle of the rotation between two unit quaternions (q and -q are one rotation)
export const quatAngle = (a: Quat, b: Quat) =>
  2 *
  Math.acos(
    Math.min(1, Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)),
  );
export const lnError = (actual: number, expected: number) =>
  Math.abs(Math.log(actual) - Math.log(expected));

export const EXT_DEGREES = 0.48;
export const SMALLEST_THREE_DEGREES = 0.28;

export const INDICES = defineBundle({ index: "uint32" }, { packing: 4 });

export const N = 20000;

// Scales and rotation in ln and degrees
type SplatBounds = {
  center: number;
  ln: number;
  rgb: number;
  opacity: number;
  degrees: number;
  pbr?: number;
};

// Decoded splats agree within bounds
function closeSplats(a: ArrayData, b: ArrayData, bounds: SplatBounds) {
  if (a.count !== b.count) {
    return `count ${a.count} vs ${b.count}`;
  }
  const [fa, fb] = [Splats.get(a).bundle, Splats.get(b).bundle];
  const [sa, sb] = [Splats.makeSplat(), Splats.makeSplat()];
  const [pa, pb] = [Splats.makePbr(), Splats.makePbr()];
  for (let i = 0; i < a.count; i += 1) {
    Splats.load(fa, i, sa);
    Splats.load(fb, i, sb);
    const centerError = Math.max(
      Math.abs(sa.center.x - sb.center.x),
      Math.abs(sa.center.y - sb.center.y),
      Math.abs(sa.center.z - sb.center.z),
    );
    const lnScale = Math.max(
      ...(["x", "y", "z"] as const).map((k) =>
        lnError(sa.scales[k], sb.scales[k]),
      ),
    );
    const rgb = Math.max(
      Math.abs(sa.rgb.r - sb.rgb.r),
      Math.abs(sa.rgb.g - sb.rgb.g),
      Math.abs(sa.rgb.b - sb.rgb.b),
    );
    const rotation = degrees(quatAngle(sa.quaternion, sb.quaternion));
    if (
      centerError > bounds.center ||
      lnScale > bounds.ln ||
      rgb > bounds.rgb ||
      Math.abs(sa.opacity - sb.opacity) > bounds.opacity ||
      rotation > bounds.degrees
    ) {
      return `splat ${i}: center ${centerError}, ln scale ${lnScale}, rgb ${rgb}, opacity ${sa.opacity} vs ${sb.opacity}, rotation ${rotation}`;
    }
    if (bounds.pbr !== undefined && Splats.isExt(fa) && Splats.isExt(fb)) {
      Splats.loadPbr(fa, i, pa);
      Splats.loadPbr(fb, i, pb);
      if (
        Math.abs(pa.metallic - pb.metallic) > bounds.pbr ||
        (pa.normal.z !== 0 && vecAngle(pa.normal, pb.normal) > bounds.pbr * 4)
      ) {
        return `pbr ${i}: metallic ${pa.metallic} vs ${pb.metallic}, normal ${JSON.stringify(pa.normal)} vs ${JSON.stringify(pb.normal)}`;
      }
    }
  }
  return undefined;
}

// A bundle beside the splats, which RDX saves and the splat formats leave out
export const LINKS = defineBundle({ node: "uint32x2" });

export function fileSource(count: number, withLinks: boolean) {
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count,
    meta: {},
  });
  for (let i = 0; i < count; i += 1) {
    const s = randomSplat();
    s.rgb = { r: random(), g: random(), b: random() };
    s.opacity = random();
    s.scales = {
      x: Math.exp(random() * 8 - 6),
      y: Math.exp(random() * 8 - 6),
      z: Math.exp(random() * 8 - 6),
    };
    Splats.encodeExt(data.bundles.extSplats, i, s);
  }
  if (withLinks) {
    const nodes = data.addBundle("links", LINKS).bundles.links.channels.node
      .data;
    for (let i = 0; i < count; i += 1) {
      nodes[i * 2] = i % 7;
      nodes[i * 2 + 1] = (i * 13) % count;
    }
  }
  return data;
}

// Float32 columns, and SH in 8 bits over the file's whole range: what a RAD
// file is written with where a read-back is compared with its source
export const RAD_F32: RadEncodings = {
  center: "f32",
  alpha: "f32",
  rgb: "f32",
  scales: "f32",
  orientation: "f32",
  sh: "s8",
};

export function replaceText(
  file: Uint8Array,
  text: string,
  replacement: string,
): Uint8Array<ArrayBuffer> {
  // latin1 decodes each byte to one character, so the index is a byte offset
  const at = new TextDecoder("latin1").decode(file).indexOf(text);
  if (at < 0) {
    throw new Error(`The file holds no ${text}`);
  }
  const by = new TextEncoder().encode(replacement);
  const out = new Uint8Array(file.byteLength - text.length + by.byteLength);
  out.set(file.subarray(0, at));
  out.set(by, at);
  out.set(file.subarray(at + text.length), at + by.byteLength);
  return out;
}

// A RAD file or chunk with its JSON edited: the magic, the JSON's length, the
// JSON padded to 8 bytes, then what followed it
export function editRadMeta(
  bytes: Uint8Array,
  edit: (meta: Record<string, unknown>) => void,
): Uint8Array<ArrayBuffer> {
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(
    4,
    true,
  );
  const meta = JSON.parse(
    new TextDecoder().decode(bytes.subarray(8, 8 + length)),
  ) as Record<string, unknown>;
  edit(meta);
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const rest = bytes.subarray(8 + ((length + 7) & ~7));
  const padded = (json.byteLength + 7) & ~7;
  const out = new Uint8Array(8 + padded + rest.byteLength);
  out.set(bytes.subarray(0, 4));
  new DataView(out.buffer).setUint32(4, json.byteLength, true);
  out.set(json, 8);
  out.set(rest, 8 + padded);
  return out;
}

export async function expectEachRejected(
  read: (bytes: Uint8Array<ArrayBuffer>) => Promise<unknown>,
  files: [string, Uint8Array<ArrayBuffer>][],
) {
  for (const [name, bytes] of files) {
    // .rejects drops the file's name when the promise resolves
    const error = await read(bytes).catch((e: unknown) => e);
    expect(error, name).toBeInstanceOf(Error);
  }
}

export const linksOf = (data: ArrayData) =>
  data.bundles.links?.channels.node.data as Uint32Array | undefined;

function sameLinks(a: ArrayData, b: ArrayData) {
  const [la, lb] = [linksOf(a), linksOf(b)];
  if (!la || !lb) {
    return `links ${!!la} ${!!lb}`;
  }
  return compare(lb.subarray(0, a.count * 2), la.subarray(0, a.count * 2));
}

// A compressed PLY's steps, plus ext's rounding, for fileSource splats in table
// order: 10-bit y over a 200-wide chunk (centers within +-100), ln scales over
// 8, 8-bit colors and opacity over 1, 10-bit smallest-three rotations
export const COMPRESSED_BOUNDS = {
  center: 200 / 1023 / 2 + 1e-3,
  ln: 8 / 1023 / 2 + 2 ** -9,
  rgb: 1 / 510 + 2 / 255,
  opacity: 1 / 510 + 1 / 128,
  degrees: SMALLEST_THREE_DEGREES + EXT_DEGREES,
};

// RAD's default encodings, plus ext's rounding, for fileSource splats: ln
// scales in 8 bits over -12 to 9, colors and opacity in 8 bits over 1, and
// 8 bits for each of a rotation's two axis coordinates and for its angle
export const RAD_BOUNDS = {
  center: 1e-4,
  ln: 21 / 254 / 2 + 2 ** -9,
  rgb: 1 / 510 + 2 / 255,
  opacity: 1 / 510 + 1 / 128,
  degrees: 2.6,
};

// Coefficients like real scans', |c| mostly below 0.5, with a few outliers up to +-5
export function shValues(count: number, degree: ShDegree = 3) {
  return Array.from({ length: count }, (_, i) =>
    Float32Array.from(
      { length: Sh.COEFFICIENTS[degree] * 3 },
      () => (random() - 0.5) * (i % 211 === 0 ? 10 : 0.4 * random()),
    ),
  );
}

declare module "vitest" {
  // Vitest's own type parameters, which an augmentation must repeat exactly
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > {
    toEqualValues(expected: ArrayLike<number>): R;
    toBeCloseToValues(expected: ArrayLike<number>, bound: number): R;
    toMatchSplats(expected: ArrayData, bounds: SplatBounds): R;
    toHaveLinksOf(expected: ArrayData): R;
  }
}

// Each matcher loops over every value itself, since an expect per value is many times slower
const result = (detail: string | undefined) => ({
  pass: detail === undefined,
  message: () => detail ?? "the values match",
});

expect.extend({
  toEqualValues(received: ArrayLike<number>, expected: ArrayLike<number>) {
    return result(compare(received, expected));
  },
  toBeCloseToValues(
    received: ArrayLike<number>,
    expected: ArrayLike<number>,
    bound: number,
  ) {
    if (received.length !== expected.length) {
      return result(`length ${received.length}, expected ${expected.length}`);
    }
    for (let i = 0; i < expected.length; i += 1) {
      if (!(Math.abs(received[i] - expected[i]) <= bound)) {
        return result(
          `value ${i}: got ${received[i]}, expected ${expected[i]} within ${bound}`,
        );
      }
    }
    return result(undefined);
  },
  toMatchSplats(received: ArrayData, expected: ArrayData, bounds: SplatBounds) {
    return result(closeSplats(expected, received, bounds));
  },
  toHaveLinksOf(received: ArrayData, expected: ArrayData) {
    return result(sameLinks(expected, received));
  },
});
