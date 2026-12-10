import {
  ArrayData,
  RadFile,
  Sh,
  ShPalette,
  SplatFiles,
  defineBundle,
  type ShCodecName,
  type ShDegree,
  type SplatFormat,
  type Vec3,
} from "@sparkjsdev/radix/core";
import { check, compare, randomUnit, fileSource, shValues } from "./helpers.js";

function shSource(
  count: number,
  codec: ShCodecName = "ext",
  degree: ShDegree = 3,
) {
  const data = fileSource(count, false);
  Sh.add(data, codec, degree);
  const encode = Sh.encoder(data);
  const values = shValues(count, degree);
  values.forEach((c, i) => encode(i, c));
  return { data, values };
}

// RMS color error over all directions (orthonormal basis: sqrt(sum e^2 / 4pi)),
// in 8-bit steps, of data's SH against values, and the largest |error|
function shError(data: ArrayData, values: Float32Array[], degree = 3) {
  const decode = Sh.decoder(data);
  const out = new Float32Array(Sh.VALUES);
  let sum = 0;
  let worst = 0;
  for (let i = 0; i < data.count; i += 1) {
    decode(i, out);
    for (let v = 0; v < Sh.COEFFICIENTS[degree] * 3; v += 1) {
      sum += (out[v] - values[i][v]) ** 2;
      worst = Math.max(worst, Math.abs(out[v] - values[i][v]));
    }
  }
  return { rms: Math.sqrt(sum / data.count / 3 / (4 * Math.PI)) * 255, worst };
}

check(
  "SH codecs: round trips within their budgets, a lower degree reads a prefix",
  () => {
    const { data, values } = shSource(4000, "ext", 4);
    const budgets: [ShCodecName, number][] = [
      ["ext", 0.2],
      ["packed", 0.4],
    ];
    for (const [codec, budget] of budgets) {
      for (const degree of [4, 3, 2, 1] as ShDegree[]) {
        const converted = Sh.convert(data, codec, { degree });
        const found = Sh.find(converted.bundles);
        if (
          found?.codec !== codec ||
          found.degree !== degree ||
          found.name !== `${codec}Sh`
        ) {
          return `${codec} degree ${degree}: found ${found?.codec} ${found?.degree} in ${found?.name}`;
        }
        const { rms } = shError(converted, values, degree);
        if (rms > budget) {
          return `${codec} degree ${degree}: RMS ${rms.toFixed(3)} / 255`;
        }
      }
    }
    // Degree 4 words read at degree 1 to 3: the same values as a lower-degree encode
    for (const codec of ["ext", "packed"]) {
      const c = Sh.codec(codec);
      const words = new Uint32Array(24);
      const low = new Uint32Array(24);
      c.encode(values[5], 4, words, 0);
      for (const degree of [1, 2, 3] as ShDegree[]) {
        c.encode(values[5], degree, low, 0);
        const [a, b] = [
          c.decode(words, 0, degree, new Float32Array(Sh.VALUES)),
          c.decode(low, 0, degree, new Float32Array(Sh.VALUES)),
        ];
        if (packedDiffers(codec, a, b, degree)) {
          return `${codec}: degree ${degree} prefix of a degree-4 entry differs`;
        }
      }
    }
    return undefined;
  },
);

// Packed scales are per band, so a prefix decodes the same as a lower-degree encode
function packedDiffers(
  codec: string,
  a: Float32Array,
  b: Float32Array,
  degree: ShDegree,
) {
  for (let v = 0; v < Sh.COEFFICIENTS[degree] * 3; v += 1) {
    if (a[v] !== b[v]) {
      return `${codec} value ${v}`;
    }
  }
  return undefined;
}

