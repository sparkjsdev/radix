import type { WebGPURenderer } from "three/webgpu";
import { type TslNode } from "../gpu/tsl.js";
import { WgpuBuffer } from "./WgpuBuffer.js";
import { type ScanTier } from "./workgroupScan.js";
/**
 * Stream compaction of key(i) over the first n indices, in input order, on the
 * WebGPU backend only.
 */
export declare class WgpuCompact {
    readonly renderer: WebGPURenderer;
    readonly tier: ScanTier;
    /** The keys that are not invalid, at the front in input order. */
    readonly keys: WgpuBuffer<"uint32">;
    /** The index of each key in keys. */
    readonly values: WgpuBuffer<"uint32">;
    /** Element 0 holds the count that the latest compact wrote. */
    readonly count: WgpuBuffer<"uint32">;
    /**
     * The key to drop, a uint uniform.
     *
     * @default 0xffffffff
     */
    readonly invalid: any;
    private blockOffsets;
    private n;
    private numBlocks;
    private kernels;
    /**
     * Builds the kernels.
     *
     * @param options.key The key of an index, in TSL.
     * @param [options.tier="auto"] The scan tier, where "auto" picks "subgroup"
     *   if the device has subgroups.
     */
    constructor({ renderer, key, tier, }: {
        renderer: WebGPURenderer;
        key: (index: TslNode) => TslNode;
        tier?: ScanTier | "auto";
    });
    /** Compacts the first n indices. */
    compact(n: number): void;
    dispose(): void;
}
