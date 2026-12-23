import {
  ArrayData,
  RadFile,
  ShPalette,
  type RadHeader,
  type SplatRequestInit,
} from "@sparkjsdev/radix";
import { LodFormats, type LodChunk, type LodFormat } from "./core/LodFormat.js";
import type { LodNodesData } from "./core/LodNodes.js";
import { decodeRadChunk, needsPalette } from "./core/radChunk.js";
import type { LodChunkCache } from "./LodChunkCache.js";
import type { LodLoadOptions, LodSource } from "./LodSource.js";
import { fatal } from "./core/loadErrors.js";
import {
  BlobFetcher,
  BytesFetcher,
  UrlFetcher,
  makeRequests,
  until,
  type RadFetcher,
  type RadRequests,
} from "./RadFetcher.js";
import { LodWorkers, WorkerLost } from "./workers.js";

// Header reads: the three Spark's PagedSplats tries, and one more for a larger header
const HEADER_READS = [65536, 256 * 1024, 1024 * 1024, 16 * 1024 * 1024];
// The longest a request of a URL may go without bytes, in milliseconds
const TIMEOUT_MS = 30_000;

// A signal that never aborts
const NEVER = new AbortController().signal;

let nextId = 1;

// One fetch, counted here for a fetcher that keeps no counts of its own
async function counted(
  fetcher: RadFetcher,
  counts: RadRequests,
  kind: "ranges" | "files",
  signal: AbortSignal | undefined,
  run: () => Promise<Uint8Array<ArrayBuffer>>,
) {
  if (fetcher.requests) {
    return run();
  }
  try {
    const bytes = await run();
    counts[kind] += 1;
    counts.bytes += bytes.byteLength;
    return bytes;
  } catch (error) {
    counts[signal?.aborted ? "aborted" : "failed"] += 1;
    throw error;
  }
}

/** Options of RadSource.open. */
export interface RadSourceOptions {
  /** A cache of fetched chunks, which several sources may share. */
  cache?: LodChunkCache;
  /**
   * fetch options for a URL, such as credentials and headers. They go with
   * every request of the file and of its chunk files on the file's origin. A
   * chunk file that the file names on another origin is asked for without
   * the headers and the credentials.
   */
  request?: SplatRequestInit;
  /**
   * Called with the address of every request of a URL, the file's and each
   * chunk file's, and gives the address to fetch in its place: a signed one,
   * or one on another host. It may return a promise. A chunk file on the
   * file's origin is asked for with the file's own query, which the address
   * given here has.
   */
  urlModifier?: (url: string) => string | Promise<string>;
  /**
   * The longest a request of a URL may go without receiving bytes, in
   * milliseconds, before it counts as failed and is tried again. A slow
   * download that keeps coming never does. A chunk's decode on a worker may
   * take as long, and its worker is then replaced. Infinity for no limit.
   *
   * @default 30000
   */
  timeoutMs?: number;
  /** Stops the read of the header. */
  signal?: AbortSignal;
}

/**
 * A RAD file with a LoD tree, read a chunk at a time. It is the LodSource for the files that Spark
 * pages.
 *
 * - It reads the header by a range request, then each chunk by its range, or from the chunk's own
 *   file beside the header.
 * - A file whose chunks are inside it needs a server that honors Range. It is never downloaded
 *   whole.
 * - Chunks decode on the add-on's workers.
 * - An app can fetch the bytes in its own way by giving a RadFetcher in place of a URL.
 *
 * A load that no retry mends rejects with an error whose `fatal` is true. This happens when the
 * server refuses the request, as for a file that is missing, when a chunk is not the size its
 * header gives, and when a chunk does not decode at its second try.
 */
export class RadSource implements LodSource {
  /** The file's header. */
  readonly header: RadHeader;
  /** The number of nodes in the tree. */
  readonly count: number;
  /** The number of chunks. The last one may have fewer nodes. */
  readonly chunks: number;
  private readonly fetcher: RadFetcher;
  // The counts of a fetcher that keeps none
  private readonly counts: RadRequests;
  private readonly cache?: LodChunkCache;
  // What the cache and the workers know the file by
  private readonly key: unknown;
  private readonly id = nextId++;
  // The palette of a file with clustered SH, once chunk 0 is decoded, by SH codec
  private readonly palettes = new Map<string, ShPalette>();
  private readonly reading = new Map<string, Promise<void>>();
  // The longest a decode may take on a worker, in milliseconds
  private readonly timeoutMs: number;
  // Chunks whose last decode failed: a second failure is the file's
  private readonly undecoded = new Set<number>();

