import {
  SortKeys,
  WgpuBuffer,
  WgpuRadixSort,
  getGpuCaps,
  type SortKeyBits,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import { rng } from "../helpers.js";

const BITS: SortKeyBits[] = [16, 24, 32];

test.skipIf(!onWebGPU)(
  "WgpuRadixSort: stable direct ordering across repeat growth and buffer swaps",
  async ({ renderer }) => {
    const keysBuffer = new WgpuBuffer({ renderer, format: "uint32", count: 1 });
    const values = new WgpuBuffer({ renderer, format: "uint32", count: 1 });
    const sort = new WgpuRadixSort({ renderer, keys: keysBuffer, values });
    try {
      values.upload(new Uint32Array([123]));
      sort.sort(0, { bits: 24 });
      expect((await values.read(0, 1))[0], "after a zero sort").toBe(123);
      const rounds = [
        [24, 2049],
        [24, 2049],
        [16, 8193],
        [32, 137],
        [24, 20000],
      ] as const;
      for (const [bits, count] of rounds) {
        const keys = Uint32Array.from(
          { length: count },
          (_, i) => (((i * 29 + count) % 13) * 2 ** (bits - 4)) >>> 0,
        );
        keysBuffer.ensureCapacity(count);
        values.ensureCapacity(count);
        keysBuffer.upload(keys);
        values.upload(Uint32Array.from({ length: count }, (_, i) => i));
        sort.sort(count, { bits });
        const ordering = SortKeys.sort({ keys, count, bits }).ordering.subarray(
          0,
          count,
        );
        const name = `${bits} bits, ${count} keys`;
        expect(await values.read(0, count), name).toEqual(ordering);
        expect(await keysBuffer.read(0, count), name).toEqual(
          ordering.map((i) => keys[i]),
        );
      }
    } finally {
      sort.dispose();
      keysBuffer.dispose();
      values.dispose();
    }
  },
);

test.skipIf(!onWebGPU)(
  "WgpuRadixSort equals sortKeys: 16/24/32 bits, every tier, counts 0, 1, block edges, large",
  async ({ renderer }) => {
    const random = rng(7);
    const tiers = getGpuCaps(renderer).subgroups
      ? (["portable", "subgroup"] as const)
      : (["portable"] as const);
    for (const tier of tiers) {
      for (const bits of BITS) {
        for (const count of [0, 1, 4095, 4096, 4097, 70000]) {
          const keys = new Uint32Array(Math.max(count, 1)).map(
            () => Math.floor(random() * 2 ** bits) >>> 0,
          );
          const keyBuffer = new WgpuBuffer({
            renderer,
            format: "uint32",
            count: Math.max(count, 1),
          });
          const valueBuffer = new WgpuBuffer({
            renderer,
            format: "uint32",
            count: Math.max(count, 1),
          });
          keyBuffer.upload(keys);
          valueBuffer.upload(
            new Uint32Array(Math.max(count, 1)).map((_, i) => i),
          );
          const sort = new WgpuRadixSort({
            renderer,
            keys: keyBuffer,
            values: valueBuffer,
            tier,
          });
          try {
            sort.sort(count, { bits });

            const expected = SortKeys.sort({
              keys,
              count,
              bits,
            }).ordering.subarray(0, count);
            const actual =
              count > 0 ? await valueBuffer.read(0, count) : new Uint32Array(0);
            expect(actual, `${tier} ${bits} bits, ${count} keys`).toEqual(
              expected,
            );
          } finally {
            sort.dispose();
            keyBuffer.dispose();
            valueBuffer.dispose();
          }
        }
      }
    }
  },
  30_000,
);
