import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  GpuArrayWriter,
  GpuExtSplatReader,
  GpuSplats,
  Splats,
  WgpuArrayWriter,
  defineBundle,
  type ArrayBundle,
  type ExtSplat,
  type Schema,
  type TslNode,
  type WriterOutputs,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import {
  expectWithin,
  lnError,
  quatAngle,
  randomExtSplats,
  vecAngle,
} from "../helpers.js";

const N = 3000;
const ALL = Array.from({ length: N }, (_, i) => i);
const inputs = randomExtSplats(N, 777).splats;

function asLayout<B extends ArrayBundle>(
  bundle: ArrayBundle,
  guard: (bundle: ArrayBundle) => bundle is B,
): B {
  if (!guard(bundle)) {
    throw new Error("Read back the wrong layout");
  }
  return bundle;
}

// Two half-float steps of ln(v): one code off the CPU's, plus its rounding
const lnHalfSteps = (v: number) => Math.abs(Math.log(v)) * 2 ** -9 + 2 ** -23;

type WriterKind = "fragment" | "compute";

const writerKinds: { kind: WriterKind; label: string }[] = [
  { kind: "fragment", label: "" },
  ...(onWebGPU ? [{ kind: "compute" as const, label: ", compute" }] : []),
];

function makeWriter<O extends Schema>(
  kind: WriterKind,
  options: {
    outputs: O;
    write: (index: TslNode, out: WriterOutputs<O>) => void;
  },
) {
  return kind === "compute"
    ? new WgpuArrayWriter(options)
    : new GpuArrayWriter(options);
}

function writeAll(
  arrays: GpuArrays,
  writer: GpuArrayWriter | WgpuArrayWriter,
  count: number,
) {
  if (writer instanceof GpuArrayWriter) {
    arrays.write(writer, { count });
  } else if (arrays.hasStorage()) {
    arrays.write(writer, { count });
  } else {
    throw new Error("A compute writer needs storage arrays");
  }
}

const INPUTS = defineBundle({
  a: "float32x4",
  b: "float32x4",
  c: "float32x4",
  d: "float32x4",
  e: "float32x4",
  f: "float32x4",
});

function inputArrays(
  renderer: WebGPURenderer,
  values: (i: number) => number[][],
) {
  const data = new ArrayData({ bundles: { in: INPUTS }, count: N });
  for (let i = 0; i < N; i += 1) {
    values(i).forEach((vector, k) =>
      (data.bundles.in.channels["abcdef"[k] as "a"].data as Float32Array).set(
        vector,
        i * 4,
      ),
    );
  }
  return GpuArrays.fromData(renderer, data);
}

// Words differ where an f32 ln or acos sits on a rounding boundary, and must
// then decode within the CPU's budgets
function differing(gpu: Uint32Array, cpu: Uint32Array) {
  return ALL.filter((i) => {
    for (let w = 0; w < 4; w += 1) {
      if (gpu[i * 4 + w] !== cpu[i * 4 + w]) {
        return true;
      }
    }
    return false;
  });
}

const fround = (s: ExtSplat): ExtSplat => {
  const f = Math.fround;
  return {
    center: { x: f(s.center.x), y: f(s.center.y), z: f(s.center.z) },
    scales: { x: f(s.scales.x), y: f(s.scales.y), z: f(s.scales.z) },
    quaternion: {
      x: f(s.quaternion.x),
      y: f(s.quaternion.y),
      z: f(s.quaternion.z),
      w: f(s.quaternion.w),
    },
    rgb: { r: f(s.rgb.r), g: f(s.rgb.g), b: f(s.rgb.b) },
    opacity: f(s.opacity),
    normal: { x: f(s.normal.x), y: f(s.normal.y), z: f(s.normal.z) },
    roughness: f(s.roughness),
    metallic: f(s.metallic),
  };
};
const floats = inputs.map(fround);
const splatVectors = (s: ExtSplat) => [
  [s.center.x, s.center.y, s.center.z, s.opacity],
  [s.scales.x, s.scales.y, s.scales.z, 0],
  [s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w],
  [s.rgb.r, s.rgb.g, s.rgb.b, 0],
  [s.normal.x, s.normal.y, s.normal.z, s.roughness],
  [s.metallic, 0, 0, 0],
];
const splatFrom = (reader: GpuArrayReader<typeof INPUTS>, index: TslNode) =>
  GpuSplats.Splat(
    reader.load("a", index).xyz,
    reader.load("b", index).xyz,
    reader.load("c", index),
    reader.load("d", index).xyz,
    reader.load("a", index).w,
  );

