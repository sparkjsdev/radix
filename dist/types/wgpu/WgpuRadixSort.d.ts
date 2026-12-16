import type { WebGPURenderer } from "three/webgpu";
import type { SortKeyBits } from "../core/sort.js";
import { WgpuBuffer } from "./WgpuBuffer.js";
import { type ScanTier } from "./workgroupScan.js";
/** The keys each thread of a WgpuRadixSort sorts. */
export type RadixKeysPerThread = 8 | 16;
/**
 * A stable LSD radix sort of uint32 keys and values on the WebGPU backend only,
 * in the order of SortKeys.sort.
 */
export declare class WgpuRadixSort {
    readonly renderer: WebGPURenderer;
    readonly tier: ScanTier;
    readonly keysPerThread: RadixKeysPerThread;
    /** The keys per workgroup. */
    readonly blockSize: number;
    /** The keys, sorted in place. */
    readonly keys: WgpuBuffer<"uint32">;
    /** The values, sorted in place with their keys. */
    readonly values: WgpuBuffer<"uint32">;
    private keysB;
    private valuesB;
    private blockHistograms;
    private digitTotals;
    private count;
    private numBlocks;
    private capacity;
    private maxBlocks;
    private direct?;
    private indirect?;
    /**
     * Builds the sort over the caller's buffers.
     *
     * @param [options.tier="auto"] The scan tier, where "auto" picks "subgroup"
     *   if the device has subgroups.
     * @param [options.keysPerThread=8] The keys each thread sorts.
     */
    constructor({ renderer, keys, values, tier, keysPerThread, }: {
        renderer: WebGPURenderer;
        keys: WgpuBuffer<"uint32">;
        values: WgpuBuffer<"uint32">;
        tier?: ScanTier | "auto";
        keysPerThread?: RadixKeysPerThread;
    });
    /** Grows the scratch buffers to the capacity of keys and values. */
    ensureCapacity(): void;
    /**
     * Sorts the first count keys and their values in place, ascending and stable.
     *
     * @param [options.bits=32] The key width. Keys must be below 2^bits.
     */
    sort(count: number, { bits }?: {
        bits?: SortKeyBits;
    }): void;
    /**
     * Sorts keys and values in place, with the count read on the GPU.
     *
     * @param countBuffer Element 0 holds the count, at most the capacity.
     * @param [options.bits=32] The key width. Keys must be below 2^bits.
     */
    sortIndirect(countBuffer: WgpuBuffer<"uint32">, { bits }?: {
        bits?: SortKeyBits;
    }): void;
    dispose(): void;
    private run;
    private blocksFor;
    private makeKernels;
    private makeIndirectKernels;
    private makeHistogram;
    private makeScanBlocks;
    private makeScatter;
}
