import { ArrayData, type ArrayBundle } from "./ArrayData.js";
import { type BundleDef } from "./bundles.js";
import type { BundleLike } from "./splats.js";
/** The highest SH band an entry holds. */
export type ShDegree = 1 | 2 | 3 | 4;
/** The name of a built-in SH codec. */
export type ShCodecName = "ext" | "packed";
/** The codec file readers store SH in, or false to skip it. */
export type ShTarget = ShCodecName | false;
/** A built-in SH codec, which turns an entry's coefficients into uint32 words and back. */
export interface ShCodec {
    /** The codec's name, which also names its bundle, <name>Sh, and channels. */
    readonly name: ShCodecName;
    /** Returns the number of uint32 words of an entry. */
    words(degree: ShDegree): number;
    /** Returns the channel suffixes of the per-splat bundle, one per texel. */
    channels(degree: ShDegree): string[];
    /**
     * Encodes an entry.
     *
     * @param coeffs Sh.COEFFICIENTS[degree] * 3 values.
     * @param at The first word.
     */
    encode(coeffs: ArrayLike<number>, degree: ShDegree, out: Uint32Array, at: number): void;
    /**
     * Decodes an entry.
     *
     * @param at The first word.
     * @param out Holds at least Sh.COEFFICIENTS[degree] * 3 values.
     * @return out.
     */
    decode(words: Uint32Array, at: number, degree: ShDegree, out: Float32Array): Float32Array;
}
/** A per-splat SH bundle, as Sh.find returns it. */
export interface FoundSh {
    name: string;
    codec: ShCodecName;
    degree: ShDegree;
}
/**
 * Returns the packed codec's scale byte for a band.
 *
 * @param max The band's largest absolute value.
 */
export declare function encodeShScale(max: number): number;
/**
 * Returns the largest absolute value a packed codec's scale byte stands for.
 *
 * @return The value, 0 for code 0.
 */
export declare function decodeShScale(code: number): number;
/**
 * Spherical harmonics codecs, per-splat bundles and the CPU evaluator, matching
 * GpuSh.
 *
 * Coefficients leave out the DC band and are coefficient-major RGB: value 3k +
 * c is channel c of coefficient k.
 */
export declare class Sh {
    /** RGB coefficients per degree, without the DC band. */
    static readonly COEFFICIENTS: readonly [0, 3, 8, 15, 24];
    static readonly MAX_DEGREE = 4;
    /** The values of a degree-4 entry, so an array of this length fits any degree. */
    static readonly VALUES: number;
    /** The shLabel bundle, which picks a palette entry per splat. */
    static readonly LABEL: BundleDef<{
        readonly label: "uint16";
    }>;
    /** Returns a codec by name, throwing for an unknown one. */
    static codec(name: string): ShCodec;
    /** Returns the texels of an entry. */
    static texels(codec: ShCodecName, degree: ShDegree): number;
    /**
     * Returns the degree of a coefficient count.
     *
     * @param coefficients RGB coefficients past DC, 3, 8, 15 or 24.
     * @return The degree, or undefined for other counts.
     */
    static degreeOf(coefficients: number): ShDegree | undefined;
    /** Returns the name of a codec's per-splat bundle. */
    static bundleName(codec: ShCodecName): string;
    /** Defines a codec's per-splat bundle. */
    static bundle(codec: ShCodecName, degree: ShDegree): BundleDef;
    /** Adds an empty per-splat SH bundle to a table. */
    static add(data: ArrayData, codec: ShCodecName, degree: ShDegree): ArrayBundle;
    /**
     * Finds the per-splat SH bundle by its channel names and formats.
     *
     * @param bundles The bundles of an ArrayData or GpuArrays.
     */
    static find(bundles: Record<string, BundleLike & {
        meta?: Record<string, unknown>;
    }>): FoundSh | undefined;
    /**
     * Adds an SH bundle for a file reader and returns its encoder.
     *
     * @param degree The file's SH degree, from 0 to 4.
     * @param [target="ext"] The codec, or false to skip SH and record the degree
     *   in meta.ignoredShDegree.
     * @return The encoder, or undefined when there is no SH or it is skipped.
     */
    static prepare(data: ArrayData, degree: number, target?: ShTarget): ((i: number, coeffs: ArrayLike<number>) => void) | undefined;
    /**
     * Returns a function that writes splat i's coefficients to a per-splat
     * bundle.
     *
     * @param [found=Sh.find(data.bundles)] The bundle.
     */
    static encoder(data: ArrayData, found?: FoundSh | undefined): (i: number, coeffs: ArrayLike<number>) => void;
    /**
     * Returns a function that reads splat i's coefficients from a per-splat
     * bundle.
     *
     * @param [found=Sh.find(data.bundles)] The bundle.
     * @return The decoder, whose out holds at least COEFFICIENTS[degree] * 3
     *   values.
     */
    static decoder(data: ArrayData, found?: FoundSh | undefined): (i: number, out: Float32Array) => Float32Array;
    /**
     * Returns a table with its SH in another codec, sharing every other bundle's
     * arrays.
     *
     * @param [options.degree] The highest degree to keep. By default the stored
     *   degree.
     * @return data itself when it already is in codec, else a new table.
     */
    static convert(data: ArrayData, codec: ShCodecName, { degree }?: {
        degree?: ShDegree;
    }): ArrayData;
    /**
     * Evaluates the SH color of a direction, which the caller adds to the base
     * color.
     *
     * @param dir A unit vector in object space, from the view to the splat.
     */
    static evaluate(coeffs: ArrayLike<number>, dir: {
        x: number;
        y: number;
        z: number;
    }, degree: number, out?: number[]): number[];
    /**
     * Evaluates the 24 basis functions of bands 1 to 4, with 3DGS signs.
     *
     * @param dir A unit vector.
     * @return out.
     */
    static basis<T extends Float64Array | Float32Array | number[] = Float64Array>(dir: {
        x: number;
        y: number;
        z: number;
    }, out?: T): T;
}
declare const PALETTE: BundleDef<{
    readonly shEntries: "uint32x4";
}>;
/**
 * A table of SH entries that splats pick by shLabel.
 *
 * Entry n starts at texel n * stride of channel shEntries.
 */
