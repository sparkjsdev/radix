import {
  GpuArrays,
  GpuArrayWriter,
  TSL,
  defineBundle,
  type BundleDef,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import { FLOATS } from "../helpers.js";

const { uint, uvec4 } = TSL;

const pattern = (i: number) => [(i * 2654435761) >>> 0, i, 7, (i ^ 0x55) >>> 0];
const patternTsl = (i: TslNode) =>
  uvec4(i.mul(uint(2654435761)), i, uint(7), i.bitXor(uint(0x55)));

const cases: {
  label: string;
  def: BundleDef;
  texel: (i: TslNode) => TslNode;
}[] = [
  {
    label: "uint32x4",
    def: defineBundle({ v: "uint32x4" }),
    texel: (i) => patternTsl(i),
  },
  {
    label: "uint32x2 packed 2",
    def: defineBundle({ v: "uint32x2" }, { packing: 2 }),
    texel: (i) => uvec4(patternTsl(i).xy, patternTsl(i.add(uint(1))).xy),
  },
  {
    label: "uint32 packed 4",
    def: defineBundle({ v: "uint32" }, { packing: 4 }),
    texel: (i) =>
      uvec4(
        patternTsl(i).x,
        patternTsl(i.add(uint(1))).x,
        patternTsl(i.add(uint(2))).x,
        patternTsl(i.add(uint(3))).x,
      ),
  },
];

test.for(cases)(
  "GpuArrayWriter $label: a range across rows and layers, then a batch",
  async ({ def, texel }, { renderer }) => {
    const components = Number(def.channels.v.split("x")[1] ?? 1);
    const arrays = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 10000,
    });
    const writer = new GpuArrayWriter({
      outputs: { b: def },
      write: (index, o) => o.b.v.assign(texel(index)),
    });
    const constant = new GpuArrayWriter({
      outputs: { b: def },
      write: (_index, o) => o.b.v.assign(texel(uint(1234567))),
    });
    try {
      expect(arrays.bundle("b").layout.layers).toBeGreaterThanOrEqual(3);
      const expected = new Uint32Array(10000 * components);
      const fill = (at: number, count: number, first: number) => {
        for (let e = at; e < at + count; e += 1) {
          expected.set(
            pattern(e - at + first).slice(0, components),
            e * components,
          );
        }
      };
      arrays.write(writer, { at: 1500, count: 6000, first: 100 });
      fill(1500, 6000, 100);
      expect(arrays.count).toBe(7500);

      arrays.writeBatch([
        { writer, at: 0, count: 1000 },
        { writer: constant, at: 8000, count: 1996 },
      ]);
      expect(arrays.count).toBe(9996);
      fill(0, 1000, 0);
      // Element k of every constant texel is pattern(1234567 + k)
      for (let e = 8000; e < 9996; e += 1) {
        expected.set(
          pattern(1234567 + ((e - 8000) % def.packing)).slice(0, components),
          e * components,
        );
      }

      const values = (await arrays.read({ count: 10000 })).bundles.b.channels.v
        .data;
      expect(values.subarray(0, expected.length)).toEqual(expected);
    } finally {
      writer.dispose();
      constant.dispose();
      arrays.dispose();
    }
  },
);

test("GpuArrayWriter limits: channels, bytes, packing, formats", ({
  renderer,
}) => {
  expect(
    () =>
      new GpuArrayWriter({
        outputs: { a: FLOATS, b: defineBundle({ e: "uint32" }) },
        write: () => {},
      }),
    "5 channels",
  ).toThrow();
  expect(
    () =>
      new GpuArrayWriter({
        outputs: {
          a: defineBundle({ v: "uint32" }),
          b: defineBundle({ v: "uint32" }, { packing: 4 }),
        },
        write: () => {},
      }),
    "mixed packing",
  ).toThrow();
  expect(
    () =>
      new GpuArrayWriter({
        outputs: { a: defineBundle({ v: "snorm8x4" }) },
        write: () => {},
      }),
    "snorm8",
  ).toThrow();

  const arrays = new GpuArrays({
    renderer,
    bundles: { b: defineBundle({ v: "uint32" }, { packing: 4 }) },
    capacity: 100,
  });
  const writer = new GpuArrayWriter({
    outputs: { b: defineBundle({ v: "uint32" }, { packing: 4 }) },
    write: (index, o) => o.b.v.assign(uvec4(index)),
  });
  try {
    expect(
      () => arrays.write(writer, { at: 2, count: 4 }),
      "a start off the packing",
    ).toThrow();
  } finally {
    writer.dispose();
    arrays.dispose();
  }
});

test.skipIf(!onWebGPU)(
  "GpuArrayWriter on storage arrays: a type error, and a throw where the type allows it",
  ({ renderer }) => {
    const def = defineBundle({ v: "uint32x4" });
    const arrays = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 100,
      storage: true,
    });
    // Typed with a boolean storage setting, which accepts fragment writers
    const untyped: GpuArrays = arrays;
    const writer = new GpuArrayWriter({
      outputs: { b: def },
      write: (index, o) => o.b.v.assign(uvec4(index)),
    });
    try {
      // @ts-expect-error storage arrays take only compute writers
      expect(() => arrays.write(writer, { count: 10 })).toThrow(
        "WgpuArrayWriter",
      );
      expect(() => untyped.write(writer, { count: 10 })).toThrow(
        "WgpuArrayWriter",
      );
      expect(arrays.count).toBe(0);
    } finally {
      writer.dispose();
      arrays.dispose();
    }
  },
);
