import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  GpuSortKeys,
  SortKeys,
  WgpuCompact,
  WgpuRadixSort,
  type SortKeyBits,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import { rng } from "../helpers.js";

const BITS: SortKeyBits[] = [16, 24, 32];

test.skipIf(!onWebGPU)(
  "WgpuCompact from a texture key source, then sortIndirect, equals sortKeys",
  async ({ renderer }) => {
    const random = rng(11);
    for (const bits of BITS) {
      const count = 20000;
      const keys = new Uint32Array(count).map(
        () =>
          (random() < 0.3
            ? SortKeys.invalid(bits)
            : Math.floor(random() * 0xff * 2 ** (bits - 8))) >>> 0,
      );
      const data = new ArrayData({ count }).addBundle(
        "sortKeys",
        SortKeys.KEYS,
        { data: { key: new Uint8Array(keys.buffer) } },
      );
      const arrays = GpuArrays.fromData(renderer, data);
      const reader = new GpuArrayReader(SortKeys.KEYS).bind(arrays, "sortKeys");

      const compact = new WgpuCompact({
        renderer,
        key: (i) => GpuSortKeys.unpack(reader.load("key", i)),
      });
      compact.invalid.value = SortKeys.invalid(bits);
      compact.compact(count);
      const sort = new WgpuRadixSort({
        renderer,
        keys: compact.keys,
        values: compact.values,
      });
      sort.sortIndirect(compact.count, { bits });

      const { ordering, visible } = SortKeys.sort({ keys, count, bits });
      const compacted = (await compact.count.read(0, 1))[0];
      const actual = await compact.values.read(0, visible);
      sort.dispose();
      compact.dispose();
      arrays.dispose();
      expect(compacted, `${bits} bits: compacted`).toBe(visible);
      expect(actual, `${bits} bits`).toEqual(ordering.subarray(0, visible));
    }
  },
);
