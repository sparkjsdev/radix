import { type TslNode } from "./tsl.js";
/** The TSL twin of SortKeys, taking the key width of 16, 24 or 32 as a node. */
export declare class GpuSortKeys {
    /** The invalid key of a width, all ones. */
    static invalid(bits: TslNode): TslNode;
    /**
     * The key of a distance. Non-finite distances give the invalid key.
     *
     * @param distance A distance of 0 or more.
     */
    static compute(distance: TslNode, bits: TslNode): TslNode;
    /** A key as an RGBA8 texel of SortKeys.KEYS, each byte as byte / 255. */
    static pack(key: TslNode): TslNode;
    /** The key of an RGBA8 texel, each byte read as round(v * 255). */
    static unpack(rgba: TslNode): TslNode;
}
