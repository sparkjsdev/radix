import { expect, test } from "vitest";
import {
  ArrayData,
  RdxFile,
  SplatFiles,
  Splats,
  defineBundle,
} from "@sparkjsdev/radix/core";
import {
  compare,
  expectEachRejected,
  INDICES,
  replaceText,
} from "./helpers.js";

const CHUNK = 4096 * 4;
const COUNT = 70000; // 5 chunks of CHUNK, the last one partial

function rdxSource(meta: Record<string, unknown> = { name: "test" }) {
  const data = new ArrayData({
    bundles: {
      extSplats: Splats.EXT,
      order: INDICES,
      wide: defineBundle({ v: "uint32x5" }),
      half: defineBundle({ h: "float16x2" }, { packing: 2 }),
      derived: defineBundle({ d: "float32" }, { serialize: false }),
    },
    count: COUNT,
    meta,
  });
  data.bundles.extSplats.channels.extA.data.forEach(
    (_, i, a) => (a[i] = i * 7),
  );
  data.bundles.extSplats.channels.extB.data.forEach(
    (_, i, a) => (a[i] = i ^ 0x5555),
  );
  data.bundles.order.channels.index.data.forEach(
    (_, i, a) => (a[i] = COUNT - i),
  );
  data.bundles.wide.channels.v.data.forEach((_, i, a) => (a[i] = i % 1000));
  data.bundles.half.channels.h.data.forEach((_, i, a) => (a[i] = i & 0x3bff));
  data.bundles.order.meta.note = "packed";
  return data;
}

function rdxMatches(source: ArrayData, decoded: ArrayData) {
  if (
    decoded.count !== COUNT ||
    "derived" in decoded.bundles ||
    decoded.meta.name !== source.meta.name
  ) {
    return `count ${decoded.count}, bundles ${Object.keys(decoded.bundles).join(",")}`;
  }
  if (
    decoded.bundles.order.def.packing !== 4 ||
    decoded.bundles.order.meta.note !== "packed"
  ) {
    return "packing or meta lost";
  }
  for (const name of ["extSplats", "order", "wide", "half"]) {
    for (const [label, channel] of Object.entries(
      source.bundles[name].channels,
    )) {
      const length = COUNT * Number(channel.format.split("x")[1] ?? 1);
      const mismatch = compare(
        decoded.bundles[name].channels[label].data.subarray(0, length),
        channel.data.subarray(0, length),
      );
      if (mismatch) {
        return `${name}.${label} ${mismatch}`;
      }
    }
  }
  return undefined;
}

declare module "vitest" {
  // Vitest's own type parameters, which an augmentation must repeat exactly
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > {
    toMatchRdxSource(source: ArrayData): R;
  }
}

expect.extend({
  toMatchRdxSource(received: ArrayData, source: ArrayData) {
    const detail = rdxMatches(source, received);
    return {
      pass: detail === undefined,
      message: () => detail ?? "the values match",
    };
  },
});

test("rdx whole file", async () => {
  const source = rdxSource();
  expect(
    await RdxFile.decode(await RdxFile.encode(source, { chunkSize: CHUNK })),
  ).toMatchRdxSource(source);
});

test("rdx chunked, decoded out of order", async () => {
  const source = rdxSource();
  const { header: headerBytes, chunks } = await RdxFile.encodeChunks(source, {
    chunkSize: CHUNK,
  });
  const { header } = RdxFile.decodeHeader(headerBytes);
  const target = RdxFile.makeData(header);
  for (const chunk of [...chunks].reverse()) {
    await RdxFile.decodeChunk(header, chunk, target);
  }
  expect(chunks.length, "chunks").toBe(5);
  expect(target).toMatchRdxSource(source);
});

test("rdx rejects broken files: cut short, edited magic, version and chunk count", async () => {
  const file = await RdxFile.encode(rdxSource(), { chunkSize: CHUNK });
  await expectEachRejected(RdxFile.decode, [
    ["cut in the header", file.slice(0, 60)],
    ["cut in a chunk", file.slice(0, Math.floor(file.byteLength / 2))],
    // Payloads are padded to 16 bytes, so a shorter cut may remove padding only
    ["cut by 16 bytes", file.slice(0, -16)],
    ["magic", replaceText(file, "RDXH", "RDXX")],
    ["version", replaceText(file, '"version":1', '"version":2')],
    ["chunk magic", replaceText(file, "RDXC", "RDXX")],
    [
      "chunk count",
      replaceText(file, '"start":0,"count":16384', '"start":0,"count":16385'),
    ],
  ]);
});

