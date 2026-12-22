import {
  ArrayData,
  Sh,
  ShPalette,
  Splats,
  WorkerPool,
  defineBundle,
  loadSplatFile,
  loadSplats,
  writeSplats,
  type WorkerChoice,
} from "@sparkjsdev/radix";
import { expect, test } from "vitest";
import {
  randomExtSplats,
  randomSplats,
  shCoefficients,
  splatData,
} from "../helpers.js";

const inputs = randomExtSplats(2000, 777).splats;
const LINKS = defineBundle({ node: "uint32x2" });

function extSource(count: number) {
  const source = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count,
  });
  inputs
    .slice(0, count)
    .forEach((s, i) => Splats.encodeExt(source.bundles.extSplats, i, s));
  return source;
}

const COUNT = 1500;
const values = shCoefficients(COUNT, 7);
const splats = randomSplats(COUNT, 11);

test("loadSplats / writeSplats on every worker choice give the same results", async () => {
  const pool = new WorkerPool({ size: 2 });
  expect(pool.workerCount, "workers made up front").toBe(0);
  const lease = await pool.acquire();
  try {
    const source = new ArrayData({
      bundles: { extSplats: Splats.EXT, links: LINKS },
      count: 2000,
    });
    inputs.forEach((s, i) => Splats.encodeExt(source.bundles.extSplats, i, s));
    source.bundles.links.channels.node.data.forEach(
      (_, i, a) => (a[i] = i % 5),
    );
    const word = source.bundles.extSplats.channels.extB.data[123];

    const ply = await writeSplats(source, "ply", { worker: false, pbr: true });
    // RDX saves every bundle
    const rdx = await writeSplats(source, "rdx", { worker: false });
    const reference = await loadSplats(rdx.slice(), {
      name: "scene.rdx",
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
      expect(bytes, `${name}: PLY bytes`).toEqual(ply);
      expect(
        source.bundles.extSplats.channels.extB.data[123],
        `${name}: the data given back`,
      ).toBe(word);
      expect(
        source.bundles.links.channels.node.data[7],
        `${name}: the data given back`,
      ).toBe(2);

      const loaded = await loadSplats(rdx.slice(), {
        name: "scene.rdx",
        worker,
      });
      expect(
        loaded.bundles.extSplats.channels.extA.data,
        `${name}: loaded splats`,
      ).toEqual(reference.bundles.extSplats.channels.extA.data);
      expect(
        (loaded as ArrayData).bundles.links?.channels.node.data[7],
        `${name}: the loaded file's other bundle`,
      ).toBe(2);
    }
    expect(pool.workerCount).toBeGreaterThanOrEqual(1);
    expect(WorkerPool.default.workerCount).toBeGreaterThanOrEqual(1);
  } finally {
    lease.release();
    pool.dispose();
  }
});

test("loadSplats into packedSplats with an encoding, on a worker and here alike", async () => {
  const spz = await writeSplats(extSource(2000), "spz", { worker: false });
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
  expect(Splats.packedEncodingOf(a).rgbMin).toBe(-1);
  expect(Splats.packedEncodingOf(a).rgbMax).toBe(2);
  expect(Splats.packedEncodingOf(a).lnScaleMin).toBe(
    Splats.packedEncodingOf(b).lnScaleMin,
  );
  expect(a.channels.packed.data).toEqual(b.channels.packed.data);
  expect("extSplats" in there.bundles).toBe(false);
});

test("loadSplats: a signal aborts it here and on a pool (before and during the load), and the pool loads again", async () => {
  const source = extSource(2000);
  const ply = await writeSplats(source, "ply", { worker: false });
  const pool = new WorkerPool({ size: 1 });
  try {
    for (const [name, worker] of [
      ["here", false],
      ["pool", pool],
    ] as const) {
      const reason = new Error("stop");
      const before = new AbortController();
      before.abort(reason);
      await expect(
        loadSplats(ply.slice(), {
          name: "a.ply",
          worker,
          signal: before.signal,
        }),
        `${name}: an aborted signal`,
      ).rejects.toBe(reason);

      const during = new AbortController();
      await expect(
        loadSplats(ply.slice(), {
          name: "a.ply",
          worker,
          signal: during.signal,
          onProgress: () => during.abort(reason),
        }),
        `${name}: aborting on the first progress`,
      ).rejects.toBe(reason);

      const loaded = await loadSplats(ply.slice(), { name: "a.ply", worker });
      expect(loaded.count, `${name}: the next load`).toBe(source.count);
    }

    // Queued behind a lease on the pool's only worker
    const lease = await pool.acquire();
    const queued = new AbortController();
    const waiting = loadSplats(ply.slice(), {
      name: "a.ply",
      worker: pool,
      signal: queued.signal,
    });
    const reason = new Error("stop waiting");
    queued.abort(reason);
    await expect(waiting, "a queued load").rejects.toBe(reason);
    lease.release();
    expect(pool.workerCount).toBe(1);
  } finally {
    pool.dispose();
  }
});

test("loadSplats: request options reach fetch here and go to a worker (a Headers object too)", async () => {
  const url = URL.createObjectURL(
    new Blob([await writeSplats(extSource(100), "ply", { worker: false })]),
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
    expect(here.count).toBe(100);
    expect(seen?.credentials).toBe("omit");
    expect(new Headers(seen?.headers).get("X-Radix")).toBe("1");

    const there = await loadSplats(url, {
      name: "a.ply",
      worker: true,
      request: {
        credentials: "omit",
        headers: new Headers({ "X-Radix": "1" }),
      },
    });
    expect(there.count).toBe(100);
  } finally {
    globalThis.fetch = original;
    URL.revokeObjectURL(url);
  }
});

test("writeSplats on a worker gives the data back when it fails", async () => {
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT },
    count: 10,
  });
  data.bundles.extSplats.channels.extA.data[0] = 42;
  await expect(
    writeSplats(data, "rdx", { worker: true, chunkSize: 1000 }),
    "a chunk size off the 4096 grid",
  ).rejects.toThrow();
  expect(
    data.bundles.extSplats.channels.extA.data[0],
    "the data given back",
  ).toBe(42);
});

