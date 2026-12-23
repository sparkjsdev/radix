import { CACHE_MEGABYTES, deviceKind } from "./device.js";

// Chunks per file in a key, far above any file's
const CHUNKS_PER_FILE = 2 ** 24;

/**
 * Keeps chunks as they were fetched, still compressed, so a chunk evicted from
 * the GPU is decoded again from memory. Past its budget it drops the least
 * recently used. One cache may serve every source of a page.
 */
export class LodChunkCache {
  /** The budget, in megabytes. */
  readonly megabytes: number;
  private readonly maxBytes: number;
  // From the least recently used to the most
  private readonly chunks = new Map<number, Uint8Array<ArrayBuffer>>();
  private readonly files = new Map<unknown, number>();
  private held = 0;

  /**
   * Makes an empty cache.
   *
   * @param [options.megabytes] The budget: 512 on phones and headsets, 1024 on desktop.
   */
  constructor({ megabytes }: { megabytes?: number } = {}) {
    this.megabytes = megabytes ?? CACHE_MEGABYTES[deviceKind()];
    this.maxBytes = this.megabytes * 2 ** 20;
  }

  /** Bytes in the cache. */
  get bytes(): number {
    return this.held;
  }

  /** Chunks in the cache. */
  get size(): number {
    return this.chunks.size;
  }

  /**
   * Returns a chunk, which marks it used.
   *
   * @param file What the chunk belongs to: a URL, or any value of the source's.
   */
  get(file: unknown, chunk: number): Uint8Array<ArrayBuffer> | undefined {
    const index = this.files.get(file);
    if (index === undefined) {
      return undefined;
    }
    const key = index * CHUNKS_PER_FILE + chunk;
    const bytes = this.chunks.get(key);
    if (bytes) {
      this.chunks.delete(key);
      this.chunks.set(key, bytes);
    }
    return bytes;
  }

  /** Keeps a chunk, and drops the least recently used ones to make room. */
  set(file: unknown, chunk: number, bytes: Uint8Array<ArrayBuffer>) {
    if (bytes.byteLength > this.maxBytes) {
      return;
    }
    let index = this.files.get(file);
    if (index === undefined) {
      index = this.files.size;
      this.files.set(file, index);
    }
    const key = index * CHUNKS_PER_FILE + chunk;
    const old = this.chunks.get(key);
    if (old) {
      this.chunks.delete(key);
      this.held -= old.byteLength;
    }
    this.chunks.set(key, bytes);
    this.held += bytes.byteLength;
    for (const [oldest, dropped] of this.chunks) {
      if (this.held <= this.maxBytes) {
        break;
      }
      this.chunks.delete(oldest);
      this.held -= dropped.byteLength;
    }
  }

  /** Marks chunks used, the last one most recently. */
  touch(file: unknown, chunks: ArrayLike<number>) {
    const index = this.files.get(file);
    if (index === undefined) {
      return;
    }
    const base = index * CHUNKS_PER_FILE;
    const held = this.chunks;
    for (let i = 0; i < chunks.length; i += 1) {
      const key = base + chunks[i];
      const bytes = held.get(key);
      if (bytes) {
        held.delete(key);
        held.set(key, bytes);
      }
    }
  }

  /** Drops every chunk. */
  clear() {
    this.chunks.clear();
    this.held = 0;
  }
}
