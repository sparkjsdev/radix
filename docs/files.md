# Splat files

`loadSplats` reads PLY (standard or SuperSplat compressed), SPZ, RAD, and RDX files into a table, and `writeSplats` writes a table to any of these formats. Both run on a worker by default, so a large file does not block the page. `SplatFiles` and the per-format classes do the same work on the current thread, in a page, a worker, or Node.

Code: `src/worker/splatFiles.ts` (`loadSplats`, `loadSplatFile`, `writeSplats`); `src/core/files.ts` (`SplatFiles`), `ply.ts`, `compressedPly.ts`, `spz.ts`, `rad.ts`, and `rdx.ts`.

```ts
// Ext splats by default, in data.bundles.extSplats
const data = await loadSplats("scene.spz");

// Packed splats and packed SH, reporting progress
const packed = await loadSplats(file, {
  layout: "packedSplats",
  sh: "packed",
  onProgress: (f, stage) => bar.update(f, stage),
});

// Write an SPZ file and save it
const bytes = await writeSplats(data, "spz", { version: 3 });
const blob = new Blob([bytes]);
download(blob, "scene.spz");
```

## loadSplats

`loadSplats(source, options?)` returns a table (`SplatData<L>`). The splats are in the bundle named after the layout. A file with spherical harmonics adds an SH bundle (`extSh` by default), and an RDX file adds every other bundle it saved. Clustered SH in RAD files is expanded to per-splat SH on the worker.

`loadSplatFile(source, options?)` takes the same options and returns `{ splats, shPalette? }` (`LoadedSplats<L>`). The only difference: clustered SH stays a palette. `shPalette` is an `ShPalette`, and the table's `shLabel` bundle indexes it ([sh.md](sh.md#loading-and-writing)). A palette uses far less memory: 2 bytes per splat plus the palette, against 48 to 60 bytes per splat at SH3. Pass `shPalette` on to `GpuShPalette.upload`, `writeSplats`, and `Axes.convert`.

