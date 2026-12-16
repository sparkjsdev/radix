import * as THREE from "three/webgpu";
import { NodeMaterial, type MRTNode, type WebGPURenderer } from "three/webgpu";
import type { SortKeyBits } from "../core/sort.js";
import type { CovSplatModifier, SplatModifier } from "../gpu/splatGenerator.js";
import { WorkerPool, type WorkerLease } from "../worker/WorkerPool.js";
import type { ProjectionMethod } from "./projections.tsl.js";
import { SplatCollection } from "./SplatCollection.js";
import { type SplatObjectParams, type SplatViewParams } from "./splatParams.js";
import type { ModifierSpace } from "./splatTransform.tsl.js";
import { SplatView, type AutoSort, type SplatViewOptions, type ViewSettings } from "./SplatView.js";
/** The options of a SplatRenderer, each setting the member of that name. */
export interface SplatRendererOptions {
    renderer: WebGPURenderer;
    /**
     * What every viewpoint draws unless its view sets its own.
     *
     * @default SplatCollection.EMPTY
     */
    collection?: SplatCollection;
    /**
     * The projection method: a built-in one, or a name registered with SplatProjection.define.
     *
     * @default "ewa"
     */
    method?: ProjectionMethod;
    /**
     * The sort key width, in bits.
     *
     * @default 24
     */
    sortBits?: SortKeyBits;
    /**
     * Whether splats sort by their distance from the head, or by depth along its viewing direction.
     *
     * @default true
     */
    sortRadial?: boolean;
    /**
     * What the depth sort adds to each depth, which keeps splats just behind the head's plane in order.
     *
     * @default 1
     */
    sortDepthBias?: number;
    params?: Partial<SplatViewParams>;
    objectParams?: Partial<SplatObjectParams>;
    modifier?: SplatModifier;
    covModifier?: CovSplatModifier;
    /**
     * Where the modifiers run.
     *
     * @default "view"
     */
    modifierSpace?: ModifierSpace;
    /**
     * Whether splats are sorted on the GPU every render or on a worker per view.
     *
     * @default "gpu" on WebGPU, else "cpu"
     */
    sortMode?: "gpu" | "cpu";
    /**
     * When views re-sort on the CPU, or false for only on request.
     *
     * @default { distance: 0, angle: 0 }
     */
    autoSort?: AutoSort | false;
    /**
     * Where CPU sorts run.
     *
     * @default SplatRenderer.sortPool
     */
    sortWorker?: WorkerPool | WorkerLease;
    /**
     * The key of the view a render from a camera draws.
     *
     * @default (camera) => camera
     */
    viewKey?: (camera: THREE.Camera) => unknown;
    /** Called when an autoSort order or a requested sort needs a render. */
    onInvalidate?: (view?: SplatView) => void;
}
/**
 * Draws a collection of splats from any camera. Dispose it when done.
 *
 * It holds the settings every viewpoint shares, and its views set some of them
 * for one viewpoint.
 *
 * - sortMode "gpu" sorts every render on WebGPU.
 * - sortMode "cpu" draws each view's order, sorted on a worker a few frames late.
 */
