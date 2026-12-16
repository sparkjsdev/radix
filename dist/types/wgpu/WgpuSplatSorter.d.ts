import type { WebGPURenderer } from "three/webgpu";
import { type SortKeyBits } from "../core/sort.js";
import type { GpuArrays } from "../gpu/GpuArrays.js";
import { type TslNode } from "../gpu/tsl.js";
import { WgpuBuffer } from "./WgpuBuffer.js";
/** Sorts projected splats back to front on the GPU, on the WebGPU backend only. */
export declare class WgpuSplatSorter {
    /** The splats per instance of the indirect draw. */
    static readonly QUADS_PER_INSTANCE = 1024;
    readonly renderer: WebGPURenderer;
    /** The sorted splat indices, in draw order. */
    readonly values: WgpuBuffer<"uint32">;
    /** The visible count, as a TSL node. */
    readonly count: TslNode;
    /** The drawIndexedIndirect arguments for the visible splats. */
    readonly indirect: WgpuBuffer<"uint32">;
    private keys;
    private compact;
    private radix;
    private args;
    constructor(renderer: WebGPURenderer);
    /**
     * Sorts the first count splats back to front.
     *
     * @param projected Arrays with a sortKeys bundle.
     */
    sort(projected: GpuArrays, count: number, bits: SortKeyBits): void;
    /** Reads back the visible count of the latest sort. */
    readCount(): Promise<number>;
    dispose(): void;
}
