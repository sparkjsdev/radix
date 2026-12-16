import type { BundleDef, Schema } from "../core/bundles.js";
import { type GpuArrays } from "../gpu/GpuArrays.js";
import { type TslNode } from "../gpu/tsl.js";
/**
 * Writes elements at any index from a compute kernel into one bundle of storage
 * arrays, on the WebGPU backend only. A kernel using it sets arrays.count
 * itself.
 */
export declare class WgpuArrayStore<D extends BundleDef = BundleDef> {
    readonly def: D;
    private yBits;
    private yMask;
    private channels;
    /** Builds the store's shader code from a bundle definition. */
    constructor(def: D);
    /**
     * Points the store at a bundle of arrays. Call it again after the arrays are
     * resized or swapped.
     *
     * @param name The bundle's name.
     */
    bind(arrays: GpuArrays<Schema, true>, name: string): this;
    /**
     * Stores one element of an unpacked bundle.
     *
     * @param index The element's index, a TSL uint.
     */
    store(channel: keyof D["channels"] & string, index: TslNode, value: TslNode): void;
    /**
     * Stores a whole texel of a bundle.
     *
     * @param texel The texel's index, a TSL uint.
     * @param value A value of the texel format, so packing 2 of "uint32x2" takes
     *   a uvec4.
     */
    storeTexel(channel: keyof D["channels"] & string, texel: TslNode, value: TslNode): void;
}
