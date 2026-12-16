import type { WebGPURenderer } from "three/webgpu";
import { type SortKeyBits } from "../core/sort.js";
import type { GpuArrays } from "../gpu/GpuArrays.js";
import { GpuArrayWriter } from "../gpu/GpuArrayWriter.js";
import { type AnySplatGenerator, type CovSplatModifier, type SplatModifier } from "../gpu/splatGenerator.js";
import { WgpuArrayWriter } from "../wgpu/WgpuArrayWriter.js";
import type { ProjectionMethod } from "./projections.tsl.js";
import { SplatCollection } from "./SplatCollection.js";
import { type SplatObjectParams, type SplatViewParams } from "./splatParams.js";
import { type ModifierSpace } from "./splatTransform.tsl.js";
export type ProjectPass = "full" | "keys";
export interface ProjectSettings {
    method: ProjectionMethod;
    sortBits: SortKeyBits;
    sortRadial: boolean;
    sortDepthBias: number;
    params: SplatViewParams;
    objectParams: SplatObjectParams;
    modifier?: SplatModifier;
    covModifier?: CovSplatModifier;
    modifierSpace: ModifierSpace;
}
type Writer = GpuArrayWriter | WgpuArrayWriter;
/** The projection program cache every renderer shares. */
export declare class SplatProjector {
    /** The number of programs built. */
    static programs: number;
    /** Frees a generator's programs, once no live collection holds it. */
    static dispose(generator: object): void;
}
interface ProgramKey {
    pass: ProjectPass;
    method: ProjectionMethod;
    eyes: number;
    modifier?: SplatModifier;
    covModifier?: CovSplatModifier;
    webgpu: boolean;
}
export declare function programOf(generator: AnySplatGenerator, key: ProgramKey): Writer;
export declare function projectCollection({ renderer, settings, collection, arrays, pass, cullKeys, }: {
    renderer: WebGPURenderer;
    settings: ProjectSettings;
    collection: SplatCollection;
    arrays: GpuArrays;
    pass: ProjectPass;
    cullKeys?: boolean;
}): void;
export declare function readSortKeys(arrays: GpuArrays, count?: number): Promise<Uint32Array<ArrayBuffer>>;
export {};
