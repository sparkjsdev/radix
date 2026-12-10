import {
  ArrayData,
  Splats,
  defineBundle,
  type ArrayBundle,
  type SplatBundle,
} from "@sparkjsdev/radix/core";
import {
  check,
  random,
  compare,
  randomSplat,
  vecAngle,
  INDICES,
  N,
  closeSplats,
  fileSource,
} from "./helpers.js";

check(
  "getSplats / findSplats: by name, then standard names, then channel names and formats",
  () => {
    const data = new ArrayData({
      bundles: {
        order: INDICES,
        fake: defineBundle({ extA: "uint32x2", extB: "uint32x4" }),
        scan: Splats.COV,
      },
      count: 1,
    });
    const found = Splats.get(data);
    if (
      found.name !== "scan" ||
      found.layout !== "covSplats" ||
      !Splats.isCov(found.bundle) ||
      Splats.isExt(found.bundle)
    ) {
      return `${found.name} ${found.layout}`;
    }
    const both = new ArrayData({
      bundles: { other: Splats.EXT, packedSplats: Splats.PACKED },
      count: 1,
    });
    if (
      Splats.get(both).name !== "packedSplats" ||
      Splats.get(both, "other").layout !== "extSplats" ||
      Splats.find(both, "nope") !== undefined
    ) {
      return "standard name or explicit name not preferred";
    }
    const none = new ArrayData({ bundles: { order: INDICES }, count: 1 });
    try {
      Splats.get(none);
      return "getSplats without splats did not throw";
    } catch {
      return Splats.find(none) === undefined
        ? undefined
        : "findSplats found splats in none";
    }
  },
);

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

check("loadCenter agrees with loadSplat for every layout", () => {
  const { data } = layouts(1000);
  const s = Splats.makeSplat();
  const center = { x: 0, y: 0, z: 0 };
  for (const [layout, bundle] of Object.entries(data.bundles) as [
    string,
    SplatBundle,
  ][]) {
    for (let i = 0; i < 1000; i += 1) {
      Splats.load(bundle, i, s);
      Splats.loadCenter(bundle, i, center);
      if (center.x !== s.center.x || center.z !== s.center.z) {
        return `${layout} center ${i}`;
      }
    }
  }
  return undefined;
});

check(
  "storeSplat and storePbr keep each other's bits; together they match encodeExtSplat",
  () => {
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
      const mismatch =
        compare(split.channels[label].data, bundle.channels[label].data) ??
        compare(reversed.channels[label].data, bundle.channels[label].data);
      if (mismatch) {
        return `${label} ${mismatch}`;
      }
    }

    // Overwriting one half leaves the other
    const p = Splats.makePbr();
    const s = Splats.makeSplat();
    Splats.store(split, 0, inputs[1]);
    Splats.loadPbr(split, 0, p);
    const pbrKept =
      Math.abs(p.metallic - inputs[0].metallic) <= 1 / 510 &&
      vecAngle(p.normal, inputs[0].normal) < 0.001;
    Splats.storePbr(reversed, 0, inputs[1]);
    Splats.load(reversed, 0, s);
    const splatKept =
      s.center.x === Math.fround(inputs[0].center.x) &&
      Math.abs(s.opacity - inputs[0].opacity) <= 1 / 256;
    return pbrKept && splatKept
      ? undefined
      : `pbr kept ${pbrKept}, splat kept ${splatKept}`;
  },
);

check("storeSplat matches the low-level encoders for cov and packed", () => {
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
  return (
    compare(
      packed.channels.packed.data,
      data.bundles.packed.channels.packed.data,
    ) ??
    compare(cov.channels.covA.data, data.bundles.cov.channels.covA.data) ??
    compare(cov.channels.covB.data, data.bundles.cov.channels.covB.data)
  );
});

check("splat access is typed by the bundle", () => {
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
  return Splats.isPacked(plain) && !Splats.isExt(plain)
    ? undefined
    : "guards wrong";
});

check(
  "convertSplats: unchanged when in the layout, converted otherwise, other bundles shared",
  () => {
    const source = fileSource(1000, true);
    if (Splats.convert(source, { layout: "extSplats" }) !== source) {
      return "data already in the layout was converted";
    }
    const packed = Splats.convert(source, {
      layout: "packedSplats",
      encoding: { rgbMin: -0.5, rgbMax: 1.5 },
    });
    const encoding = Splats.packedEncodingOf(packed.bundles.packedSplats);
    if (
      encoding.rgbMin !== -0.5 ||
      encoding.lnScaleMin !== Splats.DEFAULT_PACKED_ENCODING.lnScaleMin ||
      Splats.findLodTree(packed)?.channels.node.data !==
        Splats.findLodTree(source)?.channels.node.data
    ) {
      return "encoding, or the tree not shared";
    }
    // Packed to ext keeps what packed holds: ext's codes are finer
    const lost = closeSplats(
      packed,
      Splats.convert(packed, { layout: "extSplats" }),
      { center: 1e-6, ln: 0.01, rgb: 2 / 255, opacity: 1 / 128, degrees: 0.5 },
    );
    if (lost) {
      return `packed to ext: ${lost}`;
    }
    const named = new ArrayData({ bundles: { scan: Splats.EXT }, count: 10 });
    const renamed = Splats.convert(named, { layout: "extSplats" });
    return renamed.bundles.extSplats.channels.extA.data ===
      named.bundles.scan.channels.extA.data
      ? undefined
      : "renaming copied the arrays";
  },
);
