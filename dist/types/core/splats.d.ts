import { ArrayData, type ArrayBundle } from "./ArrayData.js";
import type { CoordinateSystem } from "./axes.js";
import { type BundleDef } from "./bundles.js";
import { type Cov, type Quat, type Rgb, type Vec3 } from "./math.js";
import type { Progress } from "./progress.js";
import type { ShPalette, ShTarget } from "./sh.js";
/** The 3DGS fields that every layout stores. */
export interface Splat {
    center: Vec3;
    /** The scales along the splat's own axes. */
    scales: Vec3;
    quaternion: Quat;
    /** The base color. */
    rgb: Rgb;
    /** The opacity, where 1 is opaque, up to 255 / 128 in ext and cov. */
    opacity: number;
}
/** The PBR fields, which only ext splats store. */
export interface Pbr {
    /** The normal, a unit vector or zero for none. */
    normal: Vec3;
    /** The perceptual roughness, from 0 to 1. */
    roughness: number;
    /** The metalness, from 0 to 1. */
    metallic: number;
}
/** The fields of an ext splat. */
export type ExtSplat = Splat & Pbr;
/** The fields of a cov splat. */
export interface CovSplat {
    center: Vec3;
    cov: Cov;
    /** The base color. */
    rgb: Rgb;
    /** The opacity, where 1 is opaque, up to 255 / 128. */
    opacity: number;
    /** The normal, a unit vector or zero for none. */
    normal: Vec3;
}
declare const EXT: BundleDef<{
    readonly extA: "uint32x4";
    readonly extB: "uint32x4";
}>;
declare const COV: BundleDef<{
    readonly covA: "uint32x4";
    readonly covB: "uint32x4";
}>;
declare const PACKED: BundleDef<{
    readonly packed: "uint32x4";
}>;
declare const LOD_TREE: BundleDef<{
    readonly node: "uint32x2";
}>;
declare const LAYOUTS: {
    readonly extSplats: BundleDef<{
        readonly extA: "uint32x4";
        readonly extB: "uint32x4";
    }>;
    readonly covSplats: BundleDef<{
        readonly covA: "uint32x4";
        readonly covB: "uint32x4";
    }>;
    readonly packedSplats: BundleDef<{
        readonly packed: "uint32x4";
    }>;
};
/** A bundle of ext splats. */
export type ExtSplats = ArrayBundle<typeof EXT>;
/** A bundle of cov splats. */
export type CovSplats = ArrayBundle<typeof COV>;
/** A bundle of packed splats. */
export type PackedSplats = ArrayBundle<typeof PACKED>;
/** A bundle of splats in any layout. */
export type SplatBundle = ExtSplats | CovSplats | PackedSplats;
/** The name of a splat layout, which is also its standard bundle name. */
export type SplatLayout = keyof typeof LAYOUTS;
/** The splat bundles, by standard name. */
export interface SplatBundles {
    extSplats: ExtSplats;
    covSplats: CovSplats;
    packedSplats: PackedSplats;
}
/** The ranges of the packed layout's 8-bit color and ln scale codes. */
export interface PackedEncoding {
    /**
     * The lowest color.
     *
     * @default 0
     */
    rgbMin: number;
    /**
     * The highest color.
     *
     * @default 1
     */
    rgbMax: number;
    /**
     * The lowest ln scale.
     *
     * @default -12
     */
    lnScaleMin: number;
    /**
     * The highest ln scale.
     *
     * @default 9
     */
    lnScaleMax: number;
}
/** An ArrayData with splats of layout L in the bundle named L. */
export type SplatData<L extends SplatLayout = "extSplats"> = ArrayData<{
    [K in L]: (typeof LAYOUTS)[K];
}>;
/** The layout to make or load splats in. */
export interface SplatTarget<L extends SplatLayout = SplatLayout> {
    /**
     * The layout.
     *
     * @default "extSplats"
     */
    layout?: L;
    /**
     * For packedSplats, the ranges of its codes.
     *
     * @default the source's encoding, else Splats.DEFAULT_PACKED_ENCODING
     */
    encoding?: Partial<PackedEncoding>;
}
/** Options of the splat file readers. */
export type SplatReadOptions<L extends SplatLayout = "extSplats"> = SplatTarget<L> & {
    /** Called with the progress of the read. */
    progress?: Progress;
    /**
     * The codec SH is stored in, or false to skip it.
     *
     * @default "ext", or the stored codec for RDX
     */
    sh?: ShTarget;
    /**
     * The axes SPZ files are converted to.
     *
     * @default the axes the file is stored in
     */
    coordinateSystem?: CoordinateSystem;
};
/** A loaded file's splats, and its SH palette when it has one. */
export interface LoadedSplats<L extends SplatLayout = "extSplats"> {
    splats: SplatData<L>;
    /** The SH palette, when the file's SH is clustered. */
    shPalette?: ShPalette;
}
/** A splat bundle, as Splats.find returns it. */
export interface FoundSplats {
    name: string;
    layout: SplatLayout;
    bundle: SplatBundle;
}
/** Anything with named channels of formats, as ArrayBundle and GpuBundle have. */
export interface BundleLike {
    channels: Record<string, {
        format: string;
    } | undefined>;
}
/**
 * Reads, writes, finds and converts splat tables of any layout on the CPU,
 * matching GpuSplats.
 *
 * Methods that take a bundle are typed by it, so they accept only the layouts
 * that store what they read.
 */
