import { expect, test, vi } from "vitest";
import {
  Encoding,
  RadFile,
  Sh,
  ShPalette,
  Splats,
  Zstd,
  type ArrayData,
  type RadEncodings,
  type ShDegree,
} from "@sparkjsdev/radix/core";
import {
  RAD_BOUNDS,
  RAD_F32,
  editRadMeta,
  expectEachRejected,
  fileSource,
  linksOf,
  random,
  replaceText,
  shValues,
} from "./helpers.js";

test("RAD round trip in several chunks: splats only, with what Spark's reader needs", async () => {
  const source = fileSource(70000, true);
  const file = await RadFile.write(source, { chunkSize: 30000 });
  const { splats: loaded } = await RadFile.read(file);
  expect(loaded).toMatchSplats(source, RAD_BOUNDS);
  // Float32 columns keep every value
  const exact = await RadFile.read(
    await RadFile.write(source, { chunkSize: 30000, radEncodings: RAD_F32 }),
  );
  expect(exact.splats).toMatchSplats(source, {
    center: 1e-4,
    ln: 2 ** -9,
    rgb: 2 / 255,
    opacity: 1 / 128,
    degrees: 0.1,
  });
  // RAD holds splats and SH: every other bundle is left out
  expect(Object.keys(loaded.bundles)).toEqual(["extSplats"]);

  const header = RadFile.readHeader(file)!;
  expect(header.count).toBe(70000);
  expect(header.chunkSize).toBe(30000);
  expect(header.chunks.map(({ bytes }) => bytes % 8)).toEqual([0, 0, 0]);
  expect(header.meta.allChunkBytes).toBe(
    header.chunks.reduce((sum, { bytes }) => sum + bytes, 0),
  );
  expect(header.meta.lodTree).toBeUndefined();
  expect(header.chunksStart + (header.meta.allChunkBytes as number)).toBe(
    file.byteLength,
  );
  expect(RadFile.readHeader(file.subarray(0, 7))).toBeUndefined();
  expect(RadFile.readHeader(file.subarray(0, 40))).toBeUndefined();
  expect(() => RadFile.readHeader(new Uint8Array(16))).toThrow("Not a RAD0");

  // The header gives the box of the centers, which are stored as they are
  const box = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
  const center = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < source.count; i += 1) {
    Splats.loadCenter(source.bundles.extSplats, i, center);
    [center.x, center.y, center.z].forEach((value, axis) => {
      box.min[axis] = Math.min(box.min[axis], value);
      box.max[axis] = Math.max(box.max[axis], value);
    });
  }
  expect(header.bounds).toEqual(box);
  expect(header.bounds!.max[0]).toBeGreaterThan(header.bounds!.min[0]);
  // A center that is not finite is left out of it, and a file without one has none
  const odd = fileSource(40, false);
  const s = Splats.makeSplat();
  Splats.load(odd.bundles.extSplats, 7, s);
  s.center.y = Infinity;
  Splats.store(odd.bundles.extSplats, 7, s);
  const oddBounds = RadFile.readHeader(await RadFile.write(odd))!.bounds!;
  expect(oddBounds.min.concat(oddBounds.max).every(Number.isFinite)).toBe(true);
  expect(
    RadFile.readHeader(editRadMeta(file, (meta) => delete meta.bounds))!.bounds,
  ).toBeUndefined();
});

test("RadFile.write with chunkFile hands out each chunk as it is encoded, and returns the header alone", async () => {
  const source = fileSource(70000, false);
  const whole = await RadFile.write(source, { chunkSize: 30000 });
  const files: Uint8Array[] = [];
  const head = await RadFile.write(source, {
    chunkSize: 30000,
    chunkFile: (index, bytes) => {
      files[index] = bytes;
      return `parts/tree-${index}.radc`;
    },
  });
  const header = RadFile.readHeader(head)!;
  expect(head.byteLength).toBe(header.chunksStart);
  // As Spark's chunked files: each chunk by its file name, with no offset
  expect(header.chunks).toEqual(
    files.map((bytes, index) => ({
      offset: 0,
      bytes: bytes.byteLength,
      filename: `parts/tree-${index}.radc`,
    })),
  );
  expect(header.meta.allChunkBytes).toBe(
    files.reduce((sum, bytes) => sum + bytes.byteLength, 0),
  );
  // The chunks are the ones the single file holds
  expect(files).toHaveLength(3);
  files.forEach((bytes, index) =>
    expect(bytes, `chunk ${index}`).toEqual(chunkOf(whole, index).bytes),
  );
  const chunk = await RadFile.readChunk(header, files[2]);
  expect([chunk.base, chunk.splats.count]).toEqual([60000, 10000]);
  await expect(RadFile.read(head)).rejects.toThrow("a file per chunk");
  // A callback may take its time
  const later = await RadFile.write(source, {
    chunkSize: 30000,
    chunkFile: async (index) => {
      await Promise.resolve();
      return `${index}.radc`;
    },
  });
  expect(
    RadFile.readHeader(later)!.chunks.map(({ filename }) => filename),
  ).toEqual(["0.radc", "1.radc", "2.radc"]);
});

const chunkOf = (file: Uint8Array<ArrayBuffer>, index: number) => {
  const header = RadFile.readHeader(file)!;
  const { offset, bytes } = header.chunks[index];
  const at = header.chunksStart + offset;
  return { header, bytes: file.subarray(at, at + bytes) };
};

test("RadFile.readChunk reads one chunk from row 0, into any layout, as the whole file has it", async () => {
  const source = fileSource(70000, false);
  Sh.add(source, "ext", 2);
  const encodeSh = Sh.encoder(source);
  shValues(70000, 2).forEach((c, i) => encodeSh(i, c));
  const file = await RadFile.write(source, { chunkSize: 30000 });
  const { splats: whole } = await RadFile.read(file);
  for (const [index, count] of [30000, 30000, 10000].entries()) {
    const { header, bytes } = chunkOf(file, index);
    const chunk = await RadFile.readChunk(header, bytes);
    expect(chunk.base).toBe(index * 30000);
    expect(chunk.splats.count).toBe(count);
    for (const [bundle, channel] of [
      ["extSplats", "extA"],
      ["extSplats", "extB"],
      ["extSh", "extShA"],
      ["extSh", "extShB"],
    ] as const) {
      const all = (whole.bundles as unknown as ArrayData["bundles"])[bundle]
        .channels[channel].data as Uint32Array;
      const part = (chunk.splats.bundles as unknown as ArrayData["bundles"])[
        bundle
      ].channels[channel].data as Uint32Array;
      expect(
        part.subarray(0, count * 4),
        `chunk ${index} ${channel}`,
      ).toEqualValues(all.subarray(chunk.base * 4, (chunk.base + count) * 4));
    }
  }
  const { header, bytes } = chunkOf(file, 1);
  const packed = await RadFile.readChunk(header, bytes, {
    layout: "packedSplats",
    sh: false,
  });
  expect(Object.keys(packed.splats.bundles)).toEqual(["packedSplats"]);
  expect(packed.splats.meta.ignoredShDegree).toBe(2);
  await expect(RadFile.readChunk(header, bytes.subarray(8))).rejects.toThrow(
    "Invalid RAD chunk",
  );
});

