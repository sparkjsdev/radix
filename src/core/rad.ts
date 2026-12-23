import { ArrayData } from "./ArrayData.js";
import { Compression, pipe, type BytesInput } from "./compress.js";
import { Encoding } from "./encoding.js";
import { counter, type Progress } from "./progress.js";
import { Sh, ShPalette, type ShDegree } from "./sh.js";
import {
  Splats,
  type ExtSplat,
  type LoadedSplats,
  type SplatData,
  type SplatLayout,
  type SplatReadOptions,
  type SplatTarget,
} from "./splats.js";
import { Zstd } from "./zstd.js";

const SH_BANDS = [
  ["sh1", 9],
  ["sh2", 15],
  ["sh3", 21],
  ["sh4", 27],
] as const;

// Values per splat of the float properties
const DIMS: Record<string, number> = {
  center: 3,
  alpha: 1,
  rgb: 3,
  scales: 3,
  sh1: 9,
  sh2: 15,
  sh3: 21,
  sh4: 27,
};

// Bytes per value of each encoding
const VALUE_BYTES: Record<string, number> = {
  f32: 4,
  f16: 2,
  f32_lebytes: 4,
  f16_lebytes: 2,
  r8: 1,
  r8_delta: 1,
  s8: 1,
  s8_delta: 1,
  s8_rows: 1,
  ln_0r8: 1,
  ln_f16: 2,
  u16: 2,
  u32: 4,
};

export const RAD_MAGIC = 0x30444152; // "RAD0"
export const RAD_CHUNK_MAGIC = 0x43444152; // "RADC"
const RAD_CHUNK_SIZE = 65536;
const fromHalf = Encoding.decodeHalf;

interface RadProperty {
  offset: number;
  bytes: number;
  property: string;
  encoding: string;
  compression?: string;
  min?: number;
  max?: number;
}

/** One chunk of a RAD file: a byte range after the header, or a file of its own. */
export interface RadChunkRange {
  /** The chunk's first byte after RadHeader.chunksStart, when it is in the file. */
  offset: number;
  /** The chunk's size, in bytes. */
  bytes: number;
  /** The chunk's own file, relative to the RAD file. */
  filename?: string;
}

/** A RAD file's header, as RadFile.readHeader returns it. */
export interface RadHeader {
  /** The number of splats in the file. */
  count: number;
  /** Splats per chunk. The last chunk may have fewer. */
  chunkSize: number;
  /** Each chunk's location and size, in the order of the splats. */
  chunks: RadChunkRange[];
  /** The byte at which the chunks in the file start. */
  chunksStart: number;
  /** The SH degree, from 0 to 4. */
  maxSh: number;
  /** Entries in the SH palette, which chunk 0 holds, or 0 without a palette. */
  shCodeCount: number;
  /** Whether opacities go above 1: the header's flag, or true of a LoD tree without the flag. */
  lodOpacity: boolean;
  /** The box of the splats' centers, of a file whose header gives it. */
  bounds?: { min: [number, number, number]; max: [number, number, number] };
  /** The header's JSON as stored. */
  meta: Record<string, unknown>;
}

/** A chunk's decoded properties, as onChunk gets them. */
export interface RadChunkColumns {
  /** The chunk's first splat in the file. */
  base: number;
  /**
   * The row of the read's table that holds the chunk's first splat: base, or
   * 0 for a chunk read by itself.
   */
  row: number;
  /** The number of splats in the chunk. */
  count: number;
  /**
   * The properties by name. Float properties hold their values splat by splat
   * (orientation as a quaternion), and counts and indices are a Uint32Array.
   */
  columns: Record<string, Float32Array | Uint32Array>;
  /** The chunk's JSON as stored. */
  meta: Record<string, unknown>;
}

/** Options of RadFile.read. */
export type RadReadOptions<L extends SplatLayout = "extSplats"> =
  SplatReadOptions<L> & {
    /**
     * Called with each chunk's properties once the chunk is decoded: the
     * splats' own, the SH the read keeps, and every property it does not know.
     */
    onChunk?: (chunk: RadChunkColumns) => void;
  };

/** Options of RadFile.readChunk. */
export type RadChunkOptions<L extends SplatLayout = "extSplats"> =
  RadReadOptions<L> & {
    /**
     * The palette of a file with clustered SH, which chunk 0 returns. With it,
     * the chunk's labels become SH per splat.
     */
    palette?: ShPalette;
  };

/** One chunk's splats, as RadFile.readChunk returns them. */
export interface RadChunk<L extends SplatLayout = "extSplats"> {
  /** The chunk's splats and SH, from row 0. Clustered SH without a palette stays as labels. */
  splats: SplatData<L>;
  /** Clustered SH's palette, when the chunk holds it and none was given. */
  shPalette?: ShPalette;
  /** The chunk's first splat in the file. */
  base: number;
}

/** An extra column of a chunk, one value per splat, for RadFile.write. */
export interface RadColumn {
  /** The property's name in the file. */
  property: string;
  /** The values, written as u16, u32 or f32 by the array's type. */
  data: Uint16Array | Uint32Array | Float32Array;
}

/** The encodings RadFile.write stores a file's properties in, by the names the file gives them. */
export interface RadEncodings {
  /**
   * How centers are stored. The _lebytes encodings group the values' first bytes, then their second
   * bytes and so on, which compresses better.
   */
  center?: "f32" | "f32_lebytes" | "f16" | "f16_lebytes";
  /** How opacities are stored. r8 covers 0 to 1, or 0 to 2 in a file with an opacity above 1. */
  alpha?: "f32" | "f16" | "r8";
  /**
   * How colors are stored. r8 and r8_delta use 8 bits over a range of the file's colors, r8_delta
   * as differences from the previous splat.
   */
  rgb?: "f32" | "f16" | "r8" | "r8_delta";
  /** How scales are stored. ln_f16 and ln_0r8 hold natural logarithms, in 16 and 8 bits. */
  scales?: "f32" | "ln_f16" | "ln_0r8";
  /**
   * How rotations are stored. f32 and f16 hold x, y and z of a quaternion with w at least 0, and
   * oct88r8 an axis and an angle in 3 bytes.
   */
  orientation?: "f32" | "f16" | "oct88r8";
  /**
   * How SH is stored, per splat or in a palette. The s8 and r8 encodings use 8 bits per value.
   * s8_rows keeps each splat's values together, and the others each coefficient's.
   */
  sh?: "f32" | "f16" | "s8" | "s8_delta" | "s8_rows" | "r8" | "r8_delta";
  /** The integer type of each splat's palette index. */
  shLabel?: "u16" | "u32";
}