function expectExtBudget(
  indices: number[],
  decoded: ExtSplat[],
  source: ExtSplat[],
) {
  expect(indices.map((i) => decoded[i].center.x)).toEqual(
    indices.map((i) => source[i].center.x),
  );
  expectWithin(indices, "opacity of splat", (i) => [
    Math.abs(decoded[i].opacity - source[i].opacity),
    1 / 256 + 1e-6,
  ]);
  for (const k of ["x", "y", "z"] as const) {
    expectWithin(indices, `scale ${k} of splat`, (i) => [
      lnError(decoded[i].scales[k], source[i].scales[k]),
      lnHalfSteps(source[i].scales[k]),
    ]);
  }
  // The octahedral codes round to about 0.43 degrees of rotation and 0.057 of normal
  expectWithin(indices, "rotation of splat", (i) => [
    quatAngle(decoded[i].quaternion, source[i].quaternion),
    0.45,
  ]);
  expectWithin(indices, "normal of splat", (i) => [
    vecAngle(decoded[i].normal, source[i].normal),
    0.06,
  ]);
  expectWithin(indices, "green of splat", (i) => [
    Math.abs(decoded[i].rgb.g - source[i].rgb.g),
    2 / 255,
  ]);
  expectWithin(indices, "roughness of splat", (i) => [
    Math.abs(decoded[i].roughness - source[i].roughness),
    1 / 255,
  ]);
  expectWithin(indices, "metallic of splat", (i) => [
    Math.abs(decoded[i].metallic - source[i].metallic),
    1 / 255,
  ]);
}

test.for(writerKinds)(
  "GpuSplats.storeExt (TSL encode$label) matches the CPU's bits",
  async ({ kind }, { renderer }) => {
    const source = inputArrays(renderer, (i) => splatVectors(floats[i]));
    const out = new GpuArrays({
      renderer,
      bundles: { extSplats: Splats.EXT },
      capacity: N,
      storage: kind === "compute",
    });
    const reader = new GpuArrayReader(INPUTS).bind(source, "in");
    const writer = makeWriter(kind, {
      outputs: { extSplats: Splats.EXT },
      write: (index, o) => {
        const p = GpuSplats.Pbr(
          reader.load("e", index).xyz,
          reader.load("e", index).w,
          reader.load("f", index).x,
        );
        GpuSplats.storeExt(o.extSplats, splatFrom(reader, index), p);
      },
    });
    try {
      writeAll(out, writer, N);
      const gpuData = await out.read();
      const cpu = new ArrayData({
        bundles: { extSplats: Splats.EXT },
        count: N,
      });
      floats.forEach((s, i) => Splats.encodeExt(cpu.bundles.extSplats, i, s));
      const a = differing(
        gpuData.bundles.extSplats.channels.extA.data as Uint32Array,
        cpu.bundles.extSplats.channels.extA.data,
      );
      const b = differing(
        gpuData.bundles.extSplats.channels.extB.data as Uint32Array,
        cpu.bundles.extSplats.channels.extB.data,
      );
      expect(a.length, "splats whose extA differs").toBeLessThanOrEqual(
        N * 0.02,
      );
      expect(b.length, "splats whose extB differs").toBeLessThanOrEqual(
        N * 0.02,
      );

      const bundle = asLayout(gpuData.bundles.extSplats, Splats.isExt);
      const decoded = ALL.map((i) =>
        Splats.decodeExt(bundle, i, Splats.makeExtSplat()),
      );
      expectExtBudget([...new Set([...a, ...b])], decoded, floats);
    } finally {
      writer.dispose();
      out.dispose();
      source.dispose();
    }
  },
);

