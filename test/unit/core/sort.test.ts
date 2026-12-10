import { expect, test } from "vitest";
import { ArrayData, SortKeys, type SortKeyBits } from "@sparkjsdev/radix/core";
import { random } from "./helpers.js";

test("sort keys: monotonic back to front, invalid last, every width", () => {
  const distances = [
    0, 1e-12, 1e-6, 0.001, 0.5, 1, 1.0001, 2, 100, 1e6, 1e12, 3e38,
  ];
  for (const bits of [16, 24, 32] as SortKeyBits[]) {
    const keys = distances.map((d) => SortKeys.compute(d, bits));
    for (let i = 1; i < keys.length; i += 1) {
      expect(
        keys[i],
        `${bits} bits: key of ${distances[i]} against the key of ${distances[i - 1]}`,
      ).toBeLessThanOrEqual(keys[i - 1]);
    }
    expect(
      Math.max(...keys),
      `${bits} bits: valid keys stay below the invalid digit`,
    ).toBeLessThan(SortKeys.validMax(bits) + 1);
    for (const d of [Infinity, NaN, -Infinity]) {
      expect(SortKeys.compute(d, bits), `${bits} bits: key of ${d}`).toBe(
        SortKeys.invalid(bits),
      );
    }
  }
  expect(SortKeys.compute(1, 32), "32-bit key of 1").toBe(
    (0xffffffff ^ 0x3f800000) >>> 0,
  );
});

test("sortKeys: stable, invalid last, the same order at every width", () => {
  const count = 20000;
  const distances = Array.from({ length: count }, (_, i) =>
    i % 97 === 0 ? Infinity : Math.round(random() * 1000) / 10,
  );
  const expected = distances
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => Number.isFinite(d))
    .sort((a, b) => b.d - a.d || a.i - b.i)
    .map(({ i }) => i);
  for (const bits of [16, 24, 32] as SortKeyBits[]) {
    const keys = new Uint32Array(
      distances.map((d) => SortKeys.compute(d, bits)),
    );
    const { ordering, visible } = SortKeys.sort({ keys, count, bits });
    expect(visible, `${bits} bits: visible splats`).toBe(expected.length);
    expect(ordering.subarray(0, visible), `${bits} bits`).toEqualValues(
      expected,
    );
    expect(
      ordering.subarray(visible).every((i) => !Number.isFinite(distances[i])),
      `${bits} bits: only invalid splats after the visible ones`,
    ).toBe(true);
  }
  expect(ArrayData.INDICES.packing).toBe(4);
  expect(ArrayData.INDICES.channels.index).toBe("uint32");
});