check(
  "SH channel names: the codec and the texel (A, B, ...); other names are not SH",
  () => {
    const names = (codec: ShCodecName, degree: ShDegree) =>
      Object.keys(Sh.bundle(codec, degree).channels).join(",");
    const got = [
      names("ext", 1),
      names("ext", 2),
      names("ext", 3),
      names("ext", 4),
      names("packed", 1),
      names("packed", 2),
      names("packed", 3),
      names("packed", 4),
    ];
    const want = [
      "extShA",
      "extShA,extShB",
      "extShA,extShB,extShC,extShD",
      "extShA,extShB,extShC,extShD,extShE,extShF",
      "packedShA",
      "packedShA,packedShB",
      "packedShA,packedShB,packedShC",
      "packedShA,packedShB,packedShC,packedShD,packedShE",
    ];
    if (got.join("|") !== want.join("|")) {
      return got.join(" | ");
    }
    for (const codec of ["ext", "packed"] as ShCodecName[]) {
      for (const degree of [1, 2, 3, 4] as ShDegree[]) {
        const found = Sh.find(
          new ArrayData({ count: 1 }).addBundle(
            `${codec}Sh`,
            Sh.bundle(codec, degree),
          ).bundles,
        );
        if (found?.codec !== codec || found.degree !== degree) {
          return `${codec} degree ${degree} found as ${found?.codec} ${found?.degree}`;
        }
      }
    }
    const partial = new ArrayData({ count: 1 }).addBundle(
      "extSh",
      defineBundle({
        extShA: "uint32x4",
        extShB: "uint32x4",
        extShC: "uint32x4",
        extShD: "uint32x4",
        extShE: "uint32x4",
      }),
    );
    if (Sh.find(partial.bundles)) {
      return "ext A..E (no degree) found as SH";
    }
    const old = new ArrayData({ count: 1 }).addBundle(
      "extSh",
      defineBundle({ extSh1: "uint32x4", extSh2: "uint32x4" }),
    );
    return Sh.find(old.bundles) ? "old channel names found as SH" : undefined;
  },
);

check(
  "SH palettes: power-of-two strides by default, entries side by side, convert and expand",
  () => {
    const values = shValues(64);
    for (const [codec, degree, stride] of [
      ["ext", 4, 8],
      ["packed", 4, 8],
      ["ext", 3, 4],
      ["packed", 3, 4],
      ["packed", 2, 2],
      ["packed", 1, 1],
      ["ext", 1, 1],
    ] as [ShCodecName, ShDegree, number][]) {
      const palette = ShPalette.create({ codec, degree, size: 64 });
      if (palette.stride !== stride || palette.data.count !== 64 * stride) {
        return `${codec} degree ${degree}: stride ${palette.stride}`;
      }
    }
    const palette = ShPalette.create({
      codec: "packed",
      degree: 3,
      size: 64,
      stride: 3,
    });
    values.forEach((c, n) => palette.set(n, c));
    const words = palette.data.bundles.shPalette.channels.shEntries.data;
    const direct = new Uint32Array(12);
    Sh.codec("packed").encode(values[9], 3, direct, 0);
    if (compare(words.subarray(9 * 12, 10 * 12), direct)) {
      return "entry 9 is not at elements 27..29";
    }
    const ext = palette.convert("ext");
    const data = fileSource(100, false);
    const labels = Array.from({ length: 100 }, (_, i) => (i * 5) % 64);
    palette.expand(data, labels, "ext");
    const decode = Sh.decoder(data);
    for (let i = 0; i < 100; i += 1) {
      const a = decode(i, new Float32Array(Sh.VALUES));
      const b = ext.get(labels[i]);
      if (a.some((v, k) => Math.abs(v - b[k]) > 1e-6)) {
        return `expanded splat ${i}`;
      }
    }
    return undefined;
  },
);

