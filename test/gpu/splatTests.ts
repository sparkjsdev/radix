// Checks of the splat readers and codecs, GpuArrayWriter, swap, createRenderer and workers
import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  GpuArrayWriter,
  SortKeys,
  Splats,
  TSL,
  WorkerPool,
  defineBundle,
  loadSplats,
  writeSplats,
  type ExtSplat,
  type TslNode,
  type Vec3,
  type WorkerChoice,
} from "@sparkjsdev/radix";
import {
  decodeAngle12,
  decodeCenter,
  decodeDepth20,
  encodeAngle12,
  encodeCenter,
  encodeDepth20,
} from "../../src/render/projection.tsl.js";

const { exp2, float, mix, select, uint, uintBitsToFloat, vec4 } = TSL;

type Check = (
  name: string,
  fn: () => Promise<string | undefined | "skip">,
) => Promise<void>;

// Deterministic random numbers (mulberry32)
let seed = 777;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function randomUnit(): Vec3 {
  for (;;) {
    const v = { x: random() * 2 - 1, y: random() * 2 - 1, z: random() * 2 - 1 };
    const length = Math.hypot(v.x, v.y, v.z);
    if (length > 0.1 && length <= 1) {
      return { x: v.x / length, y: v.y / length, z: v.z / length };
    }
  }
}

function randomSplat(): ExtSplat {
  const axis = randomUnit();
  const angle = random() * Math.PI * 2;
  return {
    center: {
      x: (random() - 0.5) * 20,
      y: (random() - 0.5) * 20,
      z: (random() - 0.5) * 20,
    },
    scales: {
      x: Math.exp(random() * 8 - 6),
      y: Math.exp(random() * 8 - 6),
      z: Math.exp(random() * 8 - 6),
    },
    quaternion: {
      x: axis.x * Math.sin(angle / 2),
      y: axis.y * Math.sin(angle / 2),
      z: axis.z * Math.sin(angle / 2),
      w: Math.cos(angle / 2),
    },
    rgb: { r: random(), g: random(), b: random() },
    opacity: random(),
    normal: randomUnit(),
    roughness: random(),
    metallic: random(),
  };
}

const N = 3000;
const degrees = (radians: number) => (radians * 180) / Math.PI;
// 2 asin(|a - b| / 2), for the same reason
function vecAngle(a: Vec3, b: Vec3) {
  const la = Math.hypot(a.x, a.y, a.z);
  const lb = Math.hypot(b.x, b.y, b.z);
  return degrees(
    2 *
      Math.asin(
        Math.min(
          1,
          Math.hypot(
            a.x / la - b.x / lb,
            a.y / la - b.y / lb,
            a.z / la - b.z / lb,
          ) / 2,
        ),
      ),
  );
}

// The most one writer pass holds: four channels, 64 bytes per texel
const FLOATS = defineBundle({
  a: "float32x4",
  b: "float32x4",
  c: "float32x4",
  d: "float32x4",
});

async function writeFloats(
  renderer: WebGPURenderer,
  count: number,
  write: (index: TslNode) => TslNode[],
) {
  const out = new GpuArrays({
    renderer,
    bundles: { out: FLOATS },
    capacity: count,
  });
  const writer = new GpuArrayWriter({
    outputs: { out: FLOATS },
    write: (index, o) => {
      const values = write(index);
      (["a", "b", "c", "d"] as const).forEach((label, i) => {
        if (values[i]) {
          o.out[label].assign(values[i]);
        }
      });
    },
  });
  try {
    out.write(writer, { count });
    const data = await out.read();
    const c = data.bundles.out.channels;
    const at = (label: string, i: number) =>
      Array.from((c[label].data as Float32Array).subarray(i * 4, i * 4 + 4));
    return {
      a: (i: number) => at("a", i),
      b: (i: number) => at("b", i),
      c: (i: number) => at("c", i),
      d: (i: number) => at("d", i),
    };
  } finally {
    writer.dispose();
    out.dispose();
  }
}

