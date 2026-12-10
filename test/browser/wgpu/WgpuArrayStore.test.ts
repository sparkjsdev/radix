import {
  GpuArrays,
  TSL,
  WgpuArrayStore,
  WgpuCompute,
  defineBundle,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";

const { If, uint, uniform, uvec4 } = TSL;

test.skipIf(!onWebGPU)(
  "WgpuArrayStore scatter: reversed order, packed texels, rebinding after swap",
  async ({ renderer }) => {
    const def = defineBundle({ v: "uint32x4" });
    const packed = defineBundle({ v: "uint32" }, { packing: 4 });
    const a = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 5000,
      storage: true,
    });
    const b = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 5000,
      storage: true,
    });
    const p = new GpuArrays({
      renderer,
      bundles: { b: packed },
      capacity: 5000,
      storage: true,
    });
    const store = new WgpuArrayStore(def).bind(a, "b");
    const packedStore = new WgpuArrayStore(packed).bind(p, "b");
    const value = uniform(0, "uint");
    const reverse = new WgpuCompute({
      body: ({ index }) => {
        If(index.lessThan(uint(5000)), () => {
          store.store(
            "v",
            uint(4999).sub(index),
            uvec4(index, index.mul(uint(3)), value, uint(9)),
          );
        });
      },
    });
    const texels = new WgpuCompute({
      body: ({ index }) => {
        If(index.lessThan(uint(1250)), () => {
          const e = index.mul(uint(4));
          packedStore.storeTexel(
            "v",
            index,
            uvec4(e, e.add(uint(1)), e.add(uint(2)), e.add(uint(3))),
          );
        });
      },
    });
    try {
      expect(() => packedStore.store("v", uint(0), uint(0))).toThrow();

      value.value = 7;
      reverse.dispatch(renderer, 5000);
      a.count = 5000;
      const values = (await a.read()).bundles.b.channels.v.data;
      const reversed = new Uint32Array(5000 * 4);
      for (let e = 0; e < 5000; e += 1) {
        const i = 4999 - e;
        reversed.set([i, i * 3, 7, 9], e * 4);
      }
      expect(values.subarray(0, 5000 * 4)).toEqual(reversed);

      texels.dispatch(renderer, 1250);
      p.count = 5000;
      const elements = (await p.read()).bundles.b.channels.v.data;
      expect(elements.subarray(0, 5000)).toEqual(
        Uint32Array.from({ length: 5000 }, (_, e) => e),
      );

      // After the swap a holds b's empty textures, which the rebound store writes
      a.swap(b);
      store.bind(a, "b");
      value.value = 42;
      reverse.dispatch(renderer, 5000);
      a.count = 5000;
      const now = (await a.read()).bundles.b.channels.v.data;
      const before = (await b.read()).bundles.b.channels.v.data;
      expect(now[2]).toBe(42);
      expect(before[2]).toBe(7);
    } finally {
      reverse.dispose();
      texels.dispose();
      a.dispose();
      b.dispose();
      p.dispose();
    }
  },
);