check(
  "SH through every writer and reader (PLY exact, the others within their formats)",
  async () => {
    const { data, values } = shSource(3000);
    const extError = shError(data, values);
    // [format, options, RMS budget, largest error budget]
    const cases: [SplatFormat, object, number, number][] = [
      ["ply", {}, extError.rms + 1e-9, extError.worst + 1e-9],
      ["rdx", {}, extError.rms + 1e-9, extError.worst + 1e-9],
      ["rad", { radSh: "f32" }, extError.rms + 1e-9, extError.worst + 1e-9],
      ["rad", { radSh: "f16" }, extError.rms + 0.05, extError.worst + 0.004],
      // s8 over the chunk's largest |value| (outliers of 5: steps of 5 / 127)
      ["rad", {}, 4, 0.05],
      ["compressed-ply", { sort: false }, 40, 1.1],
      ["spz", {}, 60, 4.1],
    ];
    for (const [format, options, rms, worst] of cases) {
      const bytes = await SplatFiles.encode(data, format, options);
      const { splats: back } = await SplatFiles.decode(bytes, {
        name: `x.${format}`,
      });
      const found = Sh.find(back.bundles);
      if (found?.codec !== "ext" || found.degree !== 3) {
        return `${format}: ${found?.codec} degree ${found?.degree}`;
      }
      const error = shError(back, values);
      if (error.rms > rms || error.worst > worst) {
        return `${format} ${JSON.stringify(options)}: RMS ${error.rms.toFixed(3)}, largest ${error.worst.toFixed(4)}`;
      }
      const { splats: off } = await SplatFiles.decode(bytes, {
        name: `x.${format}`,
        sh: false,
      });
      if (Sh.find(off.bundles) || off.meta.ignoredShDegree !== 3) {
        return `${format}: sh false kept SH (ignoredShDegree ${String(off.meta.ignoredShDegree)})`;
      }
    }
    return undefined;
  },
);

check(
  "SH degree 4: PLY (72 f_rest), SPZ and RDX keep it, compressed PLY and RAD write its first 3 bands, palettes too",
  async () => {
    const { data, values } = shSource(3000, "ext", 4);
    const extError = shError(data, values, 4);
    // [format, options, degree read back, RMS budget, largest error budget]
    const cases: [SplatFormat, object, ShDegree, number, number][] = [
      ["ply", {}, 4, extError.rms + 1e-9, extError.worst + 1e-9],
      ["rdx", {}, 4, extError.rms + 1e-9, extError.worst + 1e-9],
      ["spz", {}, 4, 60, 4.1],
      ["rad", { radSh: "f32" }, 3, extError.rms + 1e-9, extError.worst + 1e-9],
      ["compressed-ply", { sort: false }, 3, 40, 1.1],
    ];
    for (const [format, options, degree, rms, worst] of cases) {
      const bytes = await SplatFiles.encode(data, format, options);
      if (
        format === "ply" &&
        !new TextDecoder()
          .decode(bytes.subarray(0, 4096))
          .includes("property float f_rest_71\n")
      ) {
        return "PLY header lacks f_rest_71";
      }
      const { splats: back } = await SplatFiles.decode(bytes, {
        name: `x.${format}`,
      });
      const found = Sh.find(back.bundles);
      if (found?.codec !== "ext" || found.degree !== degree) {
        return `${format}: ${found?.codec} degree ${found?.degree}, expected ${degree}`;
      }
      const error = shError(back, values, degree);
      if (error.rms > rms || error.worst > worst) {
        return `${format} ${JSON.stringify(options)}: RMS ${error.rms.toFixed(3)}, largest ${error.worst.toFixed(4)}`;
      }
      const { splats: off } = await SplatFiles.decode(bytes, {
        name: `x.${format}`,
        sh: false,
      });
      if (off.meta.ignoredShDegree !== degree) {
        return `${format}: ignoredShDegree ${String(off.meta.ignoredShDegree)}`;
      }
    }
    const palette = ShPalette.create({ codec: "packed", degree: 4, size: 300 });
    const entries = shValues(300, 4);
    entries.forEach((c, n) => palette.set(n, c));
    if (
      paletteError(palette, entries) > 0.05 ||
      paletteError(palette.convert("ext"), entries) > 0.06
    ) {
      return `degree-4 palette: largest error ${paletteError(palette, entries)}`;
    }
    const labeled = fileSource(300, false) as ArrayData;
    labeled.addBundle("shLabel", Sh.LABEL);
    labeled.bundles.shLabel.channels.label.data.set(
      Array.from({ length: 300 }, (_, i) => (i * 7) % 300),
    );
    const { splats: rad, shPalette: radPalette } = await RadFile.read(
      await RadFile.write(labeled, { shPalette: palette, radSh: "f32" }),
    );
    if (
      !radPalette ||
      radPalette.degree !== 3 ||
      !(rad as ArrayData).bundles.shLabel ||
      paletteError(radPalette, entries, 3) > 0.06
    ) {
      return `RAD clustered degree 4: palette degree ${radPalette?.degree}`;
    }
    return undefined;
  },
);

