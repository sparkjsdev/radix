import { ArrayData } from "./ArrayData.js";
import { type CoordinateSystem } from "./axes.js";
import { type BytesInput } from "./compress.js";
import { type Progress } from "./progress.js";
import { type LoadedSplats, type SplatLayout, type SplatReadOptions } from "./splats.js";
export declare const SPZ_MAGIC = 1347635022;
/** The options of SpzFile.write. */
export interface SpzWriteOptions {
    /**
     * The version, where 2 and 3 use the gzip container and 4 SPZ 4's.
     *
     * @default 3
     */
    version?: 2 | 3 | 4;
    /**
     * Fraction bits of the 24-bit fixed-point centers.
     *
     * @default 12
     */
    fractionalBits?: number;
    /**
     * The file's antialiasing flag.
     *
     * @default true
     */
    antialiased?: boolean;
    /**
     * Whether to write the SH bundle.
     *
     * @default true
     */
    sh?: boolean;
    /**
     * The system to record in version 4. The data is not converted.
     *
     * @default meta.coordinateSystem
     */
    coordinateSystem?: CoordinateSystem;
    /**
     * Node's zstd level for version 4, from 1 to 22.
     *
     * @default 12
     */
    zstdLevel?: number;
    progress?: Progress;
}
/** An extension record of an SPZ file. */
export interface SpzExtension {
    type: number;
    data: Uint8Array<ArrayBuffer>;
}
/** An SPZ file's header and byte columns, before decoding. */
export interface SpzUnpacked {
    /** The container, where ngsp is SPZ 4's. */
    container: "gzip" | "ngsp";
    version: number;
    count: number;
    /** The SH degree, from 0 to 4. */
    shDegree: number;
    /** Fraction bits of the 24-bit fixed-point centers. */
    fractionalBits: number;
    /** The header's flags byte, as stored. */
    flags: number;
    /** The centers, 9 bytes per splat, or 6 in version 1. */
    centers: Uint8Array<ArrayBuffer>;
    /** The opacities, 1 byte per splat. */
    alphas: Uint8Array<ArrayBuffer>;
    /** The colors, 3 bytes per splat. */
    colors: Uint8Array<ArrayBuffer>;
    /** The scales, 3 bytes per splat. */
    scales: Uint8Array<ArrayBuffer>;
    /** The rotations, 4 bytes per splat from version 3, or 3 before. */
    rotations: Uint8Array<ArrayBuffer>;
    /** The SH, 3 bytes per coefficient, or undefined at degree 0 or with sh: false. */
    sh?: Uint8Array<ArrayBuffer>;
    /** The extension records, in file order. */
    extensions: SpzExtension[];
}
declare function unpackSpz(input: BytesInput, { sh }?: {
    sh?: boolean;
}): Promise<SpzUnpacked>;
declare function readSpz<L extends SplatLayout = "extSplats">(input: BytesInput, { progress, sh: shTarget, coordinateSystem, ...target }?: SplatReadOptions<L>): Promise<LoadedSplats<L>>;
declare function writeSpz(data: ArrayData, { version, fractionalBits, antialiased, sh, coordinateSystem, zstdLevel, progress, }?: SpzWriteOptions): Promise<Uint8Array<ArrayBuffer>>;
/** Reads and writes SPZ files, with SH up to degree 4. */
export declare class SpzFile {
    /** Reads versions 1 to 4 in the gzip container, and SPZ 4. */
    static readonly read: typeof readSpz;
    /** Writes a table's splat bundle, in any layout. */
    static readonly write: typeof writeSpz;
    /**
     * Reads the header and byte columns without decoding them.
     *
     * @param [options.sh=true] Whether to read the SH.
     */
    static readonly unpack: typeof unpackSpz;
}
export {};
