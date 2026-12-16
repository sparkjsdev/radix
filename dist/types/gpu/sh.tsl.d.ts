import type { WebGPURenderer } from "three/webgpu";
import { ShPalette, type FoundSh, type ShCodecName, type ShDegree } from "../core/sh.js";
import { GpuArrays } from "./GpuArrays.js";
import { type TslNode } from "./tsl.js";
/** A codec's TSL decoder, where texel(j) gives the entry's uvec4 texel j. */
export interface GpuShCodec {
    readonly name: ShCodecName;
    /**
     * Decodes a band's coefficients.
     *
     * @param texel Gives the entry's uvec4 texel j.
     * @return The band's vec3 coefficients.
     */
    decodeBand(band: ShDegree, texel: (j: number) => TslNode): TslNode[];
}
/** Spherical harmonics in TSL, the twin of Sh. */
export declare class GpuSh {
    /**
     * The drawn degree cap, set per object from objectParams.maxShDegree.
     *
     * @default Sh.MAX_DEGREE
     */
    static readonly maxDegree: TslNode;
    static codec(name: ShCodecName): GpuShCodec;
    /**
     * The SH color along a unit direction. coefficients(b) runs in a branch on
     * min(maxDegree, limit) >= b, nested in band b - 1's.
     *
     * @param dir The unit direction.
     * @param coefficients Gives a band's vec3 coefficients.
     * @param [options.cap=true] Whether to branch on the degree cap.
     * @param [options.limit] A uint node that also caps the degree.
     */
    static evaluate(dir: TslNode, degree: number, coefficients: (band: ShDegree) => TslNode[], { cap, limit }?: {
        cap?: boolean;
        limit?: TslNode;
    }): TslNode;
}
/** Reads the SH of stored splats, per splat or from a palette. */
export declare class GpuShReader {
    readonly codec: ShCodecName;
    readonly degree: ShDegree;
    /** Whether it reads labels and palette entries rather than per-splat SH. */
    readonly palette: boolean;
    private gpuCodec;
    private channels;
    private labels;
    private stride;
    private bound;
    /**
     * Builds a reader, bound to nothing.
     *
     * @param [options.palette=false] Whether to read labels and palette entries.
     */
    constructor({ codec, degree, palette, }: {
        codec: ShCodecName;
        degree: ShDegree;
        palette?: boolean;
    });
    /**
     * A reader of the SH in arrays and a palette.
     *
     * @param [options.degree=Sh.MAX_DEGREE] The highest band, 0 for no reader.
     * @return The reader, or undefined without SH.
     */
    static for(arrays: GpuArrays, { palette, degree }?: {
        palette?: GpuArrays;
        degree?: number;
    }): GpuShReader | undefined;
    /**
     * What SH arrays and a palette hold.
     *
     * @return The codec, the degree and whether it is a palette, or undefined
     *   without SH.
     */
    static find(arrays: GpuArrays, palette?: GpuArrays): (Pick<FoundSh, "codec" | "degree"> & {
        palette: boolean;
    }) | undefined;
    /**
     * Reads the SH of arrays from now on. Lower degrees read what they have, and
     * no SH reads zero.
     */
    bind(arrays?: GpuArrays, palette?: GpuArrays): this;
    private texels;
    private decode;
    /**
     * Decodes a band of a stored splat.
     *
     * @param index The stored splat's index.
     * @return Its vec3 coefficients.
     */
    band(index: TslNode, band: ShDegree): TslNode[];
    /**
     * Decodes every band through the reader's degree, ignoring the cap.
     *
     * @param index The stored splat's index.
     * @return The vec3 coefficients.
     */
    coefficients(index: TslNode): TslNode[];
    /**
     * The SH color of a stored splat. Add it to rgb and clamp at 0.
     *
     * @param index The stored splat's index.
     * @param origin The viewpoint, in the splats' space.
     * @param center The splat's center, in the splats' space.
     */
    color(index: TslNode, origin: TslNode, center: TslNode): TslNode;
    /**
     * Adds the SH color to a splat's rgb, clamped at 0.
     *
     * @param splat A splat node of either form.
     * @param index The stored splat's index.
     * @param origin The viewpoint, in the splats' space.
     */
    apply(splat: TslNode, index: TslNode, origin: TslNode): TslNode;
}
/** SH palettes on the GPU, where element t is entry floor(t / stride), texel t % stride. */
export declare class GpuShPalette {
    static upload(renderer: WebGPURenderer, palette: ShPalette): GpuArrays;
    /**
     * Makes an empty palette for a GPU writer to fill.
     *
     * @param options.size The entries.
     * @param [options.stride=ShPalette.strideOf(codec, degree)] Texels per entry.
     * @param [options.storage=false] Whether compute can write it.
     */
    static create<Storage extends boolean = false>(renderer: WebGPURenderer, { codec, degree, size, stride, storage, }: {
        codec: ShCodecName;
        degree: ShDegree;
        size: number;
        stride?: number;
        storage?: Storage;
    }): GpuArrays<{
        shPalette: typeof ShPalette.BUNDLE;
    }, Storage>;
}