check(
  "SH loading: default ext, a codec asked for, RDX keeps its codec unless asked",
  async () => {
    const { data } = shSource(500, "packed");
    const ply = await SplatFiles.encode(data, "ply");
    const rdx = await SplatFiles.encode(data, "rdx");
    const name = ({ splats }: { splats: ArrayData }) =>
      Sh.find(splats.bundles)?.codec;
    const got = [
      name(await SplatFiles.decode(ply, { name: "a.ply" })),
      name(await SplatFiles.decode(ply, { name: "a.ply", sh: "packed" })),
      name(await SplatFiles.decode(rdx, { name: "a.rdx" })),
      name(await SplatFiles.decode(rdx, { name: "a.rdx", sh: "ext" })),
      name(
        await SplatFiles.decode(rdx, { name: "a.rdx", layout: "packedSplats" }),
      ),
    ];
    return (
      compare(
        got.map((g) => ["ext", "packed"].indexOf(g ?? "")),
        [0, 1, 1, 0, 1],
      ) && `codecs ${got.join(", ")}`
    );
  },
);

const labelsOf = (data: ArrayData) =>
  data.bundles.shLabel?.channels.label.data.subarray(0, data.count);

// Largest difference of palette entries from values (coefficient-major, through degree)
function paletteError(
  palette: ShPalette,
  values: Float32Array[],
  degree: ShDegree = palette.degree,
) {
  const out = new Float32Array(Sh.VALUES);
  let worst = 0;
  for (let n = 0; n < values.length; n += 1) {
    palette.get(n, out);
    for (let v = 0; v < Sh.COEFFICIENTS[degree] * 3; v += 1) {
      worst = Math.max(worst, Math.abs(out[v] - values[n][v]));
    }
  }
  return worst;
}

check(
  "RAD clustered SH: palettes written and read back; the other writers expand them",
  async () => {
    const values = shValues(300);
    const palette = ShPalette.create({ codec: "ext", degree: 3, size: 300 });
    values.forEach((c, n) => palette.set(n, c));
    const exact = Array.from({ length: 300 }, (_, n) => palette.get(n));
    const data = fileSource(5000, false);
    const labels = data
      .addBundle("shLabel", Sh.LABEL)
      .bundles.shLabel.channels.label.data.subarray(0, data.count);
    labels.forEach((_, i, a) => (a[i] = (i * 7) % 300));
    // [radSh, largest error against the written entries]: f32 re-encodes
    // ext values exactly; f16 and s8 (over the palette's largest |value|,
    // outliers of 5) add their steps, then ext's (2^3 / 255 at 5)
    for (const [radSh, budget] of [
      ["f32", 0],
      ["f16", 0.004 + 0.016],
      ["s8", 5 / 254 + 0.016],
    ] as const) {
      const bytes = await SplatFiles.encode(data, "rad", {
        shPalette: palette,
        radSh,
        chunkSize: 2000,
      });
      const back = await SplatFiles.decode(bytes);
      const p = back.shPalette;
      if (
        !p ||
        p.codec !== "ext" ||
        p.degree !== 3 ||
        p.size !== 300 ||
        Sh.find(back.splats.bundles)
      ) {
        return `${radSh}: palette ${p?.codec} ${p?.degree} ${p?.size}, per-splat ${Sh.find(back.splats.bundles)?.name}`;
      }
      const mismatch = compare(labelsOf(back.splats) ?? [], labels);
      if (mismatch) {
        return `${radSh} labels: ${mismatch}`;
      }
      const error = paletteError(p, exact);
      if (error > budget + 1e-6) {
        return `${radSh}: largest error ${error.toFixed(4)}`;
      }
    }
    const bytes = await SplatFiles.encode(data, "rad", {
      shPalette: palette,
      radSh: "f32",
    });
    const packed = await SplatFiles.decode(bytes, { sh: "packed" });
    const off = await SplatFiles.decode(bytes, { sh: false });
    if (
      packed.shPalette?.codec !== "packed" ||
      off.shPalette ||
      labelsOf(off.splats) ||
      off.splats.meta.ignoredShDegree !== 3
    ) {
      return `sh "packed": ${packed.shPalette?.codec}; sh false: ${off.shPalette ? "a palette" : "none"}, ignoredShDegree ${String(off.splats.meta.ignoredShDegree)}`;
    }
    // PLY and RDX: per-splat SH, each splat its entry
    for (const format of ["ply", "rdx"] as SplatFormat[]) {
      const { splats, shPalette } = await SplatFiles.decode(
        await SplatFiles.encode(data, format, { shPalette: palette }),
        { name: `x.${format}` },
      );
      if (shPalette || labelsOf(splats) || !Sh.find(splats.bundles)) {
        return `${format}: not expanded`;
      }
      const decode = Sh.decoder(splats);
      for (let i = 0; i < splats.count; i += 1) {
        const m = compare(
          decode(i, new Float32Array(Sh.VALUES)),
          exact[labels[i]],
        );
        if (m) {
          return `${format} splat ${i}: ${m}`;
        }
      }
    }
    return undefined;
  },
);

