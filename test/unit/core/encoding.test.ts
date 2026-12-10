import { expect, test } from "vitest";
import {
  ArrayData,
  Encoding,
  Splats,
  type CovSplat,
} from "@sparkjsdev/radix/core";
import {
  random,
  randomUnit,
  randomSplat,
  degrees,
  vecAngle,
  quatAngle,
  lnError,
  EXT_DEGREES,
  N,
} from "./helpers.js";

// Half-float rounding of ln(v): 2^-11 relative, 2^-25 absolute below the normal range
const lnHalfBound = (v: number) =>
  Math.max(Math.abs(Math.log(v)) * 2 ** -11, 2 ** -25) + 1e-12;
// Above the worst rounded 12 + 12 octahedral error over random directions
const OCT24_DEGREES = 0.06;

test("octahedral normals within the 12 + 12 bit budget; generic and fixed-size codecs agree", () => {
  let worst = 0;
  const decoded = { x: 0, y: 0, z: 0 };
  const [fixed, generic] = [new Float64Array(N), new Float64Array(N)];
  for (let i = 0; i < N; i += 1) {
    const v = randomUnit();
    const code = Encoding.encodeOct24(v);
    fixed[i] = code;
    generic[i] = Encoding.encodeOct(v, 12);
    worst = Math.max(worst, vecAngle(Encoding.decodeOct24(code, decoded), v));
  }
  expect(fixed, "encodeOct24 against encodeOct").toEqualValues(generic);
  expect(degrees(worst), "max error in degrees").toBeLessThanOrEqual(
    OCT24_DEGREES,
  );
});

test("no normal and -Z normal round-trip", () => {
  const out = { x: 1, y: 1, z: 1 };
  Encoding.decodeOct24(Encoding.encodeOct24({ x: 0, y: 0, z: 0 }), out);
  expect(
    Math.hypot(out.x, out.y, out.z),
    "length of the decoded zero normal",
  ).toBe(0);
  const code = Encoding.encodeOct24({ x: 0, y: 0, z: -1 });
  Encoding.decodeOct24(code, out);
  expect(code, "-Z code").not.toBe(0);
  expect(
    Math.abs(out.z + 1),
    `-Z decoded as ${JSON.stringify(out)}`,
  ).toBeLessThan(1e-9);
});

test("ext splats within their bit budgets", () => {
  const data = new ArrayData({ bundles: { extSplats: Splats.EXT }, count: N });
  const inputs = Array.from({ length: N }, randomSplat);
  inputs.forEach((s, i) => Splats.encodeExt(data.bundles.extSplats, i, s));
  const out = Splats.makeExtSplat();

  let rotation = 0;
  let normal = 0;
  const bad = { center: -1, opacity: -1, scale: -1, rgb: -1, pbr: -1 };
  for (let i = 0; i < N; i += 1) {
    const s = inputs[i];
    Splats.decodeExt(data.bundles.extSplats, i, out);
    if (
      bad.center < 0 &&
      (out.center.x !== Math.fround(s.center.x) ||
        out.center.z !== Math.fround(s.center.z))
    ) {
      bad.center = i;
    }
    if (
      bad.opacity < 0 &&
      Math.abs(out.opacity - s.opacity) > 1 / 256 + 1e-12
    ) {
      bad.opacity = i;
    }
    for (const axis of ["x", "y", "z"] as const) {
      if (
        bad.scale < 0 &&
        lnError(out.scales[axis], s.scales[axis]) > lnHalfBound(s.scales[axis])
      ) {
        bad.scale = i;
      }
    }
    const maxAbs = Math.max(
      Math.abs(s.rgb.r),
      Math.abs(s.rgb.g),
      Math.abs(s.rgb.b),
    );
    if (
      bad.rgb < 0 &&
      Math.max(
        Math.abs(out.rgb.r - s.rgb.r),
        Math.abs(out.rgb.g - s.rgb.g),
        Math.abs(out.rgb.b - s.rgb.b),
      ) >
        maxAbs / 255 + 1e-9
    ) {
      bad.rgb = i;
    }
    if (
      bad.pbr < 0 &&
      (Math.abs(out.roughness - s.roughness) > 1 / 510 + 1e-12 ||
        Math.abs(out.metallic - s.metallic) > 1 / 510 + 1e-12)
    ) {
      bad.pbr = i;
    }
    normal = Math.max(normal, vecAngle(out.normal, s.normal));
    rotation = Math.max(rotation, quatAngle(out.quaternion, s.quaternion));
  }
  expect(bad.center, "first splat whose center changed").toBe(-1);
  expect(bad.opacity, "first splat whose opacity is off").toBe(-1);
  expect(bad.scale, "first splat whose scale is off").toBe(-1);
  expect(bad.rgb, "first splat whose rgb is off").toBe(-1);
  expect(bad.pbr, "first splat whose roughness or metallic is off").toBe(-1);
  expect(degrees(normal), "normal error in degrees").toBeLessThanOrEqual(
    OCT24_DEGREES,
  );
  expect(degrees(rotation), "rotation error in degrees").toBeLessThanOrEqual(
    EXT_DEGREES,
  );
});

test("small turns from identity keep the 12-bit angle's precision", () => {
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count: 1,
  });
  const s = Splats.makeExtSplat();
  const out = Splats.makeExtSplat();
  let worst = 0;
  for (let i = 0; i < N; i += 1) {
    const axis = randomUnit();
    const half = (random() * 2 * Math.PI) / 180 / 2;
    s.quaternion = {
      x: axis.x * Math.sin(half),
      y: axis.y * Math.sin(half),
      z: axis.z * Math.sin(half),
      w: Math.cos(half),
    };
    Splats.encodeExt(data.bundles.extSplats, 0, s);
    worst = Math.max(
      worst,
      quatAngle(
        Splats.decodeExt(data.bundles.extSplats, 0, out).quaternion,
        s.quaternion,
      ),
    );
  }
  // Turns of up to 2 degrees: the axis error is scaled by 2 sin(1 degree)
  expect(degrees(worst), "max error in degrees").toBeLessThanOrEqual(0.03);
});

