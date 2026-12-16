import type { ArrayData } from "./ArrayData.js";
import { type Progress } from "./progress.js";
declare function writeCompressedPly(data: ArrayData, { sort, sh, progress, }?: {
    sort?: boolean;
    sh?: boolean;
    progress?: Progress;
}): Uint8Array<ArrayBuffer>;
/** Reads and writes compressed PLY splat files. */
export declare class CompressedPlyFile {
    /** Reads either kind of PLY file, as PlyFile.read does. */
    static readonly read: <L extends import("./splats.js").SplatLayout = "extSplats">(input: import("./compress.js").BytesInput, { progress, sh, ...target }?: import("./splats.js").SplatReadOptions<L>) => Promise<import("./splats.js").LoadedSplats<L>>;
    /**
     * Writes a table's splat bundle as compressed PLY.
     *
     * @param [options.sort=true] Whether to write the splats in Morton order of
     *   their centers.
     * @param [options.sh=true] Whether to write the SH bundle, up to degree 3.
     */
    static readonly write: typeof writeCompressedPly;
}
export {};
