import { expect, test } from "vitest";
import {
  ArrayData,
  Splats,
  defineBundle,
  type ArrayBundle,
  type SplatBundle,
} from "@sparkjsdev/radix/core";
import {
  random,
  randomSplat,
  vecAngle,
  INDICES,
  N,
  fileSource,
} from "./helpers.js";

test("getSplats / findSplats: by name, then standard names, then channel names and formats", () => {
  const data = new ArrayData({
    bundles: {
      order: INDICES,
      fake: defineBundle({ extA: "uint32x2", extB: "uint32x4" }),
      scan: Splats.COV,
    },
    count: 1,
  });
  const found = Splats.get(data);
  expect(found.name).toBe("scan");
  expect(found.layout).toBe("covSplats");
  expect(Splats.isCov(found.bundle), "isCov").toBe(true);
  expect(Splats.isExt(found.bundle), "isExt").toBe(false);
  const both = new ArrayData({
    bundles: { other: Splats.EXT, packedSplats: Splats.PACKED },
    count: 1,
  });
  expect(Splats.get(both).name, "standard name").toBe("packedSplats");
  expect(Splats.get(both, "other").layout, "explicit name").toBe("extSplats");
  expect(Splats.find(both, "nope"), "unknown name").toBeUndefined();
  const none = new ArrayData({ bundles: { order: INDICES }, count: 1 });
  expect(() => Splats.get(none), "getSplats without splats").toThrow();
  expect(Splats.find(none), "findSplats without splats").toBeUndefined();
});

