import { type PackedEncoding } from "../core/splats.js";
import { type AnySplatGenerator, type SplatGeneratorContext } from "./splatGenerator.js";
import { type TslNode } from "./tsl.js";
declare const structBrand: unique symbol;
/** A struct node of known fields, branded so one kind cannot stand in for another. */
export interface StructNode<Fields extends string, Brand extends string> {
    readonly [structBrand]: Brand;
    get(field: Fields): TslNode;
    toVar(name?: string): StructNode<Fields, Brand>;
    /** Assigns the whole struct, on a var. */
    assign(value: StructNode<Fields, Brand>): unknown;
}
/** A splat's 3DGS fields, plus the uint index in what made it, 0 when unset. */
export type SplatNode = StructNode<"center" | "scales" | "quaternion" | "rgb" | "opacity" | "index", "Splat">;
/** A splat in covariance form, with diagonal (xx, yy, zz) and off-diagonal (xy, xz, yz). */
export type CovSplatNode = StructNode<"center" | "xxyyzz" | "xyxzyz" | "rgb" | "opacity" | "normal" | "index", "CovSplat">;
/** The PBR fields of a splat. */
export type PbrNode = StructNode<"normal" | "roughness" | "metallic", "Pbr">;
/** The TSL twin of the Splats codecs, plus 3DGS and covariance conversions. */
export declare class GpuSplats {
    /**
     * Builds a splat struct. Missing fields are zero.
     *
     * @param fields The center, scales, quaternion, rgb, opacity and index.
     */
    static readonly Splat: (...fields: TslNode[]) => SplatNode;
    /**
     * Builds a covariance splat struct. Missing fields are zero.
     *
     * @param fields The center, xxyyzz, xyxzyz, rgb, opacity, normal and index.
     */
    static readonly CovSplat: (...fields: TslNode[]) => CovSplatNode;
    /**
     * Builds a PBR struct. Missing fields are zero.
     *
     * @param fields The normal, roughness and metallic.
     */
    static readonly Pbr: (...fields: TslNode[]) => PbrNode;
    /**
     * Decodes an ext splat.
     *
     * @param a The extA word.
     * @param b The extB word.
     */
    static decodeExt(a: TslNode, b: TslNode): SplatNode;
    /**
     * Decodes an ext splat's PBR fields.
     *
     * @param a The extA word.
     * @param b The extB word.
     */
    static decodeExtPbr(a: TslNode, b: TslNode): PbrNode;
    /**
     * Encodes an ext splat.
     *
     * @return A struct of words a and b.
     */
    static encodeExt(s: SplatNode, p: PbrNode): TslNode;
    /**
     * Decodes a cov splat.
     *
     * @param a The covA word.
     * @param b The covB word.
     */
    static decodeCov(a: TslNode, b: TslNode): CovSplatNode;
    /**
     * Encodes a cov splat.
     *
     * @return A struct of words a and b.
     */
    static encodeCov(c: CovSplatNode): TslNode;
    /**
     * Decodes a packed splat.
     *
     * @param [encoding=Splats.DEFAULT_PACKED_ENCODING] A PackedEncoding or a vec4
     *   node.
     */
    static decodePacked(p: TslNode, encoding?: PackedEncoding | TslNode): SplatNode;
    /**
     * Encodes a packed splat.
     *
     * @param [encoding=Splats.DEFAULT_PACKED_ENCODING] A PackedEncoding or a vec4
     *   node.
     */
    static encodePacked(s: SplatNode, encoding?: PackedEncoding | TslNode): TslNode;
    /**
     * Writes an ext splat to a writer's outputs.
     *
     * @param [pbr] Its PBR fields, by default no normal, roughness 0 and metallic
     *   0.
     */
    static storeExt(out: {
        extA: TslNode;
        extB: TslNode;
    }, s: SplatNode, pbr?: PbrNode): void;
    /** Writes a cov splat to a writer's outputs. */
    static storeCov(out: {
        covA: TslNode;
        covB: TslNode;
    }, c: CovSplatNode): void;
    /**
     * Writes a packed splat to a writer's output.
     *
     * @param [encoding=Splats.DEFAULT_PACKED_ENCODING] A PackedEncoding or a vec4
     *   node.
     */
    static storePacked(out: {
        packed: TslNode;
    }, s: SplatNode, encoding?: PackedEncoding | TslNode): void;
    /** Converts a splat to covariance form, with a zero normal. */
    static toCov(s: SplatNode): CovSplatNode;
    /** Converts a cov splat to 3DGS form by a Jacobi eigen decomposition. */
    static fromCov(c: CovSplatNode): SplatNode;
    /**
     * Generates a splat in 3DGS form, converting when the generator has only
     * covariances.
     *
     * @param [context=SplatGenerator.context] The generator context.
     */
    static splatOf(generator: AnySplatGenerator, index: TslNode, context?: SplatGeneratorContext): SplatNode;
    /**
     * Generates a splat in covariance form, converting when the generator has
     * only 3DGS splats.
     *
     * @param [context=SplatGenerator.context] The generator context.
     */
    static covSplatOf(generator: AnySplatGenerator, index: TslNode, context?: SplatGeneratorContext): CovSplatNode;
    /**
     * Sets a splat struct's index field.
     *
     * @return A var of the struct.
     */
    static withIndex<N extends SplatNode | CovSplatNode>(node: N, index: TslNode): N;
    /**
     * The rotated axis of a splat's smallest scale, a flat splat's normal.
     *
     * @return The unit normal.
     */
    static normalOf(s: SplatNode): TslNode;
}
export {};