  /** Use RadSource.open, which reads the header and checks the file. */
  constructor(
    fetcher: RadFetcher,
    header: RadHeader,
    key: unknown,
    cache?: LodChunkCache,
    counts = makeRequests(),
    timeoutMs = TIMEOUT_MS,
  ) {
    this.fetcher = fetcher;
    this.header = header;
    this.count = header.count;
    this.chunks = header.chunks.length;
    this.key = key;
    this.cache = cache;
    this.counts = counts;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Opens a RAD file with a LoD tree: reads its header, the first 64 KB and
   * more until it is whole. It rejects for a file without a LoD tree, for one
   * of several chunks that are not of 65,536 splats, for a file whose chunks
   * are inside it on a server that ignores Range, which would send the whole
   * file for each, and for a header of chunk files given as a Blob or bytes,
   * which do not reach them.
   *
   * @param source A URL; a fetcher of the app's own; a Blob, such as a File,
   *   which is read a range at a time; or the file's bytes.
   */
  static async open(
    source: string | URL | RadFetcher | Blob | Uint8Array | ArrayBuffer,
    {
      cache,
      request,
      urlModifier,
      timeoutMs = TIMEOUT_MS,
      signal,
    }: RadSourceOptions = {},
  ): Promise<RadSource> {
    const url =
      typeof source === "string" || source instanceof URL
        ? typeof location !== "undefined"
          ? new URL(source, location.href).href
          : String(source)
        : undefined;
    const fetcher = url
      ? new UrlFetcher(url, request ?? {}, { timeoutMs, urlModifier })
      : source instanceof Blob
        ? new BlobFetcher(source)
        : source instanceof ArrayBuffer
          ? new BytesFetcher(new Uint8Array(source))
          : source instanceof Uint8Array
            ? new BytesFetcher(source)
            : (source as RadFetcher);
    // What the cache knows the file by. A file at hand needs no cache.
    const key =
      url ??
      (fetcher instanceof BlobFetcher || fetcher instanceof BytesFetcher
        ? undefined
        : fetcher);
    const counts = makeRequests();
    for (const bytes of HEADER_READS) {
      const head = await counted(fetcher, counts, "ranges", signal, () =>
        fetcher.fetchRange(0, bytes, { signal }),
      );
      const header = RadFile.readHeader(head);
      if (header) {
        if ((header.meta.lodTree ?? header.meta.lod_tree) !== true) {
          throw new Error("RadSource.open: the file has no LoD tree");
        }
        if (header.chunkSize !== LodFormats.CHUNK && header.chunks.length > 1) {
          throw new Error(
            `RadSource.open: chunks of ${header.chunkSize} splats, where paging needs ${LodFormats.CHUNK}`,
          );
        }
        if (
          (fetcher instanceof BlobFetcher || fetcher instanceof BytesFetcher) &&
          header.chunks.some(({ filename }) => filename)
        ) {
          throw new Error(
            "RadSource.open: the file is a header whose chunks are in files beside it, which its bytes alone do not reach. Open it by its address, or through a RadFetcher that fetches the chunk files",
          );
        }
        if (
          fetcher instanceof UrlFetcher &&
          fetcher.ignoresRange &&
          header.chunks.some(({ filename }) => !filename)
        ) {
          throw new Error(
            "RadSource.open: the server ignores Range requests, which a file read a chunk at a time needs. Host the file where Range is honored, write it as a header and a file per chunk (spark-build-lod --chunked), or load it whole with loadLodSplats",
          );
        }
        return new RadSource(
          fetcher,
          header,
          key,
          key === undefined ? undefined : cache,
          counts,
          timeoutMs,
        );
      }
      if (head.byteLength < bytes) {
        break;
      }
    }
    throw new Error("RadSource.open: no RAD header in the file's first bytes");
  }

  /** Counts of the fetches so far. */
  get requests(): Readonly<RadRequests> {
    return this.fetcher.requests ?? this.counts;
  }

  private fetch(
    kind: "ranges" | "files",
    signal: AbortSignal | undefined,
    run: () => Promise<Uint8Array<ArrayBuffer>>,
  ) {
    return counted(this.fetcher, this.counts, kind, signal, run);
  }

  /**
   * Fetches a chunk's bytes as the file stores them, from the cache when it has
   * them: the chunk's range of the file, or its own file. A chunk that did not
   * decode when it was last loaded is read past every cache, the browser's too.
   */
  async fetchChunk(
    chunk: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const range = this.header.chunks[chunk];
    if (!range) {
      throw fatal(new Error(`RadSource: no chunk ${chunk} of ${this.chunks}`));
    }
    const { filename } = range;
    const reload = this.undecoded.has(chunk);
    const cached = reload ? undefined : this.cache?.get(this.key, chunk);
    // Bytes of another size are those of another file that was at this address
    if (cached && (filename || cached.byteLength === range.bytes)) {
      return cached;
    }
    const bytes = await (filename
      ? this.fetch("files", signal, () =>
          this.fetcher.fetchFile(filename, { signal, reload }),
        )
      : this.fetch("ranges", signal, () =>
          this.fetcher.fetchRange(
            this.header.chunksStart + range.offset,
            range.bytes,
            { signal, reload },
          ),
        ));
    if (!filename && bytes.byteLength !== range.bytes) {
      // The file is shorter than its header says, at every try
      throw fatal(
        new Error(
          `RadSource: chunk ${chunk} came as ${bytes.byteLength} bytes of ${range.bytes}`,
        ),
      );
    }
    this.cache?.set(this.key, chunk, bytes);
    return bytes;
  }

  /** Fetches and decodes one chunk, after the file's palette if the chunk needs it. */
  async load(
    chunk: number,
    { signal, format }: LodLoadOptions,
  ): Promise<LodChunk> {
    const { sh } = format;
    const codec = sh ? sh.codec : "";
    // Clustered SH as SH per splat needs the palette, which chunk 0 holds
    if (needsPalette(this.header, chunk, format) && !this.palettes.has(codec)) {
      let reading = this.reading.get(codec);
      if (!reading) {
        // Read once for every chunk that waits for it, under no chunk's
        // signal: one that is no longer wanted does not end the others' read
        reading = this.readPalette(format, NEVER).finally(() =>
          this.reading.delete(codec),
        );
        this.reading.set(codec, reading);
      }
      await until(signal, reading);
    }
    const bytes = await this.fetchChunk(chunk, signal);
    signal.throwIfAborted();
    const decoded = await this.decode(chunk, bytes, format, signal);
    if (!decoded) {
      throw fatal(new Error("RadSource: chunk 0 holds no SH palette"));
    }
    if (decoded.shPalette && !this.palettes.has(codec)) {
      this.palettes.set(codec, decoded.shPalette);
    }
    return { ...decoded, shPalette: this.palettes.get(codec) };
  }

  /** Marks chunks as recently used in the cache, if there is one. */
  touch(chunks: ArrayLike<number>) {
    this.cache?.touch(this.key, chunks);
  }

  private async readPalette(format: LodFormat, signal: AbortSignal) {
    const codec = format.sh ? format.sh.codec : "";
    if (this.palettes.has(codec)) {
      return;
    }
    const root = await this.decode(
      0,
      await this.fetchChunk(0, signal),
      format,
      signal,
    );
    if (root?.shPalette) {
      this.palettes.set(codec, root.shPalette);
    }
  }

  // Decodes a chunk. A worker that was lost says nothing of the chunk, which
  // is tried again. So is a chunk that does not decode, once and from bytes
  // read past the caches, since they may hold a bad copy and a decode can fail
  // for want of memory: at its second failure it is a bad file, which no retry
  // mends.
  private async decode(
    chunk: number,
    bytes: Uint8Array<ArrayBuffer>,
    format: LodFormat,
    signal: AbortSignal,
  ): Promise<LodChunk | undefined> {
    try {
      const decoded = await this.decodeOn(chunk, bytes, format, signal);
      this.undecoded.delete(chunk);
      return decoded;
    } catch (error) {
      if (signal.aborted || error instanceof WorkerLost) {
        throw error;
      }
      if (!this.undecoded.has(chunk)) {
        this.undecoded.add(chunk);
        throw error;
      }
      throw fatal(error);
    }
  }

  // On a worker, which keeps the palettes of the files it decoded for last.
  // One that lacks a chunk's palette says so before it decodes, and is sent
  // the palette with the chunk. A worker that gives no reply within the
  // timeoutMs is taken for lost.
  private async decodeOn(
    chunk: number,
    bytes: Uint8Array<ArrayBuffer>,
    format: LodFormat,
    signal: AbortSignal,
  ): Promise<LodChunk | undefined> {
    const { maxSh, shCodeCount, lodOpacity } = this.header;
    const header = { maxSh, shCodeCount, lodOpacity };
    const codec = format.sh ? format.sh.codec : "";
    const known = this.palettes.get(codec);
    if (!LodWorkers.available) {
      return decodeRadChunk(header, bytes, format, known);
    }
    const paletteKey = `${this.id}:${codec}`;
    for (const withPalette of [false, true]) {
      const reply = await LodWorkers.call(
        "decodeChunk",
        {
          header,
          // A copy, since the call transfers what it is given and the cache keeps its bytes
          bytes: this.cache ? bytes.slice() : bytes,
          format,
          paletteKey,
          palette: withPalette
            ? known!.data.clone().toTransferable()
            : undefined,
          needsPalette: needsPalette(header, chunk, format),
          hasPalette: known !== undefined,
        },
        { signal, timeoutMs: this.timeoutMs },
      );
      if (reply.splats) {
        return {
          splats: ArrayData.fromTransferable(reply.splats),
          lodNodes: ArrayData.fromTransferable(reply.lodNodes) as LodNodesData,
          shPalette:
            reply.shPalette &&
            new ShPalette(ArrayData.fromTransferable(reply.shPalette)),
        };
      }
      if (!known) {
        break;
      }
      bytes = this.cache ? bytes : reply.bytes!;
    }
    return undefined;
  }
}
