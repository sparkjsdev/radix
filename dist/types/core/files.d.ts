import type { ArrayData } from "./ArrayData.js";
import type { CoordinateSystem } from "./axes.js";
import { type Progress } from "./progress.js";
import { type ShPalette, type ShTarget } from "./sh.js";
import { type LoadedSplats, type SplatLayout, type SplatReadOptions } from "./splats.js";
/** The splat file formats that Radix reads and writes. */
export type SplatFormat = "ply" | "compressed-ply" | "spz" | "rad" | "rdx";
/**
 * fetch options for a splat file's URL. The load's own signal aborts it.
 */
export type SplatRequestInit = Omit<RequestInit, "signal" | "body" | "window" | "method">;
/** Read options, plus a name whose extension tells formats apart when the first bytes do not. */
export type SplatLoadOptions<L extends SplatLayout = "extSplats"> = SplatReadOptions<L> & {
    name?: string;
};
/** The options of every writer, each format reading its own. */
export interface SplatWriteOptions {
    /**
     * Whether PLY writes ext splats' normals, roughness and metallic.
     *
     * @default false
     */
    pbr?: boolean;
    /**
     * Whether PLY writes zero normals for tools that expect them.
     *
     * @default false
     */
    compatibility?: boolean;
    /**
     * Whether compressed PLY writes the splats in Morton order of their centers.
     *
     * @default true
     */
    sort?: boolean;
    /**
     * The SPZ version, where 2 and 3 use the gzip container and 4 SPZ 4's.
     *
     * @default 3
     */
    version?: 2 | 3 | 4;
    /**
     * The system SPZ 4 records. The data is not converted.
     *
     * @default meta.coordinateSystem
     */
    coordinateSystem?: CoordinateSystem;
    /**
     * Node's zstd level for SPZ 4, from 1 to 22.
     *
     * @default 12
     */
    zstdLevel?: number;
    /**
     * Fraction bits of SPZ's 24-bit fixed-point centers.
     *
     * @default 12
     */
    fractionalBits?: number;
    /**
     * SPZ's antialiasing flag.
     *
     * @default true
     */
    antialiased?: boolean;
    /**
     * Splats per chunk in RAD and RDX, a multiple of 4096 for RDX.
     *
     * @default 65536
     */
    chunkSize?: number;
    /**
     * Whether PLY, compressed PLY, SPZ and RAD write the SH bundle.
     *
     * @default true
     */
    sh?: boolean;
    /**
     * RAD's SH encoding, where s8 is over each band's largest value per chunk.
     *
     * @default "s8"
     */
    radSh?: "s8" | "f16" | "f32";
    /** The palette shLabel indexes, which RAD writes as clustered SH and the others per splat. */
    shPalette?: ShPalette;
}
/** Reads and writes every splat format on the current thread. */
export declare class SplatFiles {
    /**
     * Detects a file's format from its first bytes, else its name's extension.
     *
     * @param [name=""] The file's name or URL.
     * @return The format, where compressed PLY is "ply".
     */
    static detectFormat(bytes: Uint8Array, name?: string): SplatFormat;
    /**
     * Reads a file in any format.
     *
     * @return The splats, and a palette for RAD's clustered SH.
     */
    static decode<L extends SplatLayout = "extSplats">(bytes: Uint8Array<ArrayBuffer>, { name, progress, layout, encoding, sh, coordinateSystem, }?: SplatLoadOptions<L>): Promise<LoadedSplats<L>>;
    /**
     * Keeps, drops or converts a table's SH, recording a dropped degree in
     * meta.ignoredShDegree.
     *
     * @param sh The codec to convert to, false to drop the SH, or undefined to
     *   keep it.
     * @return The table, or a converted one.
     */
    static withSh<D>(data: D, sh: ShTarget | undefined): D;
    /**
     * Writes a table in any format: its splats and SH, with the LoD tree for
     * RAD, or every serialized bundle for RDX.
     */
    static encode(data: ArrayData, format: SplatFormat, options?: SplatWriteOptions & {
        progress?: Progress;
    }): Promise<Uint8Array<ArrayBuffer>>;
    /**
     * Downloads and decodes a file.
     *
     * @param [options.progress] Reports progress, the download being the first
     *   40%.
     * @return The splats, and a palette for RAD's clustered SH.
     */
    static fetch<L extends SplatLayout = "extSplats">(url: string, { init, progress, ...target }?: SplatReadOptions<L> & {
        init?: RequestInit;
    }): Promise<LoadedSplats<L>>;
}
