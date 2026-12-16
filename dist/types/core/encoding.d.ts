import type { Quat, Rgb, Vec3 } from "./math.js";
/** The codecs of the splat layouts, matching GpuEncoding bit for bit. */
export declare class Encoding {
    /** Returns a Float32Array over the same memory, cached per array. */
    static floatView(u32: Uint32Array<ArrayBuffer>): Float32Array<ArrayBuffer>;
    /**
     * Encodes a half float, rounding to nearest even as the GPU does.
     *
     * @return The half-float bits.
     */
    static encodeHalf(f: number): number;
    /** Decodes a half float. */
    static decodeHalf(h: number): number;
    /** Encodes a value from 0 to 1 as a byte, clamped. */
    static encodeUnorm8(v: number): number;
    /** Encodes an opacity as a byte where 128 is 1, so merged LoD nodes keep up to 255 / 128. */
    static encodeLodOpacity(opacity: number): number;
    /** Decodes an opacity byte where 128 is 1. */
    static decodeLodOpacity(byte: number): number;
    /**
     * Encodes a color as 8-bit magnitudes and signs with a shared 5-bit exponent,
     * keeping negatives and values above 1.
     */
    static encodeExtRgb({ r, g, b }: Rgb): number;
    /**
     * Decodes a shared-exponent color.
     *
     * @return out.
     */
    static decodeExtRgb(encoded: number, out: Rgb): Rgb;
    /**
     * Encodes a direction as an octahedral code, where 0 means no vector.
     *
     * @param bits Bits per axis, from 1 to 16.
     */
    static encodeOct(v: Vec3, bits: number): number;
    /**
     * Decodes an octahedral direction.
     *
     * @param bits Bits per axis, from 1 to 16.
     * @return out.
     */
    static decodeOct(code: number, bits: number, out: Vec3): Vec3;
    /**
     * Encodes a quaternion as an octahedral axis and an angle, the identity for a
     * zero one.
     *
     * @param angleBits Bits of the angle, at most 32 - 2 * axisBits.
     */
    static encodeQuatOct(q: Quat, axisBits: number, angleBits: number): number;
    /**
     * Decodes a quaternion from an octahedral axis and an angle.
     *
     * @param angleBits Bits of the angle, at most 32 - 2 * axisBits.
     * @return out.
     */
    static decodeQuatOct(code: number, axisBits: number, angleBits: number, out: Quat): Quat;
    /** Encodes a direction in 12 + 12 bits, where 0 means no vector. */
    static readonly encodeOct24: (v: Vec3) => number;
    /**
     * Decodes a 24-bit octahedral direction.
     *
     * @return out.
     */
    static readonly decodeOct24: (code: number, out: Vec3) => Vec3;
    /** Encodes a quaternion as a 10 + 10 bit axis and a 12-bit angle. */
    static readonly encodeQuatOct32: (q: Quat) => number;
    /**
     * Decodes a 32-bit quaternion code.
     *
     * @return out.
     */
    static readonly decodeQuatOct32: (code: number, out: Quat) => Quat;
    /** Encodes a quaternion as an 8 + 8 bit axis and an 8-bit angle. */
    static readonly encodeQuatOct24: (q: Quat) => number;
    /**
     * Decodes a 24-bit quaternion code.
     *
     * @return out.
     */
    static readonly decodeQuatOct24: (code: number, out: Quat) => Quat;
}