/** Options of RadFile.write. */
export interface RadWriteOptions {
  /**
   * Splats per chunk, a whole number of 1 or more.
   *
   * @default 65536
   */
  chunkSize?: number;
  /**
   * Whether to write the SH bundle.
   *
   * @default true
   */
  sh?: boolean;
  /**
   * How the splats' properties are stored, each in one encoding and one range
   * for the whole file.
   *
   * - "auto" picks compact encodings from the data: 8 bits per color and scale
   *   over the range that holds all but the lowest and highest 1% of them, or
   *   half floats where that range is too wide, 3 bytes per rotation, and 8
   *   bits per SH value. Values outside those ranges are clipped, so the file
   *   is not exact.
   * - An object names encodings, and "auto" picks the ones it leaves out. A
   *   named 8-bit encoding is over the range of all the file's values, so it
   *   clips none, and "f32" keeps a property's every value.
   *
   * @default "auto"
   */
  radEncodings?: "auto" | RadEncodings;
  /**
   * How the columns are compressed: "gz" as raw deflate, or "zstd", which
   * Spark does not read.
   *
   * @default "gz"
   */
  radCompression?: "gz" | "zstd";
  /**
   * The zstd level in Node, from 1 to 22. Browsers use Radix's encoder, which has no levels.
   *
   * @default 19
   */
  zstdLevel?: number;
  /**
   * The palette shLabel indexes, written as clustered SH: a label per splat,
   * and every entry of the palette in the first chunk.
   */
  shPalette?: ShPalette;
  /** Called with the progress of the write. */
  onProgress?: Progress;
  /**
   * Returns a chunk's extra columns, written after the splats' own.
   *
   * @param base The chunk's first splat.
   * @param count The splats in the chunk.
   */
  columns?: (base: number, count: number) => RadColumn[];
  /**
   * Fields for the JSON of the header and of every chunk, replacing written ones of the same name.
   * A header's splatEncoding is merged into the written one instead, in the header and in every
   * chunk, and its lodOpacity is taken as given.
   */
  meta?: {
    /** Fields for the file header's JSON. */
    header?: Record<string, unknown>;
    /** Fields for the JSON of every chunk. */
    chunk?: Record<string, unknown>;
  };
  /**
   * Takes each chunk as it is encoded, for a file whose chunks are files of
   * their own beside the header. The bytes write returns are then the header
   * alone, and no chunk is kept in memory.
   *
   * @param index The chunk's index, from 0.
   * @param bytes The chunk's bytes, which the callback may keep.
   * @return The chunk file's name, relative to the header's file.
   */
  chunkFile?: (
    index: number,
    bytes: Uint8Array<ArrayBuffer>,
  ) => string | Promise<string>;
}

const pad8 = (n: number) => (n + 7) & ~7;

const jsonAt = (bytes: Uint8Array, at: number, length: number) =>
  JSON.parse(
    new TextDecoder().decode(bytes.subarray(at, at + length)),
  ) as Record<string, unknown>;

// Spark's flag for opacities above 1, in a header or a chunk. One with a LoD
// tree that does not say has them, as Spark's reader takes it.
const radLodOpacity = (meta: Record<string, unknown>) =>
  (meta.splatEncoding as { lodOpacity?: boolean } | undefined)?.lodOpacity ??
  (meta.lodTree ?? meta.lod_tree) === true;

const isVec3 = (value: unknown): value is [number, number, number] =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((each) => typeof each === "number");

const radBounds = (meta: Record<string, unknown>): RadHeader["bounds"] => {
  const { min, max } = (meta.bounds ?? {}) as { min?: unknown; max?: unknown };
  return isVec3(min) && isVec3(max) ? { min, max } : undefined;
};

// Packed splats keep such opacities unless the caller chose
const withLodOpacity = <T extends SplatTarget>(
  target: T,
  lodOpacity: boolean,
) =>
  target.layout === "packedSplats" &&
  lodOpacity &&
  target.encoding?.lodOpacity === undefined
    ? { ...target, encoding: { ...target.encoding, lodOpacity } }
    : target;

// Clustered SH: a label per splat into a palette, whose entries chunk 0 holds
interface RadClusters {
  // The one given, or one to fill from the codes of a chunk that holds them
  palette?: ShPalette;
  // One label per row of the table
  labels: Uint32Array;
  // Whether the palette was filled from codes
  read: boolean;
}

// Where a chunk's rows go
interface RadTarget {
  encode: (i: number, s: ExtSplat) => void;
  sh?: {
    encode: (i: number, coeffs: ArrayLike<number>) => void;
    degree: number;
  };
  clusters?: RadClusters;
  onChunk?: (chunk: RadChunkColumns) => void;
}

function headerOf(
  meta: Record<string, unknown>,
  chunksStart: number,
): RadHeader {
  if (meta.version !== 1 || meta.type !== "gsplat") {
    throw new Error(
      `Unsupported RAD version ${String(meta.version)} or type ${String(meta.type)}`,
    );
  }
  const count = meta.count as number;
  return {
    count,
    chunkSize: Number(meta.chunkSize ?? meta.chunk_size ?? count),
    chunks: (meta.chunks as RadChunkRange[]).map(
      ({ offset, bytes, filename }) => ({ offset, bytes, filename }),
    ),
    chunksStart,
    maxSh: Number(meta.maxSh ?? meta.max_sh ?? 0),
    shCodeCount: Number(meta.shCodeCount ?? meta.sh_code_count ?? 0),
    lodOpacity: radLodOpacity(meta),
    bounds: radBounds(meta),
    meta,
  };
}

function readHeader(bytes: Uint8Array): RadHeader | undefined {
  if (bytes.byteLength < 8) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== RAD_MAGIC) {
    throw new Error("Not a RAD0 file");
  }
  const length = view.getUint32(4, true);
  if (bytes.byteLength < 8 + length) {
    return undefined;
  }
  return headerOf(jsonAt(bytes, 8, length), 8 + pad8(length));
}

// The SH target of a table: SH per splat, or labels into a palette. A palette
// is made only for codes to fill: of a whole file, or of the chunk that holds them.
function shTarget(
  data: ArrayData,
  {
    maxSh,
    shCodeCount,
    codes = shCodeCount > 0,
    palette,
  }: {
    maxSh: number;
    // The palette's entries, or 0 for SH per splat
    shCodeCount: number;
    // Whether what is read holds the palette's entries
    codes?: boolean;
    palette?: ShPalette;
  },
  sh: SplatReadOptions["sh"],
): Pick<RadTarget, "sh" | "clusters"> {
  if (shCodeCount > 0 && sh !== false && maxSh >= 1 && maxSh <= 4) {
    data.meta.ignoredShDegree = 0;
    return {
      clusters: {
        palette:
          palette ??
          (codes
            ? ShPalette.create({
                codec: sh ?? "ext",
                degree: maxSh as ShDegree,
                size: shCodeCount,
              })
            : undefined),
        labels: new Uint32Array(data.count),
        read: false,
      },
    };
  }
  const encode = Sh.prepare(data, maxSh, sh);
  return { sh: encode && { encode, degree: maxSh } };
}

// What a chunk's JSON says of clustered SH: whether it holds labels, and the
// entries of the palette when it holds those too
async function chunkClusters(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(4, true);
  const meta = jsonAt(bytes, 8, length);
  const properties = meta.properties as RadProperty[];
  const codes = properties.find(({ property }) => property === "sh1_code");
  let entries = 0;
  if (codes) {
    entries = Number(meta.shCodeCount ?? meta.sh_code_count ?? 0);
    // Spark's chunks do not say: the column's size does
    if (!(entries > 0)) {
      const payloadAt = 8 + pad8(length) + 8;
      const stored = bytes.subarray(
        payloadAt + codes.offset,
        payloadAt + codes.offset + codes.bytes,
      );
      const size = VALUE_BYTES[codes.encoding];
      if (size === undefined) {
        throw unsupported(codes, "encoding");
      }
      entries =
        (await decompress(codes, stored)).byteLength / (size * DIMS.sh1);
    }
  }
  return {
    labels: properties.some(({ property }) => property === "sh_label"),
    codes: codes !== undefined,
    entries,
  };
}

