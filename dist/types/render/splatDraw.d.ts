import { NodeMaterial, type WebGPURenderer } from "three/webgpu";
import type { GpuArrayReader } from "../gpu/GpuArrayReader.js";
import { type TslNode } from "../gpu/tsl.js";
import type { SplatProjectionProgram } from "./SplatProjectionProgram.js";
export declare const quadCorner: (v: TslNode) => any;
export declare function quadIndices(quads: number): Uint16Array<ArrayBuffer>;
export interface DrawOptions {
    projection: SplatProjectionProgram;
    eyes: number;
    projected: GpuArrayReader;
    order: (i: TslNode) => TslNode;
    count: TslNode;
    quads: number;
}
export declare function makeDrawMaterial(options: DrawOptions): NodeMaterial;
export declare function setDrawNodes(material: NodeMaterial, options: DrawOptions, reset: boolean): void;
export declare function outputIsLinear(renderer: WebGPURenderer): boolean;
