import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
  GpuArrays,
  GpuArrayWriter,
  GpuEncoding,
  GpuSh,
  GpuShPalette,
  GpuShReader,
  Sh,
  ShPalette,
  SplatCollection,
  SplatGenerator,
  TSL,
  defineBundle,
  type ShDegree,
  type StoredSplats,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import {
  drawObjects,
  makeCamera,
  meanAbsDiff,
  randomSplats,
  shCoefficients,
  shData,
  splatData,
  turned,
} from "../helpers.js";

const {
  exp2,
  float,
  floatBitsToUint,
  normalize,
  select,
  sin,
  cos,
  uint,
  uvec4,
  vec3,
  vec4,
} = TSL;

const COUNT = 1500;
const CODECS = ["ext", "packed"] as const;
const values = shCoefficients(COUNT, 7);
const splats = randomSplats(COUNT, 11);

// Splat i's direction, the same on the CPU and the GPU
const dirOf = (i: number) =>
  new THREE.Vector3(
    Math.sin(i),
    Math.cos(i * 1.3),
    Math.sin(i * 0.7) + 0.2,
  ).normalize();
const dirNode = (index: TslNode) => {
  const i = float(index);
  return normalize(vec3(sin(i), cos(i.mul(1.3)), sin(i.mul(0.7)).add(0.2)));
};

const OUT = defineBundle({ rgb: "float32x4" });

// color() is given the origin and the direction as the center, so looks along it
async function gpuColors(
  renderer: WebGPURenderer,
  reader: GpuShReader,
  degree: number,
  count: number,
  path: "band" | "color" = "band",
) {
  GpuSh.maxDegree.value = Sh.MAX_DEGREE;
  const out = new GpuArrays({
    renderer,
    bundles: { out: OUT },
    capacity: count,
  });
  const writer = new GpuArrayWriter({
    outputs: { out: OUT },
    write: (index, o) => {
      const color =
        path === "color"
          ? reader.color(index, vec3(0, 0, 0), dirNode(index))
          : GpuSh.evaluate(dirNode(index), degree, (band) =>
              reader.band(index, band),
            );
      o.out.rgb.assign(vec4(color, 0));
    },
  });
  try {
    out.write(writer, { count });
    return (await out.read()).bundles.out.channels.rgb.data as Float32Array;
  } finally {
    writer.dispose();
    out.dispose();
  }
}

function compareColors(
  gpu: Float32Array,
  count: number,
  degree: number,
  decode: (i: number, out: Float32Array) => ArrayLike<number>,
) {
  const coeffs = new Float32Array(Sh.VALUES);
  const cpu = [0, 0, 0];
  let worst = 0;
  for (let i = 0; i < count; i += 1) {
    Sh.evaluate(decode(i, coeffs), dirOf(i), degree, cpu);
    for (let c = 0; c < 3; c += 1) {
      worst = Math.max(
        worst,
        Math.abs(gpu[i * 4 + c] - cpu[c]) / (1 + Math.abs(cpu[c])),
      );
    }
  }
  return worst;
}

test.for(
  CODECS.flatMap((codec) =>
    ([4, 3, 2, 1] as ShDegree[]).map((degree) => ({ codec, degree })),
  ),
)(
  "SH: $codec per splat at degree $degree (of a degree-4 bundle) decodes as on the CPU",
  async ({ codec, degree }, { renderer }) => {
    const data = shData(splats, codec, values, 4);
    const arrays = GpuArrays.fromData(renderer, data);
    const reader = new GpuShReader({ codec, degree }).bind(arrays);
    try {
      for (const path of ["band", "color"] as const) {
        const worst = compareColors(
          await gpuColors(renderer, reader, degree, COUNT, path),
          COUNT,
          degree,
          Sh.decoder(data),
        );
        expect(worst, `${path}()`).toBeLessThan(1e-3);
      }
    } finally {
      arrays.dispose();
    }
  },
);

