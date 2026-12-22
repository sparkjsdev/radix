import {
  RadFile,
  Sh,
  ShPalette,
  Splats,
  type ArrayData,
} from "@sparkjsdev/radix";
import {
  LodChunkCache,
  LodNodes,
  LodRad,
  RadSource,
  type LodFormat,
  type RadFetcher,
} from "@sparkjsdev/radix/addons/spark-lod";
import { afterEach, expect, test, vi } from "vitest";
import {
  LodWorkers,
  WorkerLost,
} from "../../../../addons/spark-lod/workers.js";
import {
  RAD_F32,
  rng,
  treeSource,
} from "../../../unit/addons/spark-lod/helpers.js";
import { FakeServer } from "../../../unit/addons/spark-lod/server.js";

const COUNT = 150000;
const EXT: LodFormat = { layout: "extSplats", sh: false };
const never = new AbortController().signal;

const wordsOf = (nodes: ArrayData) =>
  (nodes.bundles.lodNodes.channels.node.data as Uint32Array).subarray(
    0,
    nodes.count * 5,
  );
const extA = (data: ArrayData, start = 0, count = data.count) =>
  (data.bundles.extSplats.channels.extA.data as Uint32Array).subarray(
    start * 4,
    (start + count) * 4,
  );

const source = treeSource(COUNT, { seed: 9 });
const nodes = wordsOf(LodNodes.from(source));
// Float32 columns, so that what a chunk decodes to is the source's own values
const file = await LodRad.write(source, { radEncodings: RAD_F32 });

afterEach(() => vi.unstubAllGlobals());

test("RadSource pages a file by range requests: the header, then each chunk, cached once fetched", async () => {
  const server = new FakeServer();
  const url = server.put("tree.rad", file);
  server.install();
  // Room for the file's chunks, and no more
  const sizes = RadFile.readHeader(file)!.chunks.map(({ bytes }) => bytes);
  const cache = new LodChunkCache({
    megabytes: (sizes[0] + sizes[1] + sizes[2] + 16) / 2 ** 20,
  });
  const rad = await RadSource.open(url, { cache });
  expect(rad.count).toBe(COUNT);
  expect(rad.chunks).toBe(3);
  expect(server.log).toEqual([{ url, range: [0, 65536] }]);

  for (const chunk of [2, 0, 1]) {
    const { splats, lodNodes, shPalette } = await rad.load(chunk, {
      signal: never,
      format: EXT,
    });
    const base = chunk * 65536;
    const n = Math.min(65536, COUNT - base);
    expect(splats.count).toBe(n);
    expect(Object.keys(splats.bundles)).toEqual(["extSplats"]);
    expect(extA(splats)).toEqual(extA(source, base, n));
    expect(wordsOf(lodNodes)).toMatchNodes(
      nodes.subarray(base * 5, (base + n) * 5),
    );
    expect(shPalette).toBeUndefined();
  }
  const { chunksStart, chunks } = rad.header;
  expect(server.log.slice(1).map(({ range }) => range)).toEqual(
    [2, 0, 1].map((c) => [
      chunksStart + chunks[c].offset,
      chunksStart + chunks[c].offset + chunks[c].bytes,
    ]),
  );
  expect(rad.requests).toMatchObject({ ranges: 4, failed: 0 });
  expect(cache.size).toBe(3);

  // From the cache: no request, and the cached bytes stay usable
  await rad.load(1, { signal: never, format: EXT });
  await rad.load(1, {
    signal: never,
    format: { layout: "packedSplats", sh: false },
  });
  expect(server.log.length).toBe(4);
  rad.touch([2, 0]);
  cache.set(url, 7, new Uint8Array(sizes[1]));
  expect(cache.get(url, 1), "the untouched chunk").toBeUndefined();
  expect(cache.get(url, 0)).toBeDefined();

  // A second source of the same URL shares the cached chunks
  const again = await RadSource.open(url, { cache });
  const before = server.log.length;
  await again.load(0, { signal: never, format: EXT });
  expect(server.log.length).toBe(before);

  // Cached bytes of another size than the header gives are those of another
  // file that was at the address: the chunk is fetched again, and kept
  cache.set(url, 2, new Uint8Array(10));
  const last = await again.load(2, { signal: never, format: EXT });
  expect(last.splats.count).toBe(COUNT - 131072);
  expect(server.log.length).toBe(before + 1);
  expect(cache.get(url, 2)?.byteLength).toBe(sizes[2]);
});

