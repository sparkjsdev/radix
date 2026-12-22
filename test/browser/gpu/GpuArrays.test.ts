import {
  ArrayData,
  ArrayFormats,
  GpuArrayReader,
  GpuArrays,
  GpuArrayWriter,
  WgpuArrayWriter,
  defineBundle,
  type ScalarType,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { backendOf, glTextureOf } from "../../../src/gpu/backend.js";
import { onWebGPU, test } from "../fixtures.js";
import { channelOf, dataOf, writeFloats } from "../helpers.js";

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

// Chrome keeps a deleted array texture as its unit's binding once TEXTURE_2D was unbound there
test.skipIf(onWebGPU)(
  "WebGL2: upload, read and copy raise no GL error after the bound array texture is disposed",
  async ({ renderer }) => {
    const gl = backendOf(renderer).gl!;
    const state = backendOf(renderer).state!;
    const def = defineBundle({ v: "uint32x4" });
    const data = dataOf(def, COUNT);
    const make = () =>
      new GpuArrays({ renderer, bundles: { b: def }, capacity: COUNT });
    const [a, b] = [make(), make()];
    const glError = () => {
      let last: number = gl.NO_ERROR;
      for (let e = gl.getError(); e !== gl.NO_ERROR; e = gl.getError()) {
        last = e;
      }
      return last;
    };
    const errors: string[] = [];
    const after = async (name: string, io: () => unknown) => {
      const gone = GpuArrays.fromData(renderer, data);
      state.bindTexture(
        gl.TEXTURE_2D_ARRAY,
        glTextureOf(renderer, gone.bundle("b").channels.v.texture),
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
      gone.dispose();
      glError();
      await io();
      const error = glError();
      if (error !== gl.NO_ERROR) {
        errors.push(`${name}: GL error 0x${error.toString(16)}`);
      }
    };
    try {
      await after("upload", () => a.upload(data));
      await after("read", () => a.read());
      await after("copy", () => b.copyFrom(a));
      expect(errors).toEqual([]);
      expect(channelOf(await b.read(), COUNT)).toEqual(channelOf(data, COUNT));
    } finally {
      a.dispose();
      b.dispose();
    }
  },
);

test("GpuArrays with capacity 0 allocate nothing until they grow, and take another's textures by a swap", async ({
  renderer,
}) => {
  const def = defineBundle({ v: "float32x4" });
  const empty = new GpuArrays({ renderer, bundles: { b: def }, capacity: 0 });
  // As after dispose: no bundle, so no texture
  expect([empty.capacity, empty.count]).toEqual([0, 0]);
  expect(Object.keys(empty.bundles)).toEqual([]);
  expect(() => empty.bundle("b")).toThrow("Bundle b not in these GpuArrays");

  const data = new ArrayData({ bundles: { b: def }, count: 100 });
  data.bundles.b.channels.v.data.forEach((_, i, values) => (values[i] = i));
  const full = GpuArrays.fromData(renderer, data);
  const reader = new GpuArrayReader(def);
  try {
    // The textures move, and what gave them up holds nothing
    empty.swap(full);
    expect([full.capacity, full.count]).toEqual([0, 0]);
    expect(Object.keys(full.bundles)).toEqual([]);
    expect(empty.count).toBe(100);
    reader.bind(empty, "b");
    const out = await writeFloats(renderer, 100, (index) => [
      reader.load("v", index),
    ]);
    expect(out.a(10)[1]).toBe(41);
    // An upload allocates what it needs
    full.upload(data);
    expect(full.count).toBe(100);
    expect(full.capacity).toBeGreaterThanOrEqual(100);
    expect((await full.read()).bundles.b.channels.v.data[41]).toBe(41);
  } finally {
    empty.dispose();
    full.dispose();
  }
});

test("GpuArrays.swap, with the reader bound again", async ({ renderer }) => {
  const def = defineBundle({ v: "float32x4" });
  const [a, b] = [1, 2].map((k) => {
    const data = new ArrayData({ bundles: { b: def }, count: 100 });
    data.bundles.b.channels.v.data.forEach(
      (_, i, values) => (values[i] = i * k),
    );
    return GpuArrays.fromData(renderer, data);
  });
  const reader = new GpuArrayReader(def).bind(a, "b");
  try {
    a.swap(b);
    reader.bind(a, "b");
    const out = await writeFloats(renderer, 100, (index) => [
      reader.load("v", index),
    ]);
    expect(out.a(10)[1]).toBe(41 * 2);
    expect(b.count).toBe(100);
  } finally {
    a.dispose();
    b.dispose();
  }
});

test.skipIf(onWebGPU)(
  "GpuArrays storage: true needs WebGPU",
  ({ renderer }) => {
    expect(
      () =>
        new GpuArrays({
          renderer,
          bundles: { b: defineBundle({ v: "uint32" }) },
          storage: true,
        }),
    ).toThrow();
  },
);

test.skipIf(!onWebGPU)(
  "storage arrays: upload, read, copyFrom, swap, readers in fragment and compute",
  async ({ renderer }) => {
    const def = defineBundle({ v: "float32x4" });
    const data = new ArrayData({ bundles: { b: def }, count: 3000 });
    data.bundles.b.channels.v.data.forEach(
      (_, i, values) => (values[i] = i * 0.25),
    );
    const expected = data.bundles.b.channels.v.data;
    const s = GpuArrays.fromData(renderer, data, { storage: true });
    const t = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 3000,
      storage: true,
    });
    const plain = new GpuArrays({
      renderer,
      bundles: { b: def },
      capacity: 3000,
    });
    const reader = new GpuArrayReader(def).bind(s, "b");
    const copy = (index: TslNode, o: { b: { v: TslNode } }) =>
      o.b.v.assign(reader.load("v", index));
    const fragment = new GpuArrayWriter({ outputs: { b: def }, write: copy });
    const compute = new WgpuArrayWriter({ outputs: { b: def }, write: copy });
    const expectSame = async (arrays: GpuArrays, name: string) => {
      const values = (await arrays.read({ count: 3000 })).bundles.b.channels.v
        .data;
      expect(values.subarray(0, 3000 * 4), name).toEqual(
        expected.subarray(0, 3000 * 4),
      );
    };
    try {
      expect(s.storage).toBe(true);
      expect(s.bundle("b").channels.v.storage).toBe(true);
      expect(plain.bundle("b").channels.v.storage).toBe(false);
      await expectSame(s, "read");

      const patch = new ArrayData({ bundles: { b: def }, count: 500 });
      patch.bundles.b.channels.v.data.forEach(
        (_, i, values) => (values[i] = -1.5 * i),
      );
      s.upload(patch, { dstStart: 1000, count: 500 });
      expected.set(patch.bundles.b.channels.v.data.subarray(0, 2000), 4000);
      await expectSame(s, "range upload");

      t.copyFrom(s);
      await expectSame(t, "copyFrom");

      plain.write(fragment, { count: 3000 });
      await expectSame(plain, "fragment reader of storage arrays");
      const fresh = new GpuArrays({
        renderer,
        bundles: { b: def },
        capacity: 3000,
        storage: true,
      });
      try {
        fresh.write(compute, { count: 3000 });
        await expectSame(fresh, "compute reader of storage arrays");
      } finally {
        fresh.dispose();
      }

      s.swap(t);
      // @ts-expect-error storage and plain arrays are different types
      expect(() => s.swap(plain)).toThrow();
    } finally {
      fragment.dispose();
      compute.dispose();
      s.dispose();
      t.dispose();
      plain.dispose();
    }
  },
);
