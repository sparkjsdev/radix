import { NodeMaterial } from "three/webgpu";
import type { Schema } from "../core/bundles.js";
import { type ArrayFormat } from "../core/formats.js";
import type { GpuArrays } from "./GpuArrays.js";
import { type TslNode } from "./tsl.js";
/** A TSL var per output channel. */
export type WriterOutputs<O extends Schema> = {
    [B in keyof O]: {
        [C in keyof O[B]["channels"]]: TslNode;
    };
};
/** The elements a writer writes. */
export interface WriteRange {
    /**
     * The first element, a multiple of the packing.
     *
     * @default 0
     */
    at?: number;
    /** The elements to write, rounded up to a multiple of the packing. */
    count: number;
    /**
     * The index write() gets for element at.
     *
     * @default 0
     */
    first?: number;
}
/** An output channel of a writer. */
export interface WriterOutput {
    bundle: string;
    channel: string;
    texelFormat: ArrayFormat;
}
/** A writer GpuArrays.write runs, a fragment GpuArrayWriter or a compute WgpuArrayWriter. */
export interface ArrayWriter<O extends Schema = Schema, Storage extends boolean = boolean> {
    readonly outputs: O;
    /** The elements per texel. */
    readonly packing: number;
    /** The channels in output order. */
    readonly channels: WriterOutput[];
    /** Whether it writes from compute, into storage arrays. */
    readonly storage: Storage;
    /**
     * Runs items of writers of this kind. It is one function per kind, so
     * writeBatch groups by it.
     */
    readonly run: (arrays: GpuArrays, items: WriteItem[]) => void;
}
/** A range and its writer. */
export interface WriteItem extends WriteRange {
    writer: ArrayWriter;
}
export declare function writerChannels(outputs: Schema): {
    channels: WriterOutput[];
    packing: number;
};
export declare function writerVars(channels: WriterOutput[]): {
    out: Record<string, Record<string, any>>;
    vars: any[];
};
export declare function writeItemTexels(arrays: GpuArrays, item: WriteItem): {
    start: number;
    end: number;
};
export declare function countWrites(arrays: GpuArrays, items: WriteItem[]): void;
/** Writes bundles from TSL in a fragment pass, a whole texel per call starting at element index. */
export declare class GpuArrayWriter<O extends Schema = Schema> implements ArrayWriter<O, false> {
    static readonly MAX_CHANNELS = 4;
    /** Bytes per texel, with rgba8unorm counted as 8. */
    static readonly MAX_BYTES = 64;
    readonly outputs: O;
    /** The elements per texel. */
    readonly packing: number;
    /** The channels in attachment order. */
    readonly channels: WriterOutput[];
    readonly material: NodeMaterial;
    readonly storage = false;
    readonly run: typeof runWriters;
    /**
     * Builds the fragment pass.
     *
     * @param options.write Assigns each output channel a texel for index.
     * @param [options.label] Names the pipeline in WebGPU errors and debuggers,
     *   by default after the channels.
     */
    constructor({ outputs, write, label, }: {
        outputs: O;
        write: (index: TslNode, out: WriterOutputs<O>) => void;
        label?: string;
    });
    dispose(): void;
}
export declare function runWriters(arrays: GpuArrays, items: WriteItem[]): void;
export declare function widen(texelFormat: ArrayFormat, value: TslNode): TslNode;
