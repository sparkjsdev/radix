import * as THREE from "three";
import { NodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Encoding,
  GpuArrayReader,
  GpuArrays,
  TSL,
  defineBundle,
  type BundleDef,
  type TslNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import { dataOf, pattern } from "../helpers.js";

const { Fn, float, positionGeometry, uint, uv, vec4 } = TSL;

const SIZE = 64;
const target = new THREE.RenderTarget(SIZE, SIZE, {
  type: THREE.FloatType,
  depthBuffer: false,
});
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

async function renderIndexed(
  renderer: WebGPURenderer,
  values: (index: TslNode) => TslNode[],
) {
  const material = new NodeMaterial();
  material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  material.fragmentNode = Fn(() => {
    const index = uint(uv().x.mul(SIZE))
      .add(uint(uv().y.mul(SIZE)).mul(SIZE))
      .toVar();
    const [a, b] = values(index);
    return vec4(a, b, float(index), 1);
  })();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene().add(quad);

  try {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    return (await renderer.readRenderTargetPixelsAsync(
      target,
      0,
      0,
      SIZE,
      SIZE,
    )) as Float32Array;
  } finally {
    quad.geometry.dispose();
    material.dispose();
  }
}

const cases: {
  name: string;
  def: BundleDef;
  value: (i: number) => [number, number];
  output: (reader: GpuArrayReader, index: TslNode) => TslNode[];
}[] = [
  {
    name: "float32x2",
    def: defineBundle({ v: "float32x2" }),
    value: (i) => [pattern("float32", i, 0), pattern("float32", i, 1)],
    output: (reader, index) => [
      reader.load("v", index).x,
      reader.load("v", index).y,
    ],
  },
  {
    name: "uint32 packed 4",
    def: defineBundle({ v: "uint32" }, { packing: 4 }),
    value: (i) => [(i * 5 + 1) & 0xffffff, 0],
    output: (reader, index) => [float(reader.load("v", index)), float(0)],
  },
  {
    name: "float16x2 packed 2",
    def: defineBundle({ v: "float16x2" }, { packing: 2 }),
    value: (i) => [
      Encoding.decodeHalf(pattern("float16", i, 0)),
      Encoding.decodeHalf(pattern("float16", i, 1)),
    ],
    output: (reader, index) => [
      reader.load("v", index).x,
      reader.load("v", index).y,
    ],
  },
  {
    name: "unorm8x4",
    def: defineBundle({ v: "unorm8x4" }),
    value: (i) => [
      pattern("unorm8", i, 0) / 255,
      pattern("unorm8", i, 3) / 255,
    ],
    output: (reader, index) => [
      reader.load("v", index).x,
      reader.load("v", index).w,
    ],
  },
];

test.for(cases)(
  "GpuArrayReader $name in a shader",
  async ({ name, def, value, output }, { renderer }) => {
    const count = 3001;
    const data = dataOf(def, count);
    if (name.startsWith("uint32")) {
      data.bundles.b.channels.v.data.forEach((_, i, a) => (a[i] = value(i)[0]));
    }
    const gpu = GpuArrays.fromData(renderer, data);
    const reader = new GpuArrayReader(def).bind(gpu, "b");
    try {
      const pixels = await renderIndexed(renderer, (index) =>
        output(reader, index),
      );
      const seen = new Set<number>();
      let worst = { difference: 0, index: 0 };
      for (let p = 0; p < pixels.length; p += 4) {
        const index = pixels[p + 2];
        seen.add(index);
        const expected = index < count ? value(index) : [0, 0];
        const difference = Math.max(
          Math.abs(pixels[p] - expected[0]),
          Math.abs(pixels[p + 1] - expected[1]),
        );
        if (difference > worst.difference) {
          worst = { difference, index };
        }
      }
      expect(worst.difference, `element ${worst.index}`).toBeLessThanOrEqual(
        1e-6,
      );
      expect(seen.size).toBe(SIZE * SIZE);
    } finally {
      gpu.dispose();
    }
  },
);