test.for([
  { codec: "ext", stride3: 4, stride4: 6 },
  { codec: "packed", stride3: 3, stride4: 5 },
] as const)(
  "SH: $codec palette (degree 3 at strides 4 and $stride3, degree 4 at 8 and $stride4) decodes as on the CPU",
  async ({ codec, stride3, stride4 }, { renderer }) => {
    const size = 300;
    const cases: [ShDegree, number | undefined][] = [
      [3, undefined],
      [3, stride3],
      [4, undefined],
      [4, stride4],
    ];
    for (const [degree, stride] of cases) {
      const palette = ShPalette.create({ codec, degree, size, stride });
      values.slice(0, size).forEach((c, n) => palette.set(n, c));
      const data = splatData(splats);
      const labels = data.addBundle("shLabel", Sh.LABEL).bundles.shLabel
        .channels.label.data;
      for (let i = 0; i < COUNT; i += 1) {
        labels[i] = (i * 7) % size;
      }
      const arrays = GpuArrays.fromData(renderer, data);
      const entries = GpuShPalette.upload(renderer, palette);
      const reader = new GpuShReader({ codec, degree, palette: true }).bind(
        arrays,
        entries,
      );
      try {
        for (const path of ["band", "color"] as const) {
          const worst = compareColors(
            await gpuColors(renderer, reader, degree, COUNT, path),
            COUNT,
            degree,
            (i, out) => palette.get(labels[i], out),
          );
          expect(
            worst,
            `degree ${degree}, stride ${palette.stride}, ${path}()`,
          ).toBeLessThan(1e-3);
        }
      } finally {
        arrays.dispose();
        entries.dispose();
      }
    }
  },
);

test.for(CODECS)(
  "SH: a degree-4 %s reader bound to degree 3, 2 and 1 data reads what they have",
  async (codec, { renderer }) => {
    for (const degree of [3, 2, 1] as ShDegree[]) {
      const data = splatData(splats);
      Sh.add(data, codec, degree);
      const encode = Sh.encoder(data);
      values.forEach((c, i) => encode(i, c));
      const arrays = GpuArrays.fromData(renderer, data);
      const reader = new GpuShReader({ codec, degree: 4 }).bind(arrays);
      try {
        const worst = compareColors(
          await gpuColors(renderer, reader, 4, COUNT, "color"),
          COUNT,
          degree,
          Sh.decoder(data),
        );
        expect(worst, `degree ${degree}`).toBeLessThan(1e-3);
      } finally {
        arrays.dispose();
      }
    }
  },
);

