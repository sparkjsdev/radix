import { expect, test } from "vitest";
import {
  Axes,
  Sh,
  ShPalette,
  SplatMath,
  Splats,
  type Quat,
  type Vec3,
} from "@sparkjsdev/radix/core";
import {
  random,
  compare,
  randomUnit,
  randomQuat,
  fileSource,
  shValues,
} from "./helpers.js";

test("Axes: all 16 x 16 systems: round trips, SH seen from the converted direction, quaternion and scales against M S M^T", () => {
  const cov = (scales: Vec3, q: Quat) =>
    SplatMath.covFromScaleQuat(scales, q, {
      xx: 0,
      yy: 0,
      zz: 0,
      xy: 0,
      xz: 0,
      yz: 0,
    });
  let [worstSh, worstCov] = [0, 0];
  let [shAt, covAt] = ["", ""];
  for (const from of Axes.SYSTEMS) {
    for (const to of Axes.SYSTEMS) {
      const [c, back] = [Axes.converter(from, to), Axes.converter(to, from)];
      for (let t = 0; t < 4; t += 1) {
        const values = Float32Array.from(
          { length: Sh.VALUES },
          () => random() - 0.5,
        );
        const converted = c.sh(Float32Array.from(values), 4);
        const dir = randomUnit();
        const [seen, seenAfter] = [
          Sh.evaluate(values, dir, 4),
          Sh.evaluate(converted, c.vec({ ...dir }), 4),
        ];
        const roundTrip = back.sh(Float32Array.from(converted), 4);
        const q = randomQuat();
        const scales = {
          x: 0.5 + random(),
          y: 1 + random(),
          z: 2 + random(),
        };
        const [expected, actual] = [
          c.cov(cov(scales, q)),
          cov(c.scales({ ...scales }), c.quat({ ...q })),
        ];
        const covError = Math.max(
          ...(["xx", "yy", "zz", "xy", "xz", "yz"] as const).map((k) =>
            Math.abs(expected[k] - actual[k]),
          ),
        );
        const shError = Math.max(
          ...seen.map((v, k) => Math.abs(v - seenAfter[k])),
          ...roundTrip.map((v, k) => Math.abs(v - values[k])),
        );
        if (shError > worstSh) {
          [worstSh, shAt] = [shError, `${from} -> ${to}`];
        }
        if (covError > worstCov) {
          [worstCov, covAt] = [covError, `${from} -> ${to}`];
        }
      }
    }
  }
  expect(worstSh, `SH error at ${shAt}`).toBeLessThanOrEqual(1e-6);
  expect(worstCov, `covariance error at ${covAt}`).toBeLessThanOrEqual(1e-9);
  // Flips change signs only: coefficients copy exactly
  const flipped = Axes.converter("RUB", "RDF").sh(
    Float32Array.from({ length: Sh.VALUES }, (_, v) => v + 1),
    4,
  );
  expect(flipped.map(Math.abs), "RUB -> RDF magnitudes").toEqualValues(
    Array.from(flipped, (_, k) => k + 1),
  );
});

test("Axes.convert on ext, cov and packed tables (per-splat SH, a palette) agrees with converting splats one at a time", () => {
  for (const layout of ["extSplats", "covSplats", "packedSplats"] as const) {
    const source = fileSource(200, false);
    Sh.add(source, "ext", 3);
    const encode = Sh.encoder(source);
    shValues(200, 3).forEach((c, i) => encode(i, c));
    const data = Splats.convert(source, { layout });
    data.meta.coordinateSystem = "RUB";
    const before = data.clone();
    const palette = ShPalette.create({ codec: "packed", degree: 2, size: 8 });
    shValues(8, 2).forEach((c, n) => palette.set(n, c));
    const entries = Array.from({ length: 8 }, (_, n) => palette.get(n));
    Axes.convert(data, "RFU", { shPalette: palette });
    const c = Axes.converter("RUB", "RFU");
    const [bundle, beforeBundle] = [
      Splats.get(data).bundle,
      Splats.get(before).bundle,
    ];
    // One splat at a time into a copy, word for word against the table's
    const one = before.clone();
    const oneBundle = Splats.get(one).bundle;
    const [decodeOne, encodeOne] = [
      Splats.decoder(beforeBundle),
      Splats.encoder(oneBundle),
    ];
    const [shAfter, shBefore] = [Sh.decoder(data), Sh.decoder(before)];
    const [a, b, coeffs] = [
      new Float32Array(Sh.VALUES),
      new Float32Array(Sh.VALUES),
      new Float32Array(Sh.VALUES),
    ];
    let failure: string | undefined;
    for (let i = 0; i < data.count; i += 1) {
      if (Splats.isCov(bundle)) {
        const [x, y] = [
          Splats.decodeCov(bundle, i, Splats.makeCovSplat()),
          Splats.decodeCov(
            beforeBundle as typeof bundle,
            i,
            Splats.makeCovSplat(),
          ),
        ];
        c.vec(y.center);
        c.cov(y.cov);
        if (
          JSON.stringify(x.center) !== JSON.stringify(y.center) ||
          Math.abs(x.cov.xy - y.cov.xy) >
            1e-3 * Math.max(x.cov.xx, x.cov.yy, x.cov.zz)
        ) {
          failure ??= `splat ${i}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`;
        }
      } else {
        encodeOne(i, c.splat(decodeOne(i, Splats.makeExtSplat())));
        const [channels, oneChannels] = [
          bundle.channels as Record<string, { data: Uint32Array }>,
          oneBundle.channels as Record<string, { data: Uint32Array }>,
        ];
        for (const label of Object.keys(channels)) {
          const error = compare(
            channels[label].data.subarray(i * 4, i * 4 + 4),
            oneChannels[label].data.subarray(i * 4, i * 4 + 4),
          );
          if (error) {
            failure ??= `splat ${i} ${label}: ${error}`;
          }
        }
      }
      shAfter(i, a);
      const expected = c.sh(shBefore(i, b), 3);
      // ext's shared exponent: within 2^-8 of each coefficient's largest channel
      const largest = (k: number) =>
        Math.max(
          ...[0, 1, 2].map((ch) =>
            Math.abs(expected[Math.floor(k / 3) * 3 + ch]),
          ),
        );
      const bad = a.findIndex(
        (v, k) =>
          k < 45 && Math.abs(v - expected[k]) > 2 ** -8 * largest(k) + 2 ** -14,
      );
      if (bad >= 0) {
        failure ??= `splat ${i}: SH value ${bad}: ${a[bad]} vs ${expected[bad]}`;
      }
    }
    expect(failure, layout).toBeUndefined();
    for (let n = 0; n < 8; n += 1) {
      const expected = c.sh(entries[n], 2);
      palette.get(n, coeffs);
      // packed: sint8 codes over each band's scale (rounded up a 16th of an octave)
      const largest = Math.max(...expected.slice(0, 24).map(Math.abs));
      expect(
        coeffs.slice(0, 24),
        `${layout}: palette entry ${n}`,
      ).toBeCloseToValues(expected.slice(0, 24), largest / 100 + 1e-4);
    }
    expect(data.meta.coordinateSystem, `${layout}: meta`).toBe("RFU");
  }
});
