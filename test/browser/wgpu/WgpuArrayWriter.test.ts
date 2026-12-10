import {
  ArrayData,
  ArrayFormats,
  GpuArrayReader,
  GpuArrays,
  GpuArrayWriter,
  TSL,
  WgpuArrayWriter,
  defineBundle,
  type ScalarType,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { gpuFormatInfo } from "../../../src/gpu/gpuFormats.js";
import { onWebGPU, test } from "../fixtures.js";
import { halfBits } from "../helpers.js";

const { uint, uvec4 } = TSL;

const webgpuTest = test.skipIf(!onWebGPU);

// Kept exactly by a shader load and store: snorm8 skips -128 (loads -1, stores -127)
function storedValue(scalar: ScalarType, k: number) {
  switch (scalar) {
    case "unorm8":
      return k % 256;
    case "snorm8":
      return (k % 255) - 127;
    case "float16":
      return halfBits(k % 1024);
    case "uint32":
      return (k * 2654435761) >>> 0;
    case "sint32":
      return (k * 7 - 50000) | 0;
    case "float32":
      return k * 0.25;
    default:
      throw new Error(`${scalar} is not storable`);
  }
}

// 32-bit scalars in every shape, 8 and 16-bit ones only as 4 components per texel
const STORABLE: [ScalarType, number, 1 | 2 | 4][] = [
  ...(["uint32", "sint32", "float32"] as const).flatMap((scalar) =>
    (
      [
        [1, 1],
        [2, 1],
        [4, 1],
        [1, 2],
        [1, 4],
        [2, 2],
      ] as const
    ).map(([c, p]) => [scalar, c, p] as [ScalarType, number, 1 | 2 | 4]),
  ),
  ...(["unorm8", "snorm8", "float16"] as const).flatMap((scalar) =>
    (
      [
        [4, 1],
        [2, 2],
        [1, 4],
      ] as const
    ).map(([c, p]) => [scalar, c, p] as [ScalarType, number, 1 | 2 | 4]),
  ),
];

const formats = STORABLE.map(([scalar, components, packing]) => {
  const format = ArrayFormats.make(scalar, components);
  return {
    scalar,
    components,
    packing,
    format,
    texelFormat: ArrayFormats.make(scalar, components * packing),
    name: `${format}${packing > 1 ? ` packed ${packing}` : ""}`,
  };
});

const CAPACITY = 10000;

webgpuTest.for(formats)(
  "WgpuArrayWriter $name: same texels as the fragment writer",
  async (
    { scalar, components, packing, format, texelFormat },
    { renderer },
  ) => {
    expect(gpuFormatInfo(texelFormat).storable, texelFormat).toBe(true);
    const def = defineBundle({ v: format }, { packing });
    // Whole texels, so element e's values sit where the packed bundle keeps them
    const sourceDef = defineBundle({ v: texelFormat });
    const sourceData = new ArrayData({
      bundles: { s: sourceDef },
      count: CAPACITY / packing,
    });
    const src = sourceData.bundles.s.channels.v.data;
    src.forEach((_, k, values) => (values[k] = storedValue(scalar, k)));
    const source = GpuArrays.fromData(renderer, sourceData);
    const reader = new GpuArrayReader(sourceDef).bind(source, "s");
    const write = (index: TslNode, o: { b: { v: TslNode } }) =>
      o.b.v.assign(reader.load("v", index.div(uint(packing))));

    const compute = new WgpuArrayWriter({ outputs: { b: def }, write });
    // snorm8 is not renderable: compute only
    const fragment =
      scalar === "snorm8"
        ? undefined
        : new GpuArrayWriter({ outputs: { b: def }, write });
    const arrays = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: CAPACITY,
      storage: true,
    });
    const reference =
      fragment &&
      new GpuArrays({ renderer, bundles: { b: def }, capacity: CAPACITY });
    try {
      expect(arrays.bundle("b").layout.layers).toBeGreaterThanOrEqual(3);
      arrays.write(compute, { at: 1500, count: 6000, first: 100 });
      arrays.writeBatch([
        { writer: compute, at: 0, count: 1000 },
        { writer: compute, at: 8000, count: 1996 },
      ]);
      expect(arrays.count).toBe(9996);

      const values = (await arrays.read({ count: CAPACITY })).bundles.b.channels
        .v.data;
      for (const [at, count, first] of [
        [1500, 6000, 100],
        [0, 1000, 0],
        [8000, 1996, 0],
      ]) {
        expect(
          values.subarray(at * components, (at + count) * components),
          `elements ${at} to ${at + count - 1}`,
        ).toEqual(
          src.subarray(first * components, (first + count) * components),
        );
      }

      if (fragment && reference) {
        reference.write(fragment, { at: 1500, count: 6000, first: 100 });
        reference.writeBatch([
          { writer: fragment, at: 0, count: 1000 },
          { writer: fragment, at: 8000, count: 1996 },
        ]);
        const expected = (await reference.read({ count: CAPACITY })).bundles.b
          .channels.v.data;
        expect(values, "fragment writer").toEqual(expected);
      }
    } finally {
      compute.dispose();
      fragment?.dispose();
      arrays.dispose();
      reference?.dispose();
      source.dispose();
    }
  },
);

webgpuTest(
  "WgpuArrayWriter limits: storage arrays, formats, channels, packing",
  ({ renderer }) => {
    const attempts: [string, () => unknown][] = [
      [
        "uint8x4",
        () =>
          new WgpuArrayWriter({
            outputs: { a: defineBundle({ v: "uint8x4" }) },
            write: () => {},
          }),
      ],
      [
        "float16x2",
        () =>
          new WgpuArrayWriter({
            outputs: { a: defineBundle({ v: "float16x2" }) },
            write: () => {},
          }),
      ],
      [
        "5 channels",
        () =>
          new WgpuArrayWriter({
            outputs: {
              a: defineBundle({
                a: "uint32",
                b: "uint32",
                c: "uint32",
                d: "uint32",
                e: "uint32",
              }),
            },
            write: () => {},
          }),
      ],
      [
        "mixed packing",
        () =>
          new WgpuArrayWriter({
            outputs: {
              a: defineBundle({ v: "uint32" }),
              b: defineBundle({ v: "uint32" }, { packing: 4 }),
            },
            write: () => {},
          }),
      ],
    ];
    for (const [name, attempt] of attempts) {
      expect(attempt, name).toThrow();
    }

    const def = defineBundle({ v: "uint32x4" });
    const arrays = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 100,
    });
    const writer = new WgpuArrayWriter({
      outputs: { b: def },
      write: (index, o) => o.b.v.assign(uvec4(index)),
    });
    try {
      // @ts-expect-error a compute writer needs arrays made with storage: true
      expect(() => arrays.write(writer, { count: 10 })).toThrow();
    } finally {
      writer.dispose();
      arrays.dispose();
    }
  },
);