test("RadFile.readChunk with clustered SH: labels, or SH per splat given the palette of chunk 0", async () => {
  const count = 9000;
  const source = fileSource(count, false);
  const palette = ShPalette.create({ codec: "ext", degree: 3, size: 50 });
  shValues(50).forEach((coeffs, n) => palette.set(n, coeffs));
  const labels = source.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
    .label.data;
  labels.forEach((_, i) => (labels[i] = (i * 7) % 50));
  const file = await RadFile.write(source, {
    chunkSize: 4000,
    shPalette: palette,
  });
  const first = chunkOf(file, 0);
  const last = chunkOf(file, 2);

  // A palette is made for the chunk that holds its entries, and for no other
  const made = vi.spyOn(ShPalette, "create");
  const root = await RadFile.readChunk(first.header, first.bytes);
  expect(made).toHaveBeenCalledTimes(1);
  expect(root.shPalette?.size, "chunk 0 returns the palette").toBe(50);
  expect(
    (
      root.splats as unknown as ArrayData
    ).bundles.shLabel.channels.label.data.subarray(0, 4000),
  ).toEqualValues(labels.subarray(0, 4000));
  const tail = await RadFile.readChunk(last.header, last.bytes);
  expect(made).toHaveBeenCalledTimes(1);
  expect(tail.shPalette, "other chunks hold no palette").toBeUndefined();
  expect(
    (
      tail.splats as unknown as ArrayData
    ).bundles.shLabel.channels.label.data.subarray(0, 1000),
  ).toEqualValues(labels.subarray(8000, 9000));

  const expanded = await RadFile.readChunk(last.header, last.bytes, {
    palette: root.shPalette,
  });
  const table = expanded.splats as unknown as ArrayData;
  expect(table.bundles.shLabel).toBeUndefined();
  const decode = Sh.decoder(table);
  const [got, expected] = [
    new Float32Array(Sh.VALUES),
    new Float32Array(Sh.VALUES),
  ];
  for (const i of [0, 1, 500, 999]) {
    decode(i, got);
    root.shPalette!.get(labels[8000 + i], expected);
    expect(got, `splat ${i}`).toEqualValues(expected);
  }
  expect(made).toHaveBeenCalledTimes(1);
  made.mockRestore();

  // A chunk read by itself, as a file: its labels stay labels, with the
  // palette from the chunk that holds the entries and none from another
  const labelsOf = (splats: unknown) =>
    (splats as ArrayData).bundles.shLabel.channels.label.data;
  const alone = await RadFile.read(last.bytes.slice());
  expect(alone.shPalette).toBeUndefined();
  expect(
    Sh.find((alone.splats as unknown as ArrayData).bundles),
  ).toBeUndefined();
  expect(labelsOf(alone.splats).subarray(0, 1000)).toEqualValues(
    labels.subarray(8000, 9000),
  );
  const rootAlone = await RadFile.read(first.bytes.slice());
  expect(rootAlone.shPalette?.size).toBe(50);
  expect(labelsOf(rootAlone.splats).subarray(0, 4000)).toEqualValues(
    labels.subarray(0, 4000),
  );
  rootAlone.shPalette!.get(17, got);
  root.shPalette!.get(17, expected);
  expect(got).toEqualValues(expected);
  // Spark's chunks do not say how many entries they hold: the column does
  const unsaid = await RadFile.read(
    editRadMeta(first.bytes, (meta) => {
      expect(meta.shCodeCount).toBe(50);
      delete meta.shCodeCount;
    }),
  );
  expect(unsaid.shPalette?.size).toBe(50);
  // Without SH, labels are left out as SH is
  const bare = await RadFile.read(last.bytes.slice(), { sh: false });
  expect(Object.keys(bare.splats.bundles)).toEqual(["extSplats"]);
});

test("RadFile.write: clustered SH holds the palette's entries, fewer or more than chunk 0 has splats, and a label past them is refused", async () => {
  const source = fileSource(600, false);
  const palette = ShPalette.create({ codec: "ext", degree: 2, size: 40 });
  shValues(40, 2).forEach((coeffs, n) => palette.set(n, coeffs));
  const labels = source
    .addBundle("shLabel", Sh.LABEL)
    .bundles.shLabel.channels.label.data.subarray(0, 600);
  labels.forEach((_, i) => (labels[i] = (i * 7) % 40));
  const [got, expected] = [
    new Float32Array(Sh.VALUES),
    new Float32Array(Sh.VALUES),
  ];

  // 250 splats in chunk 0, then 30, for 40 entries
  for (const chunkSize of [250, 30]) {
    const file = await RadFile.write(source, {
      chunkSize,
      shPalette: palette,
      radEncodings: { sh: "f32" },
    });
    expect(RadFile.readHeader(file)?.shCodeCount).toBe(40);
    const { header, bytes } = chunkOf(file, 0);
    const root = await RadFile.readChunk(header, bytes);
    expect(root.splats.count).toBe(chunkSize);
    const back = await RadFile.read(file);
    expect(back.splats).toMatchSplats(source, RAD_BOUNDS);
    expect(
      (
        back.splats as unknown as ArrayData
      ).bundles.shLabel.channels.label.data.subarray(0, 600),
    ).toEqualValues(labels);
    for (const read of [back.shPalette!, root.shPalette!]) {
      expect(read.size).toBe(40);
      for (let entry = 0; entry < 40; entry += 1) {
        read.get(entry, got);
        palette.get(entry, expected);
        expect(got, `entry ${entry}`).toEqualValues(expected);
      }
    }
  }

  labels[599] = 40;
  await expect(RadFile.write(source, { shPalette: palette })).rejects.toThrow(
    "RAD sh_label 40 past the palette's size, 40",
  );
});

