import { TSL, WgpuBuffer, WgpuCompute } from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";

const { If, atomicAdd, uint } = TSL;

const webgpuTest = test.skipIf(!onWebGPU);

webgpuTest(
  "WgpuBuffer upload, read, clear, copyFrom, growing with keep",
  async ({ renderer }) => {
    const buffer = new WgpuBuffer({
      renderer,
      format: "float32x4",
      count: 1000,
    });
    const other = new WgpuBuffer({
      renderer,
      format: "float32x4",
      count: 500,
      gpuOnly: true,
    });
    try {
      const values = Float32Array.from({ length: 4000 }, (_, i) => i * 0.5);
      buffer.upload(values);
      expect(await buffer.read()).toEqual(values);

      buffer.clear(100, 50);
      values.fill(0, 400, 600);
      other.copyFrom(buffer, { srcStart: 200, dstStart: 10, count: 300 });
      expect(await other.read(10, 300)).toEqual(values.subarray(800, 2000));

      buffer.setCapacity(3000, { keep: true });
      expect(buffer.capacity).toBe(3000);
      expect(await buffer.read(0, 1000)).toEqual(values);
    } finally {
      buffer.dispose();
      other.dispose();
    }
  },
);

webgpuTest(
  "WgpuBuffer: GPU-only allocation, discard and keep across resizes",
  async ({ renderer }) => {
    const buffer = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 1,
      gpuOnly: true,
    });
    const cpu = new WgpuBuffer({ renderer, format: "uint32", count: 1 });
    try {
      buffer.attribute.array[0] = 123;
      cpu.attribute.array[0] = 456;
      expect((await buffer.read())[0]).toBe(0);
      expect((await cpu.read())[0]).toBe(456);

      buffer.upload(new Uint32Array([123]));
      buffer.ensureCapacity(4);
      buffer.attribute.array[0] = 123;
      expect(await buffer.read()).toEqual(new Uint32Array(buffer.capacity));

      buffer.upload(new Uint32Array([456, 789]));
      buffer.ensureCapacity(8, { keep: true });
      const kept = new Uint32Array(buffer.capacity);
      kept.set([456, 789]);
      expect(await buffer.read()).toEqual(kept);

      buffer.setCapacity(0, { keep: true });
      expect(buffer.capacity).toBe(1);
      expect((await buffer.read())[0]).toBe(456);

      cpu.ensureCapacity(4);
      cpu.attribute.array[0] = 987;
      expect((await cpu.read(0, 1))[0]).toBe(987);
    } finally {
      buffer.dispose();
      cpu.dispose();
    }
  },
);

webgpuTest("WgpuBuffer atomic counter", async ({ renderer }) => {
  const counter = new WgpuBuffer({
    renderer,
    format: "uint32",
    count: 1,
    atomic: true,
  });
  const kernel = new WgpuCompute({
    body: ({ index }) => {
      If(index.lessThan(uint(100000)), () => {
        atomicAdd(counter.element(0), uint(1));
      });
    },
  });
  try {
    counter.clear();
    kernel.dispatch(renderer, 100000);
    const [total] = await counter.read();
    expect(total).toBe(100000);
  } finally {
    kernel.dispose();
    counter.dispose();
  }
});