async function readRad<L extends SplatLayout = "extSplats">(
  input: BytesInput,
  { onProgress, sh, onChunk, ...target }: RadReadOptions<L> = {},
): Promise<LoadedSplats<L>> {
  const bytes = await Compression.readBytes(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const meta = jsonAt(bytes, 8, view.getUint32(4, true));
  // A chunk by itself is a file of its rows, from 0
  let chunks: { at: number; row?: number }[];
  if (magic === RAD_MAGIC) {
    const header = headerOf(meta, 8 + pad8(view.getUint32(4, true)));
    chunks = header.chunks.map((range) => {
      if (range.filename) {
        throw new Error(
          "RadFile.read takes one file, and this header names a file per chunk: read them with readHeader and readChunk",
        );
      }
      return { at: header.chunksStart + range.offset };
    });
  } else if (magic === RAD_CHUNK_MAGIC) {
    chunks = [{ at: 0, row: 0 }];
  } else {
    throw new Error(`Invalid RAD magic 0x${magic.toString(16)}`);
  }

  const count = meta.count as number;
  const maxSh = Number(meta.maxSh ?? meta.max_sh ?? 0);
  // A file's header gives the palette's entries. A chunk by itself has labels
  // into a palette that only chunk 0 holds.
  const alone =
    magic === RAD_CHUNK_MAGIC ? await chunkClusters(bytes) : undefined;
  const shCodeCount = alone
    ? alone.codes
      ? alone.entries
      : Number(alone.labels)
    : Number(meta.shCodeCount ?? meta.sh_code_count ?? 0);
  const data = new ArrayData({ count, meta: { format: "rad" } });
  const encode = Splats.encoder(
    Splats.add(data, withLodOpacity(target, radLodOpacity(meta))),
  );
  const into: RadTarget = {
    encode,
    ...shTarget(data, { maxSh, shCodeCount, codes: alone?.codes }, sh),
    onChunk,
  };

  for (const [index, { at, row }] of chunks.entries()) {
    onProgress?.(index / chunks.length, "decoding");
    await decodeChunk(bytes.subarray(at), row, into);
  }
  onProgress?.(1, "decoding");

  const splats = data as unknown as SplatData<L>;
  const { clusters } = into;
  if (!clusters) {
    return { splats };
  }
  const { palette, labels } = clusters;
  if (!palette) {
    // A chunk of labels by itself keeps them, for the palette of its file
    checkLabels(labels, 65536, "what a chunk read alone keeps");
  } else {
    if (!clusters.read) {
      throw new Error("RAD file with shCodeCount misses sh1_code");
    }
    checkLabels(labels, palette.size);
    if (palette.size > 65536) {
      palette.expand(data, labels);
      return { splats };
    }
  }
  data
    .addBundle("shLabel", Sh.LABEL)
    .bundles.shLabel.channels.label.data.set(labels);
  return { splats, shPalette: palette };
}

function checkLabels(
  labels: ArrayLike<number>,
  size: number,
  of = "shCodeCount",
) {
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i] >= size) {
      throw new Error(`RAD sh_label ${labels[i]} past ${of} ${size}`);
    }
  }
}

async function readChunk<L extends SplatLayout = "extSplats">(
  header: Pick<RadHeader, "maxSh" | "shCodeCount" | "lodOpacity">,
  bytes: Uint8Array,
  { sh, onChunk, palette, onProgress, ...target }: RadChunkOptions<L> = {},
): Promise<RadChunk<L>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== RAD_CHUNK_MAGIC) {
    throw new Error("Invalid RAD chunk");
  }
  const count = jsonAt(bytes, 8, view.getUint32(4, true)).count as number;
  const data = new ArrayData({ count, meta: { format: "rad" } });
  const encode = Splats.encoder(
    Splats.add(data, withLodOpacity(target, header.lodOpacity)),
  );
  const { maxSh, shCodeCount } = header;
  // Only the chunk that holds the palette's entries gets one to fill
  const codes =
    shCodeCount > 0 && !palette && (await chunkClusters(bytes)).codes;
  const into: RadTarget = {
    encode,
    ...shTarget(data, { maxSh, shCodeCount, codes, palette }, sh),
    onChunk,
  };
  const { base } = await decodeChunk(bytes, 0, into);
  onProgress?.(1, "decoding");

  const splats = data as unknown as SplatData<L>;
  const { clusters } = into;
  if (!clusters) {
    return { splats, base };
  }
  if (!clusters.palette && shCodeCount > 65536) {
    throw new Error(
      "RAD chunk with labels past 65535 needs the palette of chunk 0",
    );
  }
  checkLabels(clusters.labels, shCodeCount);
  const shPalette = !palette && clusters.read ? clusters.palette : undefined;
  if (clusters.palette && (palette || shCodeCount > 65536)) {
    clusters.palette.expand(data, clusters.labels, sh || undefined);
    return { splats, shPalette, base };
  }
  data
    .addBundle("shLabel", Sh.LABEL)
    .bundles.shLabel.channels.label.data.set(clusters.labels);
  return { splats, shPalette, base };
}

// Decodes the chunk at the start of bytes into rows from `row`, by default the chunk's base
async function decodeChunk(
  bytes: Uint8Array,
  row: number | undefined,
  { encode, sh, clusters, onChunk }: RadTarget,
) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== RAD_CHUNK_MAGIC) {
    throw new Error("Invalid RAD chunk");
  }
  const length = view.getUint32(4, true);
  const meta = jsonAt(bytes, 8, length);
  const n = meta.count as number;
  const base = (meta.base as number | undefined) ?? 0;
  const first = row ?? base;
  const payloadAt = 8 + pad8(length) + 8;
  const payload = bytes.subarray(
    payloadAt,
    payloadAt + ((meta.payloadBytes ?? meta.payload_bytes) as number),
  );

  const columns: Record<string, Float32Array | Uint32Array> = {};
  const codes: Record<string, Float32Array> = {};
  for (const property of meta.properties as RadProperty[]) {
    const name = property.property;
    const stored = payload.subarray(
      property.offset,
      property.offset + property.bytes,
    );
    const band = name.slice(0, 3);
    if (name === "orientation") {
      columns.orientation = await decodeOrientation(property, stored, n);
    } else if (name === band && band.startsWith("sh") && DIMS[band]) {
      if (sh) {
        columns[name] = decodeNumbers(
          property,
          await decompress(property, stored, n * DIMS[name]),
          DIMS[name],
          n,
        );
      }
    } else if (name === `${band}_code` && band.startsWith("sh")) {
      if (clusters?.palette && DIMS[band]) {
        const size = clusters.palette.size;
        codes[band] = decodeNumbers(
          property,
          await decompress(property, stored, size * DIMS[band]),
          DIMS[band],
          size,
        );
      }
    } else if (name === "sh_label") {
      if (clusters) {
        const labels = decodeUints(
          property,
          await decompress(property, stored, n),
          n,
        );
        clusters.labels.set(labels, first);
        columns.sh_label = labels;
      }
    } else if (DIMS[name]) {
      columns[name] = decodeNumbers(
        property,
        await decompress(property, stored, n * DIMS[name]),
        DIMS[name],
        n,
      );
    } else if (onChunk) {
      columns[name] = await decodeOther(property, stored, n);
    }
  }
  for (const required of ["center", "alpha", "rgb", "scales", "orientation"]) {
    if (n > 0 && !columns[required]) {
      throw new Error(`RAD chunk misses ${required}`);
    }
  }

  const { center, alpha, rgb, scales, orientation } = columns;
  const s = Splats.makeExtSplat();
  // Reused, so the loop allocates nothing
  for (let i = 0; i < n; i += 1) {
    s.center.x = center[i * 3];
    s.center.y = center[i * 3 + 1];
    s.center.z = center[i * 3 + 2];
    s.opacity = alpha[i];
    s.rgb.r = rgb[i * 3];
    s.rgb.g = rgb[i * 3 + 1];
    s.rgb.b = rgb[i * 3 + 2];
    s.scales.x = scales[i * 3];
    s.scales.y = scales[i * 3 + 1];
    s.scales.z = scales[i * 3 + 2];
    s.quaternion.x = orientation[i * 4];
    s.quaternion.y = orientation[i * 4 + 1];
    s.quaternion.z = orientation[i * 4 + 2];
    s.quaternion.w = orientation[i * 4 + 3];
    encode(first + i, s);
  }
  if (sh) {
    gatherSh(n, sh.degree, columns, (i, coeffs) =>
      sh.encode(first + i, coeffs),
    );
  }
  const palette = clusters?.palette;
  if (clusters && palette && codes.sh1) {
    gatherSh(palette.size, palette.degree, codes, (e, coeffs) =>
      palette.set(e, coeffs),
    );
    clusters.read = true;
  }
  onChunk?.({ base, row: first, count: n, columns, meta });
  return { base, count: n };
}

