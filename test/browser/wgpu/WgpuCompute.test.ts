import type { IndirectStorageBufferAttribute } from "three/webgpu";
import {
  TSL,
  WgpuBuffer,
  WgpuCompute,
  WgpuComputeBatch,
  type DispatchSize,
} from "@sparkjsdev/radix";
import { expect, vi } from "vitest";
import { onWebGPU, test } from "../fixtures.js";

const { If, atomicAdd, uint, uniform } = TSL;

const webgpuTest = test.skipIf(!onWebGPU);

// 5M threads take more than 65535 workgroups, the most in one dimension
webgpuTest(
  "WgpuCompute dispatch by thread count, 2D workgroups and indirect",
  async ({ renderer }) => {
    const limit = uniform(0, "uint");
    const out = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 5_000_000,
    });
    const indirect = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 3,
      indirect: true,
      gpuOnly: true,
    });
    const kernel = new WgpuCompute({
      body: ({ index }) => {
        If(index.lessThan(limit), () => {
          out.element(index).assign(index.mul(uint(3)).add(uint(1)));
        });
      },
    });
    try {
      indirect.upload(new Uint32Array([50, 1, 1]));
      const cases: [
        string,
        number | [number, number] | IndirectStorageBufferAttribute,
        number,
      ][] = [
        ["5M threads", 5_000_000, 5_000_000],
        ["[100, 3] workgroups", [100, 3], 100 * 3 * 64],
        [
          "indirect [50, 1, 1]",
          indirect.attribute as IndirectStorageBufferAttribute,
          50 * 64,
        ],
      ];
      for (const [name, size, threads] of cases) {
        out.clear();
        limit.value = typeof size === "number" ? size : 1 << 30;
        kernel.dispatch(renderer, size);
        const values = await out.read(0, Math.min(threads + 1, out.capacity));
        const wrong = values
          .subarray(0, threads)
          .findIndex((v, i) => v !== (i * 3 + 1) >>> 0);
        expect(wrong, `${name}: first wrong element`).toBe(-1);
        if (threads < out.capacity) {
          expect(values[threads], `${name}: past the last thread`).toBe(0);
        }
      }
    } finally {
      kernel.dispose();
      out.dispose();
      indirect.dispose();
    }
  },
);

webgpuTest(
  "WgpuComputeBatch in one pass and split give the same results",
  async ({ renderer }) => {
    const a = new WgpuBuffer({ renderer, format: "uint32", count: 10000 });
    const b = new WgpuBuffer({ renderer, format: "uint32", count: 10000 });
    const fill = new WgpuCompute({
      body: ({ index }) => {
        If(index.lessThan(uint(10000)), () => {
          a.element(index).assign(index.mul(uint(7)));
        });
      },
    });
    const next = new WgpuCompute({
      body: ({ index }) => {
        If(index.lessThan(uint(10000)), () => {
          b.element(index).assign(a.element(index).add(uint(1)));
        });
      },
    });
    try {
      const expected = Uint32Array.from({ length: 10000 }, (_, i) => i * 7 + 1);
      for (const split of [false, true]) {
        a.clear();
        b.clear();
        new WgpuComputeBatch(renderer)
          .add(fill, 10000)
          .add(next, 10000)
          .submit({ split });
        expect(await b.read(), `split ${split}`).toEqual(expected);
      }
    } finally {
      fill.dispose();
      next.dispose();
      a.dispose();
      b.dispose();
    }
  },
);

webgpuTest(
  "WgpuComputeBatch keeps each size of a kernel queued twice",
  async ({ renderer }) => {
    const counter = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 1,
      atomic: true,
    });
    const first = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 3,
      indirect: true,
      gpuOnly: true,
    });
    const second = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 3,
      indirect: true,
      gpuOnly: true,
    });
    const kernel = new WgpuCompute({
      body: () => {
        atomicAdd(counter.element(0), uint(1));
      },
    });
    try {
      first.upload(new Uint32Array([2, 1, 1]));
      second.upload(new Uint32Array([3, 1, 1]));
      // Every thread of a workgroup adds 1, and 4 threads take one workgroup of 64
      const cases: [string, DispatchSize, DispatchSize, number][] = [
        ["4 threads, then 4 workgroups", 4, [4], (1 + 4) * 64],
        [
          "two indirect buffers",
          first.attribute as IndirectStorageBufferAttribute,
          second.attribute as IndirectStorageBufferAttribute,
          (2 + 3) * 64,
        ],
      ];
      for (const [name, a, b, threads] of cases) {
        counter.clear();
        new WgpuComputeBatch(renderer).add(kernel, a).add(kernel, b).submit();
        const [total] = await counter.read();
        expect(total, name).toBe(threads);
      }
    } finally {
      kernel.dispose();
      counter.dispose();
      first.dispose();
      second.dispose();
    }
  },
);

webgpuTest(
  "WgpuCompute.scanTier without the subgroup_id WGSL feature",
  ({ renderer }) => {
    const features = vi
      .spyOn(GPU.prototype, "wgslLanguageFeatures", "get")
      .mockReturnValue(new Set());
    try {
      expect(WgpuCompute.scanTier(renderer)).toBe("portable");
      expect(() => WgpuCompute.scanTier(renderer, "subgroup")).toThrow(
        "Subgroups are not supported",
      );
    } finally {
      features.mockRestore();
    }
  },
);