export declare class SplatRenderer extends THREE.Mesh<THREE.InstancedBufferGeometry, NodeMaterial> {
    private static readonly renderers;
    private static readonly watched;
    private static readonly lost;
    /**
     * The size of the shared sort pool, read at the first CPU sort.
     *
     * @default 4
     */
    static sortWorkers: number;
    /** The worker pool for CPU sorts of renderers without a sortWorker. */
    static get sortPool(): WorkerPool;
    readonly renderer: WebGPURenderer;
    /** The sort key width, in bits. */
    sortBits: SortKeyBits;
    /** Whether splats sort by their distance from the head, or by depth along its viewing direction. */
    sortRadial: boolean;
    /** What the depth sort adds to each depth. */
    sortDepthBias: number;
    /** View params, changed in place. */
    readonly params: SplatViewParams;
    /** Object param defaults, changed in place. */
    readonly objectParams: SplatObjectParams;
    modifier?: SplatModifier;
    covModifier?: CovSplatModifier;
    modifierSpace: ModifierSpace;
    /** When views re-sort on the CPU, or false for only on request. */
    autoSort: AutoSort | false;
    /**
     * Where CPU sorts run.
     *
     * @default SplatRenderer.sortPool
     */
    sortWorker?: WorkerPool | WorkerLease;
    /**
     * The key of the view a render from a camera draws, when view is unset. Map
     * cameras made anew to stable keys, or the CPU sort makes a view for each.
     *
     * @default (camera) => camera
     */
    viewKey: (camera: THREE.Camera) => unknown;
    /** Called when an autoSort order or a requested sort needs a render. */
    onInvalidate?: (view?: SplatView) => void;
    /** The view every render draws, when set. */
    view?: SplatView;
    /** Called around the "project" and "sort" steps of each render. */
    phase?: <T>(name: string, run: () => T) => T;
    private _method;
    private _collection;
    private _sortMode;
    private _views;
    private warnedViews;
    private live;
    private token;
    private disposed;
    private projected;
    private sorter?;
    private preparedAt;
    private orderReader;
    private orderCount;
    private drawState;
    private materialFor?;
    /** Makes a renderer to add to a scene. */
    constructor({ renderer, collection, method, sortBits, sortRadial, sortDepthBias, params, objectParams, modifier, covModifier, modifierSpace, sortMode, autoSort, sortWorker, viewKey, onInvalidate, }: SplatRendererOptions);
    /**
     * Sets an MRT's outputs to blend as each material does, for a pass that draws
     * splats: an output that does not blend is overwritten under every splat.
     *
     * @param mrtNode The node given to a pass's setMRT. Outputs with a blend mode keep it.
     * @return The same node.
     */
    static blendOutputs<T extends MRTNode>(mrtNode: T): T;
    /** The projection method: a built-in one, or a name registered with SplatProjection.define. An unregistered name throws. */
    get method(): ProjectionMethod;
    set method(method: ProjectionMethod);
    /** What every viewpoint draws unless its view sets its own. */
    get collection(): SplatCollection;
    set collection(collection: SplatCollection);
    /**
     * Whether splats are sorted on the GPU every render or on a worker per view.
     *
     * @default "gpu" on WebGPU, else "cpu"
     */
    get sortMode(): "gpu" | "cpu";
    set sortMode(mode: "gpu" | "cpu");
    get views(): ReadonlyMap<unknown, SplatView>;
    /**
     * Returns the view of a key, made on first use.
     *
     * @param key A camera, or any value.
     */
    viewFor(key: unknown, options?: SplatViewOptions): SplatView;
    /** Sorts every view again at its next render, and calls onInvalidate. */
    requestSort(): void;
    /**
     * Reads back the GPU sort's visible count of the latest render.
     *
     * @return The visible count, or 0 without a GPU sort.
     */
    readSortedCount(): Promise<number>;
    /** Projects and sorts for the render's camera, called by three. */
    onBeforeRender(_renderer: unknown, _scene: THREE.Scene, camera: THREE.Camera): void;
    /**
     * Projects and sorts now, outside a render, for the next render to draw.
     *
     * @param camera The camera of the next render.
     */
    prepare(camera: THREE.Camera): void;
    /** Frees the renderer's GPU resources and views, and releases objects only it held. */
    dispose(): void;
    /** @internal The settings `view` draws with: its own over this renderer's */
    settingsOf(view?: SplatView): ViewSettings;
    /** @internal Sort keys on the app's sortWorker, else the shared sort pool */
    sortKeys(keys: Uint32Array<ArrayBuffer>, bits: SortKeyBits): Promise<import("../worker/splatSort.js").SortedSplats>;
    /** @internal A view was disposed */
    forget(view: SplatView): void;
    /** @internal The live collections changed: watch new objects, release retired ones */
    updateLive(): void;
    private static sweep;
    private viewOf;
    private update;
    private makeProjected;
    private buildMaterial;
}
