import { StorageBufferAttribute, type WebGPURenderer } from "three/webgpu";
import { type ArrayFormat, type ArrayOf } from "../core/formats.js";
import { type TslNode } from "../gpu/tsl.js";
/**
 * A resizable storage buffer of a 32-bit format, on the WebGPU backend only.
 * Growing or swapping keeps its TSL node, so shaders built on it keep working.
 */
export declare class WgpuBuffer<F extends ArrayFormat = ArrayFormat> {
    readonly renderer: WebGPURenderer;
    readonly format: F;
    readonly atomic: boolean;
    /** Whether the buffer holds indirect dispatch arguments. */
    readonly indirect: boolean;
    /** Whether the GPU storage is allocated zeroed, without uploading the CPU array. */
    readonly gpuOnly: boolean;
    /** three's attribute for the buffer, replaced when it grows or swaps. */
    attribute: StorageBufferAttribute;
    node: TslNode;
    /** The size in elements. */
    capacity: number;
    /**
     * Makes the buffer.
     *
     * @param options.renderer The renderer to make it on, with the WebGPU
     *   backend.
     * @param options.format A 32-bit format with 1, 2 or 4 components.
     * @param options.count The size in elements.
     * @param [options.atomic=false] Makes the elements atomic<u32> or
     *   atomic<i32>.
     * @param [options.indirect=false] Holds dispatch arguments, 3 uint32 each.
     * @param [options.gpuOnly=false] Allocates zeroed GPU storage without
     *   uploading the attribute's CPU array.
     * @param [options.label=""] The GPU buffer's name in WebGPU errors and
     *   debuggers.
     */
    constructor({ renderer, format, count, atomic, indirect, gpuOnly, label, }: {
        renderer: WebGPURenderer;
        format: F;
        count: number;
        atomic?: boolean;
        indirect?: boolean;
        gpuOnly?: boolean;
        label?: string;
    });
    get components(): number;
    get byteLength(): number;
    element(index: TslNode): TslNode;
    /** The GPU buffer, made if three has not made it yet. */
    gpuBuffer(): GPUBuffer;
    /**
     * Resizes the buffer.
     *
     * @param count The size in elements.
     * @param [options.keep=false] Copies the old contents over.
     * @return Whether the size changed.
     */
    setCapacity(count: number, { keep }?: {
        keep?: boolean;
    }): boolean;
    /**
     * Grows the buffer to fit count, doubling up to the binding limit.
     *
     * @param count The size needed, in elements.
     * @param [options.keep=false] Copies the old contents over.
     * @return Whether the size changed.
     */
    ensureCapacity(count: number, options?: {
        keep?: boolean;
    }): boolean;
    /** Trades GPU buffers and capacities with a buffer of the same format and kind. */
    swap(other: WgpuBuffer<F>): void;
    /**
     * Writes elements from the CPU.
     *
     * @param [offset=0] The first element to write.
     */
    upload(data: ArrayOf<F>, offset?: number): void;
    /**
     * Zeroes elements.
     *
     * @param [offset=0] The first element.
     * @param [count=capacity-offset] The elements to zero.
     */
    clear(offset?: number, count?: number): void;
    /**
     * Copies elements on the GPU from a buffer of the same format.
     *
     * @param [options.srcStart=0] The first element to read.
     * @param [options.dstStart=0] The first element to write.
     * @param [options.count=src.capacity-srcStart] The elements to copy.
     */
    copyFrom(src: WgpuBuffer<F>, { srcStart, dstStart, count, }?: {
        srcStart?: number;
        dstStart?: number;
        count?: number;
    }): void;
    /**
     * Reads elements back from the GPU.
     *
     * @param [offset=0] The first element.
     * @param [count=capacity-offset] The elements to read.
     */
    read(offset?: number, count?: number): Promise<ArrayOf<F>>;
    dispose(): void;
    private release;
    private checkSize;
    private makeAttribute;
    private copyBuffer;
    private backend;
}