test("rdx default chunk size and bad sizes", async () => {
  const { header } = RdxFile.decodeHeader(
    (await RdxFile.encodeChunks(rdxSource())).header,
  );
  await expect(
    RdxFile.encodeChunks(rdxSource(), { chunkSize: 5000 }),
    "chunk size 5000",
  ).rejects.toThrow();
  expect(header.chunkSize).toBe(RdxFile.CHUNK_SIZE);
  expect(header.chunks.length).toBe(2);
});

test("openRdx reads every chunk, a header over 64 KB in two reads", async () => {
  const source = rdxSource({ name: "big", padding: "x".repeat(100_000) });
  const file = await RdxFile.encode(source, { chunkSize: CHUNK });
  const reads: [number, number][] = [];
  const rdx = await RdxFile.open(async (start, end) => {
    reads.push([start, end]);
    return file.subarray(start, end);
  });
  const target = RdxFile.makeData(rdx.header);
  for (let chunk = 0; chunk < rdx.header.chunks.length; chunk += 1) {
    await rdx.readChunk(chunk, target);
  }
  expect(reads.length, "reads").toBe(2 + 5);
  expect(target).toMatchRdxSource(source);
});

test("loadRdx over Range requests, and from a server ignoring Range", async () => {
  const source = rdxSource();
  const file = await RdxFile.encode(source, { chunkSize: CHUNK });
  const realFetch = globalThis.fetch;
  try {
    for (const honorRange of [true, false]) {
      let requests = 0;
      globalThis.fetch = async (_url, init) => {
        requests += 1;
        const range = new Headers(init?.headers)
          .get("Range")!
          .match(/bytes=(\d+)-(\d+)/)!;
        return honorRange
          ? new Response(file.slice(Number(range[1]), Number(range[2]) + 1), {
              status: 206,
            })
          : new Response(file.slice(), { status: 200 });
      };
      const rdx = await RdxFile.load("scene.rdx");
      const target = RdxFile.makeData(rdx.header);
      for (let chunk = 0; chunk < rdx.header.chunks.length; chunk += 1) {
        await rdx.readChunk(chunk, target);
      }
      const status = honorRange ? "206" : "200";
      expect(target, status).toMatchRdxSource(source);
      expect(requests, `${status}: requests`).toBe(honorRange ? 6 : 1);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("chunked files: encodeRdxFiles names, loadRdx with chunked", async () => {
  const source = rdxSource();
  const files = await RdxFile.encodeFiles(source, "data/scene.rdx", {
    chunkSize: CHUNK,
  });
  expect(Object.keys(files).join(" ")).toBe(
    "data/scene.rdx data/scene-0.rdx data/scene-1.rdx data/scene-2.rdx data/scene-3.rdx data/scene-4.rdx",
  );
  expect(RdxFile.chunkName("scene.rdx?v=2", 3)).toBe("scene-3.rdx?v=2");

  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const file = files[url instanceof Request ? url.url : String(url)];
      return file
        ? new Response(file.slice(), { status: 200 })
        : new Response(null, { status: 404 });
    };
    const rdx = await RdxFile.load("data/scene.rdx", { chunked: true });
    const target = RdxFile.makeData(rdx.header);
    for (const chunk of [4, 2, 0, 1, 3]) {
      await rdx.readChunk(chunk, target);
    }
    expect(target).toMatchRdxSource(source);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("errors show a URL's file name only", async () => {
  const loads: [() => unknown, string][] = [
    [
      () =>
        SplatFiles.fetch(
          "https://cdn.example/token=SECRET/missing.ply?sig=SECRET#a",
        ),
      "Failed to load missing.ply: 403",
    ],
    [
      () =>
        SplatFiles.fetch(
          "https://cdn.example/token=SECRET/scene.bin?sig=SECRET#a",
        ),
      "Unknown splat file format: scene.bin (expected ply, compressed-ply, spz, rad, rdx)",
    ],
    [
      () =>
        RdxFile.load(
          "https://cdn.example/token=SECRET/missing.rdx?sig=SECRET#a",
        ),
      "Failed to load missing.rdx: 403",
    ],
    [
      () =>
        RdxFile.chunkName(
          "https://cdn.example/token=SECRET/scene.bin?sig=SECRET#a",
          0,
        ),
      "scene.bin does not end in .rdx",
    ],
    [
      () =>
        SplatFiles.fetch(
          "https://cdn.example/token=SECRET/missing/?sig=SECRET#a",
        ),
      "Failed to load missing: 403",
    ],
    [
      () => SplatFiles.fetch("https://missing.example?sig=SECRET#a"),
      "Failed to load missing.example: 403",
    ],
  ];
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) =>
      (url instanceof Request ? url.url : String(url)).includes("missing")
        ? new Response(null, { status: 403 })
        : new Response("not a splat file", { status: 200 });
    for (const [load, expected] of loads) {
      await expect(async () => load(), expected).rejects.toThrow(
        expect.objectContaining({ message: expected }),
      );
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
