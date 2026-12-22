import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  GpuArrays,
  GpuCovSplatReader,
  GpuExtSplatReader,
  GpuPackedSplatReader,
  GpuSplatReader,
  Splats,
  TSL,
  type ExtSplat,
  type Splat,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import {
  expectWithin,
  lnError,
  quatAngle,
  randomExtSplats,
  vecAngle,
  writeFloats,
} from "../helpers.js";

const { vec4 } = TSL;

const N = 3000;
const inputs = randomExtSplats(N, 777).splats;

function layoutData(renderer: WebGPURenderer, inputs: ExtSplat[]) {
  const data = new ArrayData({
    bundles: {
      extSplats: Splats.EXT,
      covSplats: Splats.COV,
      packedSplats: Splats.PACKED,
    },
    count: inputs.length,
  });
  inputs.forEach((s, i) => {
    Splats.encodeExt(data.bundles.extSplats, i, s);
    Splats.encodeCov(data.bundles.covSplats, i, {
      ...Splats.toCov(s, Splats.makeCovSplat()),
      normal: s.normal,
    });
    Splats.encodePacked(data.bundles.packedSplats, i, s);
  });
  return { data, gpu: GpuArrays.fromData(renderer, data) };
}

const splatOutputs = (s: TslNode) => [
  vec4(s.get("center"), s.get("opacity")),
  vec4(s.get("scales"), 0),
  s.get("quaternion"),
  vec4(s.get("rgb"), 0),
];

type Floats = Awaited<ReturnType<typeof writeFloats>>;

function splatOf(f: Floats, i: number): Splat {
  const [a, b, c, d] = [f.a(i), f.b(i), f.c(i), f.d(i)];
  return {
    center: { x: a[0], y: a[1], z: a[2] },
    opacity: a[3],
    scales: { x: b[0], y: b[1], z: b[2] },
    quaternion: { x: c[0], y: c[1], z: c[2], w: c[3] },
    rgb: { r: d[0], g: d[1], b: d[2] },
  };
}

const splatsOf = (f: Floats) =>
  Array.from({ length: N }, (_, i) => splatOf(f, i));

// Tolerances of the GPU's f32 math against the CPU's f64
function expectSplats(gpu: Splat[], cpu: Splat[]) {
  expectWithin(N, "center of splat", (i) => {
    const [g, c] = [gpu[i].center, cpu[i].center];
    return [
      Math.max(Math.abs(g.x - c.x), Math.abs(g.z - c.z)),
      1e-6 * (1 + Math.abs(c.x) + Math.abs(c.y) + Math.abs(c.z)),
    ];
  });
  expectWithin(N, "opacity of splat", (i) => [
    Math.abs(gpu[i].opacity - cpu[i].opacity),
    1e-6,
  ]);
  expectWithin(N, "scales of splat", (i) => [
    Math.max(
      ...(["x", "y", "z"] as const).map((axis) =>
        cpu[i].scales[axis] > 0
          ? lnError(gpu[i].scales[axis], cpu[i].scales[axis])
          : 0,
      ),
    ),
    1e-4,
  ]);
  expectWithin(N, "rgb of splat", (i) => {
    const [g, c] = [gpu[i].rgb, cpu[i].rgb];
    return [
      Math.max(Math.abs(g.r - c.r), Math.abs(g.b - c.b)),
      1e-5 * (1 + Math.abs(c.r) + Math.abs(c.g) + Math.abs(c.b)),
    ];
  });
  expectWithin(N, "rotation of splat", (i) => [
    quatAngle(gpu[i].quaternion, cpu[i].quaternion),
    0.01,
  ]);
}

// Diagonalizations compare as covariances, since axes are ambiguous where scales are close
function covOf(s: Splat) {
  const c = Splats.toCov(s, Splats.makeCovSplat()).cov;
  return [c.xx, c.yy, c.zz, c.xy, c.xz, c.yz];
}

test("GpuExtSplatReader loadSplat / loadPbr / loadCenter / loadRgb / loadOpacity", async ({
  renderer,
}) => {
  const { data, gpu } = layoutData(renderer, inputs);
  try {
    const reader = new GpuExtSplatReader().bind(gpu);
    const splats = await writeFloats(renderer, N, (index) =>
      splatOutputs(reader.loadSplat(index).toVar()),
    );
    const pbr = await writeFloats(renderer, N, (index) => {
      const p = reader.loadPbr(index).toVar();
      return [
        vec4(p.get("normal"), p.get("roughness")),
        vec4(p.get("metallic"), reader.loadOpacity(index), 0, 0),
        vec4(reader.loadCenter(index), 0),
        vec4(reader.loadRgb(index), 0),
      ];
    });
    const gpuSplats = splatsOf(splats);
    const cpu = inputs.map((_, i) =>
      Splats.decodeExt(data.bundles.extSplats, i, Splats.makeExtSplat()),
    );
    expectSplats(gpuSplats, cpu);

    expectWithin(N, "normal of splat", (i) => {
      const n = pbr.a(i);
      return [vecAngle({ x: n[0], y: n[1], z: n[2] }, cpu[i].normal), 0.001];
    });
    expectWithin(N, "roughness of splat", (i) => [
      Math.abs(pbr.a(i)[3] - cpu[i].roughness),
      1e-6,
    ]);
    expectWithin(N, "metallic of splat", (i) => [
      Math.abs(pbr.b(i)[0] - cpu[i].metallic),
      1e-6,
    ]);

    expect(
      gpuSplats.map((_, i) => [
        pbr.b(i)[1],
        pbr.c(i)[0],
        pbr.c(i)[2],
        pbr.d(i)[1],
      ]),
    ).toEqual(
      gpuSplats.map((s) => [s.opacity, s.center.x, s.center.z, s.rgb.g]),
    );
  } finally {
    gpu.dispose();
  }
});

