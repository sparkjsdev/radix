import { ArrayData } from "./ArrayData.js";
import { type BytesInput } from "./compress.js";
import { type Progress } from "./progress.js";
import { type LoadedSplats, type SplatLayout, type SplatReadOptions } from "./splats.js";
export declare const SH_C0 = 0.28209479177387814;
export declare const COMPRESSED_CHUNK_SIZE = 256;
export declare const COMPRESSED_CHUNK_PROPERTIES: string[];
export declare const COMPRESSED_VERTEX_PROPERTIES: string[];
declare function readPly<L extends SplatLayout = "extSplats">(input: BytesInput, { progress, sh, ...target }?: SplatReadOptions<L>): Promise<LoadedSplats<L>>;
export declare function decodeCompressedSh(byte: number): number;
export declare function encodeCompressedSh(value: number): number;
declare function writePly(data: ArrayData, { pbr, compatibility, sh, progress, }?: {
    pbr?: boolean;
    compatibility?: boolean;
    sh?: boolean;
    progress?: Progress;
}): Uint8Array<ArrayBuffer>;
/** Reads and writes binary PLY splat files, and reads compressed PLY. */
export declare class PlyFile {
    /** Reads a binary PLY file of splats or points, or a compressed PLY file. */
    static readonly read: typeof readPly;
    /**
     * Writes a table's splat bundle as standard 3DGS PLY.
     *
     * @param [options.pbr=false] Whether to write ext splats' normals, roughness
     *   and metallic.
     * @param [options.compatibility=false] Whether to write zero normals for
     *   tools that expect them.
     * @param [options.sh=true] Whether to write the SH bundle.
     */
    static readonly write: typeof writePly;
}
export {};
