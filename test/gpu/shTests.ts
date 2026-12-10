import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  GpuArrays,
  GpuShPalette,
  Sh,
  ShPalette,
  SplatCollection,
  Splats,
  loadSplatFile,
  loadSplats,
  writeSplats,
  type AnySplatObject,
  type ExtSplat,
  type ShCodecName,
  type ShDegree,
} from "@sparkjsdev/radix";
import {
  drawWith,
  makeCamera,
  makeSplats,
  meanAbsDiff,
  randomSplats,
  rng,
  splatData,
  type Check,
} from "./renderUtils.js";

const COUNT = 1500;

function coefficients(count: number, seed: number) {
  const random = rng(seed);
  return Array.from({ length: count }, (_, i) =>
    Float32Array.from(
      { length: Sh.VALUES },
      () => (random() - 0.5) * (i % 97 === 0 ? 6 : 0.5),
    ),
  );
}

function shData(
  splats: ExtSplat[],
  codec: ShCodecName,
  values: Float32Array[],
  degree: ShDegree = 3,
) {
  const data = splatData(splats);
  Sh.add(data, codec, degree);
  const encode = Sh.encoder(data);
  values.forEach((c, i) => encode(i, c));
  return data;
}

// The SH color seen from eye, in world space, baked into rgb
function baked(
  data: ArrayData,
  matrix: THREE.Matrix4,
  eye: THREE.Vector3,
  degree = 3,
  palette?: { palette: ShPalette; labels: ArrayLike<number> },
) {
  const out = splatData(
    Array.from({ length: data.count }, () => Splats.makeExtSplat()),
  );
  const decode = Splats.decoder(Splats.get(data).bundle);
  const encode = Splats.encoder(Splats.get(out).bundle);
  const decodeSh = palette
    ? (i: number, c: Float32Array) => palette.palette.get(palette.labels[i], c)
    : Sh.decoder(data);
  const origin = eye.clone().applyMatrix4(matrix.clone().invert());
  const s = Splats.makeExtSplat();
  const coeffs = new Float32Array(Sh.VALUES);
  const color = [0, 0, 0];
  const dir = new THREE.Vector3();
  for (let i = 0; i < data.count; i += 1) {
    decode(i, s);
    dir.set(s.center.x, s.center.y, s.center.z).sub(origin).normalize();
    Sh.evaluate(decodeSh(i, coeffs), dir, degree, color);
    s.rgb.r = Math.max(0, s.rgb.r + color[0]);
    s.rgb.g = Math.max(0, s.rgb.g + color[1]);
    s.rgb.b = Math.max(0, s.rgb.b + color[2]);
    encode(i, s);
  }
  return out;
}

const turned = (angle: number, scale: number, x: number) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, 0.1, -0.5),
    new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0.3, 1, 0.2).normalize(),
      angle,
    ),
    new THREE.Vector3(scale, scale, scale),
  );

async function drawObjects(
  renderer: WebGPURenderer,
  objects: AnySplatObject[],
  camera: THREE.PerspectiveCamera,
  objectParams = {},
) {
  const splats = makeSplats(renderer, {
    collection: new SplatCollection(objects),
    objectParams,
  });
  try {
    return await drawWith(renderer, splats, camera);
  } finally {
    splats.dispose();
  }
}