test("SH: ext / packed decoders equal their earlier formulas bit for bit", async ({
  renderer,
}) => {
  const outputs = {
    ext: defineBundle({ fresh: "uint32x4", earlier: "uint32x4" }),
    packed: defineBundle({ v: "uint32x4" }),
  };
  const count = 65536;
  const out = new GpuArrays({
    renderer,
    bundles: outputs,
    capacity: count,
  });
  const bits = (v: TslNode) => floatBitsToUint(v);
  const differs = (a: TslNode, b: TslNode) =>
    select(bits(a).equal(bits(b)), uint(0), uint(1));
  // Byte 0 lowest
  const wordOf = (b: TslNode[]) =>
    b[0]
      .bitOr(b[1].shiftLeft(uint(8)))
      .bitOr(b[2].shiftLeft(uint(16)))
      .bitOr(b[3].shiftLeft(uint(24)));
  const writer = new GpuArrayWriter({
    outputs,
    write: (index, o) => {
      // ext: every exponent, sign set and byte value
      const byte = index.bitAnd(uint(255)).toVar();
      const word = byte
        .bitOr(byte.bitXor(uint(0x5a)).shiftLeft(uint(8)))
        .bitOr(uint(255).sub(byte).shiftLeft(uint(16)))
        .bitOr(
          index
            .shiftRight(uint(8))
            .bitAnd(uint(7))
            .bitOr(
              index.shiftRight(uint(11)).bitAnd(uint(31)).shiftLeft(uint(3)),
            )
            .shiftLeft(uint(24)),
        )
        .toVar();
      const fresh = GpuEncoding.decodeExtRgb(word).toVar();
      // 2^(e - 15) exactly, as exp2 may round
      const unit = float(uint(1).shiftLeft(word.shiftRight(uint(27))))
        .mul(2 ** -15)
        .div(255.0)
        .toVar();
      const channel = (shift: number, signBit: number) => {
        const value = float(
          word.shiftRight(uint(shift)).bitAnd(uint(0xff)),
        ).mul(unit);
        return select(
          word.bitAnd(uint(signBit)).notEqual(uint(0)),
          value.negate(),
          value,
        );
      };
      const earlier = vec3(
        channel(0, 0x1000000),
        channel(8, 0x2000000),
        channel(16, 0x4000000),
      ).toVar();
      o.ext.fresh.assign(
        uvec4(bits(fresh.x), bits(fresh.y), bits(fresh.z), word),
      );
      o.ext.earlier.assign(
        uvec4(bits(earlier.x), bits(earlier.y), bits(earlier.z), uint(0)),
      );

      // packed band 1: every scale code with values in every byte lane
      const code = index.shiftRight(uint(8)).toVar();
      const v = (k: number) => byte.add(uint(k * 37)).bitAnd(uint(255));
      const texel = uvec4(
        wordOf([code, v(0), v(1), v(2)]),
        wordOf([v(3), v(4), v(5), v(6)]),
        wordOf([v(7), v(8), uint(0), uint(0)]),
        uint(0),
      ).toVar();
      const decoded = GpuSh.codec("packed").decodeBand(1, () => texel);
      const scale = select(
        code.equal(uint(0)),
        float(0),
        exp2(float(code).sub(192).div(16)),
      )
        .div(127)
        .toVar();
      let mismatches: TslNode = uint(0);
      for (let k = 0; k < 9; k += 1) {
        const f = float(v(k));
        const previous = select(f.greaterThanEqual(128), f.sub(256), f).mul(
          scale,
        );
        mismatches = mismatches.add(
          differs(decoded[Math.floor(k / 3)][["x", "y", "z"][k % 3]], previous),
        );
      }
      o.packed.v.assign(uvec4(mismatches, bits(decoded[0].x), code, byte));
    },
  });
  try {
    out.write(writer, { count });
    const read = (await out.read()).bundles;
    const fresh = read.ext.channels.fresh.data as Uint32Array;
    const earlier = read.ext.channels.earlier.data as Uint32Array;
    const packed = read.packed.channels.v.data as Uint32Array;
    const asFloat = (raw: number) =>
      `${new Float32Array(new Uint32Array([raw]).buffer)[0]} (${raw.toString(16)})`;

    let word = 0;
    let channels: string[] = [];
    for (let i = 0; i < count && channels.length === 0; i += 1) {
      word = fresh[i * 4 + 3];
      channels = [0, 1, 2]
        .filter((c) => fresh[i * 4 + c] !== earlier[i * 4 + c])
        .map(
          (c) =>
            `${"rgb"[c]} ${asFloat(fresh[i * 4 + c])} vs ${asFloat(earlier[i * 4 + c])}`,
        );
    }
    expect(channels, `ext word ${word.toString(16)}`).toEqual([]);

    let [differing, code, byte] = [0, 0, 0];
    for (let i = 0; i < count && differing === 0; i += 1) {
      [differing, code, byte] = [
        packed[i * 4],
        packed[i * 4 + 2],
        packed[i * 4 + 3],
      ];
    }
    expect(
      differing,
      `packed scale code ${code}, byte ${byte}: values that differ`,
    ).toBe(0);
  } finally {
    writer.dispose();
    out.dispose();
  }
});

test("SH: a GpuShReader in a generator of one's own matches fromSplats", async ({
  renderer,
}) => {
  const camera = makeCamera(renderer, [0.2, 0.3, 1]);
  const b = turned(0.7, 0.6, 0.8);
  const data = shData(splats, "packed", values);
  const arrays = GpuArrays.fromData(renderer, data);
  const base = SplatGenerator.fromSplats();
  const sh = new GpuShReader({ codec: "packed", degree: 3 });
  const own: SplatGenerator<StoredSplats> = {
    generateSplat(i, context = SplatGenerator.context) {
      const stored = arrays.count - 1;
      const index = TSL.uint(stored).sub(i).toVar();
      return sh.apply(
        base.generateSplat!(index, context),
        index,
        context.viewOrigin,
      );
    },
    bind(d, context) {
      base.bind!(d, context);
      sh.bind(d.splats);
    },
  };
  try {
    const pixels = await drawObjects(
      renderer,
      [
        {
          generator: own,
          data: { splats: arrays },
          count: arrays.count,
          matrixWorld: b,
        },
      ],
      camera,
    );
    const reference = await drawObjects(
      renderer,
      [SplatCollection.arrays(arrays, { matrixWorld: b })],
      camera,
    );
    expect(meanAbsDiff(pixels, reference)).toBeLessThan(0.5);
  } finally {
    arrays.dispose();
  }
});
