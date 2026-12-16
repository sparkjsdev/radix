import { ArrayData } from "./ArrayData.js";
import { type BundleDef } from "./bundles.js";
import type { Progress } from "./progress.js";
export declare const RDX_MAGIC = 1213744210;
/** The header of an RDX file. */
export interface RdxHeader {
    version: number;
    count: number;
    /** Rows per chunk, a multiple of 4096, with the rest in the last chunk. */
    chunkSize: number;
    meta: Record<string, unknown>;
    /** The serialized bundles, in payload order. */
    bundles: Record<string, {
        def: BundleDef;
        meta: Record<string, unknown>;
    }>;
    /** The size of each chunk, in bytes. */
    chunks: number[];
}
declare function encodeRdxChunks(data: ArrayData, { chunkSize, progress, }?: {
    chunkSize?: number;
    progress?: Progress;
}): Promise<{
    header: Uint8Array<ArrayBuffer>;
    chunks: Uint8Array<ArrayBuffer>[];
}>;
declare function rdxChunkName(headerName: string, chunk: number): string;
declare function encodeRdxFiles(data: ArrayData, headerName: string, options?: {
    chunkSize?: number;
    progress?: Progress;
}): Promise<Record<string, Uint8Array<ArrayBuffer>>>;
declare function encodeRdx(data: ArrayData, options?: {
    chunkSize?: number;
    progress?: Progress;
}): Promise<Uint8Array<ArrayBuffer>>;
declare function decodeRdxHeader(bytes: Uint8Array<ArrayBuffer>): {
    header: RdxHeader;
    byteLength: number;
};
declare function rdxData(header: RdxHeader): ArrayData;
declare function decodeRdxChunk(header: RdxHeader, bytes: Uint8Array<ArrayBuffer>, into: ArrayData): Promise<void>;
declare function decodeRdx(bytes: Uint8Array<ArrayBuffer>, { progress }?: {
    progress?: Progress;
}): Promise<ArrayData>;
/** Reads an RDX file's chunks, in any order. */
export interface RdxReader {
    header: RdxHeader;
    readChunk(chunk: number, into: ArrayData): Promise<void>;
}
declare function openRdx(readRange: (start: number, end: number) => Promise<Uint8Array<ArrayBuffer>>): Promise<RdxReader>;
declare function loadRdx(url: string, { chunked, init, }?: {
    chunked?: boolean;
    init?: RequestInit;
}): Promise<RdxReader>;
/** Reads and writes RDX files of any ArrayData, whole or chunked. */
export declare class RdxFile {
    /** The default chunk size, in rows. */
    static readonly CHUNK_SIZE = 65536;
    /**
     * Writes a whole file: the header, then every chunk.
     *
     * @param [options.chunkSize=65536] Rows per chunk, a multiple of 4096.
     */
    static readonly encode: typeof encodeRdx;
    static readonly decode: typeof decodeRdx;
    /**
     * Writes the header and the chunks as separate pieces.
     *
     * @param [options.chunkSize=65536] Rows per chunk, a multiple of 4096.
     * @return The header and the chunks.
     */
    static readonly encodeChunks: typeof encodeRdxChunks;
    /**
     * Writes a chunked set of files.
     *
     * @param headerName The header's file name, ending in .rdx.
     * @param [options.chunkSize=65536] Rows per chunk, a multiple of 4096.
     * @return The files by name, chunk 0 of scene.rdx being scene-0.rdx.
     */
    static readonly encodeFiles: typeof encodeRdxFiles;
    /**
     * Names a chunk file, scene-0.rdx for scene.rdx.
     *
     * @param headerName The header's file name, ending in .rdx before any query
     *   or hash.
     */
    static readonly chunkName: typeof rdxChunkName;
    /**
     * Reads the header at the start of a file.
     *
     * @return The header, and its length in bytes, where chunk 0 starts.
     */
    static readonly decodeHeader: typeof decodeRdxHeader;
    /** Makes an empty table for a file's chunks. */
    static readonly makeData: typeof rdxData;
    static readonly decodeChunk: typeof decodeRdxChunk;
    /**
     * Opens a whole file through a range reader, with one read per chunk.
     *
     * @param readRange Reads bytes [start, end), fewer past the end of the file.
     */
    static readonly open: typeof openRdx;
    /**
     * Opens a file over HTTP Range requests.
     *
     * @param url The file's URL, or the header's for a chunked set.
     * @param [options.chunked=false] Whether to read a header file and one file
     *   per chunk.
     */
    static readonly load: typeof loadRdx;
}
export {};
