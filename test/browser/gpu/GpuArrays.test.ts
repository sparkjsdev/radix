import {
  ArrayFormats,
  GpuArrays,
  defineBundle,
  type ScalarType,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import { channelOf, dataOf } from "../helpers.js";

const SCALARS: ScalarType[] = [
  "uint8",
  "sint8",
  "unorm8",
  "snorm8",
  "uint16",
  "sint16",
  "float16",
  "uint32",
  "sint32",
  "float32",
];
const SHAPES = [
  [1, 1],
  [2, 1],
  [4, 1],
  [1, 2],
  [1, 4],
  [2, 2],
] as const;
const COUNT = 5000; // a partial last row

const formats = SCALARS.flatMap((scalar) =>
  SHAPES.map(([components, packing]) => {
    const format = ArrayFormats.make(scalar, components);
    return {
      scalar,
      format,
      packing,
      name: `${format}${packing > 1 ? ` packed ${packing}` : ""}`,
    };
  }),
);

// The patch covers partial rows at both ends
test.for(formats)(
  "upload/read $name",
  async ({ scalar, format, packing }, { renderer, skip }) => {
    skip(scalar === "snorm8" && !onWebGPU, "not renderable on WebGL2");
    const def = defineBundle({ v: format }, { packing });
    const data = dataOf(def, COUNT);
    const gpu = GpuArrays.fromData(renderer, data);
    try {
      expect(channelOf(await gpu.read(), COUNT)).toEqual(
        channelOf(data, COUNT),
      );

      const patch = dataOf(def, 700, 11);
      gpu.upload(patch, { dstStart: 1300, count: 700 });
      const range = await gpu.read({ start: 1300, count: 700 });
      expect(channelOf(range, 700)).toEqual(channelOf(patch, 700));
      expect(gpu.count).toBe(COUNT);
    } finally {
      gpu.dispose();
    }
  },
);

test.for([
  { def: defineBundle({ v: "uint32x4" }), packing: 1 },
  { def: defineBundle({ v: "uint32" }, { packing: 4 }), packing: 4 },
])(
  "range upload and read mid-row (packing $packing)",
  async ({ def }, { renderer }) => {
    const data = dataOf(def, COUNT);
    const gpu = GpuArrays.fromData(renderer, data);
    const source = dataOf(def, COUNT, 100000);
    try {
      gpu.upload(source, { srcStart: 1032, dstStart: 2056, count: 2000 });
      const moved = channelOf(source, 3032).slice(
        channelOf(source, 1032).length,
      );
      const range = await gpu.read({ start: 2056, count: 2000 });
      expect(channelOf(range, 2000)).toEqual(moved);
      const before = await gpu.read({ start: 0, count: 2056 });
      expect(channelOf(before, 2056)).toEqual(channelOf(data, 2056));
    } finally {
      gpu.dispose();
    }
  },
);

test("copyFrom and ensureCapacity", async ({ renderer }) => {
  const def = defineBundle({ v: "float32x2" });
  const data = dataOf(def, COUNT);
  const a = GpuArrays.fromData(renderer, data);
  const b = new GpuArrays({ renderer, bundles: { b: def }, capacity: 10000 });
  try {
    b.copyFrom(a, { srcStart: 100, dstStart: 5000, count: 3000 });
    const copied = await b.read({ start: 5000, count: 3000 });
    expect(channelOf(copied, 3000)).toEqual(channelOf(data, 3100).slice(200));
    expect(b.count).toBe(8000);

    // Growing discards the contents
    expect(b.ensureCapacity(50000)).toBe(true);
    expect(b.count).toBe(0);
    expect(b.capacity).toBeGreaterThanOrEqual(50000);
    b.upload(data);
    expect(channelOf(await b.read(), COUNT)).toEqual(channelOf(data, COUNT));
  } finally {
    a.dispose();
    b.dispose();
  }
});