test("RadFile.read and readChunk call onChunk with every property, decoded; write takes extra columns and meta", async () => {
  const source = fileSource(5000, true);
  const links = linksOf(source)!;
  const weights = Float32Array.from({ length: 5000 }, (_, i) => i / 8);
  const file = await RadFile.write(source, {
    chunkSize: 2000,
    columns: (base, count) => [
      {
        property: "link_count",
        data: Uint16Array.from(
          { length: count },
          (_, i) => links[(base + i) * 2],
        ),
      },
      {
        property: "link_start",
        data: Uint32Array.from(
          { length: count },
          (_, i) => links[(base + i) * 2 + 1],
        ),
      },
      { property: "weight", data: weights.subarray(base, base + count) },
    ],
    meta: {
      header: { comment: "extra", splatEncoding: { lodOpacity: true } },
      chunk: { tagged: true },
    },
  });
  const header = RadFile.readHeader(file)!;
  expect(header.meta.comment).toBe("extra");
  expect(header.lodOpacity).toBe(true);

  const seen: number[] = [];
  const { splats } = await RadFile.read(file, {
    onChunk: ({ base, row, count, columns, meta }) => {
      seen.push(base);
      expect(row, "a file's chunk is read to its own rows").toBe(base);
      expect(meta.tagged).toBe(true);
      expect(Object.keys(columns).sort()).toEqual([
        "alpha",
        "center",
        "link_count",
        "link_start",
        "orientation",
        "rgb",
        "scales",
        "weight",
      ]);
      expect(columns.link_count).toBeInstanceOf(Uint32Array);
      expect(columns.weight).toBeInstanceOf(Float32Array);
      expect(columns.center.length).toBe(count * 3);
      expect(columns.orientation.length).toBe(count * 4);
      for (const i of [0, 1, count - 1]) {
        expect(columns.link_count[i]).toBe(links[(base + i) * 2]);
        expect(columns.link_start[i]).toBe(links[(base + i) * 2 + 1]);
        expect(columns.weight[i]).toBe(weights[base + i]);
      }
    },
  });
  expect(seen).toEqual([0, 2000, 4000]);
  expect(splats.count).toBe(5000);

  // A chunk by itself is read from row 0, and still says where it was in its file
  const { bytes } = chunkOf(file, 2);
  const places: number[][] = [];
  await RadFile.readChunk(header, bytes, {
    onChunk: ({ base, row, columns }) => {
      places.push([base, row]);
      expect(columns.weight[3]).toBe(weights[4003]);
    },
  });
  await RadFile.read(bytes.slice(), {
    onChunk: ({ base, row }) => places.push([base, row]),
  });
  expect(places).toEqual([
    [4000, 0],
    [4000, 0],
  ]);
  // readChunk reads three fields of the header, which need not be a whole one
  const { maxSh, shCodeCount, lodOpacity } = header;
  const alone = await RadFile.readChunk(
    { maxSh, shCodeCount, lodOpacity },
    bytes,
  );
  expect([alone.base, alone.splats.count]).toEqual([4000, 1000]);
  await expect(
    RadFile.write(source, {
      columns: () => [{ property: "short", data: new Uint32Array(3) }],
    }),
  ).rejects.toThrow("RAD column short has 3 values");
});

// A RAD file of one chunk whose columns go through `pack`, with the encodings given
async function handFile(
  count: number,
  columns: [string, string, Uint8Array<ArrayBuffer>, object?][],
  pack: (
    bytes: Uint8Array<ArrayBuffer>,
  ) => Promise<{ bytes: Uint8Array<ArrayBuffer>; compression?: string }>,
  maxSh = 0,
) {
  const pad8 = (n: number) => (n + 7) & ~7;
  const packed = await Promise.all(columns.map(([, , bytes]) => pack(bytes)));
  let payloadBytes = 0;
  const properties = columns.map(([property, encoding, , range], c) => {
    const entry = {
      offset: payloadBytes,
      bytes: packed[c].bytes.byteLength,
      property,
      encoding,
      compression: packed[c].compression,
      ...range,
    };
    payloadBytes += pad8(packed[c].bytes.byteLength);
    return entry;
  });
  const encoder = new TextEncoder();
  const meta = encoder.encode(
    JSON.stringify({
      version: 1,
      base: 0,
      count,
      payloadBytes,
      maxSh,
      properties,
    }),
  );
  const chunk = new Uint8Array(8 + pad8(meta.byteLength) + 8 + payloadBytes);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 0x43444152, true);
  view.setUint32(4, meta.byteLength, true);
  chunk.set(meta, 8);
  const payloadAt = 8 + pad8(meta.byteLength);
  view.setUint32(payloadAt, payloadBytes, true);
  properties.forEach((property, c) =>
    chunk.set(packed[c].bytes, payloadAt + 8 + property.offset),
  );
  const header = encoder.encode(
    JSON.stringify({
      version: 1,
      type: "gsplat",
      count,
      maxSh,
      chunkSize: count,
      allChunkBytes: chunk.byteLength,
      chunks: [{ offset: 0, bytes: chunk.byteLength }],
    }),
  );
  const file = new Uint8Array(8 + pad8(header.byteLength) + chunk.byteLength);
  const fileView = new DataView(file.buffer);
  fileView.setUint32(0, 0x30444152, true);
  fileView.setUint32(4, header.byteLength, true);
  file.set(header, 8);
  file.set(chunk, 8 + pad8(header.byteLength));
  return file;
}

const planar = (values: number[][]) =>
  new Uint8Array(
    Float32Array.from(values[0].flatMap((_, d) => values.map((row) => row[d])))
      .buffer,
  );

