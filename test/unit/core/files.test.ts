import { expect, test } from "vitest";
import {
  ArrayData,
  SplatFiles,
  Splats,
  type SplatFormat,
} from "@sparkjsdev/radix/core";
import {
  EXT_DEGREES,
  SMALLEST_THREE_DEGREES,
  fileSource,
  COMPRESSED_BOUNDS,
  RAD_BOUNDS,
} from "./helpers.js";

test("format detection and encodeSplats / decodeSplats", async () => {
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
    expect(SplatFiles.detectFormat(bytes), `${format} detected`).toBe(detected);
    const { splats: loaded } = await SplatFiles.decode(bytes);
    expect(loaded, format).toMatchSplats(
      source,
      format === "compressed-ply"
        ? COMPRESSED_BOUNDS
        : format === "rad"
          ? RAD_BOUNDS
          : {
              center: 2 ** -12,
              ln: 1 / 32 + 2 ** -9,
              rgb: 0.006,
              opacity: 1 / 128,
              degrees: SMALLEST_THREE_DEGREES + EXT_DEGREES,
            },
    );
    // RDX saves every bundle, and the splat formats only the splats and SH
    if (format === "rdx") {
      expect(loaded, `${format} links`).toHaveLinksOf(source);
    } else {
      expect(Object.keys(loaded.bundles), format).toEqual(["extSplats"]);
    }
  }
  expect(
    () => SplatFiles.detectFormat(new Uint8Array([1, 2, 3, 4]), "scene.xyz"),
    "unknown format",
  ).toThrow();
  expect(
    SplatFiles.detectFormat(new Uint8Array([1, 2, 3, 4]), "scene.SPZ?v=1"),
    "extension",
  ).toBe("spz");
});

test("an HTML page in place of a file has an error of its own, whatever its extension", () => {
  for (const page of ["<!DOCTYPE html><html>", "\ufeff\n<html lang='en'>"]) {
    for (const name of ["scene.ply", "scene.spz"]) {
      expect(() =>
        SplatFiles.detectFormat(new TextEncoder().encode(page), name),
      ).toThrow(`Not a splat file but an HTML page: ${name}`);
    }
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

declare module "vitest" {
  // Vitest's own type parameters, which an augmentation must repeat exactly
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > {
    toMatchCovs(expected: ArrayData, relative: number): R;
  }
}

expect.extend({
  toMatchCovs(received: ArrayData, expected: ArrayData, relative: number) {
    const detail = closeCovs(expected, received, relative);
    return {
      pass: detail === undefined,
      message: () => detail ?? "the values match",
    };
  },
});

test("decodeSplats into packedSplats (with an encoding) and covSplats, for every format", async () => {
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
    expect(
      Splats.isPacked(packed.bundles.packedSplats),
      `${format}: packed bundle`,
    ).toBe(true);
    expect(
      JSON.stringify(Splats.packedEncodingOf(packed.bundles.packedSplats)),
      `${format}: encoding`,
    ).toBe(JSON.stringify({ ...encoding, lodOpacity: false }));
    // Half centers (within +-100), colors in 1.5 / 255 steps, log scales in
    // 12 / 254 steps, 8-bit rotations; plus SPZ's, compressed PLY's and RAD's own steps
    expect(packed, `${format} packed`).toMatchSplats(source, {
      center:
        format === "compressed-ply" ? COMPRESSED_BOUNDS.center + 0.04 : 0.04,
      ln: 6 / 254 + (format === "rad" ? RAD_BOUNDS.ln : 1 / 32 + 1e-9),
      rgb: 0.75 / 255 + 0.006,
      opacity: 1 / 255 + 1 / 128,
      degrees: 2.6,
    });
    if (format === "rdx") {
      expect(packed, `${format} links`).toHaveLinksOf(source);
    }
    // The same file as ext and as cov: the codecs' own rounding apart
    const { splats: ext } = await SplatFiles.decode(bytes);
    const { splats: cov } = await SplatFiles.decode(bytes, {
      layout: "covSplats",
    });
    expect(cov, `${format} cov`).toMatchCovs(ext, 0.021);
  }
});

test("packedSplats encoding is optional: defaults, partial fields, the file's own", async () => {
  const source = fileSource(200, false);
  const { splats: plain } = await SplatFiles.decode(
    await SplatFiles.encode(source, "spz"),
    { layout: "packedSplats" },
  );
  expect(
    JSON.stringify(Splats.packedEncodingOf(plain.bundles.packedSplats)),
    "no encoding",
  ).toBe(
    JSON.stringify({ ...Splats.DEFAULT_PACKED_ENCODING, lodOpacity: false }),
  );
  const { splats: partial } = await SplatFiles.decode(
    await SplatFiles.encode(source, "ply"),
    { layout: "packedSplats", encoding: { rgbMax: 2 } },
  );
  expect(
    JSON.stringify(Splats.packedEncodingOf(partial.bundles.packedSplats)),
    "partial",
  ).toBe(
    JSON.stringify({
      ...Splats.DEFAULT_PACKED_ENCODING,
      rgbMax: 2,
      lodOpacity: false,
    }),
  );
  // An RDX of packed splats keeps its encoding unless one is given
  const custom = {
    rgbMin: -1,
    rgbMax: 3,
    lnScaleMin: -9,
    lnScaleMax: 5,
    lodOpacity: false,
  };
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
  expect(
    JSON.stringify(Splats.packedEncodingOf(kept.bundles.packedSplats)),
    "rdx kept",
  ).toBe(JSON.stringify(custom));
  expect(
    JSON.stringify(Splats.packedEncodingOf(overridden.bundles.packedSplats)),
    "rdx overridden",
  ).toBe(JSON.stringify({ ...custom, rgbMin: 0 }));
});
