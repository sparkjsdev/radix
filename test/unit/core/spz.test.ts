import { expect, test } from "vitest";
import {
  ArrayData,
  Compression,
  Sh,
  SplatFiles,
  Splats,
  SpzFile,
} from "@sparkjsdev/radix/core";
import { random, fileSource, shValues } from "./helpers.js";

test("SPZ round trips: v3 (gzip) and v4 (NGSP), without the table's LoD tree", async () => {
  const source = fileSource(3000, true);
  for (const version of [3, 4] as const) {
    const { splats: loaded } = await SpzFile.read(
      await SpzFile.write(source, { version }),
    );
    // 12 fractional bits, 8-bit colors (COLOR_SCALE / 255), 1/16 ln steps, smallest-three rotation
    expect(loaded, `v${version}`).toMatchSplats(source, {
      center: 2 ** -12,
      ln: 1 / 32 + 2 ** -9,
      rgb: 0.006,
      opacity: 1 / 128,
      degrees: 0.6,
    });
    expect(Object.keys(loaded.bundles), `v${version}: bundles`).toEqual([
      "extSplats",
    ]);
    expect(loaded.meta.container, `v${version}: container`).toBe(
      version === 4 ? "ngsp" : "gzip",
    );
  }
});

test("SPZ version 2 round trip (3-byte rotations)", async () => {
  const source = fileSource(3000, false);
  const { splats: loaded } = await SpzFile.read(
    await SpzFile.write(source, { version: 2 }),
  );
  expect(loaded.meta.version).toBe(2);
  // As v3, but w = sqrt(1 - |xyz|^2) from bytes of 1 / 127.5 is imprecise for
  // turns near 180 degrees: a true w of 0.08 can decode as 0, about 9 degrees off
  expect(loaded).toMatchSplats(source, {
    center: 2 ** -12,
    ln: 1 / 32 + 2 ** -9,
    rgb: 0.006,
    opacity: 1 / 128,
    degrees: 15,
  });
});

async function editSpz(
  file: Uint8Array<ArrayBuffer>,
  edit: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>,
) {
  return Compression.gzip(edit(new Uint8Array(await Compression.gunzip(file))));
}

// [u32 type][u32 byteLength][payload]
function spzRecord(type: number, payload: Uint8Array) {
  const out = new Uint8Array(8 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, type, true);
  new DataView(out.buffer).setUint32(4, payload.byteLength, true);
  out.set(payload, 8);
  return out;
}

test("SPZ in gzip with version 4 (v3's layout, SH degree 4) and extension records after the SH (flag 0x02)", async () => {
  const source = fileSource(500, false);
  Sh.add(source, "ext", 4);
  const encode = Sh.encoder(source);
  shValues(500, 4).forEach((c, i) => encode(i, c));
  const v3 = await SpzFile.write(source);
  const v4 = await editSpz(v3, (bytes) => {
    new DataView(bytes.buffer, bytes.byteOffset).setUint32(4, 4, true);
    return bytes;
  });
  const [{ splats: a }, { splats: b }] = [
    await SpzFile.read(v3),
    await SpzFile.read(v4),
  ];
  expect(b.meta.version, "gzip version 4: version").toBe(4);
  expect(Sh.find(b.bundles)?.degree, "gzip version 4: SH degree").toBe(4);
  expect(
    b.bundles.extSplats.channels.extA.data,
    "gzip version 4 against v3: extA",
  ).toEqualValues(a.bundles.extSplats.channels.extA.data);
  expect(
    b.bundles.extSplats.channels.extB.data,
    "gzip version 4 against v3: extB",
  ).toEqualValues(a.bundles.extSplats.channels.extB.data);
  expect(
    (b as ArrayData).bundles.extSh.channels.extShF.data,
    "gzip version 4 against v3: extShF",
  ).toEqualValues((a as ArrayData).bundles.extSh.channels.extShF.data);
  // Safe orbit, coordinate system (RDF) and an unknown record after the SH
  const records = [
    spzRecord(0xadbe0002, new Uint8Array(Float32Array.of(0.25, 1.5, 3).buffer)),
    spzRecord(0xadbe0003, new Uint8Array(Uint32Array.of(6).buffer)),
    spzRecord(0x12340001, new Uint8Array(5)),
  ];
  const withRecords = await editSpz(v3, (bytes) => {
    const out = new Uint8Array(
      bytes.byteLength + records.reduce((n, r) => n + r.byteLength, 0),
    );
    out.set(bytes);
    out[14] |= 0x02;
    let at = bytes.byteLength;
    for (const r of records) {
      out.set(r, at);
      at += r.byteLength;
    }
    return out;
  });
  const { splats: c } = await SpzFile.read(withRecords);
  const orbit = c.meta.safeOrbitCamera as
    | { elevationMin: number; elevationMax: number; radiusMin: number }
    | undefined;
  expect(orbit?.elevationMin, "records: elevationMin").toBe(0.25);
  expect(orbit?.elevationMax, "records: elevationMax").toBe(1.5);
  expect(orbit?.radiusMin, "records: radiusMin").toBe(3);
  expect(c.meta.coordinateSystem, "records: coordinate system").toBe("RDF");
  expect(
    JSON.stringify(c.meta.skippedExtensions),
    "records: skipped extensions",
  ).toBe(JSON.stringify([0x12340001]));
  expect(a.meta.coordinateSystem, "without records").toBe("RUB");
  // Asked for RUB: y and z flip (RDF -> RUB)
  const { splats: d } = await SpzFile.read(withRecords, {
    coordinateSystem: "RUB",
  });
  const [sc, sd] = [Splats.makeSplat(), Splats.makeSplat()];
  Splats.load(c.bundles.extSplats, 7, sc);
  Splats.load(d.bundles.extSplats, 7, sd);
  expect(d.meta.coordinateSystem, "converted").toBe("RUB");
  expect(sd.center.x, "converted x").toBe(sc.center.x);
  expect(sd.center.y, "converted y").toBe(-sc.center.y);
  expect(sd.center.z, "converted z").toBe(-sc.center.z);
});

