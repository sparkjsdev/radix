import { ArrayData } from "../core/ArrayData.js";
import type { CoordinateSystem } from "../core/axes.js";
import { type SplatFormat, type SplatRequestInit, type SplatWriteOptions } from "../core/files.js";
import type { Progress } from "../core/progress.js";
import { type ShTarget } from "../core/sh.js";
import type { LoadedSplats, SplatData, SplatLayout, SplatTarget } from "../core/splats.js";
import { WorkerLease, WorkerPool } from "./WorkerPool.js";
/** Where a call runs: true for the shared pool, false for this thread, or a pool or a lease. */
export type WorkerChoice = boolean | WorkerPool | WorkerLease;
/** A URL, a Blob or a file's bytes. */
export type SplatSource = string | URL | Blob | Uint8Array<ArrayBuffer> | ArrayBuffer;
export declare function workerTarget(worker: WorkerChoice | undefined): WorkerPool | WorkerLease | undefined;
/** Options of loadSplats and loadSplatFile. */
export type LoadSplatsOptions<L extends SplatLayout = "extSplats"> = SplatTarget<L> & {
    /**
     * The name whose extension tells formats apart.
     *
     * @default the URL's or the File's name
     */
    name?: string;
    /**
     * Where the load runs.
     *
     * @default the shared pool where workers are available, else this thread
     */
    worker?: WorkerChoice;
    onProgress?: Progress;
    /**
     * The SH codec, or false to skip SH.
     *
     * @default "ext", or an RDX file's stored codec
     */
    sh?: ShTarget;
    /**
     * The axes SPZ files convert to.
     *
     * @default the axes as stored
     */
    coordinateSystem?: CoordinateSystem;
    /** fetch options for a URL source. */
    request?: SplatRequestInit;
    /** Aborts the download and decode, and rejects the promise. */
    signal?: AbortSignal;
};
/** Loads a splat file as one table, with SH per splat. Bytes given to a worker are transferred. */
export declare function loadSplats<L extends SplatLayout = "extSplats">(source: SplatSource, options?: LoadSplatsOptions<L>): Promise<SplatData<L>>;
/** Loads a splat file, keeping RAD's clustered SH as a palette. */
export declare function loadSplatFile<L extends SplatLayout = "extSplats">(source: SplatSource, options?: LoadSplatsOptions<L>): Promise<LoadedSplats<L>>;
/**
 * Writes splats as a file's bytes. On a worker, their arrays are detached until
 * the promise settles.
 *
 * @param [options.worker] Where the write runs, by default the shared pool
 *   where workers are available, else this thread.
 */
export declare function writeSplats(data: ArrayData, format: SplatFormat, { worker, onProgress, shPalette, ...options }?: SplatWriteOptions & {
    worker?: WorkerChoice;
    onProgress?: Progress;
}): Promise<Uint8Array<ArrayBuffer>>;