// A hand-built RAD in Spark's build-lod layout of clustered SH, not covered by the writer's output
function handRad(
  header: Record<string, unknown>,
  chunks: {
    base: number;
    count: number;
    columns: [string, string, Uint8Array, { min?: number; max?: number }?][];
  }[],
) {
  const encoder = new TextEncoder();
  const pad8 = (n: number) => (n + 7) & ~7;
  const parts = chunks.map(({ base, count, columns }) => {
    let payloadBytes = 0;
    const properties = columns.map(([property, encoding, bytes, range]) => {
      const p = {
        offset: payloadBytes,
        bytes: bytes.byteLength,
        property,
        encoding,
        ...range,
      };
      payloadBytes += pad8(bytes.byteLength);
      return p;
    });
    const meta = encoder.encode(
      JSON.stringify({ version: 1, base, count, payloadBytes, properties }),
    );
    const out = new Uint8Array(8 + pad8(meta.byteLength) + 8 + payloadBytes);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x43444152, true);
    view.setUint32(4, meta.byteLength, true);
    out.set(meta, 8);
    const at = 8 + pad8(meta.byteLength);
    view.setUint32(at, payloadBytes, true);
    columns.forEach(([, , bytes], c) =>
      out.set(bytes, at + 8 + properties[c].offset),
    );
    return out;
  });
  let offset = 0;
  const ranges = parts.map((part) => {
    const range = { offset, bytes: part.byteLength };
    offset += part.byteLength;
    return range;
  });
  const head = encoder.encode(
    JSON.stringify({ version: 1, type: "gsplat", ...header, chunks: ranges }),
  );
  const file = new Uint8Array(8 + pad8(head.byteLength) + offset);
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x30444152, true);
  view.setUint32(4, head.byteLength, true);
  file.set(head, 8);
  let at = 8 + pad8(head.byteLength);
  for (const part of parts) {
    file.set(part, at);
    at += part.byteLength;
  }
  return file;
}

// A chunk's splat columns (f32, dimension-planar): centers along x
function handSplats(
  base: number,
  count: number,
): [string, string, Uint8Array][] {
  const column = (dims: number, value: (i: number, d: number) => number) => {
    const values = new Float32Array(dims * count);
    for (let d = 0; d < dims; d += 1) {
      for (let i = 0; i < count; i += 1) {
        values[d * count + i] = value(i, d);
      }
    }
    return new Uint8Array(values.buffer);
  };
  return [
    ["center", "f32", column(3, (i, d) => (d === 0 ? base + i : 0))],
    ["alpha", "f32", column(1, () => 1)],
    ["rgb", "f32", column(3, () => 0.5)],
    ["scales", "f32", column(3, () => 0.01)],
    ["orientation", "f32", column(3, () => 0)],
  ];
}

