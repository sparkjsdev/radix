import type { WebGPURenderer } from "three/webgpu";
import { type TslNode } from "./tsl.js";
declare function displaySupportsHdr(): boolean;
declare function canvasSupportsHdr(renderer: WebGPURenderer): boolean;
declare function setHdrOutput(renderer: WebGPURenderer, extended: boolean): boolean;
/**
 * The headroom tone mapping of a renderer. Its uniforms change through their
 * value.
 */
export interface HdrToneMapping {
    /**
     * The brightest linear value the output reaches, 1 for SDR.
     *
     * @default 4 on an HDR canvas, else 1
     */
    headroom: TslNode;
    /**
     * The fraction of the headroom left unchanged, from 0 to 0.99.
     *
     * @default 0.75
     */
    knee: TslNode;
    /**
     * How fast colors past the headroom fade to white, 0 for never.
     *
     * @default 0.5
     */
    whiten: TslNode;
    /** The exposure multiplier before tone mapping, renderer.toneMappingExposure. */
    get exposure(): number;
    set exposure(value: number);
    /** Turning it on sets the renderer's tone mapping and sRGB output, and off restores them. */
    get enabled(): boolean;
    set enabled(on: boolean);
}
declare function useHdrToneMapping(renderer: WebGPURenderer, { headroom, knee, whiten, enabled, }?: {
    headroom?: number;
    knee?: number;
    whiten?: number;
    enabled?: boolean;
}): HdrToneMapping;
export declare function hdrToneMappingActive(renderer: WebGPURenderer): boolean;
/** HDR canvas output and headroom tone mapping. */
export declare class Hdr {
    /** Tells whether the display reports high dynamic range. */
    static readonly displaySupports: typeof displaySupportsHdr;
    /**
     * Tells whether the canvas can show the extended range, which needs WebGPU
     * and createRenderer({ hdr }).
     */
    static readonly canvasSupports: typeof canvasSupportsHdr;
    /**
     * Switches an HDR canvas between the extended and the standard range.
     *
     * @return False when the canvas cannot.
     */
    static readonly setOutput: typeof setHdrOutput;
    /**
     * The headroom tone mapping of a renderer, made on the first call. Each call
     * applies its options.
     *
     * @param [options.headroom] The brightest linear output.
     * @param [options.knee] The fraction of the headroom left unchanged.
     * @param [options.whiten] How fast colors past the headroom fade to white.
     * @param [options.enabled=true] Whether the pass runs.
     */
    static readonly useToneMapping: typeof useHdrToneMapping;
}
export {};
