import {
  ArrayData,
  GpuArrays,
  SortKeys,
  WgpuSplatSorter,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import {
  collectionOf,
  makeSplats,
  project,
  randomSplats,
  readSortKeys,
  setCamera,
  splatData,
  stereoEyes,
} from "../helpers.js";

const scene = randomSplats(3000, 3);

test.skipIf(!onWebGPU)(
  "WgpuSplatSorter: indirect count and stable indices across growth, culling and zero",
  async ({ renderer }) => {
    const sorter = new WgpuSplatSorter(renderer);
    const rounds = [
      [24, 2049],
      [24, 2049],
      [16, 8193],
      [32, 137],
      [24, 20000],
      [32, 17],
      [16, 0],
    ] as const;
    try {
      for (const [bits, count] of rounds) {
        const keys = Uint32Array.from(
          { length: Math.max(count, 1) },
          (_, i) =>
            (i % 7 === 0 || count === 17
              ? SortKeys.invalid(bits)
              : ((i * 17 + count) % 11) * 2 ** (bits - 4)) >>> 0,
        );
        const data = new ArrayData({ count: keys.length }).addBundle(
          "sortKeys",
          SortKeys.KEYS,
          { data: { key: new Uint8Array(keys.buffer) } },
        );
        const arrays = GpuArrays.fromData(renderer, data);
        try {
          sorter.sort(arrays, count, bits);
          const { ordering, visible } = SortKeys.sort({ keys, count, bits });
          const name = `${bits} bits, ${count} keys`;
          expect(await sorter.readCount(), name).toBe(visible);
          const quads = WgpuSplatSorter.QUADS_PER_INSTANCE;
          expect([...(await sorter.indirect.read(0, 5))], name).toEqual([
            quads * 6,
            Math.ceil(visible / quads),
            0,
            0,
            0,
          ]);
          if (visible > 0) {
            expect(await sorter.values.read(0, visible), name).toEqual(
              ordering.subarray(0, visible),
            );
          }
        } finally {
          arrays.dispose();
        }
      }
    } finally {
      sorter.dispose();
    }
  },
);

test.skipIf(!onWebGPU)(
  "WgpuSplatSorter: the order of sortKeys on the read-back keys",
  async ({ renderer }) => {
    const [cam0] = stereoEyes(renderer);
    const splats = GpuArrays.fromData(renderer, splatData(scene));
    const splatRenderer = makeSplats(renderer, {
      method: "htgs",
      sortBits: 24,
    });
    setCamera(renderer, [cam0]);
    const projected = project(renderer, splatRenderer, collectionOf(splats), {
      cullKeys: true,
    });
    const sorter = new WgpuSplatSorter(renderer);
    try {
      sorter.sort(projected, projected.count, splatRenderer.sortBits);

      const keys = await readSortKeys(projected);
      const { ordering, visible } = SortKeys.sort({
        keys,
        count: keys.length,
        bits: 24,
      });
      const count = await sorter.readCount();
      const values = await sorter.values.read(0, Math.max(1, count));
      const args = await sorter.indirect.read(0, 5);
      const quads = WgpuSplatSorter.QUADS_PER_INSTANCE;
      expect(count).toBe(visible);
      expect([...args], "drawIndexedIndirect arguments").toEqual([
        6 * quads,
        Math.ceil(visible / quads),
        0,
        0,
        0,
      ]);
      expect(values.subarray(0, visible)).toEqual(
        ordering.subarray(0, visible),
      );
    } finally {
      [sorter, projected, splatRenderer, splats].forEach((x) => x.dispose());
    }
  },
);