// Codes of values (entries x 45, coefficient-major) as band columns
// sh1_code .. sh<degree>_code, dimension-planar: s8 over each band's
// largest |value| (and the values they decode to), or f32
function handCodes(
  values: Float32Array[],
  degree: ShDegree,
  encoding: "s8" | "f32",
) {
  const n = values.length;
  const decoded = values.map(() => new Float32Array(45));
  const columns: [
    string,
    string,
    Uint8Array,
    { min?: number; max?: number }?,
  ][] = [];
  let first = 0;
  for (const [band, dims] of (
    [
      [1, 9],
      [2, 15],
      [3, 21],
    ] as const
  ).slice(0, degree)) {
    let max = 0;
    values.forEach((c) =>
      c
        .subarray(first, first + dims)
        .forEach((v) => (max = Math.max(max, Math.abs(v)))),
    );
    const out =
      encoding === "s8" ? new Uint8Array(dims * n) : new Float32Array(dims * n);
    for (let d = 0; d < dims; d += 1) {
      for (let e = 0; e < n; e += 1) {
        const v = values[e][first + d];
        const code = Math.max(-127, Math.min(127, Math.round((v / max) * 127)));
        out[d * n + e] = encoding === "s8" ? code & 0xff : v;
        decoded[e][first + d] = encoding === "s8" ? (code / 127) * max : v;
      }
    }
    columns.push([
      `sh${band}_code`,
      encoding,
      new Uint8Array(out.buffer),
      encoding === "s8" ? { min: -max, max } : undefined,
    ]);
    first += dims;
  }
  return { columns, decoded };
}

check(
  "RAD clustered SH from a hand-built file: codes in chunk 0, u16 and u32 labels, past 65,536 entries per splat",
  async () => {
    // 500 entries at degree 3; two chunks, labels u16 then u32
    const values = shValues(500);
    const { columns, decoded } = handCodes(values, 3, "s8");
    const labels = Uint32Array.from({ length: 1500 }, (_, i) => (i * 13) % 500);
    const file = handRad({ count: 1500, maxSh: 3, shCodeCount: 500 }, [
      {
        base: 0,
        count: 1000,
        columns: [
          ...handSplats(0, 1000),
          ...columns,
          [
            "sh_label",
            "u16",
            new Uint8Array(Uint16Array.from(labels.subarray(0, 1000)).buffer),
          ],
        ],
      },
      {
        base: 1000,
        count: 500,
        columns: [
          ...handSplats(1000, 500),
          ["sh_label", "u32", new Uint8Array(labels.slice(1000).buffer)],
        ],
      },
    ]);
    const { splats, shPalette } = await RadFile.read(file);
    if (
      !shPalette ||
      shPalette.size !== 500 ||
      shPalette.degree !== 3 ||
      shPalette.codec !== "ext"
    ) {
      return `palette ${shPalette?.size} ${shPalette?.degree} ${shPalette?.codec}`;
    }
    const mismatch = compare(labelsOf(splats) ?? [], labels);
    if (mismatch) {
      return `labels: ${mismatch}`;
    }
    // The codes' values in ext: the same words as ext of the decoded codes
    const expected = ShPalette.create({ codec: "ext", degree: 3, size: 500 });
    decoded.forEach((c, n) => expected.set(n, c));
    const words = compare(
      shPalette.data.bundles.shPalette.channels.shEntries.data,
      expected.data.bundles.shPalette.channels.shEntries.data,
    );
    if (words) {
      return `entries: ${words}`;
    }
    // Within s8 and ext steps of the source coefficients
    const error = paletteError(shPalette, values);
    if (error > 5 / 254 + 0.016) {
      return `largest error against the source ${error.toFixed(4)}`;
    }

    // 70,000 entries at degree 1: labels past uint16, expanded into extSh
    const many = Array.from({ length: 70000 }, (_, n) =>
      Float32Array.from({ length: 45 }, (_, v) =>
        v < 9 ? Math.sin(n * 0.37 + v) : 0,
      ),
    );
    const big = handCodes(many, 1, "f32");
    const pick = Uint32Array.from([69999, 0, 65536, 12345, 65535]);
    const bigFile = handRad(
      { count: pick.length, maxSh: 1, shCodeCount: 70000 },
      [
        {
          base: 0,
          count: pick.length,
          columns: [
            ...handSplats(0, pick.length),
            ...big.columns,
            ["sh_label", "u32", new Uint8Array(pick.buffer)],
          ],
        },
      ],
    );
    const expanded = await RadFile.read(bigFile);
    const found = Sh.find(expanded.splats.bundles);
    if (
      expanded.shPalette ||
      labelsOf(expanded.splats) ||
      found?.codec !== "ext" ||
      found.degree !== 1
    ) {
      return `past 65,536: palette ${expanded.shPalette ? "kept" : "none"}, per-splat ${found?.codec} ${found?.degree}`;
    }
    const decode = Sh.decoder(expanded.splats);
    const ext = Sh.codec("ext");
    const words16 = new Uint32Array(16);
    for (let i = 0; i < pick.length; i += 1) {
      ext.encode(many[pick[i]], 1, words16, 0);
      const m = compare(
        decode(i, new Float32Array(Sh.VALUES)).subarray(0, 9),
        ext.decode(words16, 0, 1, new Float32Array(Sh.VALUES)).subarray(0, 9),
      );
      if (m) {
        return `expanded splat ${i}: ${m}`;
      }
    }
    return undefined;
  },
);

