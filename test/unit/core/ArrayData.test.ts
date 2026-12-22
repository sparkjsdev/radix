import { expect, test } from "vitest";
import {
  ArrayData,
  Splats,
  defineBundle,
  type ArrayBundle,
} from "@sparkjsdev/radix/core";
import { INDICES } from "./helpers.js";

const POINTS = defineBundle({ position: "float32x4", rgba: "unorm8x4" });

test("addBundle types and sizes", () => {
  const data = new ArrayData({
    bundles: { points: POINTS },
    count: 1000,
  }).addBundle("order", INDICES);
  const position: Float32Array = data.bundles.points.channels.position.data;
  const index: Uint32Array = data.bundles.order.channels.index.data;
  // @ts-expect-error: no such channel
  void data.bundles.points.channels.missing;
  expect(data.capacity).toBe(4096);
  expect(position.length).toBe(4096 * 4);
  expect(index.length).toBe(4096);
});

test("addBundle adopts long enough arrays and copies short ones", () => {
  const data = new ArrayData({ count: 10 });
  const long = new Float32Array(4096 * 4);
  const short = new Uint8Array(8).fill(7);
  data.addBundle("points", POINTS, { data: { position: long, rgba: short } });
  const { position, rgba } = data.bundles.points.channels;
  expect(position.data, "position adopted").toBe(long);
  expect(rgba.data, "rgba copied").not.toBe(short);
  expect(rgba.data.length).toBe(4096 * 4);
  expect(rgba.data[7]).toBe(7);
  expect(
    () =>
      data.addBundle("bad", POINTS, {
        data: { position: new Uint32Array(4096 * 4) },
      }),
    "a Uint32Array for float32x4",
  ).toThrow();
});

test("defineBundle rejects packings the formats cannot take", () => {
  expect(
    () => defineBundle({ v: "uint32x2" }, { packing: 4 }),
    "uint32x2 packed 4",
  ).toThrow();
});

test("capacity grows by doubling and keeps contents", () => {
  const data = new ArrayData({ bundles: { order: INDICES }, count: 4096 });
  data.bundles.order.channels.index.data.forEach((_, i, a) => (a[i] = i));
  data.ensureCapacity(5000);
  const first = data.capacity;
  data.ensureCapacity(9000);
  const second = data.capacity;
  const kept = data.bundles.order.channels.index.data[4095];
  data.setCapacity(4096 * 8);
  expect(first, "first capacity").toBe(8192);
  expect(second, "second capacity").toBe(16384);
  expect(kept, "value 4095 after growing").toBe(4095);
  expect(data.count).toBe(4096);
});

test("copyFrom and clone", () => {
  const src = new ArrayData({ bundles: { order: INDICES }, count: 100 });
  src.bundles.order.channels.index.data.forEach((_, i, a) => (a[i] = i * 3));
  const dst = new ArrayData({ bundles: { order: INDICES } });
  dst.copyFrom(src, { srcStart: 10, dstStart: 5000, count: 50 });
  expect(dst.count).toBe(5050);
  expect(dst.bundles.order.channels.index.data[5000]).toBe(30);
  expect(dst.bundles.order.channels.index.data[5049]).toBe(177);

  const copy = src.clone();
  copy.bundles.order.channels.index.data[0] = 99;
  expect(src.bundles.order.channels.index.data[0]).toBe(0);
  expect(copy.count).toBe(100);
});

test("transfer round trip", () => {
  const data = new ArrayData({
    bundles: { points: POINTS },
    count: 3,
    meta: { name: "t" },
  });
  data.bundles.points.channels.position.data.set([1, 2, 3, 4]);
  data.bundles.points.meta.note = "kept";
  const t = data.toTransferable();
  const received = ArrayData.fromTransferable(
    structuredClone(t, { transfer: ArrayData.transferables(t) }),
  );
  const position = received.bundles.points.channels.position.data;
  expect(
    data.bundles.points.channels.position.data.length,
    "the sender's arrays transferred",
  ).toBe(0);
  expect(received.count).toBe(3);
  expect(received.meta.name).toBe("t");
  expect(received.bundles.points.meta.note).toBe("kept");
  expect(position[3]).toBe(4);
  expect(received.bundles.points.def.channels.rgba).toBe("unorm8x4");
});

test("swap and setFromTransferable keep bundle and channel objects", () => {
  const a = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count: 10,
    meta: { name: "a" },
  });
  const b = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count: 20,
    meta: { name: "b" },
  });
  a.bundles.extSplats.channels.extA.data[0] = 1;
  b.bundles.extSplats.channels.extA.data[0] = 2;
  a.swap(b);
  expect(a.count, "swap").toBe(20);
  expect(a.meta.name, "swap").toBe("b");
  expect(a.bundles.extSplats.channels.extA.data[0], "swap").toBe(2);
  expect(b.bundles.extSplats.channels.extA.data[0], "swap").toBe(1);

  const bundle = a.bundles.extSplats;
  const channel = bundle.channels.extA;
  const t = a.toTransferable();
  const back = structuredClone(t, { transfer: ArrayData.transferables(t) });
  expect(channel.data.length, "transferred").toBe(0);
  back.bundles.extra = {
    def: defineBundle({ node: "uint32x2" }),
    meta: {},
    channels: { node: new Uint32Array(4096 * 2) },
  };
  a.setFromTransferable(back);
  expect(a.bundles.extSplats, "bundle object").toBe(bundle);
  expect(a.bundles.extSplats.channels.extA, "channel object").toBe(channel);
  expect(channel.data[0]).toBe(2);
  expect(a.count).toBe(20);
  expect(
    (a.bundles as Record<string, ArrayBundle>).extra.channels.node.data.length,
  ).toBe(8192);
});