// Splats of every layout from the same random inputs
function layouts(count: number) {
  const data = new ArrayData({
    bundles: { ext: Splats.EXT, cov: Splats.COV, packed: Splats.PACKED },
    count,
  });
  const inputs = Array.from({ length: count }, () => {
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
  inputs.forEach((s, i) => {
    Splats.encodeExt(data.bundles.ext, i, s);
    Splats.encodeCov(data.bundles.cov, i, {
      ...Splats.toCov(s, Splats.makeCovSplat()),
      normal: s.normal,
    });
    Splats.encodePacked(data.bundles.packed, i, s);
  });
  return { data, inputs };
}

test("loadCenter agrees with loadSplat for every layout", () => {
  const { data } = layouts(1000);
  const s = Splats.makeSplat();
  const center = { x: 0, y: 0, z: 0 };
  for (const [layout, bundle] of Object.entries(data.bundles) as [
    string,
    SplatBundle,
  ][]) {
    let bad = -1;
    for (let i = 0; i < 1000; i += 1) {
      Splats.load(bundle, i, s);
      Splats.loadCenter(bundle, i, center);
      if (center.x !== s.center.x || center.z !== s.center.z) {
        bad = i;
        break;
      }
    }
    expect(bad, `${layout}: first splat whose centers differ`).toBe(-1);
  }
});

test("storeSplat and storePbr keep each other's bits; together they match encodeExtSplat", () => {
  const { data, inputs } = layouts(N);
  const bundle = data.bundles.ext;
  const split = new ArrayData({ bundles: { ext: Splats.EXT }, count: N })
    .bundles.ext;
  const reversed = new ArrayData({ bundles: { ext: Splats.EXT }, count: N })
    .bundles.ext;
  inputs.forEach((s, i) => {
    Splats.store(split, i, s);
    Splats.storePbr(split, i, s);
    Splats.storePbr(reversed, i, s);
    Splats.store(reversed, i, s);
  });
  for (const label of ["extA", "extB"] as const) {
    expect(split.channels[label].data, `${label} split`).toEqualValues(
      bundle.channels[label].data,
    );
    expect(reversed.channels[label].data, `${label} reversed`).toEqualValues(
      bundle.channels[label].data,
    );
  }

  // Overwriting one half leaves the other
  const p = Splats.makePbr();
  const s = Splats.makeSplat();
  Splats.store(split, 0, inputs[1]);
  Splats.loadPbr(split, 0, p);
  expect(
    Math.abs(p.metallic - inputs[0].metallic),
    "kept metallic",
  ).toBeLessThanOrEqual(1 / 510);
  expect(vecAngle(p.normal, inputs[0].normal), "kept normal").toBeLessThan(
    0.001,
  );
  Splats.storePbr(reversed, 0, inputs[1]);
  Splats.load(reversed, 0, s);
  expect(s.center.x, "kept center").toBe(Math.fround(inputs[0].center.x));
  expect(
    Math.abs(s.opacity - inputs[0].opacity),
    "kept opacity",
  ).toBeLessThanOrEqual(1 / 256);
});

test("storeSplat matches the low-level encoders for cov and packed", () => {
  const { data, inputs } = layouts(2000);
  const cov = new ArrayData({ bundles: { cov: Splats.COV }, count: 2000 })
    .bundles.cov;
  const packed = new ArrayData({
    bundles: { packed: Splats.PACKED },
    count: 2000,
  }).bundles.packed;
  inputs.forEach((s, i) => {
    Splats.store(packed, i, s);
    // storeSplat keeps the normal bits: write them first, as encodeCovSplat does
    Splats.encodeCov(cov, i, { ...Splats.makeCovSplat(), normal: s.normal });
    Splats.store(cov, i, s);
  });
  expect(packed.channels.packed.data, "packed").toEqualValues(
    data.bundles.packed.channels.packed.data,
  );
  expect(cov.channels.covA.data, "covA").toEqualValues(
    data.bundles.cov.channels.covA.data,
  );
  expect(cov.channels.covB.data, "covB").toEqualValues(
    data.bundles.cov.channels.covB.data,
  );
});

test("splat access is typed by the bundle", () => {
  const { data } = layouts(1);
  const pbr = Splats.makePbr();
  const s = Splats.makeSplat();
  Splats.loadPbr(data.bundles.ext, 0, pbr);
  // @ts-expect-error packed splats have no PBR
  void (() => Splats.loadPbr(data.bundles.packed, 0, pbr));
  // @ts-expect-error cov splats have no PBR
  void (() => Splats.storePbr(data.bundles.cov, 0, pbr));
  const untyped: ArrayData = data;
  // @ts-expect-error an untyped bundle could be any layout
  void (() => Splats.load(untyped.bundles.ext, 0, s));

  const { bundle } = Splats.get(untyped);
  Splats.load(bundle, 0, s);
  // @ts-expect-error not narrowed yet
  void (() => Splats.loadPbr(bundle, 0, pbr));
  if (Splats.isExt(bundle)) {
    Splats.loadPbr(bundle, 0, pbr);
  }
  const packedData = Splats.make(1, { layout: "packedSplats" });
  Splats.load(packedData.bundles.packedSplats, 0, s);
  // @ts-expect-error the data's splats are packed
  void (() => packedData.bundles.extSplats.channels);
  const plain: ArrayBundle = untyped.bundles.packed;
  expect(Splats.isPacked(plain), "isPacked").toBe(true);
  expect(Splats.isExt(plain), "isExt").toBe(false);
});

test("convertSplats: unchanged when in the layout, converted otherwise, other bundles shared", () => {
  const source = fileSource(1000, true);
  expect(
    Splats.convert(source, { layout: "extSplats" }),
    "data already in the layout",
  ).toBe(source);
  const packed = Splats.convert(source, {
    layout: "packedSplats",
    encoding: { rgbMin: -0.5, rgbMax: 1.5 },
  });
  const encoding = Splats.packedEncodingOf(packed.bundles.packedSplats);
  expect(encoding.rgbMin).toBe(-0.5);
  expect(encoding.lnScaleMin).toBe(Splats.DEFAULT_PACKED_ENCODING.lnScaleMin);
  expect(
    Splats.findLodTree(packed)?.channels.node.data,
    "the tree's array",
  ).toBe(Splats.findLodTree(source)?.channels.node.data);
  // Packed to ext keeps what packed holds: ext's codes are finer
  expect(
    Splats.convert(packed, { layout: "extSplats" }),
    "packed to ext",
  ).toMatchSplats(packed, {
    center: 1e-6,
    ln: 0.01,
    rgb: 2 / 255,
    opacity: 1 / 128,
    degrees: 0.5,
  });
  const named = new ArrayData({ bundles: { scan: Splats.EXT }, count: 10 });
  const renamed = Splats.convert(named, { layout: "extSplats" });
  expect(
    renamed.bundles.extSplats.channels.extA.data,
    "renamed bundle's array",
  ).toBe(named.bundles.scan.channels.extA.data);
});