| Option (`LoadSplatsOptions`) | Default | What it does |
|---|---|---|
| `source` | | a URL (string or `URL`, resolved against the page), a `Blob` or `File`, or the file's bytes (`Uint8Array` or `ArrayBuffer`): a `SplatSource` |
| `layout` | `"extSplats"` | `"extSplats"`, `"covSplats"`, or `"packedSplats"`; the file decodes directly into it ([splats.md](splats.md#choosing-a-layout)) |
| `encoding` | the file's, else the defaults | the ranges of a packed layout's 8-bit codes (`Partial<PackedEncoding>`) |
| `sh` | `"ext"` (RDX: its stored codec) | the SH codec (`"ext"` or `"packed"`), or `false` to skip SH (`ShTarget`; [sh.md](sh.md)) |
| `coordinateSystem` | as stored | SPZ only: the axes to convert to, such as `"RUB"` or `"RDF"` (`CoordinateSystem`). `meta.coordinateSystem` names the table's axes after loading ([below](#coordinate-systems)) |
| `name` | the URL or file name | identifies the format by its extension when the first bytes do not |
| `worker` | the shared pool | where it runs (below) |
| `onProgress` | | `(fraction, stage)`, where `stage` is `"downloading"`, `"decoding"`, `"encoding"`, or `"compressing"` (a `ProgressStage`) |
| `request` | | `fetch` options for a URL source, such as `{ credentials: "include", headers: { Authorization } }` (`SplatRequestInit`: `RequestInit` without `signal`, `body`, `window`, or `method`). A `Headers` object becomes a plain record on its way to a worker |
| `signal` | | an `AbortSignal`: aborting rejects the promise with `signal.reason` at once. The download stops, and so does the decode, at its next progress report, on a worker or here. A load still waiting for a pool's worker leaves the queue |

RDX, RAD, and PLY are detected by the magic number in their first bytes, and SPZ by a gzip header, SPZ 4's `NGSP` header, or its extension. A compressed PLY is detected as `"ply"`: the PLY reader tells the two kinds apart by their header.

## writeSplats

`writeSplats(data, format, options?)` returns the file's bytes. `format` is `"ply"`, `"compressed-ply"`, `"spz"`, `"rad"`, or `"rdx"` (a `SplatFormat`). PLY, compressed PLY, SPZ, and RAD write the splat bundle in any layout and the SH bundle. PLY also writes PBR data (normals, roughness, metallic) with `pbr: true`. RDX writes every bundle marked `serialize: true` as it is, including ext splats' PBR bits.

| Option (`SplatWriteOptions`) | Formats | Default | What it does |
|---|---|---|---|
| `pbr` | PLY | `false` | write normals, roughness, and metallic. Ext splats only |
| `compatibility` | PLY | `false` | zero normals (`nx`, `ny`, `nz`) for tools that expect them |
| `sort` | compressed PLY | `true` | write the splats in Morton order of their centers, as SuperSplat does, so each chunk of 256 covers a small box; `false` keeps the table's order |
| `version` | SPZ | 3 | 2 or 3 (gzip container) or 4 (SPZ 4: `NGSP` header, zstd). All keep SH up to degree 4 |
| `coordinateSystem` | SPZ | `meta.coordinateSystem` | version 4: the axes to record, if not `"RUB"`. The data is not converted |
| `radCompression` | RAD | `"gz"` | `"gz"`, raw deflate, or `"zstd"`, which Spark does not read ([RAD](#rad)) |
| `zstdLevel` | SPZ, RAD | 12 for SPZ, 19 for RAD | Node's zstd level, 1 to 22, for SPZ 4 and for RAD's `"zstd"` columns. Browsers use Radix's own encoder, which has no levels |
| `fractionalBits` | SPZ | 12 | fraction bits of the 24-bit fixed-point centers |
| `antialiased` | SPZ | `true` | the file's antialiasing flag |
| `chunkSize` | RAD, RDX | 65536 | splats per chunk (RDX: a multiple of 4096) |
| `sh` | PLY, compressed PLY, SPZ, RAD | `true` | the SH bundle, when the data has one |
| `radEncodings` | RAD | `"auto"` | how the splats' properties are stored: `"auto"` in the compact encodings Spark's `build-lod` picks from the data, which round values, or an object naming an encoding per property, where `"f32"` keeps a property's values ([RAD](#encodings)) |
| `shPalette` | all | | the `ShPalette` that the table's `shLabel` bundle indexes. RAD writes it as clustered SH (`sh1_code`..`sh4_code` in chunk 0 in the SH's encoding, `s8` over each band's range but for the 5% at either end unless `radEncodings.sh` names another; `sh_label` as `u16`; [RAD](#rad)). Other formats write per-splat SH |
| `worker`, `onProgress` | all | | as for `loadSplats` |

On a worker, `writeSplats` transfers the table's arrays (and the palette's) to the worker and puts them back in place afterwards, so the table and its bundle objects are usable again when the promise settles, even if the write fails. Do not use the table while a write is running, and take its arrays from its bundles again afterwards: the ones held before were detached. For the same reason `writeSplats` takes no `signal`: an aborted write would leave the arrays on the worker.

## Where the work runs

| `worker` (`WorkerChoice`) | Runs on |
|---|---|
| left out | the shared pool where the page can make workers; otherwise the current thread (Node, or code already in a worker) |
| `true` | the shared pool; throws where workers are unavailable |
| `false` | the current thread |
| a `WorkerPool` | one call on that pool |
| a `WorkerLease` | that worker; the caller keeps the lease |

- Both paths run the same functions, so they give the same results.
- Bytes passed to a worker are transferred: the caller's buffer is detached.
- The shared pool is `WorkerPool.default`, made on first use with up to 4 workers ([workers.md](workers.md)).

## What each format keeps

PLY, SPZ, and RAD decode directly into the requested layout. RDX returns every bundle it saved ([rdx.md](rdx.md)) and converts its splats when they are stored in a different layout.

| Format | Reads | Writes | PBR | Other bundles | SH (degree 1 to 4) |
|---|---|---|---|---|---|
| PLY | binary 3DGS, RGB point clouds, and compressed PLY | 3DGS, float32 | normals, roughness, and metallic (`pbr`) | no | `f_rest_*` float32 (72 at degree 4): read and written exactly |
| Compressed PLY | SuperSplat files with or without color ranges | 16 bytes per splat in chunks of 256, with color ranges | no | no | an `sh` element of `uchar` codes over ±4; degree 3 at most (degree-4 SH writes its first 3 bands) |
| SPZ | versions 1 to 4 in the gzip container, and SPZ 4 | version 2 or 3 (gzip), or 4 | no | no | 8-bit codes over ±1, up to degree 4 |
| RAD | RAD0 with embedded chunks, or one RADC chunk; columns raw, raw deflate (`"gz"`), or zstd; every encoding Spark writes | RAD0, columns as raw deflate, or as zstd with `radCompression: "zstd"`, in the compact encodings Spark picks, which round values, or as `radEncodings` names | no | no | `sh1`..`sh4`: reads `s8`, `s8_delta`, `s8_rows`, `r8`, `r8_delta`, `f16`, and `f32`, and writes `s8` (default), or as `radEncodings.sh` names, `f16` and `f32` among them; clustered SH (a palette) read and written |
| RDX | Radix's own: every saved bundle | every serialized bundle, whole or chunked | yes | yes | the SH bundle as stored, in any codec |

- Spherical harmonics load into an SH bundle beside the splats ([sh.md](sh.md)). The `sh` option picks the codec: `"ext"` (default), `"packed"`, or `false` to skip SH (the degree is then recorded in `meta.ignoredShDegree`). RDX keeps its stored codec unless `sh` is given.
- RAD's clustered SH (Spark's `build-lod --cluster-sh`) loads through `loadSplatFile` as an `ShPalette` plus an `shLabel` bundle. With more than 65,536 entries it loads as per-splat SH. RDX does not store palettes yet; writers expand them.
- Writers include the SH bundle by default (`sh: true`). Format limits apply: compressed PLY clamps values to ±4 and SPZ to ±1 (Sutro has a few coefficients up to ±4.9). RAD's default stores each band in 8 bits over a range that leaves out the 5% of its values at either end, which are stored as the range's ends; a named `s8` keeps every value, with a coarser step in chunks with outliers.
- RAD as written by default is lossy beyond its SH too: its compact encodings round scales, colors and orientations ([Encodings](#encodings)). PLY and RDX keep every value of a table.
- `RadFile.read` and `loadSplats` take one file. A RAD header whose chunks are files of their own is read with `RadFile.readHeader` and `RadFile.readChunk`. [RAD](#rad) has the rest of what `RadFile` reads and writes.
- A LoD tree is not part of any reader here. A RAD file with a tree loads with every row as a splat, merged nodes included, so drawing it shows every level at once. The spark-lod add-on reads, writes, builds, and draws trees ([spark-lod.md](spark-lod.md)). RDX saves an add-on's `lodTree` bundle like any other.
- Point-cloud PLYs (positions and colors only) load as small round splats, 0.001 units across.

## SPZ

Niantic's SPZ ([nianticlabs/spz](https://github.com/nianticlabs/spz)) has two containers. `SpzFile` reads both.

| Container | Versions | Layout |
|---|---|---|
| gzip | reads 1 to 4; writes 2 or 3 (default 3) | 16-byte header; columns for centers, alphas, colors, scales, rotations, and SH; extension records (flag 0x02) |
| SPZ 4 (`NGSP`) | reads and writes 4 | 32-byte plaintext header; extension records; a table of contents; one zstd stream per non-empty column |

- Version 2 stores rotations as x, y, z in 3 bytes with w >= 0, which loses precision near 180 degrees. Versions 3 and 4 use 4 bytes (smallest-three). Some files put version 4 in the gzip container; that is version 3's layout and loads the same way.
- Both containers store the same bytes per splat. SH: 8-bit codes, `(b - 128) / 128`, coefficient-major RGB.
- SPZ files hold upstream's data only: the splats and their SH, with no PBR fields. Every other bundle of a table is left out when writing; RDX keeps them.
- Upstream records are read from both containers. `0xADBE0002` (safe orbit camera) goes to `meta.safeOrbitCamera` as `{ elevationMin, elevationMax, radiusMin }` (radians, scene units). `0xADBE0003` is the stored coordinate system. Other record types are skipped and listed in `meta.skippedExtensions`. Version 4 writes the safe orbit back; the gzip writer writes no upstream records.
- `meta.container` is `"gzip"` or `"ngsp"`; `meta.version` is the header's version, and `meta.flags` its flags byte as stored. Radix reads only bits 0x01 (`meta.antialiased`) and 0x02 (extension records), so an app can give the other bits its own meaning.
- `SpzFile.unpack(input, { sh? })` returns the header and raw byte columns (`SpzUnpacked`) without decoding them. `input` is bytes or a `ReadableStream`. gzip is inflated as bytes arrive, SPZ 4 streams are decompressed one at a time, and with `sh: false` the SH stream (last in SPZ 4) is never read.
- SPZ 4 headers get upstream's checks: the table of contents follows the header, stream counts and sizes match the header, no bytes follow the last stream, and the point count is at most 1024 × file bytes / 9.

### zstd

SPZ 4 compresses with zstd (`Zstd.compress`, `Zstd.decompress`). Radix uses the first of these that is available: Node's zlib (compressing at `zstdLevel`, default 12), the browser's `CompressionStream` / `DecompressionStream("zstd")` (no browser has them yet), then fzstd to decode and Radix's own encoder to encode. Radix's encoder codes literals only, with Huffman codes.

Sizes against version 3 (gzip), over 2 GB of columns from the splats viewer's samples and SharedTestModels' SH files:

| Encoder | Size | Speed |
|---|---|---|
| Radix's encoder | +2.1% (+8 to +22% on small files with SH) | 170 MB/s |
| Node, level 3 | +1.7% | 310 MB/s |
| Node, level 6 | ±0% | 117 MB/s |
| Node, level 12 (default) | -1.7% | 25 MB/s |
| Node, level 15 | -2.4% | 6 MB/s |
| Node, level 19 | -4.9% | 2 MB/s |

SPZ 4 does not make files much smaller, so version 3 stays the default. Write version 4 for readers that need it. Where file size matters, write version 3, or write version 4 in Node, whose zstd compresses at `zstdLevel`.

### Coordinate systems

SPZ names axes like upstream: three letters for the directions of +x, +y, and +z. For example `"RUB"` (right, up, back: three.js and SPZ's default), `"RDF"` (common in PLY files), and `"RFU"` (z up). `Axes.SYSTEMS` lists all 16 in SPZ's numbering. A file without a coordinate-system record is `"RUB"`.

- By default a file loads as stored, as in Spark and upstream's `UNSPECIFIED`. `meta.coordinateSystem` names its axes.
- With `coordinateSystem` set, the reader converts while decoding. With M the signed permutation between the two systems, centers and normals become M p, rotations become M R Mᵀ (scales are permuted to match), and each SH band is multiplied by its own matrix. Flips only change signs. Quarter turns (between z-up and y-up systems) mix the coefficients within each band.
- `Axes` does the same outside the readers. `Axes.converter(from, to)` converts single values (`vec`, `quat`, `scales`, `cov`, `splat`, `sh`). `Axes.convert(data, to, { from?, shPalette? })` converts a whole table in place, in any layout. `Axes.matrix(from, to)` returns M.
- Upstream flips the sign of SH coefficient 23 (the last in band 4) when y flips. That is a bug: its basis function, x⁴ - 6x²y² + y⁴, is even in every axis. Radix keeps the sign, so degree-4 conversions that flip y differ from upstream at that coefficient.
- A quarter turn can push SH coefficients past SPZ's ±1 range, so writing in a turned system clamps a few (541 of the seashell sample's 194k splats).

## Compressed PLY

SuperSplat and PlayCanvas's splat-transform write a quantized PLY, usually named `.compressed.ply`. It is valid PLY syntax but not the standard 3DGS layout, so it has its own writer, `CompressedPlyFile.write` (or `writeSplats(data, "compressed-ply")`). `PlyFile.read` reads both kinds; `CompressedPlyFile.read` is the same function.

The file has a `chunk` element with one row per 256 splats: the box of their centers (`min_x` to `max_z`), the range of their log scales (`min_scale_x` to `max_scale_z`) and, in current files, the range of their colors (`min_r` to `max_r`; older files have none, and colors then span 0 to 1). The `vertex` element holds four `uint` words per splat:

| Word | Bits | What it holds |
|---|---|---|
| `packed_position` | 11, 10, 11 | x, y, z in the chunk's box |
| `packed_rotation` | 2, then 10, 10, 10 | the index of the largest of w, x, y, z, then the other three, each within ±1/√2 |
| `packed_scale` | 11, 10, 11 | log scales in the chunk's range |
| `packed_color` | 8, 8, 8, 8 | r, g, b (`0.5 + SH_C0 * f_dc`) in the chunk's range, then linear opacity |

An optional `sh` element holds spherical harmonics as one `uchar` per value, channel-major (`f_rest_{c * N + k}`), mapped as splat-transform does: `((b + 0.5) / 256 - 0.5) * 8`, with 0 and 255 at the ends, so values span ±4. They load into the SH bundle like the float ones. A compressed file loads with `meta.compressed` set to `true`.

The writer writes the 18-property chunks, and an `sh` element when the data has SH (in the same order as the vertices). Log scales are clamped to ±20, as splat-transform does. With the default `sort: true` the splats come back in a different order than the table's.

## RAD

RAD is Spark's format: a JSON header, then chunks of 65,536 splats, each a JSON list of properties followed by one column of bytes per property. `RadFile` reads and writes the splats and their SH. It knows nothing of LoD trees: the add-on's `LodRad` reads and writes them through the hooks below ([spark-lod-details.md](spark-lod-details.md#files)).

```ts
import { RadFile } from "@sparkjsdev/radix/core";

// The whole file
const { splats, shPalette } = await RadFile.read(bytes);

// One chunk at a time: the header from the file's first bytes, then a range per chunk
const header = RadFile.readHeader(firstBytes);
if (header) {
  const { offset, bytes: size } = header.chunks[3];
  const at = header.chunksStart + offset;
  const chunk = await RadFile.readChunk(header, file.subarray(at, at + size));
  // chunk.splats holds the chunk's rows from 0, and chunk.base is its first splat in the file
}
```

| Member | What it does |
|---|---|
| `RadFile.read(bytes, options?)` | a RAD0 file, or one RADC chunk, as `{ splats, shPalette? }`. Options (`RadReadOptions`): `layout`, `encoding`, `sh`, `onProgress`, and `onChunk` |
| `RadFile.readHeader(bytes)` | a `RadHeader` from the file's first bytes, or `undefined` when they end before the header does. It throws for bytes that are not a RAD0 file |
| `RadFile.readChunk(header, bytes, options?)` | one chunk as `{ splats, shPalette?, base }` (`RadChunk`). Of the header it reads `maxSh`, `shCodeCount` and `lodOpacity`, so an object with those three does. Options (`RadChunkOptions`): those of `read`, and `palette` |
| `RadFile.write(data, options?)` | a table's splats and SH as one RAD0 file. Options (`RadWriteOptions`): `chunkSize`, `sh`, `radEncodings`, `shPalette`, `onProgress`, `columns`, `meta`, and `chunkFile` |

- **`RadHeader`** holds `count`, `chunkSize`, `chunks` (each a `RadChunkRange`: `offset` after `chunksStart` and `bytes`, or a `filename` beside the file), `chunksStart`, `maxSh`, `shCodeCount` (the entries of clustered SH's palette as the file holds it, else 0), `lodOpacity` (the header's `splatEncoding.lodOpacity`, or true for a header with a LoD tree that does not say), `bounds` (the box of the splats' centers, `{ min, max }`, in files Radix wrote), and the header's JSON as `meta`. A file with a LoD tree that `LodRad.write` wrote also has the tree's root splat there, which `LodRad.root(header)` returns ([spark-lod-details.md](spark-lod-details.md#files)).
- **`onChunk`** is called once per chunk with a `RadChunkColumns`: `base` (the chunk's first splat in its file), `row` (the row of the read's table that splat went to: `base`, or 0 for a chunk read by itself), `count`, the chunk's JSON as `meta`, and `columns`, every property decoded by its encoding but clustered SH's `sh1_code` to `sh4_code`, which go into the palette. Float properties are `Float32Array`s with their values splat by splat (`center`, `rgb`, and `scales` three per splat, `alpha` one, `orientation` a quaternion of four, `sh1` to `sh4` nine, fifteen, twenty-one, and twenty-seven). Counts and indices (`u16`, `u32`) are `Uint32Array`s. It includes the properties the reader has no use for, such as a tree's `child_count` and `child_start`. SH columns are left out when `sh` is `false`.
- **`palette`** is the palette of a file with clustered SH, which chunk 0 returns as `shPalette`. With it, a chunk's labels become SH per splat. Without it they stay in an `shLabel` bundle.
- **`columns`** returns a chunk's extra columns, each a `RadColumn`: a `property` name and one value per splat in `data`, written as `u16`, `u32`, or `f32` by the array's type. Spark's reader knows a fixed set of property names and rejects a chunk that has another, so a file with a column of a name Spark does not have loads in Radix alone. The add-on's `child_count` and `child_start` are Spark's. **`meta`** adds fields to the header's JSON (`meta.header`) and to every chunk's (`meta.chunk`). A `splatEncoding` in `meta.header` is merged into the one written, in the header and in every chunk, and its `lodOpacity` is taken as given, so the writer does not look for opacities above 1.
- **`chunkFile(index, bytes)`** is called with each chunk as it is encoded, and returns the name the header lists the chunk under. The chunks are then not kept: `write` resolves to the header alone, as Spark's `--rad-chunked` writes, and the output is never held whole in memory. `RadFile.read` refuses such a header, and `RadFile.readChunk` reads its chunk files.
- **A chunk by itself** (a `.radc` file, or the bytes of one chunk) is a file to `RadFile.read`. Every chunk's JSON says how it is encoded (`splatEncoding`), so its opacities above 1 are kept, and a chunk of clustered SH keeps its labels in an `shLabel` bundle, with the palette from chunk 0 alone.
- **Clustered SH** is written as chunk 0's splats followed by every entry of the palette, however many it has, and a label per splat in every chunk. `shCodeCount` is the palette's size. A label past it is an error. Spark 2.4.0 decodes the entries with the count of chunk 0's splats, so it reads such a file only where the two counts are equal, as they are in the files its `build-lod` writes.
- **SH of degree 4** is written as `sh4`, or `sh4_code` for a palette, with 27 values an entry in the order of the other bands. This extends Spark's format: Spark 2.4.0 knows bands 1 to 3 and refuses a file with a fourth. Files of degree 3 or less are as Spark writes them.
- **Compression:** `"gz"` is raw deflate, with no gzip or zlib wrapper, as Spark writes and reads it. `"zstd"` is one frame per column, which Spark does not read. A column without `compression` is stored as it is. Any other value is an error that names the property. `RadFile.write` writes `"gz"`, or `"zstd"` with `radCompression: "zstd"`, at `zstdLevel` in Node (19 by default). At that level a LoD tree of bicycle without SH came out 2 percent smaller than as `"gz"`, and one of a scan with SH of degree 4 15 percent smaller, almost all of it in the SH. Writing takes far longer, and reading in Node about half as long. A browser writes zstd with Radix's own encoder, which is larger than `"gz"` for most columns, so there `"gz"` is the better choice.
- **Encodings:** every encoding of Spark's files is read and written ([Encodings](#encodings)). `s8_rows` is `s8` with the values stored splat by splat, where the others store each dimension together. It is read and written, and Spark 2.4.0 does not know it. `RadFile.write` writes the compact ones Spark picks unless `radEncodings` says otherwise.
- **What Spark needs:** the header has `allChunkBytes`, the total size of the chunks, which Spark's reader requires. It has `splatEncoding.lodOpacity` when a written opacity is above 1 ([splats.md](splats.md#choosing-a-layout)).

### Encodings

A chunk names the encoding of each of its properties, and a reader takes files that mix them. `RadFile.write` gives each property one encoding and one range for the whole file. `radEncodings` chooses what `RadFile.write` stores:

```ts
// The compact encodings Spark's build-lod writes, chosen from the data: the default
await RadFile.write(data);
// Float32 values for the properties named, which keep what the table holds
const f32 = "f32" as const;
await RadFile.write(data, {
  radEncodings: { center: f32, alpha: f32, rgb: f32, scales: f32, orientation: f32 },
});
// Named encodings; "auto" picks for the properties left out
await RadFile.write(data, { radEncodings: { scales: "ln_f16", sh: "f16" } });
```

| Property | Encodings | What `"auto"` picks |
|---|---|---|
| `center` | `f32`, `f32_lebytes`, `f16`, `f16_lebytes` | `f32_lebytes`: float32 values whose first bytes are stored together, then their second bytes, and so on, which deflates smaller |
| `alpha` | `f32`, `f16`, `r8` | `r8` over 0 to 1, or `f16` in a file that has an opacity above 1 |
| `rgb` | `f32`, `f16`, `r8`, `r8_delta` | `r8_delta` over the range that holds all but the lowest and highest 1% of the values, and at least 0 to 1. `f16` when that range goes below -1 or above 2 |
| `scales` | `f32`, `ln_f16`, `ln_0r8` | `ln_0r8`, 8 bits for a scale's logarithm, over the range of all but the lowest and highest 1% of each splat's two larger scales, and at least -12 to 9. `ln_f16` when that range is wider than 25 |
| `orientation` | `f32`, `f16`, `oct88r8` | `oct88r8`: the axis as two octahedral coordinates and the angle, a byte each |
| `sh1` to `sh4`, and clustered SH's `sh1_code` to `sh4_code` | `f32`, `f16`, `s8`, `s8_delta`, `s8_rows`, `r8`, `r8_delta` | `s8` over each band's values but for the 5% at either end, and at least -1 to 1 |
| `sh_label` | `u16`, `u32` | `u16` |

- **`"auto"` follows Spark's encoder.** Its ranges are the values Spark takes from a sort of every splat's, found here by two passes of counts over the table before the chunks are written. Clustered SH counts each entry as often as splats use it.
- **Ranges.** `r8`, `r8_delta`, `s8`, `s8_delta`, `s8_rows`, and `ln_0r8` store codes over a range, the property's `min` and `max`, which is the same in every chunk. Where `"auto"` chose the encoding, the range leaves out the outermost values, which are stored as its ends. Where the encoding is named, the range holds every finite value of the file, so nothing is cut off, and a few values far out make the steps of all the others larger. `r8` for `alpha` is over 0 to 1, or 0 to 2 in a file with an opacity above 1.
- **What the compact encodings cost.** `ln_0r8` over -12 to 9 holds a scale within about 4%. `oct88r8` holds a rotation within about 2.5 degrees, most for a half turn. 8-bit colors are within half of 1/255 of their range, and 8-bit SH within half of 1/127 of a band's largest value. These are the precisions of Spark's packed splats. The `f32` and `f16` forms of `orientation` store x, y, and z with w at least 0; from halves, a w near 0 comes back loosely, up to about 3 degrees off.
- **In the header,** `splatEncoding` also gets `rgbMin` and `rgbMax` when the colors are in a ranged encoding, `lnScaleMin` and `lnScaleMax` for `ln_0r8` scales, and `sh1Max` to `sh3Max` for 8-bit SH, with `sh4Max` at degree 4, the ranges over the whole file. Spark sizes its packed splats from them when it loads a file whole.

## SplatFiles and the per-format classes

These run the same steps on the current thread, without workers:

| Member | What it does |
|---|---|
| `SplatFiles.detectFormat(bytes, name?)` | the `SplatFormat`, from the first bytes or else the extension; throws for unknown files |
| `SplatFiles.decode(bytes, { name?, layout?, encoding?, sh?, coordinateSystem?, onProgress? })` | a file's bytes to `{ splats, shPalette? }` |
| `SplatFiles.fetch(url, { layout?, encoding?, sh?, coordinateSystem?, onProgress?, init? })` | downloads (the first 40% of the progress) and decodes; `init` is passed to `fetch` |
| `SplatFiles.encode(data, format, { ...SplatWriteOptions, onProgress? })` | a table to a file's bytes |
| `PlyFile.read` / `write`, `CompressedPlyFile.read` / `write`, `SpzFile.read` / `write`, `RadFile.read` / `write` | one format; readers take `(bytes, { layout?, encoding?, sh?, onProgress? })` (SPZ also `coordinateSystem`, and a `ReadableStream`) and return `{ splats, shPalette? }` (only RAD's clustered SH makes a palette) |
| `RadFile.readHeader`, `RadFile.readChunk` | a RAD file's header and one of its chunks ([RAD](#rad)) |
| `SpzFile.unpack` | an SPZ file's header and byte columns, undecoded ([SPZ](#spz)) |
| `RdxFile` | RDX files, whole, chunked, or over HTTP range requests ([rdx.md](rdx.md)) |
| `Compression.gzip`, `gunzip`, `readBytes`, `compressTransposed`, `decompressTransposed` | gzip through the platform's `CompressionStream`, and byte-transposed gzip for RDX |
| `Zstd.compress`, `Zstd.decompress` | zstd frames ([SPZ](#spz)) |
| `ByteReader` | reads bytes in order from a buffer or a stream with chunks of any size: `read(n)`, `peek(n)`, `skip(n)`, `rest()`, `atEnd()`, `stream()`, `cancel()` |
| `Axes` | coordinate systems and conversions ([SPZ](#coordinate-systems)) |

Types: `LoadedSplats`, `LoadSplatsOptions`, `SplatFormat`, `SplatLoadOptions`, `SplatRequestInit`, `SplatWriteOptions`, `RadHeader`, `RadChunkRange`, `RadChunk`, `RadChunkColumns`, `RadReadOptions`, `RadChunkOptions`, `RadWriteOptions`, `RadColumn`, `SpzWriteOptions`, `SpzUnpacked`, `SpzExtension`, `CoordinateSystem`, `AxesConverter`, `SplatSource`, `WorkerChoice`, `Progress`, `ProgressStage`, and `BytesInput` (`Uint8Array`, `ArrayBuffer`, or a `ReadableStream`).

## Gotchas

- `loadSplats` and `loadSplatFile` transfer the bytes you pass to the worker. Pass a copy to keep the original.
- A clustered RAD loaded with `loadSplats` and saved as RAD is written per splat, and is larger. To keep the clusters, load it with `loadSplatFile` and pass `shPalette` to `writeSplats`. The whole palette is written, also for a table whose splats use a part of it, as a crop of the file.
- RAD files that Radix wrote before `"gz"` meant raw deflate have gzip columns, and no longer load: the error names the column and says it is a gzip stream.
- A LoD file loads here as plain splats, every level at once. Load it with the add-on's `loadLodSplats` ([spark-lod.md](spark-lod.md)).
- A table written as RAD and read back is not the same table: the default encodings round its values, and clip the colors and SH of a few splats to the file's ranges. Write PLY or RDX, or name `"f32"` encodings, where the values must come back as they were.
- `writeSplats(data, "rdx")` writes every serialized bundle, including bundles of an app's own; mark derived data `serialize: false`.