test("identity and zero quaternions", () => {
  const out = { x: 1, y: 1, z: 1, w: 0 };
  const data = new ArrayData({ bundles: { extSplats: Splats.EXT }, count: 1 });
  Splats.encodeExt(data.bundles.extSplats, 0, Splats.makeExtSplat());
  Encoding.decodeQuatOct32(data.bundles.extSplats.channels.extB.data[3], out);
  const decoded = `identity decoded as ${JSON.stringify(out)}`;
  expect(Math.hypot(out.x, out.y, out.z), decoded).toBe(0);
  expect(out.w, decoded).toBe(1);
});

test("cov splats: encoding, and splatFromCov / covFromSplat back to itself", () => {
  const data = new ArrayData({
    bundles: { covSplats: Splats.COV },
    count: N,
  });
  const covs: CovSplat[] = [];
  for (let i = 0; i < N; i += 1) {
    const c = Splats.toCov(randomSplat(), Splats.makeCovSplat());
    covs.push(c);
    Splats.encodeCov(data.bundles.covSplats, i, c);
  }

  const out = Splats.makeCovSplat();
  const splat = Splats.makeSplat();
  const back = Splats.makeCovSplat();
  const bad = { offDiagonal: -1, diagonal: -1, roundTrip: -1 };
  for (let i = 0; i < N; i += 1) {
    const c = covs[i].cov;
    Splats.decodeCov(data.bundles.covSplats, i, out);
    for (const [key, a, b] of [
      ["xy", c.xx, c.yy],
      ["xz", c.xx, c.zz],
      ["yz", c.yy, c.zz],
    ] as const) {
      // The correlation's own half rounding (at most |c ln c| 2^-11 < 2e-4), plus the diagonal's
      const correlation = Math.abs(c[key]) / Math.sqrt(a * b);
      const bound =
        Math.sqrt(a * b) *
        (2e-4 + (correlation * (lnHalfBound(a) + lnHalfBound(b))) / 2);
      if (bad.offDiagonal < 0 && Math.abs(out.cov[key] - c[key]) > bound) {
        bad.offDiagonal = i;
      }
    }
    if (bad.diagonal < 0 && lnError(out.cov.xx, c.xx) > lnHalfBound(c.xx)) {
      bad.diagonal = i;
    }

    Splats.toCov(Splats.fromCov(covs[i], splat), back);
    const scale = Math.max(c.xx, c.yy, c.zz);
    for (const key of ["xx", "yy", "zz", "xy", "xz", "yz"] as const) {
      if (
        bad.roundTrip < 0 &&
        Math.abs(back.cov[key] - c[key]) > scale * 1e-6
      ) {
        bad.roundTrip = i;
      }
    }
  }
  expect(bad.offDiagonal, "first splat whose cov xy, xz or yz is off").toBe(-1);
  expect(bad.diagonal, "first splat whose cov xx is off").toBe(-1);
  expect(bad.roundTrip, "first splat whose round trip is off").toBe(-1);
});

test("packed splats within their encoding ranges", () => {
  const data = new ArrayData({
    bundles: { packedSplats: Splats.PACKED },
    count: N,
  });
  const bundle = data.bundles.packedSplats;
  const { rgbMin, rgbMax, lnScaleMin, lnScaleMax } =
    Splats.packedEncodingOf(bundle);
  const inputs = Array.from({ length: N }, () => {
    const s = randomSplat();
    s.rgb = { r: random(), g: random(), b: random() };
    s.opacity = random();
    s.center = {
      x: (random() - 0.5) * 20,
      y: (random() - 0.5) * 20,
      z: (random() - 0.5) * 20,
    };
    return s;
  });
  inputs.forEach((s, i) => Splats.encodePacked(bundle, i, s));

  const out = Splats.makeSplat();
  let rotation = 0;
  const bad = { color: -1, center: -1, scale: -1 };
  for (let i = 0; i < N; i += 1) {
    const s = inputs[i];
    Splats.decodePacked(bundle, i, out);
    if (
      bad.color < 0 &&
      (Math.abs(out.rgb.g - s.rgb.g) > (rgbMax - rgbMin) / 510 + 1e-9 ||
        Math.abs(out.opacity - s.opacity) > 1 / 510 + 1e-9)
    ) {
      bad.color = i;
    }
    if (
      bad.center < 0 &&
      Math.abs(out.center.y - s.center.y) >
        Math.abs(s.center.y) * 2 ** -11 + 2 ** -25
    ) {
      bad.center = i;
    }
    if (
      bad.scale < 0 &&
      lnError(out.scales.x, s.scales.x) >
        (lnScaleMax - lnScaleMin) / 254 / 2 + 1e-9
    ) {
      bad.scale = i;
    }
    rotation = Math.max(rotation, quatAngle(out.quaternion, s.quaternion));
  }
  expect(bad.color, "first splat whose rgb or opacity is off").toBe(-1);
  expect(bad.center, "first splat whose center is off").toBe(-1);
  expect(bad.scale, "first splat whose scale is off").toBe(-1);
  // Angle step pi / 255 (at most 0.35 degrees off), plus the rounded 8-bit axis
  expect(degrees(rotation), "rotation error in degrees").toBeLessThanOrEqual(2);
});