test("RadSource reads a file in memory and chunk files beside the header, and refuses a file of ranges on a server that ignores Range", async () => {
  const memory = await RadSource.open(file);
  const chunk = await memory.load(1, { signal: never, format: EXT });
  expect(extA(chunk.splats)).toEqual(extA(source, 65536, 65536));
  // The header's read and the chunk's
  expect(memory.requests).toMatchObject({ ranges: 2, failed: 0 });

  // A server that ignores Range sends the whole file for every request. The
  // header is read from the start of one, and the file is refused: none of
  // its chunks could be fetched by itself, and it is never downloaded whole.
  const server = new FakeServer();
  server.ranges = false;
  server.pace = new Array<number>(64).fill(1);
  const url = server.put("whole.rad", file);
  server.install();
  await expect(RadSource.open(url)).rejects.toThrow(
    "the server ignores Range requests",
  );
  expect(server.log).toEqual([{ url, range: [0, 65536] }]);
  expect(server.sent).toBeGreaterThanOrEqual(65536);
  expect(server.sent).toBeLessThan(file.byteLength / 4);
  server.pace = undefined;
  // A server that stops honoring Range once the file is open: the chunk's
  // load fails for good
  server.ranges = true;
  const opened = await RadSource.open(url);
  server.ranges = false;
  const refused = await opened
    .load(1, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect((refused as Error).message).toBe(
    "whole.rad: the server ignores Range, so a part of the file cannot be fetched by itself",
  );
  expect((refused as { fatal?: boolean }).fatal).toBe(true);
  expect(opened.requests).toMatchObject({ ranges: 1, failed: 1 });

  // Spark's --rad-chunked: the header alone, and a file per chunk, each
  // handed out as it is encoded. It needs no Range, so any server does.
  const names: string[] = [];
  const head = await LodRad.write(source, {
    radEncodings: RAD_F32,
    chunkFile: (index, bytes) => {
      names[index] = `parts/tree-${index}.radc`;
      server.put(`dir/${names[index]}`, bytes);
      return names[index];
    },
  });
  expect(names).toHaveLength(3);
  expect(head.byteLength).toBeLessThan(65536);
  const split = server.put("dir/tree.rad", head);
  const parts = await RadSource.open(split);
  const part = await parts.load(2, { signal: never, format: EXT });
  expect(extA(part.splats)).toEqual(extA(source, 131072, COUNT - 131072));
  expect(server.log.at(-1)).toEqual({
    url: server.url("dir/parts/tree-2.radc"),
    range: undefined,
  });
  expect(parts.requests.files).toBe(1);
  await expect(RadFile.read(head)).rejects.toThrow("a file per chunk");
  // The header alone, as bytes or as a file the user opened, reaches none of
  // its chunk files: refused when it is opened, where every load would fail
  for (const alone of [head, new Blob([head])]) {
    await expect(RadSource.open(alone)).rejects.toThrow(
      "chunks are in files beside it",
    );
  }

  // A signed address: its query goes with each chunk file beside it
  server.ranges = true;
  const signed = await RadSource.open(`${split}?token=abc`);
  await signed.load(1, { signal: never, format: EXT });
  expect(server.log.slice(-2).map((request) => request.url)).toEqual([
    `${split}?token=abc`,
    `${server.url("dir/parts/tree-1.radc")}?token=abc`,
  ]);
  // A urlModifier is asked for the address of every request, the file's and
  // each chunk file's, and what it gives is fetched
  const asked: string[] = [];
  const modified = await RadSource.open(split, {
    urlModifier: async (address) => {
      asked.push(address);
      await Promise.resolve();
      return `${address}?signature=${asked.length}`;
    },
  });
  const first = await modified.load(0, { signal: never, format: EXT });
  expect(extA(first.splats)).toEqual(extA(source, 0, 65536));
  expect(asked).toEqual([split, server.url("dir/parts/tree-0.radc")]);
  expect(server.log.slice(-2).map((request) => request.url)).toEqual([
    `${split}?signature=1`,
    `${server.url("dir/parts/tree-0.radc")}?signature=2`,
  ]);
});

test("RadSource: a failed fetch may be tried again, a refused one is fatal, a chunk that does not decode is at its second try, an abort rejects", async () => {
  const server = new FakeServer();
  const url = server.put("tree.rad", file);
  server.install();
  const rad = await RadSource.open(url);

  server.fail = [503];
  const failed = await rad
    .load(0, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect(failed).toBeInstanceOf(Error);
  expect((failed as Error).message).toBe("Failed to load tree.rad: 503");
  expect((failed as { fatal?: boolean }).fatal).toBeUndefined();
  server.drop = 1;
  const dropped = await rad
    .load(0, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect((dropped as { fatal?: boolean }).fatal).toBeUndefined();
  expect(rad.requests.failed).toBe(2);

  // A fetch stopped because its chunk is no longer wanted is no failure
  const controller = new AbortController();
  server.delay = 60_000;
  const loading = rad.load(1, { signal: controller.signal, format: EXT });
  controller.abort(new Error("no longer wanted"));
  await expect(loading).rejects.toThrow("no longer wanted");
  expect(rad.requests).toMatchObject({ failed: 2, aborted: 1 });
  server.delay = 0;

  // A decode worker that is lost says nothing of its chunk, which may be tried again
  const lost = vi
    .spyOn(LodWorkers, "call")
    .mockRejectedValueOnce(new WorkerLost("Worker failed: out of memory"));
  const unlucky = await rad
    .load(0, { signal: never, format: EXT })
    .catch((error: Error) => error)
    .finally(() => lost.mockRestore());
  expect((unlucky as Error).message).toBe("Worker failed: out of memory");
  expect((unlucky as { fatal?: boolean }).fatal).toBeUndefined();

  // A request the server refuses gets the same answer when it is made again:
  // fatal, but for the two statuses that ask for another try
  const statuses: [number, boolean][] = [
    [404, true],
    [403, true],
    [408, false],
    [429, false],
    [500, false],
  ];
  for (const [status, final] of statuses) {
    server.fail = [status];
    const refused = await rad
      .load(0, { signal: never, format: EXT })
      .catch((error: Error) => error);
    expect((refused as Error).message).toBe(
      `Failed to load tree.rad: ${status}`,
    );
    expect((refused as { fatal?: boolean }).fatal === true, `${status}`).toBe(
      final,
    );
  }

  // The same range of other bytes: a chunk that does not decode. A decode
  // can fail for want of memory, so the chunk may be tried again once, and
  // at its second failure it is the file's.
  const broken = file.slice();
  const { chunksStart, chunks } = rad.header;
  broken.fill(0x55, chunksStart + chunks[1].offset + 600);
  server.put("tree.rad", broken);
  const bad = await rad
    .load(1, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect(bad).toBeInstanceOf(Error);
  expect((bad as { fatal?: boolean }).fatal).toBeUndefined();
  const worse = await rad
    .load(1, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect((worse as { fatal?: boolean }).fatal).toBe(true);
  // One that decodes in between starts the count again
  server.put("tree.rad", file);
  expect((await rad.load(1, { signal: never, format: EXT })).splats.count).toBe(
    65536,
  );
  server.put("tree.rad", broken);
  const once = await rad
    .load(1, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect((once as { fatal?: boolean }).fatal).toBeUndefined();
  // A file that ends before its last chunk does: a chunk of the wrong size
  server.put("tree.rad", file.slice(0, chunksStart + chunks[2].offset + 100));
  const short = await rad
    .load(2, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect((short as Error).message).toBe(
    `RadSource: chunk 2 came as 100 bytes of ${chunks[2].bytes}`,
  );
  expect((short as { fatal?: boolean }).fatal).toBe(true);

  // A chunk the file does not have is the same at every try
  const beyond = await rad
    .load(3, { signal: never, format: EXT })
    .catch((error: Error) => error);
  expect((beyond as Error).message).toBe("RadSource: no chunk 3 of 3");
  expect((beyond as { fatal?: boolean }).fatal).toBe(true);

  await expect(
    RadSource.open(await RadFile.write(Splats.make(10))),
  ).rejects.toThrow("has no LoD tree");
  await expect(
    RadSource.open(await LodRad.write(source, { chunkSize: 50000 })),
  ).rejects.toThrow("chunks of 50000 splats");
  await expect(RadSource.open(new Uint8Array(4))).rejects.toThrow(
    "no RAD header",
  );
});

test("RadSource: a chunk that did not decode is read past the chunk cache and the browser's at its next try, and is cached again", async () => {
  const server = new FakeServer();
  const { chunksStart, chunks } = RadFile.readHeader(file)!;
  const broken = file.slice();
  broken.fill(0x55, chunksStart + chunks[1].offset + 600);
  const url = server.put("tree.rad", broken);
  server.install();
  const cache = new LodChunkCache({ megabytes: 64 });
  const rad = await RadSource.open(url, {
    cache,
    request: { cache: "force-cache" },
  });
  const wanted = { signal: never, format: EXT };
  await expect(rad.load(1, wanted)).rejects.toThrow();
  expect(server.carried.map((each) => each.cache)).toEqual([
    "force-cache",
    "force-cache",
  ]);

  // Its bytes were kept, and the next try reads them anew
  server.put("tree.rad", file);
  const loaded = await rad.load(1, wanted);
  expect(extA(loaded.splats)).toEqual(extA(source, 65536, 65536));
  expect(server.log).toHaveLength(3);
  expect(server.carried[2].cache).toBe("reload");

  // From then on the cache has the good ones
  await rad.load(1, wanted);
  expect(server.log).toHaveLength(3);
  // Any other chunk is asked for as the app says
  await rad.load(2, wanted);
  expect(server.carried[3].cache).toBe("force-cache");
});

test("RadSource: by default a request that receives nothing for 30 seconds fails, to be tried again", async () => {
  const server = new FakeServer();
  const url = server.put("tree.rad", file);
  server.install();
  const rad = await RadSource.open(url);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    server.delay = 120_000;
    const late = rad
      .load(0, { signal: never, format: EXT })
      .catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(rad.requests.failed).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    const error = (await late) as Error;
    expect(error.name).toBe("TimeoutError");
    expect(error.message).toBe("tree.rad received nothing for 30000 ms");
    expect((error as { fatal?: boolean }).fatal).toBeUndefined();
    expect(rad.requests.failed).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test("RadSource reads through a fetcher of the app's own, and a Blob a range at a time", async () => {
  // A fetcher over the file in memory, which keeps no counts: the source counts
  const asked: [number, number][] = [];
  let fail = 0;
  const fetcher: RadFetcher = {
    fetchRange: (offset, bytes, { signal } = {}) => {
      asked.push([offset, bytes]);
      if (fail-- > 0) {
        return Promise.reject(new Error("not this time"));
      }
      return signal?.aborted
        ? Promise.reject(signal.reason as Error)
        : Promise.resolve(file.slice(offset, offset + bytes));
    },
    fetchFile: (name) => Promise.reject(new Error(`no file ${name}`)),
  };
  const cache = new LodChunkCache({ megabytes: 64 });
  const rad = await RadSource.open(fetcher, { cache });
  expect(rad.count).toBe(COUNT);
  expect(asked).toEqual([[0, 65536]]);
  const { chunksStart, chunks } = rad.header;
  const loaded = await rad.load(1, { signal: never, format: EXT });
  expect(extA(loaded.splats)).toEqual(extA(source, 65536, 65536));
  expect(asked.at(-1)).toEqual([
    chunksStart + chunks[1].offset,
    chunks[1].bytes,
  ]);
  expect(rad.requests).toMatchObject({
    ranges: 2,
    files: 0,
    failed: 0,
    aborted: 0,
    bytes: Math.min(65536, file.byteLength) + chunks[1].bytes,
  });
  // The cache knows the file by its fetcher
  await rad.load(1, { signal: never, format: EXT });
  expect(asked).toHaveLength(2);
  fail = 1;
  await expect(rad.load(2, { signal: never, format: EXT })).rejects.toThrow(
    "not this time",
  );
  const stopped = new AbortController();
  stopped.abort(new Error("no longer wanted"));
  await expect(
    rad.load(2, { signal: stopped.signal, format: EXT }),
  ).rejects.toThrow("no longer wanted");
  expect(rad.requests).toMatchObject({ ranges: 2, failed: 1, aborted: 1 });

  // A Blob, as a File the user opened is: sliced, and never read whole
  const blob = new Blob([file]);
  const slices: [number, number][] = [];
  const slice = blob.slice.bind(blob);
  blob.slice = (start?: number, end?: number) => {
    slices.push([start ?? 0, end ?? blob.size]);
    return slice(start, end);
  };
  const opened = await RadSource.open(blob);
  const last = await opened.load(2, { signal: never, format: EXT });
  expect(extA(last.splats)).toEqual(extA(source, 131072, COUNT - 131072));
  expect(slices).toEqual([
    [0, 65536],
    [
      chunksStart + chunks[2].offset,
      chunksStart + chunks[2].offset + chunks[2].bytes,
    ],
  ]);
  expect(opened.requests).toMatchObject({ ranges: 2, failed: 0 });
  expect(opened.requests.bytes).toBeLessThan(file.byteLength);
});

test("RadSource with clustered SH: SH per splat from chunk 0's palette, or labels and the palette", async () => {
  const labeled = treeSource(COUNT, { seed: 9 }) as ArrayData;
  const palette = ShPalette.create({ codec: "ext", degree: 2, size: 40 });
  const random = rng(4);
  const entries = Array.from({ length: 40 }, () =>
    Float32Array.from({ length: Sh.VALUES }, (_, k) =>
      k < Sh.COEFFICIENTS[2] * 3 ? random() - 0.5 : 0,
    ),
  );
  entries.forEach((coeffs, n) => palette.set(n, coeffs));
  const labels = labeled.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
    .label.data as Uint16Array;
  labels.forEach((_, i) => (labels[i] = (i * 13) % 40));
  const clustered = await LodRad.write(labeled, {
    shPalette: palette,
    radEncodings: RAD_F32,
  });
  const server = new FakeServer();
  const url = server.put("clustered.rad", clustered);
  server.install();

  // SH per splat at the pool's degree: chunk 2 first, which needs chunk 0's palette
  const perSplat: LodFormat = {
    layout: "extSplats",
    sh: { codec: "ext", degree: 3, palette: false },
  };
  const rad = await RadSource.open(url);
  const out = new Float32Array(Sh.VALUES);
  for (const chunk of [2, 1, 0, 2]) {
    const { splats, shPalette } = await rad.load(chunk, {
      signal: never,
      format: perSplat,
    });
    expect(splats.bundles.shLabel).toBeUndefined();
    expect(Sh.find(splats.bundles)).toMatchObject({ codec: "ext", degree: 3 });
    expect(shPalette?.size).toBe(40);
    const decode = Sh.decoder(splats);
    for (const i of [0, 99, splats.count - 1]) {
      decode(i, out);
      const expected = entries[labels[chunk * 65536 + i]];
      for (let k = 0; k < Sh.VALUES; k += 1) {
        expect(
          Math.abs(out[k] - expected[k]),
          `chunk ${chunk} splat ${i} value ${k}`,
        ).toBeLessThanOrEqual(4e-3);
      }
    }
  }
  expect(
    server.log.filter(({ range }) => range![0] === rad.header.chunksStart)
      .length,
    "chunk 0 fetched for the palette, then for itself",
  ).toBe(2);

  // A pool of labels: every chunk keeps them, and the palette comes with the tree
  const labelPool: LodFormat = {
    layout: "packedSplats",
    sh: { codec: "ext", degree: 2, palette: true },
  };
  const other = await RadSource.open(url);
  const last = await other.load(2, { signal: never, format: labelPool });
  expect(
    (last.splats.bundles.shLabel.channels.label.data as Uint16Array).subarray(
      0,
      50,
    ),
  ).toEqual(labels.subarray(131072, 131122));
  expect(Sh.find(last.splats.bundles)).toBeUndefined();
  expect(last.shPalette, "known once chunk 0 was read").toBeUndefined();
  const root = await other.load(0, { signal: never, format: labelPool });
  expect(root.shPalette?.size).toBe(40);
  expect(
    (await other.load(2, { signal: never, format: labelPool })).shPalette?.size,
  ).toBe(40);

  // More files than a decode worker keeps palettes for, one after another on
  // one worker. Each palette reaches the worker in its file's chunk 0.
  const calls = vi.spyOn(LodWorkers, "call");
  const withPalette = () =>
    calls.mock.calls.map(
      ([, args]) => (args as { palette?: unknown }).palette !== undefined,
    );
  const many: RadSource[] = [];
  try {
    for (let f = 0; f < 10; f += 1) {
      const each = await RadSource.open(url);
      await each.load(2, { signal: never, format: perSplat });
      many.push(each);
    }
    expect(withPalette()).toEqual(new Array<boolean>(20).fill(false));
    // The worker dropped the first file's palette since: it says so before it
    // decodes, and is sent the palette with the chunk, which is right
    calls.mockClear();
    const again = await many[0].load(1, { signal: never, format: perSplat });
    expect(withPalette()).toEqual([false, true]);
    const decode = Sh.decoder(again.splats);
    for (const i of [0, 99, again.splats.count - 1]) {
      decode(i, out);
      const expected = entries[labels[65536 + i]];
      for (let k = 0; k < Sh.VALUES; k += 1) {
        expect(Math.abs(out[k] - expected[k])).toBeLessThanOrEqual(4e-3);
      }
    }
    // The last file's palette is still there: one call
    calls.mockClear();
    await many[9].load(1, { signal: never, format: perSplat });
    expect(withPalette()).toEqual([false]);
  } finally {
    calls.mockRestore();
  }

  // The palette is read once for the chunks that wait for it, under no
  // chunk's signal: one that is no longer wanted does not end the others' read
  const shared = await RadSource.open(url);
  const unwanted = new AbortController();
  const dropped = shared
    .load(2, { signal: unwanted.signal, format: perSplat })
    .catch((error: Error) => error);
  const beside = shared.load(1, { signal: never, format: perSplat });
  unwanted.abort(new Error("no longer wanted"));
  expect(((await dropped) as Error).message).toBe("no longer wanted");
  expect((await beside).shPalette?.size).toBe(40);

  // A root whose load is stopped while its decode is under way: the worker
  // keeps the palette and the page never hears of it. The worker gives it
  // with the next chunk it expands, so the file's other chunks load.
  const stopped = await RadSource.open(url);
  const controller = new AbortController();
  const call = LodWorkers.call.bind(LodWorkers);
  const decoding = vi.spyOn(LodWorkers, "call").mockImplementation(((
    ...args: Parameters<typeof LodWorkers.call>
  ) => {
    const reply = call(...args);
    // Stopped once the chunk is with a worker, a few microtasks on, which is
    // before any answer can come back
    void (async () => {
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }
      controller.abort(new Error("no longer wanted"));
    })();
    return reply;
  }) as typeof LodWorkers.call);
  try {
    const halted = stopped
      .load(0, { signal: controller.signal, format: perSplat })
      .catch((error: Error) => error);
    expect(((await halted) as Error).message).toBe("no longer wanted");
    expect(decoding).toHaveBeenCalledTimes(1);
  } finally {
    decoding.mockRestore();
  }
  // The same worker is the next one taken, after the decode it was left with
  await LodWorkers.call("ping", { value: 1, wait: 300 });
  for (const chunk of [0, 1, 2]) {
    const { splats, shPalette } = await stopped.load(chunk, {
      signal: never,
      format: perSplat,
    });
    expect(shPalette?.size, `chunk ${chunk}`).toBe(40);
    Sh.decoder(splats)(7, out);
    const expected = entries[labels[chunk * 65536 + 7]];
    for (let k = 0; k < Sh.VALUES; k += 1) {
      expect(Math.abs(out[k] - expected[k])).toBeLessThanOrEqual(4e-3);
    }
  }
});