test("RAD columns: zstd frames, s8_rows SH, raw bytes; gzip or zlib under gz and unknown names are errors", async () => {
  const count = 300;
  const rows = Array.from({ length: count }, () => ({
    center: [random() * 4 - 2, random() * 4 - 2, random() * 4 - 2],
    rgb: [random(), random(), random()],
    scales: [0.1 + random(), 0.1 + random(), 0.1 + random()],
    sh1: Array.from({ length: 9 }, () => Math.round(random() * 254 - 127)),
  }));
  const sh1Max = 0.5;
  const columns: [string, string, Uint8Array<ArrayBuffer>, object?][] = [
    ["center", "f32", planar(rows.map((row) => row.center))],
    ["alpha", "f32", planar(rows.map(() => [0.75]))],
    ["rgb", "f32", planar(rows.map((row) => row.rgb))],
    ["scales", "f32", planar(rows.map((row) => row.scales))],
    ["orientation", "f32", planar(rows.map(() => [0, 0, 0]))],
    // Splat by splat
    [
      "sh1",
      "s8_rows",
      Uint8Array.from(rows.flatMap((row) => row.sh1.map((v) => v & 0xff))),
      { min: -sh1Max, max: sh1Max },
    ],
  ];
  const packs = {
    zstd: async (bytes: Uint8Array<ArrayBuffer>) => ({
      bytes: await Zstd.compress(bytes),
      compression: "zstd",
    }),
    raw: async (bytes: Uint8Array<ArrayBuffer>) => ({ bytes }),
    deflate: async (bytes: Uint8Array<ArrayBuffer>) => ({
      bytes: new Uint8Array(
        await new Response(
          new Blob([bytes])
            .stream()
            .pipeThrough(new CompressionStream("deflate-raw")),
        ).arrayBuffer(),
      ),
      compression: "gz",
    }),
  };
  for (const [name, pack] of Object.entries(packs)) {
    const { splats } = await RadFile.read(
      await handFile(count, columns, pack, 1),
    );
    const s = Splats.makeSplat();
    const coeffs = new Float32Array(Sh.VALUES);
    const decodeSh = Sh.decoder(splats as unknown as ArrayData);
    for (const i of [0, 17, count - 1]) {
      Splats.load(splats.bundles.extSplats, i, s);
      expect(s.center.x, `${name}: center`).toBeCloseTo(rows[i].center[0], 5);
      expect(s.opacity, `${name}: opacity`).toBeCloseTo(0.75, 2);
      expect(s.scales.z, `${name}: scale`).toBeCloseTo(rows[i].scales[2], 2);
      decodeSh(i, coeffs);
      for (const k of [0, 4, 8]) {
        expect(coeffs[k], `${name}: sh1 ${k} of splat ${i}`).toBeCloseTo(
          (rows[i].sh1[k] / 127) * sh1Max,
          2,
        );
      }
    }
  }

  const wrapped =
    (format: CompressionFormat) => async (bytes: Uint8Array<ArrayBuffer>) => ({
      bytes: new Uint8Array(
        await new Response(
          new Blob([bytes]).stream().pipeThrough(new CompressionStream(format)),
        ).arrayBuffer(),
      ),
      compression: "gz",
    });
  await expect(
    RadFile.read(await handFile(count, columns, wrapped("gzip"))),
  ).rejects.toThrow(
    `RAD center is a gzip stream: "gz" columns are raw deflate`,
  );
  await expect(
    RadFile.read(await handFile(count, columns, wrapped("deflate"))),
  ).rejects.toThrow("RAD center is a zlib stream");
  await expect(
    RadFile.read(
      await handFile(count, columns, async (bytes) => ({
        bytes,
        compression: "lz4",
      })),
    ),
  ).rejects.toThrow("Unsupported RAD center compression lz4");
  await expect(
    RadFile.read(
      await handFile(
        count,
        columns.map((column) =>
          column[0] === "rgb" ? ["rgb", "r5", column[2]] : column,
        ) as typeof columns,
        packs.raw,
      ),
    ),
  ).rejects.toThrow("Unsupported RAD rgb encoding r5");
});

test("RAD records opacities above 1 as splatEncoding.lodOpacity, which packed splats read", async () => {
  const header = (file: Uint8Array) =>
    JSON.parse(
      new TextDecoder().decode(
        file.subarray(8, 8 + new DataView(file.buffer).getUint32(4, true)),
      ),
    ) as { splatEncoding?: { lodOpacity?: boolean } };
  const plain = fileSource(300, false);
  const merged = fileSource(300, false);
  const s = Splats.makeSplat();
  Splats.load(merged.bundles.extSplats, 11, s);
  s.opacity = 1.75;
  Splats.store(merged.bundles.extSplats, 11, s);

  const plainFile = await RadFile.write(plain);
  const mergedFile = await RadFile.write(merged);
  expect(header(plainFile).splatEncoding?.lodOpacity).toBeUndefined();
  expect(header(mergedFile).splatEncoding?.lodOpacity).toBe(true);

  const flag = async (
    file: Uint8Array<ArrayBuffer>,
    encoding?: { lodOpacity: boolean },
  ) => {
    const { splats } = await RadFile.read(file, {
      layout: "packedSplats",
      encoding,
    });
    return {
      lodOpacity: Splats.packedEncodingOf(splats.bundles.packedSplats)
        .lodOpacity,
      opacity: Splats.load(splats.bundles.packedSplats, 11, s).opacity,
    };
  };
  expect((await flag(plainFile)).lodOpacity).toBe(false);
  const read = await flag(mergedFile);
  expect(read.lodOpacity).toBe(true);
  expect(read.opacity).toBeCloseTo(1.75, 2);
  // Every chunk says so too, so one read by itself keeps the opacity
  const chunk = chunkOf(mergedFile, 0).bytes;
  const alone = await flag(chunk.slice());
  expect(alone.lodOpacity).toBe(true);
  expect(alone.opacity).toBeCloseTo(1.75, 2);
  expect((await flag(chunkOf(plainFile, 0).bytes.slice())).lodOpacity).toBe(
    false,
  );
  // A header or a chunk with a LoD tree that does not say has such
  // opacities, as Spark's reader takes it, and one that says it has none has none
  for (const bytes of [mergedFile, chunk]) {
    const unsaid = editRadMeta(bytes, (meta) => {
      delete meta.splatEncoding;
      meta.lodTree = true;
    });
    expect((await flag(unsaid)).opacity).toBeCloseTo(1.75, 2);
    const denied = editRadMeta(bytes, (meta) => {
      meta.splatEncoding = { lodOpacity: false };
      meta.lodTree = true;
    });
    expect((await flag(denied)).lodOpacity).toBe(false);
  }
  expect(await flag(mergedFile, { lodOpacity: false })).toEqual({
    lodOpacity: false,
    opacity: 1,
  });
});

interface StoredColumn {
  encoding: string;
  min?: number;
  max?: number;
  bytes: Uint8Array;
}

// A chunk's properties by name, each with its stored bytes inflated
async function columnsOf(file: Uint8Array<ArrayBuffer>, index = 0) {
  const { bytes } = chunkOf(file, index);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(4, true);
  const meta = JSON.parse(
    new TextDecoder().decode(bytes.subarray(8, 8 + length)),
  ) as {
    properties: (Omit<StoredColumn, "bytes"> & {
      property: string;
      offset: number;
      bytes: number;
    })[];
  };
  const payloadAt = 8 + ((length + 7) & ~7) + 8;
  const columns: Record<string, StoredColumn> = {};
  for (const { property, offset, bytes: size, ...rest } of meta.properties) {
    const stored = bytes.slice(payloadAt + offset, payloadAt + offset + size);
    columns[property] = {
      ...rest,
      bytes: new Uint8Array(
        await new Response(
          new Blob([stored])
            .stream()
            .pipeThrough(new DecompressionStream("deflate-raw")),
        ).arrayBuffer(),
      ),
    };
  }
  return columns;
}

// A table like fileSource's with SH
function shSource(count: number, degree: ShDegree = 3) {
  const data = fileSource(count, false);
  Sh.add(data, "ext", degree);
  const encode = Sh.encoder(data);
  shValues(count, degree).forEach((coeffs, i) => encode(i, coeffs));
  return data;
}

