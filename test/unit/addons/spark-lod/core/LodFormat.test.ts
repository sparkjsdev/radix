import { expect, test } from "vitest";
import { Sh, ShPalette, Splats, type ArrayData } from "@sparkjsdev/radix/core";
import { LodFormats } from "../../../../../addons/spark-lod/core/LodFormat.js";
import { rng, treeSource } from "../helpers.js";

function withSh(count: number, degree: 1 | 2 | 3) {
  const random = rng(degree);
  const data = treeSource(count) as ArrayData;
  Sh.add(data, "ext", degree);
  const encode = Sh.encoder(data);
  const values = Array.from({ length: count }, () =>
    Float32Array.from({ length: Sh.VALUES }, (_, k) =>
      k < Sh.COEFFICIENTS[degree] * 3 ? random() - 0.5 : 0,
    ),
  );
  values.forEach((coeffs, i) => encode(i, coeffs));
  return { data, values };
}

test("LodFormats.fit: the pool's layout and encoding, SH padded or cut to its degree, in its codec, or none", () => {
  const count = 300;
  const { data, values } = withSh(count, 2);
  const s = Splats.makeSplat();

  // Already in the format: the same table
  const same = LodFormats.fit(data, {
    layout: "extSplats",
    sh: { codec: "ext", degree: 2, palette: false },
  });
  expect(same).toBe(data);
  // In the format's layout with other SH: a table of its own over the same
  // splats, and the one given keeps its bundles, for a source that keeps it
  const kept = Object.keys(data.bundles);
  const shWords = data.bundles.extSh.channels.extShA.data.slice();
  for (const sh of [
    false,
    { codec: "ext", degree: 1, palette: false },
    { codec: "ext", degree: 2, palette: true },
  ] as const) {
    const other = LodFormats.fit(data, { layout: "extSplats", sh });
    expect(other).not.toBe(data);
    expect(other.bundles.extSplats.channels.extA.data).toBe(
      data.bundles.extSplats.channels.extA.data,
    );
    expect(Sh.find(other.bundles)?.degree).toBe(
      sh && !sh.palette ? sh.degree : undefined,
    );
    expect(Object.keys(data.bundles)).toEqual(kept);
    expect(data.bundles.extSh.channels.extShA.data).toEqual(shWords);
  }

  for (const [codec, degree, bound] of [
    ["ext", 3, 1e-6],
    ["ext", 1, 1e-6],
    ["packed", 3, 0.02],
    ["packed", 2, 0.02],
  ] as const) {
    const fitted = LodFormats.fit(withSh(count, 2).data, {
      layout: "extSplats",
      sh: { codec, degree, palette: false },
    });
    const found = Sh.find(fitted.bundles)!;
    expect([found.codec, found.degree]).toEqual([codec, degree]);
    const decode = Sh.decoder(fitted);
    const out = new Float32Array(Sh.VALUES);
    const kept = Sh.COEFFICIENTS[Math.min(degree, 2)] * 3;
    for (const i of [0, 7, count - 1]) {
      decode(i, out);
      for (let k = 0; k < Sh.COEFFICIENTS[degree] * 3; k += 1) {
        const expected = k < kept ? values[i][k] : 0;
        expect(
          Math.abs(out[k] - expected),
          `${codec} degree ${degree}: value ${k} of splat ${i}`,
        ).toBeLessThanOrEqual(k < kept ? Math.max(bound, 2e-3) : 0);
      }
    }
  }

  // No SH in the file: zeros in the pool's bundle
  const bare = LodFormats.fit(treeSource(count), {
    layout: "extSplats",
    sh: { codec: "ext", degree: 1, palette: false },
  });
  const zeros = Sh.decoder(bare)(5, new Float32Array(Sh.VALUES));
  expect(Math.max(...zeros)).toBe(0);

  // No SH in the pool, and packed splats with its encoding
  const encoding = {
    ...Splats.DEFAULT_PACKED_ENCODING,
    rgbMin: -0.1,
    rgbMax: 1.2,
    lodOpacity: true,
  };
  const packed = LodFormats.fit(withSh(count, 2).data, {
    layout: "packedSplats",
    encoding,
    sh: false,
  });
  expect(Object.keys(packed.bundles).sort()).toEqual([
    "lodTree",
    "packedSplats",
  ]);
  expect(Splats.packedEncodingOf(Splats.get(packed).bundle as never)).toEqual(
    encoding,
  );
  expect(Splats.load(Splats.get(packed).bundle, 0, s).opacity).toBeGreaterThan(
    1,
  );

  expect(LodFormats.bytesPerSplat({ layout: "extSplats", sh: false })).toBe(32);
  expect(
    LodFormats.bytesPerSplat({ layout: "packedSplats", encoding, sh: false }),
  ).toBe(16);
  expect(
    LodFormats.bytesPerSplat({
      layout: "extSplats",
      sh: { codec: "ext", degree: 3, palette: false },
    }),
  ).toBe(32 + 4 * 16);
  expect(
    Object.keys(
      LodFormats.bundles({
        layout: "packedSplats",
        sh: { codec: "ext", degree: 1, palette: true },
      }),
    ),
  ).toEqual(["packedSplats", "shLabel"]);
});

test("LodFormats.fit with clustered SH: labels for a palette pool, SH per splat given the palette", () => {
  const count = 200;
  const palette = ShPalette.create({ codec: "ext", degree: 2, size: 9 });
  const random = rng(3);
  const entries = Array.from({ length: 9 }, () =>
    Float32Array.from({ length: Sh.VALUES }, (_, k) =>
      k < Sh.COEFFICIENTS[2] * 3 ? random() - 0.5 : 0,
    ),
  );
  entries.forEach((coeffs, n) => palette.set(n, coeffs));
  const labeled = () => {
    const data = treeSource(count) as ArrayData;
    const labels = data.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
      .label.data as Uint16Array;
    labels.forEach((_, i) => (labels[i] = i % 9));
    return data;
  };

  const kept = LodFormats.fit(labeled(), {
    layout: "extSplats",
    sh: { codec: "ext", degree: 2, palette: true },
  });
  expect(kept.bundles.shLabel.channels.label.data[11]).toBe(2);
  expect(Sh.find(kept.bundles)).toBeUndefined();
  // A file with SH per splat has no labels to keep
  const unlabeled = LodFormats.fit(withSh(count, 1).data, {
    layout: "extSplats",
    sh: { codec: "ext", degree: 2, palette: true },
  });
  expect(Sh.find(unlabeled.bundles)).toBeUndefined();
  expect(unlabeled.bundles.shLabel.channels.label.data[11]).toBe(0);

  const expanded = LodFormats.fit(
    labeled(),
    { layout: "extSplats", sh: { codec: "ext", degree: 3, palette: false } },
    palette,
  );
  expect(expanded.bundles.shLabel).toBeUndefined();
  expect(Sh.find(expanded.bundles)?.degree).toBe(3);
  const out = Sh.decoder(expanded)(11, new Float32Array(Sh.VALUES));
  // Encoded twice, in the palette and per splat
  for (let k = 0; k < Sh.VALUES; k += 1) {
    expect(Math.abs(out[k] - entries[2][k])).toBeLessThanOrEqual(2e-3);
  }
  // Without the palette the labels say nothing
  const dropped = LodFormats.fit(labeled(), {
    layout: "extSplats",
    sh: { codec: "ext", degree: 1, palette: false },
  });
  expect(dropped.bundles.shLabel).toBeUndefined();
  expect(
    Math.max(...Sh.decoder(dropped)(11, new Float32Array(Sh.VALUES))),
  ).toBe(0);
});