export async function runSplatTests(renderer: WebGPURenderer, check: Check) {
  const inputs = Array.from({ length: N }, randomSplat);

  await check(
    "projection codecs: depth20 within 2^-16 of the depth (clamped to 2^-14..2^18), angle12 within pi / 8192",
    async () => {
      const out = await writeFloats(renderer, N + 2, (index) => {
        const i = uint(index).toVar();
        const t = float(i)
          .div(N - 1)
          .toVar();
        const sweep = exp2(
          mix(float(Math.log2(1e-3)), float(Math.log2(1e5)), t),
        );
        const depth = select(
          i.equal(uint(N)),
          float(1e-6),
          select(i.equal(uint(N + 1)), float(1e7), sweep),
        ).toVar();
        const angle = t.mul(Math.PI).toVar();
        return [
          vec4(
            depth,
            decodeDepth20(encodeDepth20(depth.negate())).negate(),
            angle,
            decodeAngle12(encodeAngle12(angle)),
          ),
        ];
      });
      for (let i = 0; i < N + 2; i += 1) {
        const [depth, back, angle, angleBack] = out.a(i);
        const expected = Math.min(Math.max(depth, 2 ** -14), 2 ** 18);
        if (!(Math.abs(back / expected - 1) <= 2 ** -16 * 1.01)) {
          return `depth ${depth} came back ${back}`;
        }
        const turn = Math.abs(angleBack - angle) % Math.PI;
        if (i < N && Math.min(turn, Math.PI - turn) > (Math.PI / 8192) * 1.01) {
          return `angle ${angle} came back ${angleBack}`;
        }
      }
      return undefined;
    },
  );

  await check(
    "projection codecs: the ray methods' center keeps its direction within 5e-6 rad (20 + 20 bits) and its distance",
    async () => {
      const corners = [-1, 1].flatMap((x) =>
        [-1, 1].flatMap((y) => [-1, 1].map((z) => ({ x, y, z }))),
      );
      const axes = [
        { x: 1, y: 0, z: 0 },
        { x: -1, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
        { x: 0, y: -1, z: 0 },
        { x: 0, y: 0, z: 1 },
        { x: 0, y: 0, z: -1 },
      ];
      // Either side of the octahedral fold (z = 0)
      const fold = [
        { x: 0.6, y: -0.4, z: 1e-4 },
        { x: 0.6, y: -0.4, z: -1e-4 },
        { x: -0.3, y: 0.7, z: -1e-6 },
      ];
      const directions = [
        ...corners,
        ...axes,
        ...fold,
        ...Array.from({ length: N }, randomUnit),
      ];
      const values = new Float32Array(directions.length * 4);
      directions.forEach((d, i) => {
        const length = Math.hypot(d.x, d.y, d.z);
        values.set(
          [
            d.x / length,
            d.y / length,
            d.z / length,
            1e-3 * 1e8 ** (i / directions.length),
          ],
          i * 4,
        );
      });
      const INPUT = defineBundle({ v: "float32x4" });
      const arrays = GpuArrays.fromData(
        renderer,
        new ArrayData({ count: directions.length }).addBundle("input", INPUT, {
          data: { v: values },
        }),
      );
      const reader = new GpuArrayReader(INPUT).bind(arrays, "input");
      try {
        const out = await writeFloats(renderer, directions.length, (index) => {
          const v = reader.load("v", index).toVar();
          const [dir, distance, low] = encodeCenter(v.xyz.mul(v.w));
          // The last head word holds other fields below bit 24
          return [
            vec4(
              decodeCenter(dir, distance, low.bitOr(uint(0xabcdef))),
              uintBitsToFloat(distance),
            ),
          ];
        });
        for (let i = 0; i < directions.length; i += 1) {
          const [x, y, z, distance] = out.a(i);
          const [dx, dy, dz, w] = values.subarray(i * 4, i * 4 + 4);
          const turn = vecAngle({ x, y, z }, { x: dx, y: dy, z: dz });
          if (
            turn > degrees(5e-6) ||
            Math.abs(distance / w - 1) > 1e-6 ||
            Math.abs(Math.hypot(x, y, z) / w - 1) > 1e-6
          ) {
            return `direction ${[dx, dy, dz].map((c) => c.toFixed(5)).join(",")} at ${w}: turned ${turn.toExponential(2)} degrees, distance ${distance}`;
          }
        }
        return undefined;
      } finally {
        arrays.dispose();
      }
    },
  );

  await check(
    "loadSplats / writeSplats on every worker choice give the same results",
    async () => {
      const pool = new WorkerPool({ size: 2 });
      if (pool.workerCount !== 0) {
        return "workers made up front";
      }
      const lease = await pool.acquire();
      try {
        const source = new ArrayData({
          bundles: { extSplats: Splats.EXT, lodTree: Splats.LOD_TREE },
          count: 2000,
        });
        inputs
          .slice(0, 2000)
          .forEach((s, i) => Splats.encodeExt(source.bundles.extSplats, i, s));
        source.bundles.lodTree.channels.node.data.forEach(
          (_, i, a) => (a[i] = i % 5),
        );
        const word = source.bundles.extSplats.channels.extB.data[123];

        const ply = await writeSplats(source, "ply", {
          worker: false,
          pbr: true,
        });
        const rad = await writeSplats(source, "rad", { worker: false });
        const reference = await loadSplats(rad.slice(), {
          name: "scene.rad",
          worker: false,
        });
        const choices: [string, WorkerChoice | undefined][] = [
          ["default", undefined],
          ["true", true],
          ["pool", pool],
          ["lease", lease],
        ];
        for (const [name, worker] of choices) {
          const bytes = await writeSplats(source, "ply", { worker, pbr: true });
          if (
            bytes.length !== ply.length ||
            bytes.some((v, i) => v !== ply[i])
          ) {
            return `${name}: PLY bytes differ`;
          }
          if (
            source.bundles.extSplats.channels.extB.data[123] !== word ||
            source.bundles.lodTree.channels.node.data[7] !== 2
          ) {
            return `${name}: the data did not come back`;
          }
          const loaded = await loadSplats(rad.slice(), {
            name: "scene.rad",
            worker,
          });
          const [x, y] = [
            loaded.bundles.extSplats.channels.extA.data,
            reference.bundles.extSplats.channels.extA.data,
          ];
          if (
            x.length !== y.length ||
            x.some((v, i) => v !== y[i]) ||
            Splats.findLodTree(loaded)?.channels.node.data[7] !== 2
          ) {
            return `${name}: loaded splats differ`;
          }
        }
        return pool.workerCount >= 1 && WorkerPool.default.workerCount >= 1
          ? undefined
          : `workers ${pool.workerCount}, ${WorkerPool.default.workerCount}`;
      } finally {
        lease.release();
        pool.dispose();
      }
    },
  );

  await check(
    "loadSplats into packedSplats with an encoding, on a worker and here alike",
    async () => {
      const source = new ArrayData({
        bundles: { extSplats: Splats.EXT },
        count: 2000,
      });
      inputs
        .slice(0, 2000)
        .forEach((s, i) => Splats.encodeExt(source.bundles.extSplats, i, s));
      const spz = await writeSplats(source, "spz", { worker: false });
      const options = {
        name: "scene.spz",
        layout: "packedSplats",
        encoding: { rgbMin: -1, rgbMax: 2 },
      } as const;
      const [there, here] = [
        await loadSplats(spz.slice(), { ...options, worker: true }),
        await loadSplats(spz.slice(), { ...options, worker: false }),
      ];
      const [a, b] = [there.bundles.packedSplats, here.bundles.packedSplats];
      if (
        Splats.packedEncodingOf(a).rgbMin !== -1 ||
        Splats.packedEncodingOf(a).rgbMax !== 2 ||
        Splats.packedEncodingOf(a).lnScaleMin !==
          Splats.packedEncodingOf(b).lnScaleMin
      ) {
        return `encoding ${JSON.stringify(a.meta.encoding)}`;
      }
      return a.channels.packed.data.every(
        (v, i) => v === b.channels.packed.data[i],
      ) && "extSplats" in there.bundles === false
        ? undefined
        : "worker and here differ";
    },
  );

  await check(
    "loadSplats: a signal aborts it here and on a pool (before and during the load), and the pool loads again",
    async () => {
      const source = new ArrayData({
        bundles: { extSplats: Splats.EXT },
        count: 2000,
      });
      inputs
        .slice(0, 2000)
        .forEach((s, i) => Splats.encodeExt(source.bundles.extSplats, i, s));
      const ply = await writeSplats(source, "ply", { worker: false });
      const pool = new WorkerPool({ size: 1 });
      const outcome = (promise: Promise<unknown>) =>
        promise.then(
          () => "resolved",
          (error: unknown) => error,
        );
      try {
        for (const [name, worker] of [
          ["here", false],
          ["pool", pool],
        ] as const) {
          const reason = new Error("stop");
          const before = new AbortController();
          before.abort(reason);
          if (
            (await outcome(
              loadSplats(ply.slice(), {
                name: "a.ply",
                worker,
                signal: before.signal,
              }),
            )) !== reason
          ) {
            return `${name}: an aborted signal did not reject with its reason`;
          }
          const during = new AbortController();
          const progressed = await outcome(
            loadSplats(ply.slice(), {
              name: "a.ply",
              worker,
              signal: during.signal,
              onProgress: () => during.abort(reason),
            }),
          );
          if (progressed !== reason) {
            return `${name}: aborting on the first progress gave ${String(progressed)}`;
          }
          const loaded = await loadSplats(ply.slice(), {
            name: "a.ply",
            worker,
          });
          if (loaded.count !== source.count) {
            return `${name}: the next load has ${loaded.count} splats`;
          }
        }
        // Queued behind a lease on the pool's only worker
        const lease = await pool.acquire();
        const queued = new AbortController();
        const waiting = outcome(
          loadSplats(ply.slice(), {
            name: "a.ply",
            worker: pool,
            signal: queued.signal,
          }),
        );
        const reason = new Error("stop waiting");
        queued.abort(reason);
        const waited = await waiting;
        lease.release();
        if (waited !== reason) {
          return `a queued load gave ${String(waited)}`;
        }
        return pool.workerCount === 1
          ? undefined
          : `pool has ${pool.workerCount} workers`;
      } finally {
        pool.dispose();
      }
    },
  );

  await check(
    "loadSplats: request options reach fetch here and go to a worker (a Headers object too)",
    async () => {
      const source = new ArrayData({
        bundles: { extSplats: Splats.EXT },
        count: 100,
      });
      inputs
        .slice(0, 100)
        .forEach((s, i) => Splats.encodeExt(source.bundles.extSplats, i, s));
      const url = URL.createObjectURL(
        new Blob([await writeSplats(source, "ply", { worker: false })]),
      );
      const original = globalThis.fetch;
      let seen: RequestInit | undefined;
      globalThis.fetch = (input, init) => {
        seen = init;
        return original(input, init);
      };
      try {
        const here = await loadSplats(url, {
          name: "a.ply",
          worker: false,
          request: { credentials: "omit", headers: { "X-Radix": "1" } },
        });
        const headers = new Headers(seen?.headers);
        if (
          here.count !== 100 ||
          seen?.credentials !== "omit" ||
          headers.get("X-Radix") !== "1"
        ) {
          return `here: ${here.count} splats, init ${JSON.stringify(seen)}`;
        }
        const there = await loadSplats(url, {
          name: "a.ply",
          worker: true,
          request: {
            credentials: "omit",
            headers: new Headers({ "X-Radix": "1" }),
          },
        });
        return there.count === 100
          ? undefined
          : `worker: ${there.count} splats`;
      } finally {
        globalThis.fetch = original;
        URL.revokeObjectURL(url);
      }
    },
  );

  await check(
    "WorkerPool.coreUrl: an app's own module worker imports core/ from it and sorts like this thread",
    async () => {
      const code = `self.onmessage = async (event) => {
      const core = await import(event.data.url);
      const { ordering, visible } = core.SortKeys.sort({ keys: event.data.keys, count: event.data.keys.length, bits: 24 });
      self.postMessage({ ordering, visible, serves: typeof core.serveWorker });
    };`;
      const url = URL.createObjectURL(
        new Blob([code], { type: "text/javascript" }),
      );
      const worker = new Worker(url, { type: "module" });
      try {
        const keys = new Uint32Array(5000).map(
          (_, i) => (i * 2654435761) % 0xfeffff,
        );
        const reply = await new Promise<{
          ordering: Uint32Array;
          visible: number;
          serves: string;
        }>((resolve, reject) => {
          worker.onmessage = (event) => resolve(event.data);
          worker.onerror = (event) =>
            reject(new Error(event.message || "worker failed"));
          worker.postMessage({ url: WorkerPool.coreUrl, keys });
        });
        const here = SortKeys.sort({
          keys: keys.slice(),
          count: keys.length,
          bits: 24,
        });
        const at = here.ordering.findIndex((v, i) => reply.ordering[i] !== v);
        return reply.visible === here.visible &&
          at < 0 &&
          reply.serves === "function"
          ? undefined
          : `visible ${reply.visible} vs ${here.visible}, index ${at}, serveWorker ${reply.serves}`;
      } finally {
        worker.terminate();
        URL.revokeObjectURL(url);
      }
    },
  );

  await check(
    "writeSplats on a worker gives the data back when it fails",
    async () => {
      const data = new ArrayData({
        bundles: { extSplats: Splats.EXT },
        count: 10,
      });
      data.bundles.extSplats.channels.extA.data[0] = 42;
      try {
        await writeSplats(data, "rdx", { worker: true, chunkSize: 1000 });
        return "a chunk size off the 4096 grid accepted";
      } catch {
        return data.bundles.extSplats.channels.extA.data[0] === 42
          ? undefined
          : "data lost";
      }
    },
  );
}
