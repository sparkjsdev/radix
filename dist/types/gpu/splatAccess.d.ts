import type { BundleDef } from "../core/bundles.js";
import { Splats, type SplatLayout } from "../core/splats.js";
import { GpuArrayReader } from "./GpuArrayReader.js";
import type { GpuArrays } from "./GpuArrays.js";
import { type CovSplatNode, type PbrNode, type SplatNode } from "./splats.tsl.js";
import { type TslNode } from "./tsl.js";
/** Splat reads in TSL, one class per layout, whose loads read zero past count and set the index. */
export declare abstract class GpuSplatReader<D extends BundleDef = BundleDef> extends GpuArrayReader<D> {
    abstract readonly layout: SplatLayout;
    /** A reader of a layout, bound to nothing. */
    static for(layout: "extSplats"): GpuExtSplatReader;
    static for(layout: "covSplats"): GpuCovSplatReader;
    static for(layout: "packedSplats"): GpuPackedSplatReader;
    static for(layout: SplatLayout): AnyGpuSplatReader;
    /**
     * A reader bound to a splat bundle of arrays. Narrow it by layout.
     *
     * @param [name] The bundle, by default a standard name, else any splat
     *   bundle.
     */
    static from(arrays: GpuArrays, name?: string): AnyGpuSplatReader;
    /**
     * Reads a splat bundle of arrays from now on.
     *
     * @param [arrays] The arrays, or none to read zero.
     * @param [name] The bundle, by default the layout's standard one, else any of
     *   the layout.
     */
    bind(arrays?: GpuArrays, name?: string): this;
    /** Loads a splat in 3DGS form, converting when the layout stores covariances. */
    abstract loadSplat(index: TslNode): SplatNode;
    /** Loads a splat in covariance form, converting when the layout stores 3DGS splats. */
    abstract loadCovSplat(index: TslNode): CovSplatNode;
    abstract loadCenter(index: TslNode): TslNode;
    /** Loads a splat's base color. */
    abstract loadRgb(index: TslNode): TslNode;
    abstract loadOpacity(index: TslNode): TslNode;
}
/** Reads extSplats bundles. */
export declare class GpuExtSplatReader extends GpuSplatReader<typeof Splats.EXT> {
    readonly layout = "extSplats";
    /** Builds an extSplats reader, bound to nothing. */
    constructor();
    loadSplat(index: TslNode): SplatNode;
    loadCovSplat(index: TslNode): CovSplatNode;
    loadPbr(index: TslNode): PbrNode;
    loadCenter(index: TslNode): any;
    loadRgb(index: TslNode): any;
    loadOpacity(index: TslNode): any;
}
/** Reads covSplats bundles. */
export declare class GpuCovSplatReader extends GpuSplatReader<typeof Splats.COV> {
    readonly layout = "covSplats";
    /** Builds a covSplats reader, bound to nothing. */
    constructor();
    /** Loads a splat in 3DGS form, by a Jacobi eigen decomposition per call. */
    loadSplat(index: TslNode): SplatNode;
    loadCovSplat(index: TslNode): CovSplatNode;
    loadCenter(index: TslNode): any;
    loadRgb(index: TslNode): any;
    loadOpacity(index: TslNode): any;
}
/** Reads packedSplats bundles. */
export declare class GpuPackedSplatReader extends GpuSplatReader<typeof Splats.PACKED> {
    readonly layout = "packedSplats";
    /** vec4(rgbMin, rgbMax, lnScaleMin, lnScaleMax), set by bind. */
    readonly encoding: TslNode;
    /** Builds a packedSplats reader, bound to nothing. */
    constructor();
    /**
     * Reads a splat bundle of arrays from now on.
     *
     * @param [arrays] The arrays, or none to read zero.
     * @param [name] The bundle, by default the layout's standard one, else any of
     *   the layout.
     */
    bind(arrays?: GpuArrays, name?: string): this;
    loadSplat(index: TslNode): SplatNode;
    loadCovSplat(index: TslNode): CovSplatNode;
    loadCenter(index: TslNode): any;
    loadRgb(index: TslNode): any;
    loadOpacity(index: TslNode): any;
}
/** A reader of any layout, narrowed by layout. */
export type AnyGpuSplatReader = GpuExtSplatReader | GpuCovSplatReader | GpuPackedSplatReader;
