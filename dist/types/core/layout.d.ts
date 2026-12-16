/** A rectangle of texels in one layer. */
export interface TexelSpan {
    x: number;
    y: number;
    layer: number;
    /** The width, in texels. */
    width: number;
    /** The height, in rows. */
    rows: number;
    /** Texels from the start of the range. */
    offset: number;
}
/** A rectangle of texels copied between two layouts. */
export interface CopySpan {
    src: {
        x: number;
        y: number;
        layer: number;
    };
    dst: {
        x: number;
        y: number;
        layer: number;
    };
    /** The width, in texels. */
    width: number;
    /** The height, in rows. */
    rows: number;
}
/**
 * Maps elements to texels of a 2D array texture.
 *
 * Texel t is at x = t & 1023, y = (t >> 10) & (height - 1) and layer = t >> (10
 * + yBits).
 */
export declare class TextureLayout {
    /** Texels per row. */
    static readonly WIDTH = 1024;
    /** The most elements per texel. */
    static readonly MAX_PACKING = 4;
    /** Elements that fill whole rows at every packing. */
    static readonly ROW_ELEMENTS: number;
    /** The largest height, in rows. */
    static readonly MAX_HEIGHT = 4096;
    /**
     * Every WebGL2 device allows this many. createRenderer raises WebGPU's
     * default of 256.
     */
    static readonly MAX_LAYERS = 512;
    /** Texels per row. */
    readonly width: number;
    /** Rows per layer. */
    readonly height: number;
    readonly layers: number;
    /** The base-2 log of width. */
    readonly xBits: number;
    /** The base-2 log of height. */
    readonly yBits: number;
    readonly texels: number;
    private constructor();
    /** Returns the layout for a number of texels, throwing when they do not fit. */
    static for(texels: number): TextureLayout;
    /** Rounds a capacity up to whole rows at every packing, a multiple of 4096. */
    static alignCapacity(count: number): number;
    /** Covers a range of texels with the fewest rectangles. */
    spans(start: number, count: number): TexelSpan[];
    /** Splits a copy between two layouts into rectangles. */
    static copySpans(src: TextureLayout, srcStart: number, dst: TextureLayout, dstStart: number, count: number): CopySpan[];
}