// The largest difference between two tables' SH values
function shDifference(a: ArrayData, b: ArrayData) {
  const [decodeA, decodeB] = [Sh.decoder(a), Sh.decoder(b)];
  const [ca, cb] = [new Float32Array(Sh.VALUES), new Float32Array(Sh.VALUES)];
  let worst = 0;
  for (let i = 0; i < a.count; i += 1) {
    decodeA(i, ca);
    decodeB(i, cb);
    for (let v = 0; v < Sh.VALUES; v += 1) {
      worst = Math.max(worst, Math.abs(ca[v] - cb[v]));
    }
  }
  return worst;
}

const FLOAT32: RadEncodings = {
  center: "f32",
  alpha: "f32",
  rgb: "f32",
  scales: "f32",
  orientation: "f32",
  sh: "f32",
};

// What reading float32 columns back into ext splats loses
const EXT_BOUNDS = {
  center: 1e-4,
  ln: 2 ** -9,
  rgb: 2 / 255,
  opacity: 1 / 128,
  degrees: 0.1,
};

// What oct88r8 loses of a rotation: 8 bits for each of the axis's two
// octahedral coordinates and 8 for the angle, most for a half turn
const OCT88_DEGREES = 2.5;

test("RadFile.write stores each property in every encoding Spark's files have, and reads it back within the encoding's step", async () => {
  // Centers within 100, colors and opacities within 0 to 1, ln scales over 8
  const source = shSource(9000, 4);
  const exact = await RadFile.read(
    await RadFile.write(source, { radEncodings: FLOAT32, chunkSize: 4096 }),
  );
  expect(exact.splats).toMatchSplats(source, EXT_BOUNDS);
  const shExact = shDifference(exact.splats, source);

  // [property, encoding, what it adds to a bound, whether it has a range]
  const cases: [
    keyof RadEncodings,
    string,
    Partial<typeof EXT_BOUNDS> & { sh?: number },
    boolean,
  ][] = [
    ["center", "f32_lebytes", {}, false],
    // A half holds 100 in steps of 1 / 16
    ["center", "f16", { center: 1 / 32 }, false],
    ["center", "f16_lebytes", { center: 1 / 32 }, false],
    ["alpha", "f16", {}, false],
    ["alpha", "r8", { opacity: 1 / 510 }, true],
    ["rgb", "f16", {}, false],
    ["rgb", "r8", { rgb: 1 / 510 }, true],
    ["rgb", "r8_delta", { rgb: 1 / 510 }, true],
    ["scales", "ln_f16", { ln: 2 ** -9 }, false],
    ["scales", "ln_0r8", { ln: 8 / 254 / 2 }, true],
    // w comes back from x, y and z, loosely where it is near 0
    ["orientation", "f16", { degrees: 3.5 }, false],
    ["orientation", "oct88r8", { degrees: OCT88_DEGREES }, false],
    ["sh", "f16", { sh: 5 * 2 ** -11 }, false],
    // The values run to 5 either way
    ["sh", "s8", { sh: 5 / 127 / 2 }, true],
    ["sh", "s8_delta", { sh: 5 / 127 / 2 }, true],
    ["sh", "s8_rows", { sh: 5 / 127 / 2 }, true],
    ["sh", "r8", { sh: 10 / 255 / 2 }, true],
    ["sh", "r8_delta", { sh: 10 / 255 / 2 }, true],
  ];
  for (const [property, encoding, extra, ranged] of cases) {
    const label = `${property} ${encoding}`;
    const stored: Record<
      string,
      { encoding: string; min?: number; max?: number }[]
    > = {};
    const file = await RadFile.write(source, {
      radEncodings: { ...FLOAT32, [property]: encoding },
      chunkSize: 4096,
    });
    const { splats } = await RadFile.read(file, {
      onChunk: ({ meta }) => {
        for (const entry of meta.properties as {
          property: string;
          encoding: string;
          min?: number;
          max?: number;
        }[]) {
          (stored[entry.property] ??= []).push(entry);
        }
      },
    });
    const names = property === "sh" ? ["sh1", "sh2", "sh3", "sh4"] : [property];
    for (const name of names) {
      expect(
        stored[name].map((entry) => entry.encoding),
        label,
      ).toEqual([encoding, encoding, encoding]);
      expect(
        stored[name].every((entry) => (entry.min !== undefined) === ranged),
        `${label}: a range`,
      ).toBe(true);
      expect(
        new Set(stored[name].map(({ min, max }) => `${min} ${max}`)).size,
        `${label}: one range for the file`,
      ).toBe(1);
    }
    // The others stay float32
    expect(stored.center[0].encoding, label).toBe(
      property === "center" ? encoding : "f32",
    );
    expect(splats, label).toMatchSplats(source, {
      center: EXT_BOUNDS.center + (extra.center ?? 0),
      ln: EXT_BOUNDS.ln + (extra.ln ?? 0),
      rgb: EXT_BOUNDS.rgb + (extra.rgb ?? 0),
      opacity: EXT_BOUNDS.opacity + (extra.opacity ?? 0),
      degrees: EXT_BOUNDS.degrees + (extra.degrees ?? 0),
    });
    // SH that came through another encoding is rounded again into ext words,
    // whose step for a coefficient with a value up to 5 is 8 / 255
    expect(shDifference(splats, source), `${label}: SH`).toBeLessThanOrEqual(
      shExact + (extra.sh === undefined ? 1e-6 : extra.sh + 8 / 255 / 2),
    );
  }

  await expect(
    RadFile.write(source, {
      radEncodings: { rgb: "ln_f16" } as unknown as RadEncodings,
    }),
  ).rejects.toThrow("RAD stores rgb as f32, f16, r8, r8_delta, not ln_f16");
  await expect(
    RadFile.write(source, {
      radEncodings: { colour: "f32" } as unknown as RadEncodings,
    }),
  ).rejects.toThrow("RAD files have no colour to encode");
  // A chunk size that would write no chunk, or never end
  for (const chunkSize of [0, -1, 1.5, NaN, Infinity]) {
    await expect(RadFile.write(source, { chunkSize })).rejects.toThrow(
      `RAD chunks hold a whole number of splats, 1 or more, not ${chunkSize}`,
    );
  }
});

