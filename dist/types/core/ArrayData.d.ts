import { type BundleDef, type Schema } from "./bundles.js";
import { type ArrayFormat, type ArrayOf, type TypedArray } from "./formats.js";
/** A typed-array column of capacity * components scalars. */
export type ArrayChannel<F extends ArrayFormat = ArrayFormat> = F extends ArrayFormat ? {
    format: F;
    data: ArrayOf<F>;
} : never;
/** A bundle of an ArrayData. */
export interface ArrayBundle<D extends BundleDef = BundleDef> {
    def: D;
    channels: {
        [K in keyof D["channels"]]: ArrayChannel<D["channels"][K]>;
    };
    meta: Record<string, unknown>;
}
/** The bundles of an ArrayData, by name. */
export type ArrayBundles<S extends Schema> = {
    [K in keyof S]: ArrayBundle<S[K]>;
};
/** An ArrayData as a plain object, for postMessage. */
export interface TransferableArrayData {
    count: number;
    capacity: number;
    meta: Record<string, unknown>;
    bundles: Record<string, {
        def: BundleDef;
        meta: Record<string, unknown>;
        channels: Record<string, TypedArray>;
    }>;
}
/**
 * A table of elements, stored as typed-array channels in named bundles.
 *
 * Every bundle has count valid rows out of capacity.
 */
export declare class ArrayData<S extends Schema = Schema> {
    /** The bundle of element index lists, such as draw orders and subsets. */
    static readonly INDICES: BundleDef<{
        readonly index: "uint32";
    }>;
    /** The number of valid rows. */
    count: number;
    /** The number of allocated rows. */
    capacity: number;
    bundles: ArrayBundles<S>;
    /** The table's own metadata, which RDX files save. */
    meta: Record<string, unknown>;
    /**
     * Makes a table.
     *
     * @param [options.count=0] The number of valid rows.
     * @param [options.capacity=TextureLayout.alignCapacity(count)] The number of
     *   allocated rows.
     * @param [options.meta={}] The table's metadata.
     */
    constructor({ bundles, count, capacity, meta, }?: {
        bundles?: S;
        count?: number;
        capacity?: number;
        meta?: Record<string, unknown>;
    });
    /**
     * Adds a bundle.
     *
     * @param [init.data] Arrays by channel name. Arrays that hold capacity
     *   elements are used as given, and shorter ones are copied.
     * @return This table, typed with the new bundle.
     */
    addBundle<N extends string, D extends BundleDef>(name: N, def: D, init?: {
        data?: Partial<Record<keyof D["channels"], TypedArray>>;
        meta?: Record<string, unknown>;
    }): ArrayData<S & Record<N, D>>;
    /**
     * Removes a bundle.
     *
     * @return Whether the bundle was there.
     */
    removeBundle(name: string): boolean;
    /**
     * Resizes every channel, keeping its contents, and clamps count.
     *
     * @return Whether the capacity changed.
     */
    setCapacity(capacity: number): boolean;
    /**
     * Grows every channel to hold a number of rows, at least doubling.
     *
     * @return Whether it grew.
     */
    ensureCapacity(capacity: number): boolean;
    /**
     * Copies rows of another table, growing this one as needed.
     *
     * @param [options.bundles] The bundles to copy. By default every bundle both
     *   tables have.
     * @param [options.srcStart=0] The first row to copy.
     * @param [options.dstStart=0] The row to copy to.
     * @param [options.count=src.count - srcStart] The number of rows.
     */
    copyFrom(src: ArrayData, { bundles, srcStart, dstStart, count, }?: {
        bundles?: string[];
        srcStart?: number;
        dstStart?: number;
        count?: number;
    }): void;
    /** Makes a deep copy. */
    clone(): ArrayData<S>;
    /** Swaps contents with another table, for double buffering. */
    swap(other: ArrayData<S>): void;
    /**
     * Returns the table as a plain object holding the same arrays. Once
     * postMessage transfers them, this table is unusable until
     * setFromTransferable.
     */
    toTransferable(): TransferableArrayData;
    /**
     * Takes over a plain object in place, keeping the bundle and channel objects
     * whose names and formats match.
     */
    setFromTransferable(t: TransferableArrayData): this;
    /** Makes a table from a plain object. */
    static fromTransferable(t: TransferableArrayData): ArrayData;
    /** Collects the ArrayBuffers inside any value, for postMessage's transfer list. */
    static transferables(value: unknown): ArrayBuffer[];
    private get anyBundles();
}
