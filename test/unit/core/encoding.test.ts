import {
  ArrayData,
  Encoding,
  Splats,
  type CovSplat,
} from "@sparkjsdev/radix/core";
import {
  check,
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

check(
  "octahedral normals within the 12 + 12 bit budget; generic and fixed-size codecs agree",
  () => {
    let worst = 0;
    const decoded = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < N; i += 1) {
      const v = randomUnit();
      const code = Encoding.encodeOct24(v);
      if (code !== Encoding.encodeOct(v, 12)) {
        return `encodeOct24 ${code} vs encodeOct ${Encoding.encodeOct(v, 12)}`;
      }
      worst = Math.max(worst, vecAngle(Encoding.decodeOct24(code, decoded), v));
    }
    return degrees(worst) <= OCT24_DEGREES
      ? undefined
      : `max error ${degrees(worst)} degrees`;
  },
);

check("no normal and -Z normal round-trip", () => {
  const out = { x: 1, y: 1, z: 1 };
  Encoding.decodeOct24(Encoding.encodeOct24({ x: 0, y: 0, z: 0 }), out);
  if (out.x !== 0 || out.y !== 0 || out.z !== 0) {
    return "zero normal decoded as a direction";
  }
  const code = Encoding.encodeOct24({ x: 0, y: 0, z: -1 });
  Encoding.decodeOct24(code, out);
  return code !== 0 && Math.abs(out.z + 1) < 1e-9
    ? undefined
    : `-Z decoded as ${JSON.stringify(out)}`;
});

check("ext splats within their bit budgets", () => {
  const data = new ArrayData({ bundles: { extSplats: Splats.EXT }, count: N });
  const inputs = Array.from({ length: N }, randomSplat);
  inputs.forEach((s, i) => Splats.encodeExt(data.bundles.extSplats, i, s));
  const out = Splats.makeExtSplat();

  let rotation = 0;
  let normal = 0;
  for (let i = 0; i < N; i += 1) {
    const s = inputs[i];
    Splats.decodeExt(data.bundles.extSplats, i, out);
    if (
      out.center.x !== Math.fround(s.center.x) ||
      out.center.z !== Math.fround(s.center.z)
    ) {
      return `center ${i}`;
    }
    if (Math.abs(out.opacity - s.opacity) > 1 / 256 + 1e-12) {
      return `opacity ${s.opacity} -> ${out.opacity}`;
    }
    for (const axis of ["x", "y", "z"] as const) {
      if (
        lnError(out.scales[axis], s.scales[axis]) > lnHalfBound(s.scales[axis])
      ) {
        return `scale ${s.scales[axis]} -> ${out.scales[axis]}`;
      }
    }
    const maxAbs = Math.max(
      Math.abs(s.rgb.r),
      Math.abs(s.rgb.g),
      Math.abs(s.rgb.b),
    );
    if (
      Math.max(
        Math.abs(out.rgb.r - s.rgb.r),
        Math.abs(out.rgb.g - s.rgb.g),
        Math.abs(out.rgb.b - s.rgb.b),
      ) >
      maxAbs / 255 + 1e-9
    ) {
      return `rgb ${JSON.stringify(s.rgb)} -> ${JSON.stringify(out.rgb)}`;
    }
    if (
      Math.abs(out.roughness - s.roughness) > 1 / 510 + 1e-12 ||
      Math.abs(out.metallic - s.metallic) > 1 / 510 + 1e-12
    ) {
      return `roughness / metallic ${s.roughness}, ${s.metallic}`;
    }
    normal = Math.max(normal, vecAngle(out.normal, s.normal));
    rotation = Math.max(rotation, quatAngle(out.quaternion, s.quaternion));
  }
  return degrees(normal) <= OCT24_DEGREES && degrees(rotation) <= EXT_DEGREES
    ? undefined
    : `normal ${degrees(normal)}, rotation ${degrees(rotation)} degrees`;
});

check("small turns from identity keep the 12-bit angle's precision", () => {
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
  return degrees(worst) <= 0.03 ? undefined : `${degrees(worst)} degrees`;
});

check("identity and zero quaternions", () => {
  const out = { x: 1, y: 1, z: 1, w: 0 };
  const data = new ArrayData({ bundles: { extSplats: Splats.EXT }, count: 1 });
  Splats.encodeExt(data.bundles.extSplats, 0, Splats.makeExtSplat());
  Encoding.decodeQuatOct32(data.bundles.extSplats.channels.extB.data[3], out);
  return out.x === 0 && out.y === 0 && out.z === 0 && out.w === 1
    ? undefined
    : JSON.stringify(out);
});

check(
  "cov splats: encoding, and splatFromCov / covFromSplat back to itself",
  () => {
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
        if (Math.abs(out.cov[key] - c[key]) > bound) {
          return `cov ${key} ${c[key]} -> ${out.cov[key]}`;
        }
      }
      if (lnError(out.cov.xx, c.xx) > lnHalfBound(c.xx)) {
        return `cov xx ${c.xx} -> ${out.cov.xx}`;
      }

      Splats.toCov(Splats.fromCov(covs[i], splat), back);
      const scale = Math.max(c.xx, c.yy, c.zz);
      for (const key of ["xx", "yy", "zz", "xy", "xz", "yz"] as const) {
        if (Math.abs(back.cov[key] - c[key]) > scale * 1e-6) {
          return `round trip ${key} ${c[key]} -> ${back.cov[key]}`;
        }
      }
    }
    return undefined;
  },
);

check("packed splats within their encoding ranges", () => {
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
  for (let i = 0; i < N; i += 1) {
    const s = inputs[i];
    Splats.decodePacked(bundle, i, out);
    if (
      Math.abs(out.rgb.g - s.rgb.g) > (rgbMax - rgbMin) / 510 + 1e-9 ||
      Math.abs(out.opacity - s.opacity) > 1 / 510 + 1e-9
    ) {
      return `rgb / opacity ${i}`;
    }
    if (
      Math.abs(out.center.y - s.center.y) >
      Math.abs(s.center.y) * 2 ** -11 + 2 ** -25
    ) {
      return `center ${s.center.y} -> ${out.center.y}`;
    }
    if (
      lnError(out.scales.x, s.scales.x) >
      (lnScaleMax - lnScaleMin) / 254 / 2 + 1e-9
    ) {
      return `scale ${s.scales.x} -> ${out.scales.x}`;
    }
    rotation = Math.max(rotation, quatAngle(out.quaternion, s.quaternion));
  }
  // Angle step pi / 255 (at most 0.35 degrees off), plus the rounded 8-bit axis
  return degrees(rotation) <= 2
    ? undefined
    : `rotation ${degrees(rotation)} degrees`;
});
