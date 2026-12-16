/** Zstandard compression, with the platform's zstd where it has one. */
export declare class Zstd {
    /**
     * Decodes one or more frames.
     *
     * @param size The decoded size in bytes, which must match.
     * @param [options.native=true] Whether to try the platform's zstd before
     *   fzstd.
     */
    static decompress(bytes: Uint8Array, size: number, { native }?: {
        native?: boolean;
    }): Promise<Uint8Array<ArrayBuffer>>;
    /**
     * Encodes bytes as one frame.
     *
     * @param [options.native=true] Whether to try the platform's zstd before
     *   Radix's encoder.
     * @param [options.level=12] Node's zstd level, from 1 to 22.
     */
    static compress(bytes: Uint8Array, { native, level }?: {
        native?: boolean;
        level?: number;
    }): Promise<Uint8Array<ArrayBuffer>>;
}