test("RAD encodings are laid out as Spark lays them out: each dimension's values together, bytes apart in lebytes, deltas per dimension", async () => {
  const count = 600;
  const source = shSource(count, 4);
  const decode = Splats.decoder(Splats.get(source).bundle);
  const decodeSh = Sh.decoder(source);
  const s = Splats.makeExtSplat();
  const coeffs = new Float32Array(Sh.VALUES);
  // What the writer reads, splat by splat
  const rows: Record<string, number[][]> = {
    center: [],
    alpha: [],
    rgb: [],
    scales: [],
    orientation: [],
    sh1: [],
    sh2: [],
    sh3: [],
    sh4: [],
  };
  const quats: number[][] = [];
  for (let i = 0; i < count; i += 1) {
    decode(i, s);
    const q = s.quaternion;
    const sign = q.w < 0 ? -1 : 1;
    rows.center.push([s.center.x, s.center.y, s.center.z]);
    rows.alpha.push([s.opacity]);
    rows.rgb.push([s.rgb.r, s.rgb.g, s.rgb.b]);
    rows.scales.push([s.scales.x, s.scales.y, s.scales.z]);
    rows.orientation.push([q.x * sign, q.y * sign, q.z * sign]);
    quats.push([q.x * sign, q.y * sign, q.z * sign, q.w * sign]);
    decodeSh(i, coeffs);
    rows.sh1.push([...coeffs.subarray(0, 9)]);
    rows.sh2.push([...coeffs.subarray(9, 24)]);
    rows.sh3.push([...coeffs.subarray(24, 45)]);
    rows.sh4.push([...coeffs.subarray(45, 72)]);
  }

  // Spark's encoders, looped as it loops them. Codes come out as numbers, a
  // delta encoding's summed back, so that a rounding at a tie may differ by one.
  const float32 = (v: number) => [...new Uint8Array(Float32Array.of(v).buffer)];
  const half = (v: number) => {
    const h = Encoding.encodeHalf(v);
    return [h & 0xff, h >>> 8];
  };
  const planar = <T>(values: number[][], each: (v: number) => T) =>
    values[0].flatMap((_, d) => values.map((row) => each(row[d])));
  const signed = (max: number) => (v: number) => {
    const code = Math.min(127, Math.max(-127, (v / max) * 127));
    return Math.sign(code) * Math.round(Math.abs(code));
  };
  const reference: Record<
    string,
    (values: number[][], min: number, max: number) => number[]
  > = {
    f32: (values) => planar(values, float32).flat(),
    f16: (values) => planar(values, half).flat(),
    ln_f16: (values) => planar(values, (v) => half(Math.log(v))).flat(),
    f32_lebytes: (values) =>
      [0, 1, 2, 3].flatMap((b) => planar(values, (v) => float32(v)[b])),
    f16_lebytes: (values) =>
      [0, 1].flatMap((b) => planar(values, (v) => half(v)[b])),
    r8: (values, min, max) =>
      planar(values, (v) =>
        Math.round(Math.min(255, Math.max(0, ((v - min) / (max - min)) * 255))),
      ),
    s8: (values, _, max) => planar(values, signed(max)),
    // Not Spark's: s8 splat by splat
    s8_rows: (values, _, max) => values.flatMap((row) => row.map(signed(max))),
    ln_0r8: (values, min, max) =>
      planar(values, (v) =>
        v <= 0 || Math.log(v) <= -30
          ? 0
          : 1 +
            Math.round(
              Math.min(
                254,
                Math.max(0, ((Math.log(v) - min) / (max - min)) * 254),
              ),
            ),
      ),
  };
  reference.r8_delta = reference.r8;
  reference.s8_delta = reference.s8;
  // A column's codes, a delta encoding's summed per dimension, signed for s8
  const codesOf = ({ encoding, bytes }: StoredColumn, n: number) => {
    const codes = [...bytes];
    if (encoding.endsWith("_delta")) {
      for (let k = 0; k < codes.length; k += 1) {
        codes[k] = (codes[k] + (k % n === 0 ? 0 : codes[k - 1])) & 0xff;
      }
    }
    return encoding.startsWith("s8")
      ? codes.map((code) => (code << 24) >> 24)
      : codes;
  };

  const all: Record<string, string[]> = {
    center: ["f32", "f32_lebytes", "f16", "f16_lebytes"],
    alpha: ["f32", "f16", "r8"],
    rgb: ["f32", "f16", "r8", "r8_delta"],
    scales: ["f32", "ln_f16", "ln_0r8"],
    orientation: ["f32", "f16"],
    sh: ["f32", "f16", "s8", "s8_delta", "s8_rows", "r8", "r8_delta"],
  };
  for (const [property, encodings] of Object.entries(all)) {
    for (const encoding of encodings) {
      const columns = await columnsOf(
        await RadFile.write(source, {
          radEncodings: { ...FLOAT32, [property]: encoding },
        }),
      );
      const names =
        property === "sh" ? ["sh1", "sh2", "sh3", "sh4"] : [property];
      for (const name of names) {
        const column = columns[name];
        const label = `${name} ${encoding}`;
        expect(column.encoding, label).toBe(encoding);
        const expected = reference[encoding](
          rows[name],
          column.min ?? 0,
          column.max ?? 1,
        );
        const exact = column.min === undefined;
        expect(codesOf(column, count), label).toBeCloseToValues(
          expected,
          exact ? 0 : 1,
        );
        if (!exact && name !== "alpha") {
          // A named encoding's range is all of its values'
          const values = rows[name]
            .flat()
            .filter((v) => v > 0 || name !== "scales");
          const [low, high] = encoding.startsWith("s8")
            ? [
                -Math.max(...values.map(Math.abs)),
                Math.max(...values.map(Math.abs)),
              ]
            : encoding === "ln_0r8"
              ? [Math.log(Math.min(...values)), Math.log(Math.max(...values))]
              : [Math.min(...values), Math.max(...values)];
          expect([column.min, column.max], `${label}: range`).toBeCloseToValues(
            [low, high],
            1e-5,
          );
        }
      }
    }
  }

  // oct88r8 is three bytes splat by splat: the axis's octahedral coordinates,
  // then the angle over half a turn. Spark's encoder, on the same rotations.
  const { orientation } = await columnsOf(
    await RadFile.write(source, {
      radEncodings: { ...FLOAT32, orientation: "oct88r8" },
    }),
  );
  expect(orientation.encoding).toBe("oct88r8");
  expect(orientation.bytes.length).toBe(count * 3);
  const byte = (v: number, min: number, max: number) =>
    Math.round(Math.min(255, Math.max(0, ((v - min) / (max - min)) * 255)));
  let compared = 0;
  quats.forEach(([x, y, z, w], i) => {
    const theta = 2 * Math.acos(Math.min(1, Math.max(0, w)));
    const sine = Math.sin(theta / 2);
    const axis =
      Math.abs(sine) < 1e-6 ? [1, 0, 0] : [x / sine, y / sine, z / sine];
    const sum = Math.abs(axis[0]) + Math.abs(axis[1]) + Math.abs(axis[2]);
    let p = [axis[0] / sum, axis[1] / sum];
    if (axis[2] < 0) {
      p = [
        (1 - Math.abs(p[1])) * (p[0] >= 0 ? 1 : -1),
        (1 - Math.abs(p[0])) * (p[1] >= 0 ? 1 : -1),
      ];
    }
    const expected = [
      byte(p[0], -1, 1),
      byte(p[1], -1, 1),
      byte(theta, 0, Math.PI),
    ];
    const got = [...orientation.bytes.subarray(i * 3, i * 3 + 3)];
    // Both corners of the octahedral square are the same axis
    const corner = (code: number[]) =>
      (code[0] === 0 && code[1] === 0) || (code[0] === 255 && code[1] === 255);
    if (!(corner(expected) && corner(got))) {
      expect(got, `oct88r8 of splat ${i}`).toBeCloseToValues(expected, 1);
      compared += 1;
    }
  });
  expect(compared).toBeGreaterThan(count - 5);
});

