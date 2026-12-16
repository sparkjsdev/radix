import type { BundleDef } from "../core/bundles.js";
import { type GpuArrays } from "./GpuArrays.js";
import { type TslNode } from "./tsl.js";
/** TSL reads of one bundle, bound to any GpuArrays without rebuilding the shader. */
export declare class GpuArrayReader<D extends BundleDef = BundleDef> {
    readonly def: D;
    /** A uint uniform, past which load() reads zero. */
    readonly count: TslNode;
    private yBits;
    private yMask;
    private channels;
    /** Builds the reads of a bundle, bound to nothing. */
    constructor(def: D);
    /**
     * Reads a bundle of arrays from now on. Rebind after the arrays' count or
     * capacity changes.
     *
     * @param [arrays] The arrays, or none to read zero.
     */
    bind(arrays?: GpuArrays, name?: string): this;
    /** Reads an element, typed by the channel's format, or zero past count. */
    load(channel: keyof D["channels"] & string, index: TslNode): TslNode;
    /** Reads an element without a bounds check. */
    fetch(channel: keyof D["channels"] & string, index: TslNode): TslNode;
    private channel;
}