test("SPZ flag bits Radix does not define, bytes after the SH and unknown records change nothing; meta.flags is the header's byte", async () => {
  const source = fileSource(300, false);
  const gzip = await SpzFile.write(source);
  const gzipFlagged = await editSpz(gzip, (bytes) => {
    const out = new Uint8Array(bytes.byteLength + 7);
    out.set(bytes);
    out[14] |= 0xc0;
    return out;
  });
  // An unknown record between the header and the table of contents
  const ngsp = await SpzFile.write(source, { version: 4 });
  const unknown = spzRecord(0x12340001, new Uint8Array(5));
  const ngspFlagged = new Uint8Array(ngsp.byteLength + unknown.byteLength);
  ngspFlagged.set(ngsp.subarray(0, 32));
  ngspFlagged.set(unknown, 32);
  ngspFlagged.set(ngsp.subarray(32), 32 + unknown.byteLength);
  ngspFlagged[14] |= 0xc2;
  new DataView(ngspFlagged.buffer).setUint32(16, 32 + unknown.byteLength, true);

  for (const [plain, flagged, flags, skipped] of [
    [gzip, gzipFlagged, 0xc1, undefined],
    [ngsp, ngspFlagged, 0xc3, [0x12340001]],
  ] as const) {
    const [{ splats: a }, { splats: b }] = [
      await SpzFile.read(plain),
      await SpzFile.read(flagged),
    ];
    const container = String(b.meta.container);
    expect(a.meta.flags, `${container}: plain flags`).toBe(0x01);
    expect(b.meta.flags, `${container}: flags`).toBe(flags);
    expect(
      JSON.stringify(b.meta.skippedExtensions),
      `${container}: skipped extensions`,
    ).toBe(JSON.stringify(skipped));
    expect(
      b.bundles.extSplats.channels.extA.data,
      `${container}: extA`,
    ).toEqualValues(a.bundles.extSplats.channels.extA.data);
    expect(
      b.bundles.extSplats.channels.extB.data,
      `${container}: extB`,
    ).toEqualValues(a.bundles.extSplats.channels.extB.data);
    expect(Object.keys(b.bundles), `${container}: bundles`).toHaveLength(1);
  }
});

// An SPZ 4 file: [header, extensions, toc entries, streams]
function ngspParts(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const toc = view.getUint32(16, true);
  return { view, toc, streams: file[15], data: toc + file[15] * 16 };
}

test("SPZ 4: degrees 0 and 4, records, v3 and v4 alike, NGSP detected", async () => {
  for (const degree of [0, 4] as const) {
    const source = fileSource(700, true);
    source.meta.safeOrbitCamera = {
      elevationMin: 0.5,
      elevationMax: 1,
      radiusMin: 2,
    };
    source.meta.coordinateSystem = "LUF";
    if (degree === 4) {
      Sh.add(source, "ext", degree);
      const encode = Sh.encoder(source);
      shValues(700, degree).forEach((c, i) => encode(i, c));
    }
    const v4 = await SpzFile.write(source, { version: 4 });
    const { streams } = ngspParts(v4);
    expect(SplatFiles.detectFormat(v4), `degree ${degree}: format`).toBe("spz");
    expect(streams, `degree ${degree}: streams`).toBe(degree > 0 ? 6 : 5);
    expect(v4[14] & 0xc0, `degree ${degree}: flags ${v4[14]}`).toBe(0);
    expect(v4[14] & 0x02, `degree ${degree}: flags ${v4[14]}`).not.toBe(0);
    const [u3, u4] = [
      await SpzFile.unpack(await SpzFile.write(source)),
      await SpzFile.unpack(v4),
    ];
    for (const key of [
      "centers",
      "alphas",
      "colors",
      "scales",
      "rotations",
      "sh",
    ] as const) {
      expect(u4[key] ?? [], `degree ${degree}, ${key}`).toEqualValues(
        u3[key] ?? [],
      );
    }
    const { splats: back } = await SplatFiles.decode(v4);
    expect(
      back.meta.coordinateSystem,
      `degree ${degree}: coordinate system`,
    ).toBe("LUF");
    expect(
      JSON.stringify(back.meta.safeOrbitCamera),
      `degree ${degree}: safe orbit camera`,
    ).toBe(JSON.stringify(source.meta.safeOrbitCamera));
    expect(
      Sh.find(back.bundles)?.degree ?? 0,
      `degree ${degree}: SH degree`,
    ).toBe(degree);
    expect(
      back.meta.skippedExtensions,
      `degree ${degree}: skipped extensions`,
    ).toBeUndefined();
  }
});

