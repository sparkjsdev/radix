import * as THREE from "three/webgpu";
import type { WebGPURenderer } from "three/webgpu";
import type { ShCodecName, ShDegree } from "../core/sh.js";
import { type SplatLayout } from "../core/splats.js";
import { GpuArrays } from "./GpuArrays.js";
import type { CovSplatNode, SplatNode } from "./splats.tsl.js";
import { type TslNode } from "./tsl.js";
/**
 * The object and viewpoint, as uniforms in the generator's or modifier's space.
 * Members may be added.
 */
export interface SplatGeneratorContext {
    /** The head's position, the camera's or the eyes' center. */
    viewOrigin: TslNode;
    /** The head's unit viewing direction. */
    viewForward: TslNode;
    /** A mat4 from this space to head space. */
    objectToHead: TslNode;
    /** A mat4 from head space to this space. */
    headToObject: TslNode;
    /** A mat4 from this space to world space. */
    objectToWorld: TslNode;
}
/**
 * SplatGeneratorContext's values for bind. They change for the next object, so
 * read them in bind.
 */
export interface SplatBindContext {
    /** The head's position, the camera's or the eyes' center. */
    viewOrigin: THREE.Vector3;
    /** The head's unit viewing direction. */
    viewForward: THREE.Vector3;
    objectToHead: THREE.Matrix4;
    headToObject: THREE.Matrix4;
    objectToWorld: THREE.Matrix4;
}
/**
 * Makes splat index in TSL, built once and bound to data before each dispatch.
 * Set the index field.
 */
export type SplatGenerator<Data = unknown> = {
    /**
     * Makes a splat in 3DGS form.
     *
     * @param [context=SplatGenerator.context] What Radix knows about the object
     *   and the viewpoint.
     * @return The splat, with its index field set.
     */
    generateSplat(index: TslNode, context?: SplatGeneratorContext): SplatNode;
    /**
     * Makes a splat in covariance form.
     *
     * @param [context=SplatGenerator.context] What Radix knows about the object
     *   and the viewpoint.
     * @return The splat, with its index field set.
     */
    generateCovSplat?(index: TslNode, context?: SplatGeneratorContext): CovSplatNode;
    /** Points the program at an object's data before its dispatch. */
    bind?: (data: Data, context?: SplatBindContext) => void;
} | {
    /**
     * Makes a splat in 3DGS form.
     *
     * @param [context=SplatGenerator.context] What Radix knows about the object
     *   and the viewpoint.
     * @return The splat, with its index field set.
     */
    generateSplat?(index: TslNode, context?: SplatGeneratorContext): SplatNode;
    /**
     * Makes a splat in covariance form.
     *
     * @param [context=SplatGenerator.context] What Radix knows about the object
     *   and the viewpoint.
     * @return The splat, with its index field set.
     */
    generateCovSplat(index: TslNode, context?: SplatGeneratorContext): CovSplatNode;
    /** Points the program at an object's data before its dispatch. */
    bind?: (data: Data, context?: SplatBindContext) => void;
};
/** A generator of any data. */
export type AnySplatGenerator = SplatGenerator<never>;
/** A TSL function of a splat, with context in the modifier's space. */
export type SplatModifier = (splat: SplatNode, context?: SplatGeneratorContext) => SplatNode;
/** A SplatModifier of covariance splats. */
export type CovSplatModifier = (cov: CovSplatNode, context?: SplatGeneratorContext) => CovSplatNode;
/** The data of fromSplats objects. */
export interface StoredSplats {
    splats: GpuArrays;
    /** The index list for remap "indices". */
    indices?: GpuArrays;
    /** The palette for sh with palette. */
    shPalette?: GpuArrays;
}
/** SH for fromSplats, per splat or from a palette. */
export interface SplatShOptions {
    codec: ShCodecName;
    degree: ShDegree;
    /**
     * Whether the SH comes from a palette.
     *
     * @default false
     */
    palette?: boolean;
}
export declare const generatorContext: {
    nodes: SplatGeneratorContext;
    values: SplatBindContext;
    set: (toWorld: THREE.Matrix4, toHead: THREE.Matrix4) => void;
};
export declare const modifierContext: {
    nodes: SplatGeneratorContext;
    values: SplatBindContext;
    set: (toWorld: THREE.Matrix4, toHead: THREE.Matrix4) => void;
};
/** Generator templates, under the same name as the SplatGenerator type. */
export declare const SplatGenerator: {
    /** The generator context, for code outside a generator call. */
    context: SplatGeneratorContext;
    /**
     * A generator of stored splats at remap(i). Make it once, so every object
     * shares one program.
     *
     * @param [options.layout="extSplats"] The layout of the splat arrays.
     * @param [options.remap] "indices" to read an index list, or a TSL function
     *   of the index, by default the index itself.
     * @param [options.modifiers=[]] Functions run in turn after the SH is added.
     */
    fromSplats({ layout, remap, modifiers, sh, }?: {
        layout?: SplatLayout;
        remap?: "indices" | ((index: TslNode) => TslNode);
        modifiers?: SplatModifier[];
        sh?: SplatShOptions;
    }): SplatGenerator<StoredSplats>;
    /**
     * fromSplats for the arrays' layout and SH, shared per kind unless modifiers
     * are given.
     *
     * @param [options.remap] "indices" to read an index list.
     * @param [options.modifiers] Functions run in turn, which make a generator of
     *   its own.
     * @param [options.sh] Caps the SH degree, 0 or false for none.
     */
    forArrays(arrays: GpuArrays, { remap, modifiers, sh, shPalette, }?: {
        remap?: "indices";
        modifiers?: SplatModifier[];
        sh?: number | false;
        shPalette?: GpuArrays;
    }): SplatGenerator<StoredSplats>;
    /**
     * An index list as GpuArrays.
     *
     * @param [into] Arrays to upload into instead of new ones.
     */
    indices(renderer: WebGPURenderer, list: ArrayLike<number>, into?: GpuArrays): GpuArrays;
    /**
     * Sets the context uniforms for an object's dispatch. The renderer calls it.
     *
     * @param [space] A modifier space's matrices to world and head.
     */
    setContext(objectToWorld: THREE.Matrix4, worldToHead: THREE.Matrix4, space?: {
        toWorld: THREE.Matrix4;
        toHead: THREE.Matrix4;
    }): void;
};