test("SH: RAD clustered SH through workers: the palette written there and back, loaded there as here, and expanded per splat by loadSplats", async () => {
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
    radEncodings: { sh: "f32" },
  });
  expect(entries(palette), "the palette back from the worker").toEqual(words);

  const [there, here] = [
    await loadSplatFile(rad.slice(), { name: "x.rad", worker: true }),
    await loadSplatFile(rad.slice(), { name: "x.rad", worker: false }),
  ];
  // The same words there and here, and the source's values, as ext may pick another exponent
  const [a, b] = [entries(there.shPalette), entries(here.shPalette)];
  expect(a, "the palette loaded there").toBeDefined();
  expect(a, "the palettes loaded there and here").toEqual(b);
  let differing: number | undefined;
  for (let n = 0; n < size && differing === undefined; n += 1) {
    const [x, y] = [there.shPalette!.get(n), palette.get(n)];
    if (x.some((v, k) => v !== y[k])) {
      differing = n;
    }
  }
  expect(differing, "an entry that differs from the source").toBeUndefined();

  // data's arrays came back from the worker as new ones
  const sent = data.bundles.shLabel.channels.label.data;
  const [la, lb] = [
    (there.splats as ArrayData).bundles.shLabel?.channels.label.data,
    (here.splats as ArrayData).bundles.shLabel?.channels.label.data,
  ];
  expect(la, "the labels loaded there").toBeDefined();
  expect(la, "the labels loaded there and here").toEqual(lb);
  expect(la!.subarray(0, COUNT), "the labels sent").toEqual(
    sent.subarray(0, COUNT),
  );

  // Within ext's steps of the entry, as the expansion encodes it again
  const [ea, eb]: ArrayData[] = [
    await loadSplats(rad.slice(), { name: "x.rad", worker: true }),
    await loadSplats(rad.slice(), { name: "x.rad", worker: false }),
  ];
  expect(ea.bundles.shLabel, "loadSplats: shLabel").toBeUndefined();
  expect(Sh.find(ea.bundles), "loadSplats: SH").toMatchObject({
    codec: "ext",
    degree: 3,
  });
  const [da, db] = [Sh.decoder(ea), Sh.decoder(eb)];
  const [x, y, z] = [
    new Float32Array(Sh.VALUES),
    new Float32Array(Sh.VALUES),
    new Float32Array(Sh.VALUES),
  ];
  let unlike: number | undefined;
  let off: number | undefined;
  for (let i = 0; i < ea.count; i += 1) {
    da(i, x);
    db(i, y);
    there.shPalette!.get(la![i], z);
    if (unlike === undefined && x.some((v, k) => v !== y[k])) {
      unlike = i;
    }
    if (
      off === undefined &&
      x.some((v, k) => Math.abs(v - z[k]) > 0.01 * Math.max(1, Math.abs(z[k])))
    ) {
      off = i;
    }
  }
  expect(
    unlike,
    "loadSplats: a splat that differs there and here",
  ).toBeUndefined();
  expect(off, "loadSplats: a splat off its palette entry").toBeUndefined();
});