test("SPZ unpack from streams in chunks of 1, 7 and random bytes; early ends rejected; sh: false stops before the SH stream", async () => {
  const source = fileSource(400, true);
  Sh.add(source, "ext", 3);
  const encode = Sh.encoder(source);
  shValues(400, 3).forEach((c, i) => encode(i, c));
  const stream = (
    bytes: Uint8Array,
    size: () => number,
    pulled = { bytes: 0 },
  ) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled.bytes >= bytes.byteLength) {
          controller.close();
          return;
        }
        const n = Math.max(1, size());
        controller.enqueue(bytes.slice(pulled.bytes, pulled.bytes + n));
        pulled.bytes += n;
      },
    });
  for (const version of [2, 3, 4] as const) {
    const file = await SpzFile.write(source, { version });
    const whole = await SpzFile.unpack(file);
    for (const size of [
      () => 1,
      () => 7,
      () => 1 + Math.floor(random() * 3000),
    ]) {
      const parts = await SpzFile.unpack(stream(file, size));
      for (const key of ["centers", "rotations", "sh"] as const) {
        expect(parts[key] ?? [], `v${version}, ${key}`).toEqualValues(
          whole[key] ?? [],
        );
      }
    }
    await expect(
      SpzFile.unpack(stream(file.subarray(0, file.byteLength - 3), () => 100)),
      `v${version}: a truncated stream`,
    ).rejects.toThrow();
    await expect(
      SpzFile.unpack(file.slice(0, file.byteLength - 3)),
      `v${version}: a truncated file`,
    ).rejects.toThrow();
  }
  const v4 = await SpzFile.write(source, { version: 4 });
  const pulled = { bytes: 0 };
  const noSh = await SpzFile.unpack(
    stream(v4, () => 16, pulled),
    { sh: false },
  );
  const { view, toc } = ngspParts(v4);
  const shFrame = view.getUint32(toc + 5 * 16, true);
  expect(noSh.sh, "sh: false").toBeUndefined();
  // Within the SH frame's first chunk, plus the one the stream pulls ahead
  expect(
    pulled.bytes,
    `sh: false: bytes read of ${v4.byteLength}, SH frame ${shFrame}`,
  ).toBeLessThanOrEqual(v4.byteLength - shFrame + 32);
});

test("SPZ 4 rejects tampered files: TOC, stream counts and sizes, trailing bytes, point counts, truncation", async () => {
  const source = fileSource(300, false);
  const file = await SpzFile.write(source, { version: 4 });
  const { toc, data } = ngspParts(file);
  const edits: [
    string,
    (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>,
  ][] = [
    [
      "toc inside the header",
      (b) => (new DataView(b.buffer).setUint32(16, 20, true), b),
    ],
    ["stream count", (b) => ((b[15] = 6), b)],
    [
      "uncompressed size",
      (b) => (new DataView(b.buffer).setUint32(toc + 8, 300 * 9 + 1, true), b),
    ],
    [
      "compressed size past the end",
      (b) => (new DataView(b.buffer).setUint32(toc + 4 * 16, 1e6, true), b),
    ],
    [
      "high size word",
      (b) => (new DataView(b.buffer).setUint32(toc + 4, 1 << 22, true), b),
    ],
    [
      "trailing bytes",
      (b) => {
        const out = new Uint8Array(b.byteLength + 1);
        out.set(b);
        return out;
      },
    ],
    [
      "point count",
      (b) => (new DataView(b.buffer).setUint32(8, 2_000_000_000, true), b),
    ],
    ["version", (b) => (new DataView(b.buffer).setUint32(4, 5, true), b)],
    ["truncated", (b) => b.slice(0, data + 5)],
    [
      "corrupt stream",
      (b) => {
        b.fill(0x55, data, data + 20);
        return b;
      },
    ],
  ];
  for (const [name, edit] of edits) {
    // .rejects drops the edit's name when the promise resolves
    const error = await SpzFile.read(edit(file.slice())).catch((e) => e);
    expect(error, name).toBeInstanceOf(Error);
  }
});