test.for(writerKinds)(
  "GpuSplats.storeCov (TSL encode$label) matches the CPU's bits",
  async ({ kind }, { renderer }) => {
    const covs = floats.map((s) => {
      const c = Splats.toCov(s, Splats.makeCovSplat());
      const f = Math.fround;
      return {
        ...c,
        cov: {
          xx: f(c.cov.xx),
          yy: f(c.cov.yy),
          zz: f(c.cov.zz),
          xy: f(c.cov.xy),
          xz: f(c.cov.xz),
          yz: f(c.cov.yz),
        },
        normal: s.normal,
      };
    });
    const source = inputArrays(renderer, (i) => {
      const c = covs[i];
      return [
        [c.center.x, c.center.y, c.center.z, c.opacity],
        [c.cov.xx, c.cov.yy, c.cov.zz, 0],
        [c.cov.xy, c.cov.xz, c.cov.yz, 0],
        [c.rgb.r, c.rgb.g, c.rgb.b, 0],
        [c.normal.x, c.normal.y, c.normal.z, 0],
        [0, 0, 0, 0],
      ];
    });
    const out = new GpuArrays({
      renderer,
      bundles: { covSplats: Splats.COV },
      capacity: N,
      storage: kind === "compute",
    });
    const reader = new GpuArrayReader(INPUTS).bind(source, "in");
    const writer = makeWriter(kind, {
      outputs: { covSplats: Splats.COV },
      write: (index, o) =>
        GpuSplats.storeCov(
          o.covSplats,
          GpuSplats.CovSplat(
            reader.load("a", index).xyz,
            reader.load("b", index).xyz,
            reader.load("c", index).xyz,
            reader.load("d", index).xyz,
            reader.load("a", index).w,
            reader.load("e", index).xyz,
          ),
        ),
    });
    try {
      writeAll(out, writer, N);
      const gpuData = await out.read();
      const cpu = new ArrayData({
        bundles: { covSplats: Splats.COV },
        count: N,
      });
      covs.forEach((c, i) => Splats.encodeCov(cpu.bundles.covSplats, i, c));
      const a = differing(
        gpuData.bundles.covSplats.channels.covA.data as Uint32Array,
        cpu.bundles.covSplats.channels.covA.data,
      );
      const b = differing(
        gpuData.bundles.covSplats.channels.covB.data as Uint32Array,
        cpu.bundles.covSplats.channels.covB.data,
      );
      expect(a.length, "splats whose covA differs").toBeLessThanOrEqual(
        N * 0.02,
      );
      // ln|correlation| near +-1 is tiny, so f32 rounding often picks another half code
      expect(b.length, "splats whose covB differs").toBeLessThanOrEqual(
        N * 0.1,
      );

      const bundle = asLayout(gpuData.bundles.covSplats, Splats.isCov);
      const decoded = ALL.map(
        (i) => Splats.decodeCov(bundle, i, Splats.makeCovSplat()).cov,
      );
      const indices = [...new Set([...a, ...b])];
      // Diagonal: two half steps of its ln
      for (const k of ["xx", "yy", "zz"] as const) {
        expectWithin(indices, `cov ${k} of splat`, (i) => [
          lnError(decoded[i][k], covs[i].cov[k]),
          lnHalfSteps(covs[i].cov[k]),
        ]);
      }
      // Off-diagonal: those plus the correlation's half rounding, relative to the largest variance
      for (const k of ["xy", "xz", "yz"] as const) {
        expectWithin(indices, `cov ${k} of splat`, (i) => {
          const c = covs[i].cov;
          const scale = Math.max(c.xx, c.yy, c.zz);
          return [
            Math.abs(decoded[i][k] - c[k]),
            scale * (lnHalfSteps(scale) + 1e-3),
          ];
        });
      }
    } finally {
      writer.dispose();
      out.dispose();
      source.dispose();
    }
  },
);

