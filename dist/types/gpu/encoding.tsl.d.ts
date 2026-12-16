import { type TslNode } from "./tsl.js";
export declare const roundHalfUp: (x: TslNode) => any;
declare function encodeQuatOct(q: TslNode, axisBits: number, angleBits: number): TslNode;
declare function decodeQuatOct(code: TslNode, axisBits: number, angleBits: number): TslNode;
/** The TSL twin of Encoding, with the same bit layouts. */
export declare class GpuEncoding {
    /** Encodes a float as half-float bits in the low 16 bits. */
    static encodeHalf(f: TslNode): TslNode;
    /** Encodes two half floats in a uint, x in the low 16 bits and y in the high. */
    static encodeHalf2(v: TslNode): TslNode;
    /** Decodes two half floats, x from the low 16 bits and y from the high. */
    static decodeHalf2(word: TslNode): TslNode;
    /** Decodes the half float in the low 16 bits. */
    static decodeHalf(h: TslNode): TslNode;
    /** Encodes a value from 0 to 1 as a byte, clamping it. */
    static encodeUnorm8(v: TslNode): TslNode;
    /** Encodes an opacity as a byte where 128 is 1, up to 255 / 128. */
    static encodeLodOpacity(opacity: TslNode): TslNode;
    /** Decodes an opacity byte where 128 is 1. */
    static decodeLodOpacity(byte: TslNode): TslNode;
    /** Encodes RGB as 8-bit magnitudes, 3 sign bits and a 5-bit shared exponent. */
    static readonly encodeExtRgb: (rgb: TslNode) => TslNode;
    /** Decodes RGB from 8-bit magnitudes, 3 sign bits and a 5-bit shared exponent. */
    static readonly decodeExtRgb: (encoded: TslNode) => TslNode;
    /**
     * Encodes a direction as an octahedral code.
     *
     * @param bits Bits per axis, a number the shader is specialized to.
     * @return The code, 0 for a zero vector.
     */
    static encodeOct(v: TslNode, bits: number): TslNode;
    /**
     * Decodes an octahedral code.
     *
     * @param bits Bits per axis.
     * @return The unit direction, zero for code 0.
     */
    static decodeOct(code: TslNode, bits: number): TslNode;
    /**
     * Encodes a quaternion as an octahedral axis in the low 2 * axisBits bits and
     * an angle from 0 to pi above, with w >= 0.
     *
     * @return The code, 0 for a zero quaternion.
     */
    static readonly encodeQuatOct: typeof encodeQuatOct;
    /** Decodes a quaternion from an octahedral axis and an angle. */
    static readonly decodeQuatOct: typeof decodeQuatOct;
    /** Encodes a direction in 12 + 12 bits. */
    static encodeOct24(v: TslNode): TslNode;
    /** Decodes a direction from 12 + 12 bits. */
    static decodeOct24(code: TslNode): TslNode;
    /** Encodes a quaternion as a 10 + 10 bit axis and a 12-bit angle. */
    static encodeQuatOct32(q: TslNode): TslNode;
    /** Decodes a quaternion from a 10 + 10 bit axis and a 12-bit angle. */
    static decodeQuatOct32(code: TslNode): TslNode;
    /** Encodes a quaternion as an 8 + 8 bit axis and an 8-bit angle. */
    static encodeQuatOct24(q: TslNode): TslNode;
    /** Decodes a quaternion from an 8 + 8 bit axis and an 8-bit angle. */
    static decodeQuatOct24(code: TslNode): TslNode;
}
export {};
