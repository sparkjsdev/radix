import type { TypedArray } from "./formats.js";
/** A file's bytes, whole or as a stream. */
export type BytesInput = Uint8Array<ArrayBuffer> | ArrayBuffer | ReadableStream<Uint8Array>;
export declare function pipe(data: Uint8Array<ArrayBuffer>, transform: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>>;
/**
 * Reads bytes in order from a buffer or a stream.
 *
 * A read within one chunk returns a view of it, and other reads a copy.
 */
export declare class ByteReader {
    /** The bytes taken so far. */
    position: number;
    private chunks;
    private head;
    private offset;
    private buffered;
    private reader?;
    private done;
    private label;
    /**
     * Starts reading.
     *
     * @param [label="Data"] The name errors give the data.
     */
    constructor(input: BytesInput, label?: string);
    private fill;
    private take;
    private drop;
    /** Takes exactly n bytes, throwing when the input ends first. */
    read(n: number): Promise<Uint8Array<ArrayBuffer>>;
    /** Returns up to n bytes without taking them, fewer at the end. */
    peek(n: number): Promise<Uint8Array<ArrayBuffer>>;
    /** Skips n bytes without copying them. */
    skip(n: number): Promise<void>;
    /** Takes the remaining bytes. */
    rest(): Promise<Uint8Array<ArrayBuffer>>;
    /** Checks whether every byte is taken. */
    atEnd(): Promise<boolean>;
    /** Returns the bytes not taken yet as a stream. */
    stream(): ReadableStream<Uint8Array<ArrayBuffer>>;
    /** Stops reading and cancels the source stream. */
    cancel(): void;
}
/** Gzip, and byte-transposed gzip for element data. */
export declare class Compression {
    /** Compresses bytes with gzip. */
    static gzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
    /** Decompresses gzip bytes. */
    static gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
    /** Reads a whole input into one array. */
    static readBytes(input: BytesInput): Promise<Uint8Array<ArrayBuffer>>;
    /**
     * Gzips element data with byte k of every element stored together, which
     * compresses better.
     *
     * @param values Whole elements.
     * @param elementBytes The size of an element, in bytes.
     */
    static compressTransposed(values: TypedArray, elementBytes: number): Promise<Uint8Array<ArrayBuffer>>;
    /**
     * Reverses compressTransposed.
     *
     * @param elementBytes The size of an element, in bytes.
     */
    static decompressTransposed(bytes: Uint8Array<ArrayBuffer>, elementBytes: number): Promise<Uint8Array<ArrayBuffer>>;
}
