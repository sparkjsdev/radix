import type { LodChunk, LodFormat } from "./core/LodFormat.js";

/** What a pager gives a LodSource with each chunk it asks for. */
export interface LodLoadOptions {
  /**
   * Aborted when the chunk is no longer wanted. The load then rejects, or its
   * result is dropped.
   */
  signal: AbortSignal;
  /**
   * What the pager's pool stores. A chunk in another layout or SH form is
   * converted on the main thread.
   */
  format: LodFormat;
}

/**
 * A supplier of one streamed tree's chunks, 65,536 nodes each: chunk c holds
 * nodes c * 65536 on, and chunk 0 the root. RadSource reads RAD files, and an
 * app writes its own to fetch elsewhere or to read from memory.
 */
export interface LodSource {
  /** The number of nodes in the tree. */
  readonly count: number;
  /** The number of chunks. The last one may have fewer nodes. */
  readonly chunks: number;
  /**
   * Loads one chunk. A pager calls it for the chunks its views need most, a few at a time.
   *
   * - When a load rejects or throws, the pager tries it again after a wait.
   * - When the error's `fatal` is true, the load failed for good, as for a file that is missing or
   *   does not decode. The pager then leaves that chunk out and goes on with the others.
   * - The pager transfers the chunk's lodNodes to its selector's worker, so a source that keeps its
   *   chunks must give a copy of the nodes each time. The pager leaves the splats as they are.
   *
   * @return The chunk, or a promise of it.
   */
  load(chunk: number, options: LodLoadOptions): LodChunk | Promise<LodChunk>;
  /**
   * Called after a cut with the chunks that views need, from the least needed
   * to the most, for a source that keeps a cache.
   */
  touch?(chunks: ArrayLike<number>): void;
}