// Band columns sh1 to sh4 as coefficient-major RGB, missing bands zero
function gatherSh(
  n: number,
  degree: number,
  columns: Record<string, ArrayLike<number> | undefined>,
  put: (i: number, coeffs: Float32Array) => void,
) {
  const coeffs = new Float32Array(Sh.VALUES);
  const bands = SH_BANDS.slice(0, degree).map(([name, values]) => ({
    values,
    column: columns[name],
  }));
  for (let i = 0; i < n; i += 1) {
    let at = 0;
    for (let b = 0; b < bands.length; b += 1) {
      const { values, column } = bands[b];
      for (let v = 0; v < values; v += 1) {
        coeffs[at + v] = column ? column[i * values + v] : 0;
      }
      at += values;
    }
    put(i, coeffs);
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

function unsupported(property: RadProperty, what: "encoding" | "compression") {
  return new Error(
    `Unsupported RAD ${property.property} ${what} ${String(property[what])}`,
  );
}

// Dimension-planar values, or splat by splat in a _rows encoding, as interleaved float32
function decodeNumbers(
  property: RadProperty,
  bytes: Uint8Array,
  dims: number,
  n: number,
): Float32Array {
  const out = new Float32Array(dims * n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const stride = dims * n;
  const min = property.min ?? 0;
  const max = property.max ?? 1;
  const size = VALUE_BYTES[property.encoding];
  if (size === undefined) {
    throw unsupported(property, "encoding");
  }
  if (bytes.byteLength < stride * size) {
    throw new Error(
      `RAD ${property.property} is ${bytes.byteLength} bytes, not ${stride * size}`,
    );
  }
  // One loop per encoding, so none branches per value
  switch (property.encoding) {
    case "f32":
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 4) {
          out[o] = view.getFloat32(k, true);
        }
      }
      break;
    case "f16":
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 2) {
          out[o] = fromHalf(view.getUint16(k, true));
        }
      }
      break;
    case "f32_lebytes":
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 1) {
          u32[0] =
            bytes[k] |
            (bytes[k + stride] << 8) |
            (bytes[k + stride * 2] << 16) |
            (bytes[k + stride * 3] << 24);
          out[o] = f32[0];
        }
      }
      break;
    case "f16_lebytes":
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 1) {
          out[o] = fromHalf(bytes[k] | (bytes[k + stride] << 8));
        }
      }
      break;
    case "r8": {
      const step = (max - min) / 255;
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 1) {
          out[o] = bytes[k] * step + min;
        }
      }
      break;
    }
    case "r8_delta": {
      const step = (max - min) / 255;
      for (let d = 0, k = 0; d < dims; d += 1) {
        let last = 0;
        for (let o = d; o < stride; o += dims, k += 1) {
          last = (last + bytes[k]) & 0xff;
          out[o] = last * step + min;
        }
      }
      break;
    }
    case "s8": {
      const step = max / 127;
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 1) {
          out[o] = ((bytes[k] << 24) >> 24) * step;
        }
      }
      break;
    }
    case "s8_delta": {
      const step = max / 127;
      for (let d = 0, k = 0; d < dims; d += 1) {
        let last = 0;
        for (let o = d; o < stride; o += dims, k += 1) {
          last = (last + bytes[k]) & 0xff;
          out[o] = ((last << 24) >> 24) * step;
        }
      }
      break;
    }
    case "s8_rows": {
      const step = max / 127;
      for (let k = 0; k < stride; k += 1) {
        out[k] = ((bytes[k] << 24) >> 24) * step;
      }
      break;
    }
    case "ln_0r8": {
      const scales = new Float32Array(256);
      for (let code = 1; code < 256; code += 1) {
        scales[code] = Math.exp(min + (code - 1) * ((max - min) / 254));
      }
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 1) {
          out[o] = scales[bytes[k]];
        }
      }
      break;
    }
    case "ln_f16":
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < stride; o += dims, k += 2) {
          out[o] = Math.exp(fromHalf(view.getUint16(k, true)));
        }
      }
      break;
    default:
      throw unsupported(property, "encoding");
  }
  return out;
}

// From oct88r8, or xyz with w >= 0
async function decodeOrientation(
  property: RadProperty,
  stored: Uint8Array,
  n: number,
): Promise<Float32Array> {
  const out = new Float32Array(n * 4);
  if (property.encoding === "oct88r8") {
    const bytes = await decompress(property, stored, n * 3, 1);
    const axis = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i += 1) {
      const code = bytes[i * 3] | (bytes[i * 3 + 1] << 8);
      // Code 0 is the (0, 0) corner, -Z
      if (code === 0) {
        axis.x = 0;
        axis.y = 0;
        axis.z = -1;
      } else {
        Encoding.decodeOct(code, 8, axis);
      }
      const angle = (bytes[i * 3 + 2] / 255) * Math.PI;
      const s = Math.sin(angle / 2);
      out[i * 4] = axis.x * s;
      out[i * 4 + 1] = axis.y * s;
      out[i * 4 + 2] = axis.z * s;
      out[i * 4 + 3] = Math.cos(angle / 2);
    }
    return out;
  }
  const xyz = decodeNumbers(
    property,
    await decompress(property, stored, n * 3),
    3,
    n,
  );
  for (let i = 0; i < n; i += 1) {
    const x = xyz[i * 3];
    const y = xyz[i * 3 + 1];
    const z = xyz[i * 3 + 2];
    out[i * 4] = x;
    out[i * 4 + 1] = y;
    out[i * 4 + 2] = z;
    out[i * 4 + 3] = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z));
  }
  return out;
}