export async function runShTests(renderer: WebGPURenderer, check: Check) {
  const values = coefficients(COUNT, 7);
  const splats = randomSplats(COUNT, 11);

  const camera = makeCamera(renderer, [0.2, 0.3, 1]);
  const eye = camera.position.clone();
  const a = new THREE.Matrix4();
  const b = turned(0.7, 0.6, 0.8);

  await check(
    "SH: the projection adds each object's SH seen from its view origin (two placements)",
    async () => {
      const data = shData(splats, "ext", values);
      const arrays = GpuArrays.fromData(renderer, data);
      const refA = GpuArrays.fromData(renderer, baked(data, a, eye));
      const refB = GpuArrays.fromData(renderer, baked(data, b, eye));
      try {
        const pixels = await drawObjects(
          renderer,
          [
            SplatCollection.arrays(arrays, { matrixWorld: a }),
            SplatCollection.arrays(arrays, { matrixWorld: b }),
          ],
          camera,
        );
        const reference = await drawObjects(
          renderer,
          [
            SplatCollection.arrays(refA, { matrixWorld: a }),
            SplatCollection.arrays(refB, { matrixWorld: b }),
          ],
          camera,
        );
        const plain = await drawObjects(
          renderer,
          [
            SplatCollection.arrays(arrays, { matrixWorld: a, sh: false }),
            SplatCollection.arrays(arrays, { matrixWorld: b, sh: false }),
          ],
          camera,
        );
        const diff = meanAbsDiff(pixels, reference);
        const effect = meanAbsDiff(plain, reference);
        return diff < 0.5 && effect > 2
          ? undefined
          : `mean difference ${diff.toFixed(3)} from baked (SH changes ${effect.toFixed(2)})`;
      } finally {
        [arrays, refA, refB].forEach((x) => x.dispose());
      }
    },
  );

  await check("SH: objectParams.maxShDegree caps the drawn bands", async () => {
    const data = shData(splats, "ext", values);
    const arrays = GpuArrays.fromData(renderer, data);
    const ref1 = GpuArrays.fromData(renderer, baked(data, a, eye, 1));
    const plain = GpuArrays.fromData(renderer, splatData(splats));
    try {
      const capped = await drawObjects(
        renderer,
        [SplatCollection.arrays(arrays)],
        camera,
        { maxShDegree: 1 },
      );
      const reference = await drawObjects(
        renderer,
        [SplatCollection.arrays(ref1)],
        camera,
      );
      const off = await drawObjects(
        renderer,
        [SplatCollection.arrays(arrays)],
        camera,
        { maxShDegree: 0 },
      );
      const none = await drawObjects(
        renderer,
        [SplatCollection.arrays(plain)],
        camera,
      );
      const d1 = meanAbsDiff(capped, reference);
      const d0 = meanAbsDiff(off, none);
      return d1 < 0.5 && d0 < 0.01
        ? undefined
        : `degree 1: ${d1.toFixed(3)}, degree 0: ${d0.toFixed(3)}`;
    } finally {
      [arrays, ref1, plain].forEach((x) => x.dispose());
    }
  });

  await check(
    "SH: degree 4 per splat (ext and packed) drawn as baked, and maxShDegree 3 draws its degree-3 prefix",
    async () => {
      for (const codec of ["ext", "packed"] as const) {
        const data = shData(splats, codec, values, 4);
        const arrays = GpuArrays.fromData(renderer, data);
        const [ref4, ref3] = [
          GpuArrays.fromData(renderer, baked(data, b, eye, 4)),
          GpuArrays.fromData(renderer, baked(data, b, eye, 3)),
        ];
        try {
          const full = await drawObjects(
            renderer,
            [SplatCollection.arrays(arrays, { matrixWorld: b })],
            camera,
          );
          const capped = await drawObjects(
            renderer,
            [SplatCollection.arrays(arrays, { matrixWorld: b })],
            camera,
            { maxShDegree: 3 },
          );
          const [want4, want3] = [
            await drawObjects(
              renderer,
              [SplatCollection.arrays(ref4, { matrixWorld: b })],
              camera,
            ),
            await drawObjects(
              renderer,
              [SplatCollection.arrays(ref3, { matrixWorld: b })],
              camera,
            ),
          ];
          const [d4, d3, band4] = [
            meanAbsDiff(full, want4),
            meanAbsDiff(capped, want3),
            meanAbsDiff(want4, want3),
          ];
          if (d4 >= 0.5 || d3 >= 0.5 || band4 <= 0.5) {
            return `${codec}: degree 4 ${d4.toFixed(3)}, capped at 3 ${d3.toFixed(3)} from baked (band 4 changes ${band4.toFixed(2)})`;
          }
        } finally {
          [arrays, ref4, ref3].forEach((x) => x.dispose());
        }
      }
      return undefined;
    },
  );

  await check("SH: palettes of both codecs in one collection", async () => {
    const size = 200;
    const palettes = (["ext", "packed"] as const).map((codec) => {
      const palette = ShPalette.create({ codec, degree: 3, size });
      values.slice(0, size).forEach((c, n) => palette.set(n, c));
      return palette;
    });
    const data = splatData(splats);
    const labels = data.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
      .label.data;
    for (let i = 0; i < COUNT; i += 1) {
      labels[i] = (i * 13) % size;
    }
    const arrays = GpuArrays.fromData(renderer, data);
    const entries = palettes.map((palette) =>
      GpuShPalette.upload(renderer, palette),
    );
    const refs = palettes.map((palette, k) =>
      GpuArrays.fromData(
        renderer,
        baked(data, k ? b : a, eye, 3, { palette, labels }),
      ),
    );
    try {
      const pixels = await drawObjects(
        renderer,
        [
          SplatCollection.arrays(arrays, {
            matrixWorld: a,
            shPalette: entries[0],
          }),
          SplatCollection.arrays(arrays, {
            matrixWorld: b,
            shPalette: entries[1],
          }),
        ],
        camera,
      );
      const reference = await drawObjects(
        renderer,
        [
          SplatCollection.arrays(refs[0], { matrixWorld: a }),
          SplatCollection.arrays(refs[1], { matrixWorld: b }),
        ],
        camera,
      );
      const diff = meanAbsDiff(pixels, reference);
      return diff < 0.5
        ? undefined
        : `mean difference ${diff.toFixed(3)} from baked`;
    } finally {
      [arrays, ...entries, ...refs].forEach((x) => x.dispose());
    }
  });

  await check(
    "SH: RAD clustered SH through workers: the palette written there and back, loaded there as here, and expanded per splat by loadSplats",
    async () => {
      const size = 100;
      const palette = ShPalette.create({ codec: "ext", degree: 3, size });
      values.slice(0, size).forEach((c, n) => palette.set(n, c));
      const data = splatData(splats);
      data
        .addBundle("shLabel", Sh.LABEL)
        .bundles.shLabel.channels.label.data.forEach(
          (_, i, l) => (l[i] = (i * 3) % size),
        );
      const entries = (p?: ShPalette) =>
        p?.data.bundles.shPalette.channels.shEntries.data.subarray(
          0,
          p.data.count * 4,
        );
      const words = entries(palette)!.slice();
      const rad = await writeSplats(data, "rad", {
        worker: true,
        shPalette: palette,
        radSh: "f32",
      });
      if (entries(palette)!.some((w, i) => w !== words[i])) {
        return "the palette did not come back from the worker";
      }
      const [there, here] = [
        await loadSplatFile(rad.slice(), { name: "x.rad", worker: true }),
        await loadSplatFile(rad.slice(), { name: "x.rad", worker: false }),
      ];
      // The same words there and here, and the source's values, as ext may pick another exponent
      const [a, b] = [entries(there.shPalette), entries(here.shPalette)];
      if (!a || !b || a.length !== b.length || a.some((w, i) => w !== b[i])) {
        return `palettes: ${a?.length} words there, ${b?.length} here`;
      }
      for (let n = 0; n < size; n += 1) {
        const [x, y] = [there.shPalette!.get(n), palette.get(n)];
        if (x.some((v, k) => v !== y[k])) {
          return `entry ${n} differs from the source`;
        }
      }
      // data's arrays came back from the worker as new ones
      const sent = data.bundles.shLabel.channels.label.data;
      const [la, lb] = [
        (there.splats as ArrayData).bundles.shLabel?.channels.label.data,
        (here.splats as ArrayData).bundles.shLabel?.channels.label.data,
      ];
      if (
        !la ||
        !lb ||
        !la.every((l, i) => l === lb[i] && (i >= COUNT || l === sent[i]))
      ) {
        return "labels differ";
      }
      // Within ext's steps of the entry, as the expansion encodes it again
      const [ea, eb]: ArrayData[] = [
        await loadSplats(rad.slice(), { name: "x.rad", worker: true }),
        await loadSplats(rad.slice(), { name: "x.rad", worker: false }),
      ];
      const found = Sh.find(ea.bundles);
      if (ea.bundles.shLabel || found?.codec !== "ext" || found.degree !== 3) {
        return `loadSplats: shLabel ${Boolean(ea.bundles.shLabel)}, SH ${found?.codec} ${found?.degree}`;
      }
      const [da, db] = [Sh.decoder(ea), Sh.decoder(eb)];
      const [x, y, z] = [
        new Float32Array(Sh.VALUES),
        new Float32Array(Sh.VALUES),
        new Float32Array(Sh.VALUES),
      ];
      for (let i = 0; i < ea.count; i += 1) {
        da(i, x);
        db(i, y);
        there.shPalette!.get(la[i], z);
        if (
          x.some(
            (v, k) =>
              v !== y[k] ||
              Math.abs(v - z[k]) > 0.01 * Math.max(1, Math.abs(z[k])),
          )
        ) {
          return `loadSplats: splat ${i} differs from its palette entry`;
        }
      }
      return undefined;
    },
  );
}
