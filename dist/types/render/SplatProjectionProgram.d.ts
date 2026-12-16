import { type BundleDef } from "../core/bundles.js";
import { SortKeys } from "../core/sort.js";
import { GpuArrayReader } from "../gpu/GpuArrayReader.js";
import { type TslNode } from "../gpu/tsl.js";
import { type SplatForm, type SplatNodeOf, type SplatVaryings, type VertexOutputs } from "./projection.tsl.js";
import { type BuiltinProjection, type FragmentContext, type ResolvedSplatProjection, type SplatProjectionDef, type VertexContext } from "./projections.tsl.js";
export interface ProjectedSchema {
    [name: string]: BundleDef;
    projected: BundleDef;
    sortKeys: typeof SortKeys.KEYS;
}
export interface ProjectionOutputs {
    projected: Record<string, TslNode>;
    sortKeys: {
        key: TslNode;
    };
}
export interface KeyOutputs {
    sortKeys: {
        key: TslNode;
    };
}
export interface FragmentOutputs {
    output: TslNode;
    named: Record<string, TslNode>;
}
export declare class SplatProjectionProgram<F extends SplatForm = SplatForm> {
    static readonly BUILTIN: readonly BuiltinProjection[];
    static readonly MAX_WORDS = 12;
    readonly def: ResolvedSplatProjection<F>;
    readonly programId: string;
    readonly keysId: string;
    private constructor();
    get name(): string;
    get input(): F;
    get headWords(): number;
    get eyeWords(): number;
    get hasDefaultSort(): boolean;
    static of(name: string): SplatProjectionProgram;
    static names(): string[];
    static define(name: string, def: SplatProjectionDef, builtin?: boolean): SplatProjectionProgram;
    static remove(name: string): void;
    static onRelease(listener: (id: string) => void): void;
    static setKeys(bits: number, cull: boolean, radial?: boolean, depthBias?: number): void;
    words(eyes: number): number;
    bundle(eyes: number): BundleDef;
    outputs(eyes: number): ProjectedSchema;
    reader(eyes: number): GpuArrayReader;
    loadWords(reader: GpuArrayReader, eyes: number, index: TslNode): TslNode[];
    project(splat: SplatNodeOf<F>, eyes: number): {
        words: any[];
        visible: any;
        invisible: any;
        guarded: any;
        distance: any;
    };
    write(splat: (index: TslNode) => SplatNodeOf<F>, eyes: number): (index: TslNode, out: ProjectionOutputs) => void;
    writeKeys<K extends SplatForm>(splat: (index: TslNode) => SplatNodeOf<K>, form: K): (index: TslNode, out: KeyOutputs) => void;
    vertexFields(): Record<string, string>;
    vertexStruct(): () => TslNode;
    vertexOutputs(vertex: TslNode): VertexOutputs;
    varyingNodes(): SplatVaryings;
    vertexStage(ctx: VertexContext): void;
    fragmentStage(ctx: FragmentContext): FragmentOutputs;
    private flatten;
    private check;
    private retain;
    private release;
}