test("GpuCovSplatReader loadCovSplat, and loadSplat diagonalized", async ({
  renderer,
}) => {
  const { data, gpu } = layoutData(renderer, inputs);
  try {
    const reader = new GpuCovSplatReader().bind(gpu);
    const covs = await writeFloats(renderer, N, (index) => {
      const c = reader.loadCovSplat(index).toVar();
      return [
        vec4(c.get("center"), c.get("opacity")),
        vec4(c.get("xxyyzz"), 0),
        vec4(c.get("xyxzyz"), 0),
        vec4(c.get("rgb"), 0),
      ];
    });
    const splats = await writeFloats(renderer, N, (index) =>
      splatOutputs(reader.loadSplat(index).toVar()),
    );
    const cpu = inputs.map(
      (_, i) =>
        Splats.decodeCov(data.bundles.covSplats, i, Splats.makeCovSplat()).cov,
    );
    const scale = (i: number) => Math.max(cpu[i].xx, cpu[i].yy, cpu[i].zz);
    const error = (actual: number[], i: number) => {
      const c = cpu[i];
      const expected = [c.xx, c.yy, c.zz, c.xy, c.xz, c.yz];
      return Math.max(...actual.map((v, k) => Math.abs(v - expected[k])));
    };

    expectWithin(N, "cov of splat", (i) => {
      const [b, c] = [covs.b(i), covs.c(i)];
      return [error([b[0], b[1], b[2], c[0], c[1], c[2]], i), scale(i) * 1e-5];
    });
    // Diagonalized in f32, so within 1e-4
    expectWithin(N, "diagonalized cov of splat", (i) => [
      error(covOf(splatOf(splats, i)), i),
      scale(i) * 1e-4,
    ]);
  } finally {
    gpu.dispose();
  }
});

test.for([
  { lodOpacity: false, label: "" },
  { lodOpacity: true, label: ", lodOpacity and opacities up to 2" },
])(
  "GpuPackedSplatReader loadSplat with the bundle's encoding$label",
  async ({ lodOpacity }, { renderer }) => {
    const packed = new ArrayData({
      bundles: { packed: Splats.PACKED },
      count: N,
    });
    packed.bundles.packed.meta.encoding = {
      rgbMin: -0.5,
      rgbMax: 1.5,
      lnScaleMin: -10,
      lnScaleMax: 4,
      lodOpacity,
    };
    inputs.forEach((s, i) =>
      Splats.encodePacked(
        packed.bundles.packed,
        i,
        lodOpacity ? { ...s, opacity: s.opacity * 2 } : s,
      ),
    );
    const arrays = GpuArrays.fromData(renderer, packed);
    try {
      const reader = new GpuPackedSplatReader().bind(arrays, "packed");
      expect(reader.opacityScale.value).toBe(lodOpacity ? 2 : 1);
      const splats = await writeFloats(renderer, N, (index) =>
        splatOutputs(reader.loadSplat(index).toVar()),
      );
      const centers = await writeFloats(renderer, N, (index) => [
        vec4(reader.loadCenter(index), reader.loadOpacity(index)),
        vec4(reader.loadRgb(index), 0),
      ]);
      const gpuSplats = splatsOf(splats);
      expectSplats(
        gpuSplats,
        inputs.map((_, i) =>
          Splats.decodePacked(packed.bundles.packed, i, Splats.makeSplat()),
        ),
      );

      expect(
        gpuSplats.map((_, i) => [
          centers.a(i)[0],
          centers.a(i)[3],
          centers.b(i)[2],
        ]),
      ).toEqual(gpuSplats.map((s) => [s.center.x, s.opacity, s.rgb.b]));
      if (lodOpacity) {
        expect(
          Math.max(...gpuSplats.map((s) => s.opacity)),
          "the largest opacity",
        ).toBeGreaterThan(1.5);
      }
    } finally {
      arrays.dispose();
    }
  },
);

test("GpuSplatReader.from(arrays) picks the layout and binds to the splat bundle", async ({
  renderer,
}) => {
  const data = new ArrayData({
    bundles: { packedSplats: Splats.PACKED },
    count: N,
  });
  inputs.forEach((s, i) =>
    Splats.encodePacked(data.bundles.packedSplats, i, s),
  );
  const arrays = GpuArrays.fromData(renderer, data);
  try {
    const reader = GpuSplatReader.from(arrays);
    expect(reader.layout).toBe("packedSplats");
    const out = await writeFloats(renderer, N, (index) => [
      vec4(reader.loadCenter(index), reader.loadOpacity(index)),
    ]);
    const cpu = inputs.map((_, i) =>
      Splats.decodePacked(data.bundles.packedSplats, i, Splats.makeSplat()),
    );

    expect(cpu.map((_, i) => [out.a(i)[0], out.a(i)[2]])).toEqual(
      cpu.map((s) => [s.center.x, s.center.z]),
    );
    expectWithin(N, "opacity of splat", (i) => [
      Math.abs(out.a(i)[3] - cpu[i].opacity),
      1e-6,
    ]);
  } finally {
    arrays.dispose();
  }
});
