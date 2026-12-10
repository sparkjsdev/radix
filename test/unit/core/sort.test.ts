import { ArrayData, SortKeys, type SortKeyBits } from "@sparkjsdev/radix/core";
import { check, random, compare } from "./helpers.js";

check("sort keys: monotonic back to front, invalid last, every width", () => {
  const distances = [
    0, 1e-12, 1e-6, 0.001, 0.5, 1, 1.0001, 2, 100, 1e6, 1e12, 3e38,
  ];
  for (const bits of [16, 24, 32] as SortKeyBits[]) {
    const keys = distances.map((d) => SortKeys.compute(d, bits));
    for (let i = 1; i < keys.length; i += 1) {
      if (keys[i] > keys[i - 1]) {
        return `${bits} bits: key of ${distances[i]} above the key of ${distances[i - 1]}`;
      }
    }
    if (
      keys.some((key) => key >= SortKeys.validMax(bits) + 1) ||
      [Infinity, NaN, -Infinity].some(
        (d) => SortKeys.compute(d, bits) !== SortKeys.invalid(bits),
      )
    ) {
      return `${bits} bits: valid keys must stay below the invalid digit, non-finite give the mask`;
    }
  }
  return SortKeys.compute(1, 32) !== (0xffffffff ^ 0x3f800000) >>> 0
    ? "32-bit key of 1"
    : undefined;
});

check("sortKeys: stable, invalid last, the same order at every width", () => {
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
    if (visible !== expected.length) {
      return `${bits} bits: ${visible} visible, expected ${expected.length}`;
    }
    const mismatch = compare(ordering.subarray(0, visible), expected);
    if (mismatch) {
      return `${bits} bits: ${mismatch}`;
    }
    if (
      !ordering.subarray(visible).every((i) => !Number.isFinite(distances[i]))
    ) {
      return `${bits} bits: a valid splat after the invalid ones`;
    }
  }
  return ArrayData.INDICES.packing === 4 &&
    ArrayData.INDICES.channels.index === "uint32"
    ? undefined
    : "ArrayData.INDICES";
});