check("SH evaluate: the 3DGS basis (band 1 along the axes)", () => {
  const c = new Float32Array(Sh.VALUES);
  c[0] = 1;
  c[4] = 2;
  c[8] = 3;
  const [ry] = [Sh.evaluate(c, { x: 0, y: 1, z: 0 }, 1)];
  const [, gz] = [0, Sh.evaluate(c, { x: 0, y: 0, z: 1 }, 1)];
  const bx = Sh.evaluate(c, { x: 1, y: 0, z: 0 }, 1);
  const k = 0.4886025;
  return Math.abs(ry[0] + k) < 1e-9 &&
    Math.abs(gz[1] - 2 * k) < 1e-9 &&
    Math.abs(bx[2] + 3 * k) < 1e-9
    ? undefined
    : `${ry.join(",")} ${gz.join(",")} ${bx.join(",")}`;
});

// Real SH Y_l^m from associated Legendre polynomials (Condon-Shortley
// phase), m = -l .. l in coefficient order: the 3DGS basis
function realSh(l: number, m: number, dir: Vec3) {
  const am = Math.abs(m);
  const x = dir.z;
  let pmm = 1;
  for (let i = 1; i <= am; i += 1) {
    pmm *= -(2 * i - 1) * Math.sqrt(1 - x * x);
  }
  let p = pmm;
  if (l > am) {
    let low = pmm;
    p = x * (2 * am + 1) * pmm;
    for (let n = am + 2; n <= l; n += 1) {
      [low, p] = [p, ((2 * n - 1) * x * p - (n + am - 1) * low) / (n - am)];
    }
  }
  let ratio = 1;
  for (let i = l - am + 1; i <= l + am; i += 1) {
    ratio /= i;
  }
  const k = Math.sqrt(((2 * l + 1) / (4 * Math.PI)) * ratio);
  const phi = Math.atan2(dir.y, dir.x);
  return m === 0
    ? k * p
    : m > 0
      ? Math.SQRT2 * k * Math.cos(m * phi) * p
      : Math.SQRT2 * k * Math.sin(am * phi) * p;
}

check(
  "SH evaluate: bands 1-4 match real SH from associated Legendre polynomials",
  () => {
    const c = new Float32Array(Sh.VALUES);
    let worst = 0;
    for (let n = 0; n < 200; n += 1) {
      const dir = randomUnit();
      for (let l = 1; l <= 4; l += 1) {
        for (let m = -l; m <= l; m += 1) {
          const k = l * l - 1 + m + l;
          c.fill(0);
          c[k * 3 + 1] = 1;
          worst = Math.max(
            worst,
            Math.abs(Sh.evaluate(c, dir, 4)[1] - realSh(l, m, dir)),
          );
          if (Sh.evaluate(c, dir, l - 1)[1] !== 0) {
            return `band ${l} drawn at degree ${l - 1}`;
          }
        }
      }
    }
    return worst < 2e-6 ? undefined : `largest difference ${worst}`;
  },
);
