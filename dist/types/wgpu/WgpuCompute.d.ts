import type { IndirectStorageBufferAttribute, WebGPURenderer } from "three/webgpu";
import { type TslNode } from "../gpu/tsl.js";
import { scanTier, threadRank, workgroupExclusiveScan } from "./workgroupScan.js";
/** The builtins a WgpuCompute body gets. */
export interface ComputeIds {
    globalId: TslNode;
    localId: TslNode;
    workgroupId: TslNode;
    numWorkgroups: TslNode;
    /** The linear thread index, which stays linear when three splits a large dispatch into rows. */
    index: TslNode;
}
/** A thread count, workgroups per dimension, or an indirect buffer of 3 uint32 workgroup counts. */
export type DispatchSize = number | [number, number?, number?] | IndirectStorageBufferAttribute;
export declare function requireWebGPU(renderer: WebGPURenderer, what: string): void;
/**
 * A compute kernel built from a TSL body, on the WebGPU backend only. The body
 * checks its own bounds.
 */
export declare class WgpuCompute {
    /** The threads in a workgroup of the scan helpers. */
    static readonly SCAN_WORKGROUP = 256;
    /**
     * Picks the scan tier for a device.
     *
     * @param [tier="auto"] The tier, where "auto" picks "subgroup" if the device
     *   has subgroups.
     */
    static readonly scanTier: typeof scanTier;
    /** Each thread's rank in scan order, which in the subgroup tier can differ from its local id. */
    static readonly threadRank: typeof threadRank;
    /**
     * An exclusive prefix sum of one uint per thread across the workgroup, in
     * rank order.
     *
     * @param scratch A workgroup array of SCAN_WORKGROUP uints, reusable after
     *   the call.
     * @param rank The thread's rank from threadRank.
     * @return The thread's exclusive sum and the workgroup's total.
     */
    static readonly workgroupExclusiveScan: typeof workgroupExclusiveScan;
    /** The threads per workgroup in x, y and z. */
    readonly workgroupSize: [number, number, number];
    private computeNode;
    /**
     * Builds the kernel.
     *
     * @param [options.workgroupSize=[64]] The threads per workgroup, in 1 to 3
     *   dimensions.
     * @param options.body Writes the kernel in TSL, given the builtins.
     * @param [options.label] The kernel's name in GPU profilers.
     */
    constructor({ workgroupSize, body, label, }: {
        workgroupSize?: [number] | [number, number] | [number, number, number];
        body: (ids: ComputeIds) => void;
        label?: string;
    });
    /** Runs the kernel now. */
    dispatch(renderer: WebGPURenderer, size: DispatchSize): void;
    /** Sets the dispatch size, called by WgpuComputeBatch before it dispatches. */
    prepare(size: DispatchSize): TslNode;
    dispose(): void;
}
/**
 * Dispatches kernels in order, in as few compute passes as possible. A uniform
 * holds one value per pass, so set uniforms before add and keep them until
 * submit.
 */
export declare class WgpuComputeBatch {
    readonly renderer: WebGPURenderer;
    private queue;
    constructor(renderer: WebGPURenderer);
    /** Queues a dispatch of a kernel. */
    add(kernel: WgpuCompute, size: DispatchSize): this;
    /**
     * Dispatches the queue and empties it.
     *
     * @param [options.split=false] Dispatches one kernel at a time, so GPU
     *   profilers time each.
     */
    submit({ split }?: {
        split?: boolean;
    }): void;
}
