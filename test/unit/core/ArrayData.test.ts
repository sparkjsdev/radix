import {
  ArrayData,
  Splats,
  defineBundle,
  type ArrayBundle,
} from "@sparkjsdev/radix/core";
import { check, INDICES } from "./helpers.js";

const POINTS = defineBundle({ position: "float32x4", rgba: "unorm8x4" });

check("addBundle types and sizes", () => {
  const data = new ArrayData({
    bundles: { points: POINTS },
    count: 1000,
  }).addBundle("order", INDICES);
  const position: Float32Array = data.bundles.points.channels.position.data;
  const index: Uint32Array = data.bundles.order.channels.index.data;
  // @ts-expect-error: no such channel
  void data.bundles.points.channels.missing;
  return data.capacity === 4096 &&
    position.length === 4096 * 4 &&
    index.length === 4096
    ? undefined
    : `capacity ${data.capacity}`;
});

check("addBundle adopts long enough arrays and copies short ones", () => {
  const data = new ArrayData({ count: 10 });
  const long = new Float32Array(4096 * 4);
  const short = new Uint8Array(8).fill(7);
  data.addBundle("points", POINTS, { data: { position: long, rgba: short } });
  const { position, rgba } = data.bundles.points.channels;
  if (
    position.data !== long ||
    rgba.data === short ||
    rgba.data.length !== 4096 * 4 ||
    rgba.data[7] !== 7
  ) {
    return "wrong adoption";
  }
  try {
    data.addBundle("bad", POINTS, {
      data: { position: new Uint32Array(4096 * 4) },
    });
    return "accepted a Uint32Array for float32x4";
  } catch {
    return undefined;
  }
});

check("defineBundle rejects packings the formats cannot take", () => {
  try {
    defineBundle({ v: "uint32x2" }, { packing: 4 });
    return "uint32x2 packed 4 accepted";
  } catch {
    return undefined;
  }
});

check("capacity grows by doubling and keeps contents", () => {
  const data = new ArrayData({ bundles: { order: INDICES }, count: 4096 });
  data.bundles.order.channels.index.data.forEach((_, i, a) => (a[i] = i));
  data.ensureCapacity(5000);
  const first = data.capacity;
  data.ensureCapacity(9000);
  const second = data.capacity;
  const kept = data.bundles.order.channels.index.data[4095] === 4095;
  data.setCapacity(4096 * 8);
  return first === 8192 && second === 16384 && kept && data.count === 4096
    ? undefined
    : `capacities ${first}, ${second}, kept ${kept}`;
});

check("copyFrom and clone", () => {
  const src = new ArrayData({ bundles: { order: INDICES }, count: 100 });
  src.bundles.order.channels.index.data.forEach((_, i, a) => (a[i] = i * 3));
  const dst = new ArrayData({ bundles: { order: INDICES } });
  dst.copyFrom(src, { srcStart: 10, dstStart: 5000, count: 50 });
  const copied =
    dst.count === 5050 &&
    dst.bundles.order.channels.index.data[5000] === 30 &&
    dst.bundles.order.channels.index.data[5049] === 177;

  const copy = src.clone();
  copy.bundles.order.channels.index.data[0] = 99;
  return copied &&
    src.bundles.order.channels.index.data[0] === 0 &&
    copy.count === 100
    ? undefined
    : "copy or clone wrong";
});

check("transfer round trip", () => {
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
  if (data.bundles.points.channels.position.data.length !== 0) {
    return "the sender's arrays were not transferred";
  }
  return received.count === 3 &&
    received.meta.name === "t" &&
    received.bundles.points.meta.note === "kept" &&
    position[3] === 4 &&
    received.bundles.points.def.channels.rgba === "unorm8x4"
    ? undefined
    : "lost data";
});

check("swap and setFromTransferable keep bundle and channel objects", () => {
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
  if (
    a.count !== 20 ||
    a.meta.name !== "b" ||
    a.bundles.extSplats.channels.extA.data[0] !== 2 ||
    b.bundles.extSplats.channels.extA.data[0] !== 1
  ) {
    return "swap";
  }

  const bundle = a.bundles.extSplats;
  const channel = bundle.channels.extA;
  const t = a.toTransferable();
  const back = structuredClone(t, { transfer: ArrayData.transferables(t) });
  if (channel.data.length !== 0) {
    return "not transferred";
  }
  back.bundles.extra = {
    def: Splats.LOD_TREE,
    meta: {},
    channels: { node: new Uint32Array(4096 * 2) },
  };
  a.setFromTransferable(back);
  return a.bundles.extSplats === bundle &&
    a.bundles.extSplats.channels.extA === channel &&
    channel.data[0] === 2 &&
    a.count === 20 &&
    (a.bundles as Record<string, ArrayBundle>).extra.channels.node.data
      .length === 8192
    ? undefined
    : "objects or data lost";
});
