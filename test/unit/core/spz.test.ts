import {
  ArrayData,
  Compression,
  Sh,
  SplatFiles,
  Splats,
  SpzFile,
} from "@sparkjsdev/radix/core";
import {
  check,
  random,
  compare,
  closeSplats,
  fileSource,
  shValues,
} from "./helpers.js";

check(
  "SPZ round trips: v3 (gzip) and v4 (NGSP), without the table's LoD tree",
  async () => {
    const source = fileSource(3000, true);
    for (const version of [3, 4] as const) {
      const { splats: loaded } = await SpzFile.read(
        await SpzFile.write(source, { version }),
      );
      // 12 fractional bits, 8-bit colors (COLOR_SCALE / 255), 1/16 ln steps, smallest-three rotation
      const error =
        closeSplats(source, loaded, {
          center: 2 ** -12,
          ln: 1 / 32 + 2 ** -9,
          rgb: 0.006,
          opacity: 1 / 128,
          degrees: 0.6,
        }) ??
        (Splats.findLodTree(loaded) ? "tree written" : undefined) ??
        (loaded.meta.container === (version === 4 ? "ngsp" : "gzip")
          ? undefined
          : `container ${String(loaded.meta.container)}`);
      if (error) {
        return `v${version}: ${error}`;
      }
    }
    return undefined;
  },
);