test('radEncodings "auto" picks as Spark\'s encoder does: 8 bits over the range of all but the outer values, halves where that is too wide', async () => {
  const chunk = async (file: Uint8Array<ArrayBuffer>, index = 0) =>
    Object.fromEntries(
      Object.entries(await columnsOf(file, index)).map(
        ([name, { encoding, min, max }]) => [
          name,
          min === undefined ? encoding : `${encoding} ${min} ${max}`,
        ],
      ),
    );

  // The default
  const source = shSource(9000);
  const file = await RadFile.write(source, { chunkSize: 4096 });
  const compact = {
    center: "f32_lebytes",
    alpha: "r8 0 1",
    rgb: "r8_delta 0 1",
    scales: "ln_0r8 -12 9",
    orientation: "oct88r8",
    // The few values past 1 are cut off at it
    sh1: "s8 -1 1",
    sh2: "s8 -1 1",
    sh3: "s8 -1 1",
  };
  expect(await chunk(file)).toEqual(compact);
  expect(await chunk(file, 2)).toEqual(compact);
  expect(RadFile.readHeader(file)!.meta.splatEncoding).toEqual({
    rgbMin: 0,
    rgbMax: 1,
    lnScaleMin: -12,
    lnScaleMax: 9,
    sh1Max: 1,
    sh2Max: 1,
    sh3Max: 1,
  });
  const { splats } = await RadFile.read(file);
  expect(splats).toMatchSplats(source, {
    center: EXT_BOUNDS.center,
    ln: EXT_BOUNDS.ln + 21 / 254 / 2,
    rgb: EXT_BOUNDS.rgb + 1 / 510,
    opacity: EXT_BOUNDS.opacity + 1 / 510,
    degrees: EXT_BOUNDS.degrees + OCT88_DEGREES,
  });
  expect(file.byteLength).toBeLessThan(
    (await RadFile.write(source, { chunkSize: 4096, radEncodings: RAD_F32 }))
      .byteLength,
  );
  // A fourth band has a range of its own, which only its files name
  const fourth = await RadFile.write(shSource(3000, 4));
  expect((await chunk(fourth)).sh4).toBe("s8 -1 1");
  expect(RadFile.readHeader(fourth)).toMatchObject({
    maxSh: 4,
    meta: { splatEncoding: { sh3Max: 1, sh4Max: 1 } },
  });

  // One opacity above 1 makes halves of every chunk's
  const merged = shSource(9000);
  const s = Splats.makeSplat();
  Splats.load(merged.bundles.extSplats, 5000, s);
  s.opacity = 1.5;
  Splats.store(merged.bundles.extSplats, 5000, s);
  const mergedFile = await RadFile.write(merged, {
    radEncodings: "auto",
    chunkSize: 4096,
  });
  for (const index of [0, 1, 2]) {
    expect((await chunk(mergedFile, index)).alpha).toBe("f16");
  }
  // And a named byte's range in every chunk
  const bytes = await RadFile.write(merged, {
    radEncodings: { alpha: "r8" },
    chunkSize: 4096,
  });
  for (const index of [0, 1, 2]) {
    expect((await chunk(bytes, index)).alpha).toBe("r8 0 2");
  }
  expect(RadFile.readHeader(mergedFile)!.meta.splatEncoding).toMatchObject({
    lodOpacity: true,
  });
  const back = (await RadFile.read(mergedFile)).splats;
  expect(Splats.load(back.bundles.extSplats, 5000, s).opacity).toBeCloseTo(
    1.5,
    2,
  );

  // Colors far outside 0 to 1 and scales over too many octaves take halves
  const wide = shSource(3000);
  for (let i = 0; i < wide.count; i += 20) {
    Splats.load(wide.bundles.extSplats, i, s);
    s.rgb.r = 3;
    s.scales.x = Math.exp(-21);
    s.scales.y = Math.exp(-21);
    Splats.store(wide.bundles.extSplats, i, s);
  }
  const wideFile = await RadFile.write(wide, { radEncodings: "auto" });
  expect(await chunk(wideFile)).toMatchObject({ rgb: "f16", scales: "ln_f16" });
  expect(RadFile.readHeader(wideFile)!.meta.splatEncoding).toEqual({
    sh1Max: 1,
    sh2Max: 1,
    sh3Max: 1,
  });
  expect((await RadFile.read(wideFile)).splats).toMatchSplats(wide, {
    ...EXT_BOUNDS,
    ln: 2 ** -8,
    degrees: EXT_BOUNDS.degrees + OCT88_DEGREES,
  });

  // The ranges are the values a sort of every splat's gives, at the ranks
  // Spark takes: 1% and 99% of the colors and of each splat's two larger
  // scales, 5% and 95% of each SH band
  const spread = shSource(5000);
  const encodeSh = Sh.encoder(spread);
  const values = new Float32Array(Sh.VALUES);
  for (let i = 0; i < spread.count; i += 1) {
    Splats.load(spread.bundles.extSplats, i, s);
    s.rgb = {
      r: random() * 1.6 - 0.3,
      g: random() * 1.6 - 0.3,
      b: random() * 1.6 - 0.3,
    };
    s.scales = {
      x: Math.exp(random() * 18 - 16),
      y: Math.exp(random() * 18 - 16),
      z: Math.exp(random() * 18 - 16),
    };
    Splats.store(spread.bundles.extSplats, i, s);
    encodeSh(
      i,
      values.map(() => (random() - 0.5) * 6),
    );
  }
  const colors: number[] = [];
  const sizes: number[] = [];
  const bands: number[][] = [[], [], []];
  const decodeSh = Sh.decoder(spread);
  for (let i = 0; i < spread.count; i += 1) {
    Splats.load(spread.bundles.extSplats, i, s);
    colors.push(s.rgb.r, s.rgb.g, s.rgb.b);
    sizes.push(
      ...[s.scales.x, s.scales.y, s.scales.z].sort((a, b) => a - b).slice(1),
    );
    decodeSh(i, values);
    bands[0].push(...values.subarray(0, 9));
    bands[1].push(...values.subarray(9, 24));
    bands[2].push(...values.subarray(24, 45));
  }
  const rank = (all: number[], fraction: number) =>
    Float32Array.from(all).sort()[
      Math.min(
        all.length - 1,
        Math.round(
          Math.fround(Math.fround(all.length) * Math.fround(fraction)),
        ),
      )
    ];
  const shMax = bands.map((band) =>
    Math.max(Math.abs(rank(band, 0.05)), Math.abs(rank(band, 0.95))),
  );
  const expected = {
    rgbMin: rank(colors, 0.01),
    rgbMax: rank(colors, 0.99),
    lnScaleMin: Math.fround(Math.log(rank(sizes, 0.01))),
    lnScaleMax: 9,
    sh1Max: shMax[0],
    sh2Max: shMax[1],
    sh3Max: shMax[2],
  };
  expect(expected.rgbMin).toBeLessThan(-0.2);
  expect(expected.rgbMax).toBeGreaterThan(1.2);
  expect(expected.lnScaleMin).toBeLessThan(-13);
  expect(expected.sh1Max).toBeGreaterThan(2.5);
  const spreadFile = await RadFile.write(spread, { chunkSize: 4096 });
  expect(RadFile.readHeader(spreadFile)!.meta.splatEncoding).toEqual(expected);
  expect(await chunk(spreadFile, 1)).toMatchObject({
    rgb: `r8_delta ${expected.rgbMin} ${expected.rgbMax}`,
    scales: `ln_0r8 ${expected.lnScaleMin} 9`,
    sh1: `s8 ${-shMax[0]} ${shMax[0]}`,
    sh3: `s8 ${-shMax[2]} ${shMax[2]}`,
  });

  // A named encoding stays, and the others are picked
  expect(
    await chunk(
      await RadFile.write(source, {
        radEncodings: { scales: "ln_f16", center: "f32", sh: "f16" },
      }),
    ),
  ).toEqual({
    ...compact,
    center: "f32",
    scales: "ln_f16",
    sh1: "f16",
    sh2: "f16",
    sh3: "f16",
  });
  // Float32 columns, with SH in 8 bits over the file's range
  const plain = await chunk(
    await RadFile.write(source, { radEncodings: RAD_F32 }),
  );
  expect(plain).toMatchObject({
    center: "f32",
    alpha: "f32",
    rgb: "f32",
    scales: "f32",
    orientation: "f32",
  });
  expect(plain.sh1).toMatch(/^s8 -[\d.]+ [\d.]+$/);
  expect(plain.sh1).not.toBe("s8 -1 1");
});

