import { ArrayData } from "./ArrayData.js";
import { type BytesInput } from "./compress.js";
import { type Progress } from "./progress.js";
import { ShPalette } from "./sh.js";
import { type LoadedSplats, type SplatLayout, type SplatReadOptions } from "./splats.js";
export declare const RAD_MAGIC = 809779538;
export declare const RAD_CHUNK_MAGIC = 1128546642;
declare function readRad<L extends SplatLayout = "extSplats">(input: BytesInput, { progress, sh, ...target }?: SplatReadOptions<L>): Promise<LoadedSplats<L>>;
/** Reads and writes RAD splat files. */
export declare class RadFile {
    /**
     * Reads a RAD file, or one RADC chunk.
     *
     * @return The splats, and a palette for clustered SH.
     */
    static readonly read: typeof readRad;
    /**
     * Writes a table's splat bundle and LoD tree as one RAD0 file.
     *
     * @param [options.chunkSize=65536] Splats per chunk.
     * @param [options.sh=true] Whether to write the SH bundle.
     * @param [options.radSh="s8"] The SH encoding, where s8 is over each band's
     *   largest value per chunk.
     * @param [options.shPalette] The palette shLabel indexes, written as
     *   clustered SH.
     */
    static readonly write: typeof writeRad;
}
declare function writeRad(data: ArrayData, { chunkSize, sh, radSh, shPalette, progress, }?: {
    chunkSize?: number;
    sh?: boolean;
    radSh?: "s8" | "f16" | "f32";
    shPalette?: ShPalette;
    progress?: Progress;
}): Promise<Uint8Array<ArrayBuffer>>;
export {};
