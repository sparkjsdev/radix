import {
  ArrayData,
  SplatFiles,
  Splats,
  type PackedEncoding,
  type SplatFormat,
} from "@sparkjsdev/radix/core";
import {
  check,
  EXT_DEGREES,
  SMALLEST_THREE_DEGREES,
  closeSplats,
  fileSource,
  sameTree,
  COMPRESSED_BOUNDS,
} from "./helpers.js";

check("format detection and encodeSplats / decodeSplats", async () => {
  const source = fileSource(500, true);
  for (const format of [
    "ply",
    "compressed-ply",
    "spz",
    "rad",
    "rdx",
  ] as SplatFormat[]) {
    // sort: false keeps compressed PLY in table order (others ignore it)
    const bytes = await SplatFiles.encode(source, format, { sort: false });
    const detected = format === "compressed-ply" ? "ply" : format;
    if (SplatFiles.detectFormat(bytes) !== detected) {
      return `${format} detected as ${SplatFiles.detectFormat(bytes)}`;
    }
    const { splats: loaded } = await SplatFiles.decode(bytes);
    const mismatch = closeSplats(
      source,
      loaded,
      format === "compressed-ply"
        ? COMPRESSED_BOUNDS
        : {
            center: 2 ** -12,
            ln: 1 / 32 + 2 ** -9,
            rgb: 0.006,
            opacity: 1 / 128,
            degrees: SMALLEST_THREE_DEGREES + EXT_DEGREES,
          },
    );
    if (mismatch) {
      return `${format}: ${mismatch}`;
    }
    if ((format === "rad" || format === "rdx") && sameTree(source, loaded)) {
      return `${format} tree`;
    }
  }
  try {
    SplatFiles.detectFormat(new Uint8Array([1, 2, 3, 4]), "scene.xyz");
    return "unknown format accepted";
  } catch {
    return SplatFiles.detectFormat(
      new Uint8Array([1, 2, 3, 4]),
      "scene.SPZ?v=1",
    ) === "spz"
      ? undefined
      : "extension";
  }
});

// Covariances of two loads of the same splats agree to a given share of the trace
function closeCovs(a: ArrayData, b: ArrayData, relative: number) {
  const [fa, fb] = [Splats.get(a).bundle, Splats.get(b).bundle];
  const [sa, sb] = [Splats.makeSplat(), Splats.makeSplat()];
  const [ca, cb] = [Splats.makeCovSplat(), Splats.makeCovSplat()];
  for (let i = 0; i < a.count; i += 1) {
    Splats.toCov(Splats.load(fa, i, sa), ca);
    Splats.toCov(Splats.load(fb, i, sb), cb);
    const scale = ca.cov.xx + ca.cov.yy + ca.cov.zz;
    for (const key of ["xx", "yy", "zz", "xy", "xz", "yz"] as const) {
      if (Math.abs(ca.cov[key] - cb.cov[key]) > scale * relative) {
        return `splat ${i} cov ${key}: ${ca.cov[key]} vs ${cb.cov[key]}`;
      }
    }
  }
  return undefined;
}

check(
  "decodeSplats into packedSplats (with an encoding) and covSplats, for every format",
  async () => {
    const source = fileSource(500, true);
    const encoding = {
      rgbMin: -0.25,
      rgbMax: 1.25,
      lnScaleMin: -8,
      lnScaleMax: 4,
    };
    for (const format of [
      "ply",
      "compressed-ply",
      "spz",
      "rad",
      "rdx",
    ] as SplatFormat[]) {
      const bytes = await SplatFiles.encode(source, format, { sort: false });
      const { splats: packed } = await SplatFiles.decode(bytes, {
        layout: "packedSplats",
        encoding,
      });
      if (
        !Splats.isPacked(packed.bundles.packedSplats) ||
        JSON.stringify(Splats.packedEncodingOf(packed.bundles.packedSplats)) !==
          JSON.stringify(encoding)
      ) {
        return `${format}: packed bundle or encoding`;
      }
      // Half centers (within +-100), colors in 1.5 / 255 steps, log scales in
      // 12 / 254 steps, 8-bit rotations; plus SPZ's and compressed PLY's own steps
      const mismatch = closeSplats(source, packed, {
        center:
          format === "compressed-ply" ? COMPRESSED_BOUNDS.center + 0.04 : 0.04,
        ln: 6 / 254 + 1 / 32 + 1e-9,
        rgb: 0.75 / 255 + 0.006,
        opacity: 1 / 255 + 1 / 128,
        degrees: 2.6,
      });
      if (mismatch) {
        return `${format} packed: ${mismatch}`;
      }
      if ((format === "rad" || format === "rdx") && sameTree(source, packed)) {
        return `${format} tree`;
      }
      // The same file as ext and as cov: the codecs' own rounding apart
      const covMismatch = closeCovs(
        (await SplatFiles.decode(bytes)).splats,
        (await SplatFiles.decode(bytes, { layout: "covSplats" })).splats,
        0.021,
      );
      if (covMismatch) {
        return `${format} cov: ${covMismatch}`;
      }
    }
    return undefined;
  },
);

check(
  "packedSplats encoding is optional: defaults, partial fields, the file's own",
  async () => {
    const source = fileSource(200, false);
    const same = (a: PackedEncoding, b: PackedEncoding) =>
      JSON.stringify(a) === JSON.stringify(b);
    const { splats: plain } = await SplatFiles.decode(
      await SplatFiles.encode(source, "spz"),
      { layout: "packedSplats" },
    );
    if (
      !same(
        Splats.packedEncodingOf(plain.bundles.packedSplats),
        Splats.DEFAULT_PACKED_ENCODING,
      )
    ) {
      return `no encoding: ${JSON.stringify(plain.bundles.packedSplats.meta.encoding)}`;
    }
    const { splats: partial } = await SplatFiles.decode(
      await SplatFiles.encode(source, "ply"),
      { layout: "packedSplats", encoding: { rgbMax: 2 } },
    );
    if (
      !same(Splats.packedEncodingOf(partial.bundles.packedSplats), {
        ...Splats.DEFAULT_PACKED_ENCODING,
        rgbMax: 2,
      })
    ) {
      return `partial: ${JSON.stringify(partial.bundles.packedSplats.meta.encoding)}`;
    }
    // An RDX of packed splats keeps its encoding unless one is given
    const custom = { rgbMin: -1, rgbMax: 3, lnScaleMin: -9, lnScaleMax: 5 };
    const rdx = await SplatFiles.encode(
      Splats.convert(source, { layout: "packedSplats", encoding: custom }),
      "rdx",
    );
    const { splats: kept } = await SplatFiles.decode(rdx, {
      layout: "packedSplats",
    });
    const { splats: overridden } = await SplatFiles.decode(rdx, {
      layout: "packedSplats",
      encoding: { rgbMin: 0 },
    });
    return same(Splats.packedEncodingOf(kept.bundles.packedSplats), custom) &&
      same(Splats.packedEncodingOf(overridden.bundles.packedSplats), {
        ...custom,
        rgbMin: 0,
      })
      ? undefined
      : `rdx: ${JSON.stringify(kept.bundles.packedSplats.meta.encoding)}, ${JSON.stringify(overridden.bundles.packedSplats.meta.encoding)}`;
  },
);