test.for(
  writerKinds.flatMap((writer) =>
    [false, true].map((lodOpacity) => ({
      ...writer,
      lodOpacity,
      label: `${writer.label}${lodOpacity ? ", lodOpacity" : ""}`,
    })),
  ),
)(
  "GpuSplats.storePacked (TSL encode$label) matches the CPU's bits",
  async ({ kind, lodOpacity }, { renderer }) => {
    const encoding = { ...Splats.DEFAULT_PACKED_ENCODING, lodOpacity };
    // Opacities up to 2 with the flag
    const stored = lodOpacity
      ? floats.map((s) => ({ ...s, opacity: s.opacity * 2 }))
      : floats;
    const scale = lodOpacity ? 2 : 1;
    const source = inputArrays(renderer, (i) => splatVectors(floats[i]));
    const out = new GpuArrays({
      renderer,
      bundles: { packedSplats: Splats.PACKED },
      capacity: N,
      storage: kind === "compute",
    });
    const reader = new GpuArrayReader(INPUTS).bind(source, "in");
    const writer = makeWriter(kind, {
      outputs: { packedSplats: Splats.PACKED },
      write: (index, o) => {
        const s = splatFrom(reader, index).toVar();
        s.get("opacity").mulAssign(scale);
        GpuSplats.storePacked(o.packedSplats, s, encoding);
      },
    });
    try {
      writeAll(out, writer, N);
      const gpuData = await out.read();
      const cpu = Splats.make(N, { layout: "packedSplats", encoding });
      stored.forEach((s, i) =>
        Splats.encodePacked(cpu.bundles.packedSplats, i, s),
      );
      const indices = differing(
        gpuData.bundles.packedSplats.channels.packed.data as Uint32Array,
        cpu.bundles.packedSplats.channels.packed.data,
      );
      expect(indices.length, "splats whose words differ").toBeLessThanOrEqual(
        N * 0.02,
      );

      const bundle = asLayout(gpuData.bundles.packedSplats, Splats.isPacked);
      const decoded = ALL.map((i) =>
        Splats.decodePacked(bundle, i, Splats.makeSplat(), encoding),
      );
      expectWithin(ALL, "opacity of splat", (i) => [
        Math.abs(decoded[i].opacity - Math.min(stored[i].opacity, scale)),
        scale / 255,
      ]);
      expectWithin(indices, "rotation of splat", (i) => [
        quatAngle(decoded[i].quaternion, floats[i].quaternion),
        2,
      ]);
      expectWithin(indices, "red of splat", (i) => [
        Math.abs(decoded[i].rgb.r - floats[i].rgb.r),
        1 / 255,
      ]);
      expectWithin(indices, "scale y of splat", (i) => [
        lnError(decoded[i].scales.y, floats[i].scales.y),
        21 / 254,
      ]);
    } finally {
      writer.dispose();
      out.dispose();
      source.dispose();
    }
  },
);

test("a writer decodes and re-encodes ext splats unchanged", async ({
  renderer,
}) => {
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count: N,
  });
  inputs.forEach((s, i) => Splats.encodeExt(data.bundles.extSplats, i, s));
  const gpu = GpuArrays.fromData(renderer, data);
  const out = new GpuArrays({
    renderer,
    bundles: { extSplats: Splats.EXT },
    capacity: N,
  });
  const reader = new GpuExtSplatReader().bind(gpu);
  const writer = new GpuArrayWriter({
    outputs: { extSplats: Splats.EXT },
    write: (index, o) =>
      GpuSplats.storeExt(
        o.extSplats,
        reader.loadSplat(index),
        reader.loadPbr(index),
      ),
  });
  try {
    out.write(writer, { count: N });
    const back = asLayout((await out.read()).bundles.extSplats, Splats.isExt);
    expectExtBudget(
      ALL,
      ALL.map((i) => Splats.decodeExt(back, i, Splats.makeExtSplat())),
      ALL.map((i) =>
        Splats.decodeExt(data.bundles.extSplats, i, Splats.makeExtSplat()),
      ),
    );
  } finally {
    writer.dispose();
    out.dispose();
    gpu.dispose();
  }
});