function decodeUints(
  property: RadProperty,
  bytes: Uint8Array,
  n: number,
): Uint32Array {
  if (property.encoding !== "u16" && property.encoding !== "u32") {
    throw unsupported(property, "encoding");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint32Array(n);
  if (property.encoding === "u16") {
    for (let i = 0; i < n; i += 1) {
      out[i] = view.getUint16(i * 2, true);
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      out[i] = view.getUint32(i * 4, true);
    }
  }
  return out;
}

// A property the read has no use for: counts and indices one per splat, floats by their byte count
async function decodeOther(
  property: RadProperty,
  stored: Uint8Array,
  n: number,
) {
  const { encoding } = property;
  if (encoding === "u16" || encoding === "u32") {
    return decodeUints(property, await decompress(property, stored, n), n);
  }
  if (encoding === "oct88r8") {
    return decodeOrientation(property, stored, n);
  }
  const size = VALUE_BYTES[encoding];
  if (size === undefined) {
    throw unsupported(property, "encoding");
  }
  const bytes = await decompress(property, stored);
  const dims = Math.max(
    1,
    Math.floor(bytes.byteLength / (Math.max(n, 1) * size)),
  );
  return decodeNumbers(property, bytes, dims, n);
}

// "gz" is raw deflate, as Spark writes it, and "zstd" one frame. With values,
// the decoded size is checked.
async function decompress(
  property: RadProperty,
  stored: Uint8Array,
  values?: number,
  valueBytes = VALUE_BYTES[property.encoding],
): Promise<Uint8Array> {
  const size =
    values !== undefined && valueBytes !== undefined
      ? values * valueBytes
      : undefined;
  let bytes: Uint8Array;
  if (property.compression === undefined) {
    bytes = stored;
  } else if (property.compression === "zstd") {
    try {
      return await Zstd.decompress(stored, size);
    } catch (error) {
      throw new Error(`RAD ${property.property}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  } else if (property.compression === "gz") {
    try {
      bytes = await pipe(
        stored as Uint8Array<ArrayBuffer>,
        new DecompressionStream("deflate-raw"),
      );
    } catch (error) {
      const wrapper =
        stored[0] === 0x1f && stored[1] === 0x8b
          ? "a gzip stream"
          : (stored[0] & 0x0f) === 8 &&
              ((stored[0] << 8) | stored[1]) % 31 === 0
            ? "a zlib stream"
            : "no deflate stream";
      throw new Error(
        `RAD ${property.property} is ${wrapper}: "gz" columns are raw deflate`,
        { cause: error },
      );
    }
  } else {
    throw unsupported(property, "compression");
  }
  if (size !== undefined && bytes.byteLength !== size) {
    throw new Error(
      `RAD ${property.property} is ${bytes.byteLength} bytes, not ${size}`,
    );
  }
  return bytes;
}

/** Reads and writes RAD splat files: their splats and SH. */
export class RadFile {
  /**
   * Reads a RAD file, or one RADC chunk. Every row is a splat.
   *
   * @return The splats, and a palette for clustered SH.
   */
  static readonly read = readRad;
  /**
   * Reads a RAD0 file's header from the file's first bytes, for reading its
   * chunks one at a time.
   *
   * @return The header, or undefined when the bytes end before it does.
   */
  static readonly readHeader = readHeader;
  /**
   * Reads one chunk of a RAD0 file.
   *
   * @param header The file's header, of which it reads these three fields.
   * @param bytes The chunk's bytes: its range of the file, from
   *   header.chunksStart + offset, or its own file.
   */
  static readonly readChunk = readChunk;
  /**
   * Writes a table's splat bundle and SH as a RAD0 file, or with chunkFile as
   * its header and a file per chunk, with "gz" columns of raw deflate, in
   * compact encodings picked from the data unless radEncodings says otherwise.
   */
  static readonly write = writeRad;
}

type Column = [
  string,
  string,
  Uint8Array<ArrayBuffer>,
  { min?: number; max?: number }?,
];

// What RadFile.write stores each property as
const WRITTEN: Record<keyof RadEncodings, readonly string[]> = {
  center: ["f32", "f32_lebytes", "f16", "f16_lebytes"],
  alpha: ["f32", "f16", "r8"],
  rgb: ["f32", "f16", "r8", "r8_delta"],
  scales: ["f32", "ln_f16", "ln_0r8"],
  orientation: ["f32", "f16", "oct88r8"],
  sh: ["f32", "f16", "s8", "s8_delta", "s8_rows", "r8", "r8_delta"],
  shLabel: ["u16", "u32"],
};

// Encodings whose codes are over a range, a property's min and max
const RANGED = new Set([
  "r8",
  "r8_delta",
  "s8",
  "s8_delta",
  "s8_rows",
  "ln_0r8",
]);

// A property's encoding, with the file's range where it has one
interface Stored {
  encoding: string;
  min?: number;
  max?: number;
}

const bytesOf = (
  values:
    | Float32Array<ArrayBuffer>
    | Uint32Array<ArrayBuffer>
    | Uint16Array<ArrayBuffer>,
) => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);

const encodingOf = (data: RadColumn["data"]) =>
  data instanceof Uint16Array
    ? "u16"
    : data instanceof Uint32Array
      ? "u32"
      : "f32";

// The values a low and a high fraction of the way up a set of float32s, the
// ones Spark takes from a sort, from two passes of counts in place of the sort:
// over each value's high 16 bits, then over the low 16 of the values that
// share those of a rank
class Ranks {
  private readonly fractions: [number, number];
  private readonly high = new Uint32Array(65536);
  private readonly lows = [new Uint32Array(65536), new Uint32Array(65536)];
  // The high bits of the two ranks' values, once the first pass has them
  private lowBucket = -1;
  private highBucket = -1;
  private readonly within = [0, 0];
  private total = 0;

  constructor(low: number, high: number) {
    this.fractions = [low, high];
  }

  // Counts a value in the pass under way, as many times as it stands for
  add(value: number, times = 1) {
    f32[0] = value;
    const bits = u32[0];
    // A key in the values' order: negatives below, in reverse
    const key = (bits >>> 31 ? ~bits : bits | 0x80000000) >>> 0;
    const bucket = key >>> 16;
    if (this.lowBucket < 0) {
      this.high[bucket] += times;
      this.total += times;
      return;
    }
    if (bucket === this.lowBucket) {
      this.lows[0][key & 0xffff] += times;
    }
    if (bucket === this.highBucket) {
      this.lows[1][key & 0xffff] += times;
    }
  }

  // Ends the first pass
  refine() {
    const buckets = this.fractions.map((fraction, f) => {
      // The index Spark takes, in float32 as it computes it
      let rank = Math.min(
        this.total - 1,
        Math.round(
          Math.fround(Math.fround(this.total) * Math.fround(fraction)),
        ),
      );
      let bucket = 0;
      while (bucket < 65535 && this.high[bucket] <= rank) {
        rank -= this.high[bucket];
        bucket += 1;
      }
      this.within[f] = rank;
      return bucket;
    });
    [this.lowBucket, this.highBucket] = buckets;
  }

  // The two values after the second pass, or undefined for no values
  values(): [number, number] | undefined {
    if (this.total === 0) {
      return undefined;
    }
    const value = (bucket: number, counts: Uint32Array, rank: number) => {
      let low = 0;
      while (low < 65535 && counts[low] <= rank) {
        rank -= counts[low];
        low += 1;
      }
      const key = ((bucket << 16) | low) >>> 0;
      u32[0] = key >>> 31 ? key & 0x7fffffff : ~key;
      return f32[0];
    };
    return [
      value(this.lowBucket, this.lows[0], this.within[0]),
      value(this.highBucket, this.lows[1], this.within[1]),
    ];
  }
}

// The range of the values added. One that is not finite would leave no steps for
// the rest, so it is stored as an end.
class Range {
  private min = Infinity;
  private max = -Infinity;

  add(value: number) {
    if (value < this.min && value !== -Infinity) {
      this.min = value;
    }
    if (value > this.max && value !== Infinity) {
      this.max = value;
    }
  }

  // A step wide where the values are all the same
  values(none: [number, number] = [0, 1]): [number, number] {
    const { min, max } = this;
    return max > min ? [min, max] : max === min ? [min, min + 1] : none;
  }
}

// A code of -127 to 127, halves away from zero, as Spark rounds them
function signedCode(value: number) {
  const code = Math.min(127, Math.max(-127, value));
  return code < 0 ? -Math.round(-code) : Math.round(code);
}

// Dimension-planar float32 values in an encoding, the inverse of decodeNumbers:
// n values per dimension, a delta encoding starting again at each
function encodeNumbers(
  encoding: string,
  values: Float32Array<ArrayBuffer>,
  n: number,
  min = 0,
  max = 1,
): Uint8Array<ArrayBuffer> {
  const length = values.length;
  const dims = n > 0 ? length / n : 0;
  const toHalf = Encoding.encodeHalf;
  switch (encoding) {
    case "f32":
      return bytesOf(values);
    case "f16":
    case "ln_f16": {
      const halves = new Uint16Array(length);
      if (encoding === "f16") {
        for (let k = 0; k < length; k += 1) {
          halves[k] = toHalf(values[k]);
        }
      } else {
        for (let k = 0; k < length; k += 1) {
          halves[k] = toHalf(Math.log(values[k]));
        }
      }
      return bytesOf(halves);
    }
    case "f32_lebytes": {
      // Every value's first byte, then every second byte, and so on
      const bytes = bytesOf(values);
      const out = new Uint8Array(length * 4);
      for (let k = 0; k < length; k += 1) {
        out[k] = bytes[k * 4];
        out[length + k] = bytes[k * 4 + 1];
        out[length * 2 + k] = bytes[k * 4 + 2];
        out[length * 3 + k] = bytes[k * 4 + 3];
      }
      return out;
    }
    case "f16_lebytes": {
      const out = new Uint8Array(length * 2);
      for (let k = 0; k < length; k += 1) {
        const half = toHalf(values[k]);
        out[k] = half & 0xff;
        out[length + k] = half >>> 8;
      }
      return out;
    }
    case "r8":
    case "r8_delta": {
      const out = new Uint8Array(length);
      const delta = encoding === "r8_delta";
      const scale = 255 / (max - min);
      for (let d = 0, k = 0; d < dims; d += 1) {
        let last = 0;
        for (let i = 0; i < n; i += 1, k += 1) {
          const code = Math.round(
            Math.min(255, Math.max(0, (values[k] - min) * scale)),
          );
          out[k] = delta ? code - last : code;
          last = code;
        }
      }
      return out;
    }
    case "s8_rows": {
      const out = new Uint8Array(length);
      const scale = 127 / max;
      for (let d = 0, k = 0; d < dims; d += 1) {
        for (let o = d; o < length; o += dims, k += 1) {
          out[o] = signedCode(values[k] * scale);
        }
      }
      return out;
    }
    case "s8":
    case "s8_delta": {
      const out = new Uint8Array(length);
      const delta = encoding === "s8_delta";
      const scale = 127 / max;
      for (let d = 0, k = 0; d < dims; d += 1) {
        let last = 0;
        for (let i = 0; i < n; i += 1, k += 1) {
          const code = signedCode(values[k] * scale);
          out[k] = delta ? code - last : code;
          last = code;
        }
      }
      return out;
    }
    case "ln_0r8": {
      // Code 0 is no size, for a scale of 0 or one too small to matter
      const out = new Uint8Array(length);
      const scale = 254 / (max - min);
      for (let k = 0; k < length; k += 1) {
        const ln = Math.log(values[k]);
        out[k] =
          ln > -30
            ? 1 + Math.round(Math.min(254, Math.max(0, (ln - min) * scale)))
            : 0;
      }
      return out;
    }
    default:
      throw new Error(`RAD cannot write ${encoding}`);
  }
}

// Close to zstd's smallest, for files written once and downloaded often
const ZSTD_LEVEL = 19;

async function writeRad(
  data: ArrayData,
  {
    chunkSize = RAD_CHUNK_SIZE,
    sh = true,
    radEncodings = "auto",
    radCompression = "gz",
    zstdLevel = ZSTD_LEVEL,
    shPalette,
    onProgress,
    columns: extraColumns,
    meta: extraMeta,
    chunkFile,
  }: RadWriteOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new Error(
      `RAD chunks hold a whole number of splats, 1 or more, not ${chunkSize}`,
    );
  }
  if (radCompression !== "gz" && radCompression !== "zstd") {
    throw new Error(
      `RAD columns are compressed as gz or zstd, not ${String(radCompression)}`,
    );
  }
  // The encodings named, the others left to "auto"
  const named: RadEncodings = radEncodings === "auto" ? {} : radEncodings;
  for (const [property, name] of Object.entries(named)) {
    const known = WRITTEN[property as keyof RadEncodings] as
      | readonly string[]
      | undefined;
    if (!known) {
      throw new Error(`RAD files have no ${property} to encode`);
    }
    if (name !== undefined && !known.includes(name as string)) {
      throw new Error(
        `RAD stores ${property} as ${known.join(", ")}, not ${String(name)}`,
      );
    }
  }

  const decode = Splats.decoder(Splats.get(data).bundle);
  const labels =
    sh && shPalette ? data.bundles.shLabel?.channels.label?.data : undefined;
  if (labels) {
    // A reader refuses a label without an entry
    checkLabels(
      labels.subarray(0, data.count),
      shPalette!.size,
      "the palette's size,",
    );
  }
  const found = sh && !labels ? Sh.find(data.bundles) : undefined;
  const decodeSh = found && Sh.decoder(data, found);
  const maxSh = labels ? shPalette!.degree : (found?.degree ?? 0);
  const encoder = new TextEncoder();
  const s = Splats.makeExtSplat();
  // Whether an opacity is above 1, which every chunk says: as the caller
  // states it, else found by a pass over the splats before the first chunk
  const stated = (
    extraMeta?.header?.splatEncoding as { lodOpacity?: boolean } | undefined
  )?.lodOpacity;
  let lodOpacity = stated ?? false;

  // What "auto" picks from: every color, each splat's two larger scales (the
  // smallest of a flat splat says little), and every SH value of each band,
  // clustered SH's entries as often as splats use them
  const colorRanks = named.rgb ? undefined : new Ranks(0.01, 0.99);
  const sizeRanks = named.scales ? undefined : new Ranks(0.01, 0.99);
  const shRanks =
    named.sh || maxSh === 0
      ? undefined
      : SH_BANDS.slice(0, maxSh).map(() => new Ranks(0.05, 0.95));
  const ranked = colorRanks || sizeRanks || shRanks;
  // The ranges of the named encodings that have one
  const ranged = (name?: string) => name !== undefined && RANGED.has(name);
  const colorRange = ranged(named.rgb) ? new Range() : undefined;
  const sizeRange = ranged(named.scales) ? new Range() : undefined;
  const shRanges = ranged(named.sh)
    ? SH_BANDS.slice(0, maxSh).map(() => new Range())
    : undefined;
  const measured = colorRange || sizeRange || shRanges;

  const before = ranked ? 2 : measured || stated === undefined ? 1 : 0;
  const tick = counter(onProgress, data.count * (before + 1), "encoding");
  const coeffs = new Float32Array(Sh.VALUES);
  const eachBand = (
    into: { add(value: number, times?: number): void }[],
    times?: number,
  ) => {
    let at = 0;
    for (let b = 0; b < maxSh; b += 1) {
      const band = into[b];
      const end = at + SH_BANDS[b][1];
      for (; at < end; at += 1) {
        band.add(coeffs[at], times);
      }
    }
  };
  const uses = shRanks && labels ? new Uint32Array(shPalette!.size) : undefined;
  for (let i = 0; uses && i < data.count; i += 1) {
    uses[labels![i]] += 1;
  }
  for (let pass = 0; pass < before; pass += 1) {
    const first = pass === 0;
    for (let i = 0; i < data.count; i += 1) {
      tick(pass * data.count + i);
      const opacities = first && stated === undefined && !lodOpacity;
      if (!ranked && !measured && !opacities) {
        break;
      }
      if (
        colorRanks ||
        sizeRanks ||
        opacities ||
        (first && (colorRange || sizeRange))
      ) {
        decode(i, s);
        lodOpacity ||= opacities && s.opacity > 1;
        const { r, g, b } = s.rgb;
        const { x, y, z } = s.scales;
        if (colorRanks) {
          colorRanks.add(r);
          colorRanks.add(g);
          colorRanks.add(b);
        }
        if (sizeRanks) {
          sizeRanks.add(Math.max(Math.min(x, y), Math.min(Math.max(x, y), z)));
          sizeRanks.add(Math.max(x, y, z));
        }
        if (first && colorRange) {
          colorRange.add(r);
          colorRange.add(g);
          colorRange.add(b);
        }
        if (first && sizeRange) {
          for (const ln of [Math.log(x), Math.log(y), Math.log(z)]) {
            // The rest have a code of their own
            if (ln > -30) {
              sizeRange.add(ln);
            }
          }
        }
      }
      if (decodeSh && (shRanks || (first && shRanges))) {
        decodeSh(i, coeffs);
        eachBand((shRanks ?? shRanges)!);
      }
    }
    for (let e = 0; labels && e < shPalette!.size; e += 1) {
      if (uses?.[e]) {
        shPalette!.get(e, coeffs);
        eachBand(shRanks!, uses[e]);
      } else if (first && shRanges) {
        // Every entry is written, used or not
        shPalette!.get(e, coeffs);
        eachBand(shRanges);
      }
    }
    if (first) {
      colorRanks?.refine();
      sizeRanks?.refine();
      shRanks?.forEach((ranks) => ranks.refine());
    }
  }

  // Spark's choices for the colors and scales: 8 bits over the range that
  // holds all but the lowest and highest 1%, or halves where that is too wide
  const over = (encoding: string, [min, max]: [number, number]): Stored => ({
    encoding,
    min,
    max,
  });
  let rgbAs: Stored = colorRange
    ? over(named.rgb!, colorRange.values())
    : { encoding: named.rgb ?? "r8_delta" };
  const colors = colorRanks?.values();
  if (colorRanks) {
    const min = Math.fround(Math.min(colors?.[0] ?? 0, 0));
    const max = Math.fround(Math.max(colors?.[1] ?? 1, 1));
    rgbAs =
      min < -1 || max > 2
        ? { encoding: "f16" }
        : { encoding: "r8_delta", min, max };
  }
  let scalesAs: Stored = sizeRange
    ? over(named.scales!, sizeRange.values([-12, 9]))
    : { encoding: named.scales ?? "ln_0r8" };
  const sizes = sizeRanks?.values();
  if (sizeRanks) {
    const ln = (size: number | undefined, fallback: number) =>
      size === undefined ? fallback : Math.log(Math.max(size, 1e-30));
    const min = Math.fround(Math.min(ln(sizes?.[0], -12), -12));
    const max = Math.fround(Math.max(ln(sizes?.[1], 9), 9));
    scalesAs =
      max - min > 25
        ? { encoding: "ln_f16" }
        : { encoding: "ln_0r8", min, max };
  }
  // And for SH: 8 bits over each band's range but for the 5% at either end,
  // at least -1 to 1
  const shAs = named.sh ?? "s8";
  const shOver = shRanks
    ? shRanks.map((ranks): [number, number] => {
        const [low, high] = ranks.values() ?? [0, 0];
        const max = Math.fround(Math.max(Math.abs(low), Math.abs(high), 1));
        return [-max, max];
      })
    : shRanges?.map((range): [number, number] => {
        const [low, high] = range.values([0, 0]);
        // A signed code is over -max to max
        const max = Math.max(Math.abs(low), Math.abs(high)) || 1;
        return shAs.startsWith("s8") ? [-max, max] : [low, high];
      });
  // Halves where 8 bits would be over 0 to 2
  const alphaAs = named.alpha ?? (lodOpacity ? "f16" : "r8");
  const alphaMax = lodOpacity ? 2 : 1;

  const stored = (
    name: "rgb" | "scales",
    { encoding, min, max }: Stored,
    values: Float32Array<ArrayBuffer>,
    n: number,
  ): Column => [
    name,
    encoding,
    encodeNumbers(encoding, values, n, min, max),
    min === undefined ? undefined : { min, max },
  ];

  // Spark sizes its packed splats from splatEncoding's ranges, its packed SH
  // from the sh*Max, and its opacity byte from lodOpacity
  const largest = (b: number) =>
    Math.max(...(shOver?.[b] ?? [0]).map(Math.abs)) || 1;
  const allEncodings = {
    ...(rgbAs.min !== undefined
      ? { rgbMin: rgbAs.min, rgbMax: rgbAs.max }
      : undefined),
    ...(scalesAs.min !== undefined
      ? { lnScaleMin: scalesAs.min, lnScaleMax: scalesAs.max }
      : undefined),
    ...(shOver && maxSh > 0
      ? { sh1Max: largest(0), sh2Max: largest(1), sh3Max: largest(2) }
      : undefined),
    ...(shOver && maxSh > 3 ? { sh4Max: largest(3) } : undefined),
    ...(lodOpacity ? { lodOpacity } : undefined),
    ...(extraMeta?.header?.splatEncoding as object | undefined),
  };
  const splatEncoding =
    Object.keys(allEncodings).length > 0 ? allEncodings : undefined;

  const shColumns = (
    n: number,
    suffix: string,
    get: (i: number, coeffs: Float32Array) => void,
  ) => {
    // Dimension-planar
    const bands = SH_BANDS.slice(0, maxSh).map(
      ([, values]) => new Float32Array(values * n),
    );
    for (let i = 0; i < n; i += 1) {
      get(i, coeffs);
      let at = 0;
      for (let b = 0; b < bands.length; b += 1) {
        const band = bands[b];
        const values = SH_BANDS[b][1];
        for (let v = 0; v < values; v += 1) {
          band[v * n + i] = coeffs[at + v];
        }
        at += values;
      }
    }
    return bands.map((band, b): Column => {
      const name = SH_BANDS[b][0] + suffix;
      const [min, max] = shOver?.[b] ?? [];
      return [
        name,
        shAs,
        encodeNumbers(shAs, band, n, min, max),
        min === undefined ? undefined : { min, max },
      ];
    });
  };

  const centerAs = named.center ?? "f32_lebytes";
  const orientationAs = named.orientation ?? "oct88r8";
  const oct = orientationAs === "oct88r8";
  const labelAs = named.shLabel ?? "u16";
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const ranges: RadChunkRange[] = [];
  let offset = 0;
  // The box of the centers that are finite
  const boxMin = [Infinity, Infinity, Infinity];
  const boxMax = [-Infinity, -Infinity, -Infinity];
  const written = before * data.count;
  for (let base = 0; base < data.count; base += chunkSize) {
    const n = Math.min(chunkSize, data.count - base);
    const center = new Float32Array(n * 3);
    const alpha = new Float32Array(n);
    const rgb = new Float32Array(n * 3);
    const scales = new Float32Array(n * 3);
    const orientation = new Float32Array(oct ? 0 : n * 3);
    const turns = new Uint8Array(oct ? n * 3 : 0);
    for (let i = 0; i < n; i += 1) {
      tick(written + base + i);
      decode(base + i, s);
      const q = s.quaternion;
      const sign = q.w < 0 ? -1 : 1;
      // Dimension-planar
      center[i] = s.center.x;
      center[n + i] = s.center.y;
      center[2 * n + i] = s.center.z;
      rgb[i] = s.rgb.r;
      rgb[n + i] = s.rgb.g;
      rgb[2 * n + i] = s.rgb.b;
      scales[i] = s.scales.x;
      scales[n + i] = s.scales.y;
      scales[2 * n + i] = s.scales.z;
      if (oct) {
        // Splat by splat: the axis in two bytes, then the angle
        const turn = Encoding.encodeQuatOct24(q);
        turns[i * 3] = turn;
        turns[i * 3 + 1] = turn >>> 8;
        turns[i * 3 + 2] = turn >>> 16;
      } else {
        orientation[i] = q.x * sign;
        orientation[n + i] = q.y * sign;
        orientation[2 * n + i] = q.z * sign;
      }
      alpha[i] = s.opacity;
      const { x, y, z } = s.center;
      if (Number.isFinite(x + y + z)) {
        boxMin[0] = Math.min(boxMin[0], x);
        boxMin[1] = Math.min(boxMin[1], y);
        boxMin[2] = Math.min(boxMin[2], z);
        boxMax[0] = Math.max(boxMax[0], x);
        boxMax[1] = Math.max(boxMax[1], y);
        boxMax[2] = Math.max(boxMax[2], z);
      }
    }

    const columns: Column[] = [
      ["center", centerAs, encodeNumbers(centerAs, center, n)],
      alphaAs === "r8"
        ? [
            "alpha",
            "r8",
            encodeNumbers("r8", alpha, n, 0, alphaMax),
            { min: 0, max: alphaMax },
          ]
        : ["alpha", alphaAs, encodeNumbers(alphaAs, alpha, n)],
      stored("rgb", rgbAs, rgb, n),
      stored("scales", scalesAs, scales, n),
      oct
        ? ["orientation", "oct88r8", turns]
        : [
            "orientation",
            orientationAs,
            encodeNumbers(orientationAs, orientation, n),
          ],
    ];
    if (decodeSh) {
      columns.push(
        ...shColumns(n, "", (i, coeffs) => decodeSh(base + i, coeffs)),
      );
    }
    if (labels) {
      if (base === 0) {
        columns.push(
          ...shColumns(shPalette!.size, "_code", (e, coeffs) =>
            shPalette!.get(e, coeffs),
          ),
        );
      }
      const chunkLabels = labels.subarray(base, base + n);
      columns.push([
        "sh_label",
        labelAs,
        labelAs === "u16"
          ? bytesOf(Uint16Array.from(chunkLabels))
          : bytesOf(Uint32Array.from(chunkLabels)),
      ]);
    }
    for (const { property, data: values } of extraColumns?.(base, n) ?? []) {
      if (values.length !== n) {
        throw new Error(
          `RAD column ${property} has ${values.length} values for ${n} splats`,
        );
      }
      columns.push([
        property,
        encodingOf(values),
        bytesOf(values as Uint32Array<ArrayBuffer>),
      ]);
    }

    const payloads = await Promise.all(
      columns.map(([, , bytes]) =>
        radCompression === "zstd"
          ? Zstd.compress(bytes, { level: zstdLevel })
          : pipe(bytes, new CompressionStream("deflate-raw")),
      ),
    );
    const properties: RadProperty[] = [];
    let payloadBytes = 0;
    columns.forEach(([property, encoding, , range], c) => {
      properties.push({
        offset: payloadBytes,
        bytes: payloads[c].byteLength,
        property,
        encoding,
        compression: radCompression,
        ...range,
      });
      payloadBytes += pad8(payloads[c].byteLength);
    });

    // Each chunk says how it is encoded, as Spark's do, so one read alone
    // decodes as it does in its file. The palette's chunk gives its entries.
    const meta = encoder.encode(
      JSON.stringify({
        version: 1,
        base,
        count: n,
        payloadBytes,
        maxSh,
        shCodeCount: labels && base === 0 ? shPalette!.size : undefined,
        splatEncoding,
        ...extraMeta?.chunk,
        properties,
      }),
    );
    const chunk = new Uint8Array(8 + pad8(meta.byteLength) + 8 + payloadBytes);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, RAD_CHUNK_MAGIC, true);
    view.setUint32(4, meta.byteLength, true);
    chunk.set(meta, 8);
    const payloadAt = 8 + pad8(meta.byteLength);
    view.setUint32(payloadAt, payloadBytes, true);
    properties.forEach((property, c) =>
      chunk.set(payloads[c], payloadAt + 8 + property.offset),
    );

    if (chunkFile) {
      // A file of its own, as Spark's --rad-chunked names it in the header
      const filename = await chunkFile(ranges.length, chunk);
      ranges.push({ offset: 0, bytes: chunk.byteLength, filename });
    } else {
      chunks.push(chunk);
      ranges.push({ offset, bytes: chunk.byteLength });
    }
    offset += chunk.byteLength;
  }

  const header = encoder.encode(
    JSON.stringify({
      version: 1,
      type: "gsplat",
      count: data.count,
      maxSh,
      chunkSize,
      // Spark's reader requires the chunks' total
      allChunkBytes: offset,
      chunks: ranges,
      // A table of no splats has no chunk to hold the entries
      shCodeCount: labels && data.count > 0 ? shPalette!.size : undefined,
      bounds: boxMin[0] <= boxMax[0] ? { min: boxMin, max: boxMax } : undefined,
      ...extraMeta?.header,
      splatEncoding,
    }),
  );
  const chunkBytes = chunkFile ? 0 : offset;
  const out = new Uint8Array(8 + pad8(header.byteLength) + chunkBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, RAD_MAGIC, true);
  view.setUint32(4, header.byteLength, true);
  out.set(header, 8);
  let at = 8 + pad8(header.byteLength);
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  onProgress?.(1, "encoding");
  return out;
}