export declare class Splats {
    static readonly EXT: BundleDef<{
        readonly extA: "uint32x4";
        readonly extB: "uint32x4";
    }>;
    static readonly COV: BundleDef<{
        readonly covA: "uint32x4";
        readonly covB: "uint32x4";
    }>;
    /** The packed layout's bundle, which keeps its PackedEncoding in meta.encoding. */
    static readonly PACKED: BundleDef<{
        readonly packed: "uint32x4";
    }>;
    /**
     * A LoD tree in bundle lodTree, one node per splat holding its child count
     * and first child's index.
     */
    static readonly LOD_TREE: BundleDef<{
        readonly node: "uint32x2";
    }>;
    static readonly LAYOUTS: {
        readonly extSplats: BundleDef<{
            readonly extA: "uint32x4";
            readonly extB: "uint32x4";
        }>;
        readonly covSplats: BundleDef<{
            readonly covA: "uint32x4";
            readonly covB: "uint32x4";
        }>;
        readonly packedSplats: BundleDef<{
            readonly packed: "uint32x4";
        }>;
    };
    /** Colors from 0 to 1 and ln scales from -12 to 9. */
    static readonly DEFAULT_PACKED_ENCODING: Readonly<PackedEncoding>;
    /** Makes a unit splat at the origin, white and opaque. */
    static makeSplat(): Splat;
    /** Makes PBR fields with no normal, roughness 1 and metallic 0. */
    static makePbr(): Pbr;
    /** Makes an ext splat with the fields of makeSplat and makePbr. */
    static makeExtSplat(): ExtSplat;
    /** Makes a unit cov splat at the origin, white and opaque, with no normal. */
    static makeCovSplat(): CovSplat;
    /** Returns a packed bundle's encoding with the defaults filled in. */
    static packedEncodingOf(bundle: {
        meta: Record<string, unknown>;
    }): PackedEncoding;
    /** Checks whether a bundle has the ext layout's channels. */
    static isExt(bundle: ArrayBundle): bundle is ExtSplats;
    /** Checks whether a bundle has the cov layout's channels. */
    static isCov(bundle: ArrayBundle): bundle is CovSplats;
    /** Checks whether a bundle has the packed layout's channels. */
    static isPacked(bundle: ArrayBundle): bundle is PackedSplats;
    /** Returns the layout of a splat bundle. */
    static layoutOf(bundle: SplatBundle): SplatLayout;
    /** Returns a bundle's layout, by its channel names and formats. */
    static layoutOf(bundle: BundleLike): SplatLayout | undefined;
    /**
     * Finds the splat bundle among the bundles of an ArrayData or GpuArrays.
     *
     * @param [name] The bundle to check. Without it, the standard names come
     *   first, then any bundle of a splat layout.
     */
    static findBundle(bundles: Record<string, BundleLike>, name?: string): {
        name: string;
        layout: SplatLayout;
    } | undefined;
    /** Finds a table's splat bundle, as findBundle does. */
    static find(data: ArrayData, name?: string): FoundSplats | undefined;
    /** Gets a table's splat bundle as findBundle finds it, throwing when there is none. */
    static get(data: ArrayData, name?: string): FoundSplats;
    /** Finds the lodTree bundle beside the splats. */
    static findLodTree(data: ArrayData): ArrayBundle<typeof LOD_TREE> | undefined;
    /** Adds an empty splat bundle named after its layout. */
    static add(data: ArrayData, { layout, encoding }?: SplatTarget): SplatBundle;
    /** Makes a table of empty splats. */
    static make<L extends SplatLayout = "extSplats">(count: number, { meta, ...target }?: SplatTarget<L> & {
        meta?: Record<string, unknown>;
    }): SplatData<L>;
    /**
     * Returns a table with its splats in another layout, sharing every other
     * bundle's arrays.
     *
     * @param target The layout, and for packedSplats the encoding, by default the
     *   source's.
     * @return data itself when it already is in the layout, else a new table.
     */
    static convert<L extends SplatLayout>(data: ArrayData, { layout, encoding }: SplatTarget<L> & {
        layout: L;
    }): SplatData<L>;
    /** Writes every field of an ext splat. */
    static encodeExt(bundle: ExtSplats, i: number, s: ExtSplat): void;
    /**
     * Reads every field of an ext splat.
     *
     * @return out.
     */
    static decodeExt(bundle: ExtSplats, i: number, out: ExtSplat): ExtSplat;
    /** Writes every field of a cov splat. */
    static encodeCov(bundle: CovSplats, i: number, c: CovSplat): void;
    /**
     * Reads every field of a cov splat.
     *
     * @return out.
     */
    static decodeCov(bundle: CovSplats, i: number, out: CovSplat): CovSplat;
    /**
     * Writes a packed splat.
     *
     * @param [encoding=Splats.packedEncodingOf(bundle)] The ranges of its codes.
     */
    static encodePacked(bundle: PackedSplats, i: number, s: Splat, encoding?: PackedEncoding): void;
    /**
     * Reads a packed splat.
     *
     * @param [encoding=Splats.packedEncodingOf(bundle)] The ranges of its codes.
     * @return out.
     */
    static decodePacked(bundle: PackedSplats, i: number, out: Splat, encoding?: PackedEncoding): Splat;
    /**
     * Reads the 3DGS fields of a splat in any layout, diagonalizing cov splats.
     *
     * @return out.
     */
    static load(bundle: SplatBundle, i: number, out: Splat): Splat;
    /** Writes the 3DGS fields of a splat in any layout, keeping ext's PBR bits and cov's normal. */
    static store(bundle: SplatBundle, i: number, s: Splat): void;
    /**
     * Reads the PBR fields of an ext splat.
     *
     * @return out.
     */
    static loadPbr(bundle: ExtSplats, i: number, out: Pbr): Pbr;
    /** Writes the PBR fields of an ext splat, keeping its 3DGS bits. */
    static storePbr(bundle: ExtSplats, i: number, p: Pbr): void;
    /**
     * Reads the center of a splat in any layout.
     *
     * @return out.
     */
    static loadCenter(bundle: SplatBundle, i: number, out: Vec3): Vec3;
    /**
     * Returns a function that writes every field the layout stores, made once for
     * a loop over splats.
     */
    static encoder(bundle: SplatBundle): (i: number, s: ExtSplat) => void;
    /**
     * Returns a function that reads every field of a splat, made once for a loop
     * over splats, with no normal, roughness 1 and metallic 0 where the layout
     * lacks them.
     */
    static decoder(bundle: SplatBundle): (i: number, out: ExtSplat) => ExtSplat;
    /**
     * Converts a splat to its covariance form, leaving out.normal as is.
     *
     * @return out.
     */
    static toCov(s: Splat, out: CovSplat): CovSplat;
    /**
     * Diagonalizes a cov splat into scales and a rotation, dropping its normal.
     *
     * @return out.
     */
    static fromCov(c: CovSplat, out: Splat): Splat;
}
export {};
