/**
 * A scalar type of an array format. float16 holds raw half-float bits.
 */
export type ScalarType = "uint8" | "sint8" | "unorm8" | "snorm8" | "uint16" | "sint16" | "float16" | "uint32" | "sint32" | "float32";
/**
 * An array format, a scalar type with an optional component count such as x4.
 * Only formats of 1, 2 or 4 components can be stored on the GPU.
 */
export type ArrayFormat = ScalarType | `${ScalarType}x${number}`;
/** A typed array that holds an array format. */
export type TypedArray = Uint8Array<ArrayBuffer> | Int8Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Int16Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Int32Array<ArrayBuffer> | Float32Array<ArrayBuffer>;
/** The class of a TypedArray. */
export type TypedArrayConstructor = Uint8ArrayConstructor | Int8ArrayConstructor | Uint16ArrayConstructor | Int16ArrayConstructor | Uint32ArrayConstructor | Int32ArrayConstructor | Float32ArrayConstructor;
interface ScalarArrays {
    uint8: Uint8Array<ArrayBuffer>;
    sint8: Int8Array<ArrayBuffer>;
    unorm8: Uint8Array<ArrayBuffer>;
    snorm8: Int8Array<ArrayBuffer>;
    uint16: Uint16Array<ArrayBuffer>;
    sint16: Int16Array<ArrayBuffer>;
    float16: Uint16Array<ArrayBuffer>;
    uint32: Uint32Array<ArrayBuffer>;
    sint32: Int32Array<ArrayBuffer>;
    float32: Float32Array<ArrayBuffer>;
}
type ScalarOf<F extends string> = F extends `${infer S}x${number}` ? S : F;
/** The CPU array type of a format. */
export type ArrayOf<F extends ArrayFormat> = ScalarArrays[ScalarOf<F> & ScalarType];
/** The parts and sizes of an array format. */
export interface FormatInfo {
    format: ArrayFormat;
    scalar: ScalarType;
    components: number;
    /** The size of a scalar, in bytes. */
    scalarBytes: number;
    /** The size of an element, in bytes. */
    bytes: number;
    array: TypedArrayConstructor;
    /** Whether the GPU can store the format. */
    gpu: boolean;
}
/** Parses and builds array format names. */
export declare class ArrayFormats {
    /** Returns the parts and sizes of a format, throwing for an invalid one. */
    static info(format: string): FormatInfo;
    /** Builds a format from a scalar type and a component count. */
    static make(scalar: ScalarType, components: number): ArrayFormat;
}
export {};
