import { type SortKeyBits } from "../core/sort.js";
import { type WorkerChoice } from "./splatFiles.js";
/** The result of sortSplatKeys. */
export interface SortedSplats {
    /** Splat indices back to front, of which the first visible have valid keys. */
    ordering: Uint32Array<ArrayBuffer>;
    /** The count of splats with valid keys. */
    visible: number;
    /** The keys, back from the worker for reuse. */
    keys: Uint32Array<ArrayBuffer>;
}
/**
 * Sorts splat keys back to front on a worker or on this thread.
 *
 * @param keys The splats' sort keys. They are transferred.
 * @param [options.ordering] The previous result's ordering, reused when it
 *   holds a whole capacity.
 * @param [options.worker] Where the sort runs, by default the shared pool where
 *   workers are available, else this thread.
 */
export declare function sortSplatKeys(keys: Uint32Array<ArrayBuffer>, { bits, ordering, worker, }: {
    bits: SortKeyBits;
    ordering?: Uint32Array<ArrayBuffer>;
    worker?: WorkerChoice;
}): Promise<SortedSplats>;