test("RadFile.write: named 8-bit encodings have one range in every chunk, over all the finite values, and every chunk says what the header says", async () => {
  const source = shSource(9000);
  const s = Splats.makeSplat();
  // The widest values are in the last chunk, with one that is not finite
  Splats.load(source.bundles.extSplats, 8500, s);
  s.rgb = { r: -2, g: 4, b: 0.5 };
  s.scales = { x: Math.exp(-9), y: Math.exp(3), z: 0 };
  Splats.store(source.bundles.extSplats, 8500, s);
  Splats.load(source.bundles.extSplats, 8500, s);
  const file = await RadFile.write(source, {
    chunkSize: 4096,
    radEncodings: { rgb: "r8", scales: "ln_0r8", sh: "r8_delta" },
  });
  const header = RadFile.readHeader(file)!;
  const encodings: unknown[] = [];
  const { splats } = await RadFile.read(file, {
    onChunk: ({ meta }) => encodings.push(meta.splatEncoding),
  });
  expect(encodings).toEqual(Array(3).fill(header.meta.splatEncoding));
  for (const index of [0, 1, 2]) {
    const { rgb, scales, sh1 } = await columnsOf(file, index);
    expect([rgb.min, rgb.max]).toEqual([s.rgb.r, s.rgb.g]);
    expect(scales.max).toBeCloseTo(3, 1);
    expect(sh1).toMatchObject({
      min: (await columnsOf(file)).sh1.min,
      max: (await columnsOf(file)).sh1.max,
    });
  }
  const back = Splats.load(splats.bundles.extSplats, 8500, Splats.makeSplat());
  expect(back.rgb.g).toBeCloseTo(4, 1);
  expect(back.scales.z).toBe(0);
});

test("RadFile.write radCompression: zstd columns read back as raw deflate's do, smaller at a high level with SH", async () => {
  const source = shSource(9000);
  const write = (options: object) =>
    RadFile.write(source, { chunkSize: 4096, ...options });
  const deflate = await write({});
  const zstd = await write({ radCompression: "zstd" });
  const compressions = (file: Uint8Array<ArrayBuffer>) => {
    const { bytes } = chunkOf(file, 1);
    const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(
      4,
      true,
    );
    const { properties } = JSON.parse(
      new TextDecoder().decode(bytes.subarray(8, 8 + length)),
    ) as { properties: { compression: string }[] };
    return new Set(properties.map(({ compression }) => compression));
  };
  expect([...compressions(deflate)]).toEqual(["gz"]);
  expect([...compressions(zstd)]).toEqual(["zstd"]);
  const [a, b] = [await RadFile.read(deflate), await RadFile.read(zstd)];
  for (const name of ["extA", "extB"] as const) {
    expect(b.splats.bundles.extSplats.channels[name].data).toEqualValues(
      a.splats.bundles.extSplats.channels[name].data,
    );
  }
  expect(shDifference(a.splats, b.splats)).toBe(0);
  expect(zstd.byteLength).toBeLessThan(deflate.byteLength);
  // Level 19 is the default
  expect(
    (await write({ radCompression: "zstd", zstdLevel: 19 })).byteLength,
  ).toBe(zstd.byteLength);
  expect(
    (await write({ radCompression: "zstd", zstdLevel: 1 })).byteLength,
  ).toBeGreaterThan(zstd.byteLength);
  await expect(write({ radCompression: "br" })).rejects.toThrow(
    "RAD columns are compressed as gz or zstd, not br",
  );
});

test("RAD rejects broken files: cut short, edited magic, version, type and chunk count", async () => {
  const file = await RadFile.write(fileSource(1000, true));
  await expectEachRejected(RadFile.read, [
    ["cut in the header", file.slice(0, 60)],
    ["cut in the chunk", file.slice(0, Math.floor(file.byteLength / 2))],
    // Payloads are padded to 8 bytes, so a shorter cut may remove padding only
    ["cut by 8 bytes", file.slice(0, -8)],
    ["magic", replaceText(file, "RAD0", "RAD1")],
    ["version", replaceText(file, '"version":1,"type"', '"version":2,"type"')],
    ["type", replaceText(file, '"gsplat"', '"gsplaz"')],
    ["chunk magic", replaceText(file, "RADC", "RADX")],
    [
      "chunk count",
      replaceText(file, '"base":0,"count":1000', '"base":0,"count":1001'),
    ],
  ]);
});
