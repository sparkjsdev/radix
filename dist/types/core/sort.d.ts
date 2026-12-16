/** The width of a sort key, in bits. */
export type SortKeyBits = 16 | 24 | 32;
/** Back-to-front sort keys of splat distances, as the GPU computes them, and their CPU sort. */
export declare class SortKeys {
    /** The lowest float bits 16-bit keys cover, a distance of 2^-32. */
    static readonly KEY16_LO: number;
    /** The highest float bits 16-bit keys cover, just below a distance of 2^32. */
    static readonly KEY16_HI: number;
    /** The bundle projections write sort keys to, read back as a little-endian Uint32Array. */
    static readonly KEYS: import("./bundles.js").BundleDef<{
        readonly key: "unorm8x4";
    }>;
    /** Returns the key of splats that are not drawn, all ones. */
    static invalid(bits: SortKeyBits): number;
    /** Returns the largest valid key. */
    static validMax(bits: SortKeyBits): number;
    /**
     * Computes the key of a distance.
     *
     * @param distance The distance, from 0 up. Non-finite distances give the
     *   invalid key.
     */
    static compute(distance: number, bits: SortKeyBits): number;
    /**
     * Sorts keys stably in ascending order, with invalid keys last.
     *
     * @param [options.ordering=new Uint32Array(TextureLayout.alignCapacity(count))] The array
     *   the indices are written to.
     * @return The ordering, and visible, the number of valid keys.
     */
    static sort<O extends Uint32Array = Uint32Array<ArrayBuffer>>({ keys, count, bits, ordering, }: {
        keys: Uint32Array;
        count: number;
        bits: SortKeyBits;
        ordering?: O;
    }): {
        ordering: O;
        visible: number;
    };
}