check("SPZ version 2 round trip (3-byte rotations)", async () => {
  const source = fileSource(3000, false);
  const { splats: loaded } = await SpzFile.read(
    await SpzFile.write(source, { version: 2 }),
  );
  // As v3, but w = sqrt(1 - |xyz|^2) from bytes of 1 / 127.5 is imprecise for
  // turns near 180 degrees: a true w of 0.08 can decode as 0, about 9 degrees off
  return loaded.meta.version !== 2
    ? `version ${String(loaded.meta.version)}`
    : closeSplats(source, loaded, {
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

check(
  "SPZ in gzip with version 4 (v3's layout, SH degree 4) and extension records after the SH (flag 0x02)",
  async () => {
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
    if (b.meta.version !== 4 || Sh.find(b.bundles)?.degree !== 4) {
      return `gzip version 4: version ${String(b.meta.version)}, SH degree ${Sh.find(b.bundles)?.degree}`;
    }
    const same =
      compare(
        b.bundles.extSplats.channels.extA.data,
        a.bundles.extSplats.channels.extA.data,
      ) ??
      compare(
        b.bundles.extSplats.channels.extB.data,
        a.bundles.extSplats.channels.extB.data,
      ) ??
      compare(
        (b as ArrayData).bundles.extSh.channels.extShF.data,
        (a as ArrayData).bundles.extSh.channels.extShF.data,
      );
    if (same) {
      return `gzip version 4 differs from v3: ${same}`;
    }
    // Safe orbit, coordinate system (RDF) and an unknown record after the SH
    const records = [
      spzRecord(
        0xadbe0002,
        new Uint8Array(Float32Array.of(0.25, 1.5, 3).buffer),
      ),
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
    if (
      orbit?.elevationMin !== 0.25 ||
      orbit.elevationMax !== 1.5 ||
      orbit.radiusMin !== 3 ||
      c.meta.coordinateSystem !== "RDF" ||
      JSON.stringify(c.meta.skippedExtensions) !==
        JSON.stringify([0x12340001]) ||
      a.meta.coordinateSystem !== "RUB"
    ) {
      return `records: ${JSON.stringify(c.meta)}`;
    }
    // Asked for RUB: y and z flip (RDF -> RUB)
    const { splats: d } = await SpzFile.read(withRecords, {
      coordinateSystem: "RUB",
    });
    const [sc, sd] = [Splats.makeSplat(), Splats.makeSplat()];
    Splats.load(c.bundles.extSplats, 7, sc);
    Splats.load(d.bundles.extSplats, 7, sd);
    return d.meta.coordinateSystem === "RUB" &&
      sd.center.x === sc.center.x &&
      sd.center.y === -sc.center.y &&
      sd.center.z === -sc.center.z
      ? undefined
      : `converted: ${JSON.stringify(sc.center)} -> ${JSON.stringify(sd.center)}, ${String(d.meta.coordinateSystem)}`;
  },
);

check(
  "SPZ flag bits Radix does not define, bytes after the SH and unknown records change nothing; meta.flags is the header's byte",
  async () => {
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
    new DataView(ngspFlagged.buffer).setUint32(
      16,
      32 + unknown.byteLength,
      true,
    );

    for (const [plain, flagged, flags, skipped] of [
      [gzip, gzipFlagged, 0xc1, undefined],
      [ngsp, ngspFlagged, 0xc3, [0x12340001]],
    ] as const) {
      const [{ splats: a }, { splats: b }] = [
        await SpzFile.read(plain),
        await SpzFile.read(flagged),
      ];
      const error =
        a.meta.flags !== 0x01 ||
        b.meta.flags !== flags ||
        JSON.stringify(b.meta.skippedExtensions) !== JSON.stringify(skipped)
          ? `meta ${JSON.stringify(b.meta)}`
          : (compare(
              b.bundles.extSplats.channels.extA.data,
              a.bundles.extSplats.channels.extA.data,
            ) ??
            compare(
              b.bundles.extSplats.channels.extB.data,
              a.bundles.extSplats.channels.extB.data,
            ) ??
            (Object.keys(b.bundles).length === 1
              ? undefined
              : `bundles ${Object.keys(b.bundles).join(", ")}`));
      if (error) {
        return `${String(b.meta.container)}: ${error}`;
      }
    }
    return undefined;
  },
);

// An SPZ 4 file: [header, extensions, toc entries, streams]
function ngspParts(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const toc = view.getUint32(16, true);
  return { view, toc, streams: file[15], data: toc + file[15] * 16 };
}

check(
  "SPZ 4: degrees 0 and 4, records, v3 and v4 alike, NGSP detected",
  async () => {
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
      if (
        SplatFiles.detectFormat(v4) !== "spz" ||
        streams !== (degree > 0 ? 6 : 5) ||
        (v4[14] & 0xc0) !== 0 ||
        (v4[14] & 0x02) === 0
      ) {
        return `degree ${degree}: detected ${SplatFiles.detectFormat(v4)}, ${streams} streams, flags ${v4[14]}`;
      }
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
        const error = compare(u4[key] ?? [], u3[key] ?? []);
        if (error) {
          return `degree ${degree}, ${key}: ${error}`;
        }
      }
      const { splats: back } = await SplatFiles.decode(v4);
      if (
        back.meta.coordinateSystem !== "LUF" ||
        JSON.stringify(back.meta.safeOrbitCamera) !==
          JSON.stringify(source.meta.safeOrbitCamera) ||
        (Sh.find(back.bundles)?.degree ?? 0) !== degree ||
        back.meta.skippedExtensions !== undefined
      ) {
        return `degree ${degree}: meta ${JSON.stringify(back.meta)}`;
      }
    }
    return undefined;
  },
);

check(
  "SPZ unpack from streams in chunks of 1, 7 and random bytes; early ends rejected; sh: false stops before the SH stream",
  async () => {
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
          const error = compare(parts[key] ?? [], whole[key] ?? []);
          if (error) {
            return `v${version}, ${key}: ${error}`;
          }
        }
      }
      try {
        await SpzFile.unpack(
          stream(file.subarray(0, file.byteLength - 3), () => 100),
        );
        return `v${version}: a truncated stream read`;
      } catch {
        // expected
      }
      try {
        await SpzFile.unpack(file.slice(0, file.byteLength - 3));
        return `v${version}: a truncated file read`;
      } catch {
        // expected
      }
    }
    const v4 = await SpzFile.write(source, { version: 4 });
    const pulled = { bytes: 0 };
    const noSh = await SpzFile.unpack(
      stream(v4, () => 16, pulled),
      { sh: false },
    );
    const { view, toc } = ngspParts(v4);
    const shFrame = view.getUint32(toc + 5 * 16, true);
    // Within the SH frame's first chunk, plus the one the stream pulls ahead
    return noSh.sh === undefined && pulled.bytes <= v4.byteLength - shFrame + 32
      ? undefined
      : `sh: false read ${pulled.bytes} of ${v4.byteLength} bytes, SH frame ${shFrame}, sh ${noSh.sh?.byteLength}`;
  },
);

check(
  "SPZ 4 rejects tampered files: TOC, stream counts and sizes, trailing bytes, point counts, truncation",
  async () => {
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
        (b) => (
          new DataView(b.buffer).setUint32(toc + 8, 300 * 9 + 1, true),
          b
        ),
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
      try {
        await SpzFile.read(edit(file.slice()));
        return `${name}: read`;
      } catch {
        // expected
      }
    }
    return undefined;
  },
);
