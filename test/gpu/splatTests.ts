// Checks of the splat readers and codecs, GpuArrayWriter, swap, createRenderer and workers
import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  SortKeys,
  Splats,
  WorkerPool,
  loadSplats,
  writeSplats,
  type ExtSplat,
  type Vec3,
  type WorkerChoice,
} from "@sparkjsdev/radix";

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

export async function runSplatTests(renderer: WebGPURenderer, check: Check) {
  const inputs = Array.from({ length: N }, randomSplat);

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
