import type { Schema } from "../core/bundles.js";
import type { GpuArrays } from "../gpu/GpuArrays.js";
import { type ArrayWriter, type WriteItem, type WriterOutput, type WriterOutputs } from "../gpu/GpuArrayWriter.js";
import { type TslNode } from "../gpu/tsl.js";
import { WgpuCompute } from "./WgpuCompute.js";
/**
 * The compute version of GpuArrayWriter, on the WebGPU backend only. write must
 * not read the arrays it writes.
 */
export declare class WgpuArrayWriter<O extends Schema = Schema> implements ArrayWriter<O, true> {
    static readonly MAX_CHANNELS = 4;
    readonly outputs: O;
    /** The elements per texel of every output. */
    readonly packing: number;
    readonly channels: WriterOutput[];
    /** Whether it writes from compute into arrays made with storage: true, always true. */
    readonly storage = true;
    /** Runs writes of this kind, called by GpuArrays.write and writeBatch. */
    readonly run: typeof runComputeWriters;
    readonly kernel: WgpuCompute;
    private stores;
    private range;
    /**
     * Builds the writer's kernel.
     *
     * @param options.write Assigns one texel per output channel, given the
     *   element index.
     * @param [options.workgroupSize=64] The threads per workgroup.
     * @param [options.label] The kernel's name in GPU profilers, by default made
     *   from the channel names.
     */
    constructor({ outputs, write, workgroupSize, label, }: {
        outputs: O;
        write: (index: TslNode, out: WriterOutputs<O>) => void;
        workgroupSize?: number;
        label?: string;
    });
    /**
     * Binds the arrays and sets the range, called before each dispatch.
     *
     * @param start The first texel.
     * @param end The texel after the last.
     * @param first The element index of the first texel.
     */
    prepare(arrays: GpuArrays<Schema, true>, start: number, end: number, first: number): void;
    dispose(): void;
}
export declare function runComputeWriters(arrays: GpuArrays, items: WriteItem[]): void;