export declare class ShPalette {
    /** The bundle of the palette's table, named shPalette. */
    static readonly BUNDLE: BundleDef<{
        readonly shEntries: "uint32x4";
    }>;
    readonly data: ArrayData<{
        shPalette: typeof PALETTE;
    }>;
    /** Wraps a table with an shPalette bundle, throwing for any other. */
    constructor(data: ArrayData);
    /**
     * Returns the default stride, the codec's texels rounded up to a power of
     * two.
     *
     * @return The stride, in texels.
     */
    static strideOf(codec: ShCodecName, degree: ShDegree): number;
    /**
     * Makes an empty palette.
     *
     * @param [options.stride=ShPalette.strideOf(codec, degree)] Texels per entry.
     */
    static create({ codec, degree, size, stride, }: {
        codec: ShCodecName;
        degree: ShDegree;
        size: number;
        stride?: number;
    }): ShPalette;
    /** The palette's codec, degree, size and stride, as stored. */
    get meta(): Record<string, unknown>;
    get codec(): ShCodecName;
    get degree(): ShDegree;
    get size(): number;
    /** Texels per entry. */
    get stride(): number;
    private get words();
    /** Encodes entry n. */
    set(n: number, coeffs: ArrayLike<number>): void;
    /**
     * Decodes entry n.
     *
     * @return out.
     */
    get(n: number, out?: Float32Array): Float32Array;
    /**
     * Returns the same entries in another codec.
     *
     * @param [options.stride=ShPalette.strideOf(codec, this.degree)] Texels per
     *   entry.
     */
    convert(codec: ShCodecName, { stride }?: {
        stride?: number;
    }): ShPalette;
    /**
     * Adds per-splat SH to a table from one label per splat.
     *
     * @param labels The entry of each splat.
     * @param [codec=this.codec] The codec's name.
     * @return data.
     */
    expand(data: ArrayData, labels: ArrayLike<number>, codec?: ShCodecName): ArrayData<import("./bundles.js").Schema>;
    /**
     * Returns a table with per-splat SH in place of its shLabel bundle, sharing
     * every other bundle's arrays.
     *
     * @param [codec=this.codec] The codec's name.
     * @return The new table, or data itself when it has no labels.
     */
    expanded(data: ArrayData, codec?: ShCodecName): ArrayData;
}
export {};
