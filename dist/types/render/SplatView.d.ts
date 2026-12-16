import * as THREE from "three/webgpu";
import { type SortKeyBits } from "../core/sort.js";
import { GpuArrays } from "../gpu/GpuArrays.js";
import type { CovSplatModifier, SplatModifier } from "../gpu/splatGenerator.js";
import { SplatCollection } from "./SplatCollection.js";
import type { SplatObjectParams, SplatViewParams } from "./splatParams.js";
import { type ProjectSettings } from "./SplatProjector.js";
import type { SplatRenderer } from "./SplatRenderer.js";
import type { ModifierSpace } from "./splatTransform.tsl.js";
/** A draw order of a collection, made by SplatView.sort. */
export interface SplatOrder {
    /** The collection it was sorted for. */
    readonly collection: SplatCollection;
    /** Counts the view's sorts, in the order they started. */
    readonly version: number;
    /** Splat indices back to front. */
    readonly ordering: Uint32Array<ArrayBuffer>;
    /** How many of the indices are drawn. */
    readonly visible: number;
    /** The key pass and readback, in wall milliseconds. */
    readonly keysMs: number;
    /** The worker sort, in wall milliseconds. */
    readonly sortMs: number;
}
/**
 * How far the camera may move or turn since the last sort before autoSort
 * re-sorts. A new collection, a moved object or a requested sort re-sorts too.
 */
export interface AutoSort {
    /** The movement, in world units. */
    distance: number;
    /** The turn, in radians, checked with a sortGuard set or a sort that is not by radial distance. */
    angle: number;
}
/** The settings SplatRenderer.viewFor sets on a view. */
export interface SplatViewOptions {
    /** What the view draws instead of the renderer's collection. */
    collection?: SplatCollection;
    params?: Partial<SplatViewParams>;
    objectParams?: Partial<SplatObjectParams>;
    /** A modifier over the renderer's, or null for none. */
    modifier?: SplatModifier | null;
    /** A covariance modifier over the renderer's, or null for none. */
    covModifier?: CovSplatModifier | null;
    modifierSpace?: ModifierSpace;
    /** The sort key width, in bits. */
    sortBits?: SortKeyBits;
    /** Whether splats sort by their distance from the head, or by depth. */
    sortRadial?: boolean;
    /** What the depth sort adds to each depth. */
    sortDepthBias?: number;
    /** When the CPU sort re-sorts, or false for only on request. */
    autoSort?: AutoSort | false;
}
export interface ViewSettings extends ProjectSettings {
    collection: SplatCollection;
    autoSort: AutoSort | false;
}
/**
 * One viewpoint of a SplatRenderer, whose unset settings follow the renderer's.
 * With the CPU sort it draws its applied order, from sort and apply or from
 * autoSort, until its collection is set to an empty one, which drops the order.
 */
export declare class SplatView {
    /** The renderer this view belongs to. */
    readonly splats: SplatRenderer;
    readonly key: unknown;
    params: Partial<SplatViewParams>;
    objectParams: Partial<SplatObjectParams>;
    /** A modifier over the renderer's, or null for none. */
    modifier?: SplatModifier | null;
    /** A covariance modifier over the renderer's, or null for none. */
    covModifier?: CovSplatModifier | null;
    modifierSpace?: ModifierSpace;
    /** The sort key width in bits, over the renderer's. */
    sortBits?: SortKeyBits;
    /** Whether splats sort by their distance from the head, over the renderer's. */
    sortRadial?: boolean;
    /** What the depth sort adds to each depth, over the renderer's. */
    sortDepthBias?: number;
    /** When the CPU sort re-sorts, over the renderer's, or false for only on request. */
    autoSort?: AutoSort | false;
    private _collection?;
    private _order?;
    private orderArrays?;
    private sorts;
    private pending;
    private landed;
    private keyArrays;
    private disposed;
    private autoSorting;
    private sortRequested;
    private sortedFrom?;
    /** @internal Made by SplatRenderer.viewFor */
    constructor(splats: SplatRenderer, key: unknown);
    /** What this view draws instead of the renderer's collection. */
    get collection(): SplatCollection | undefined;
    set collection(collection: SplatCollection | undefined);
    /** The applied order, whose collection is drawn. */
    get order(): SplatOrder | undefined;
    /** Sorts again at the next render, for changes autoSort can't see. */
    requestSort(): void;
    /**
     * Sorts the view's collection from a camera, on a worker. In gpu mode it needs
     * the renderer's sortWorker.
     */
    sort(camera: THREE.Camera): Promise<SplatOrder>;
    /**
     * Draws an order from now on, in cpu mode.
     *
     * @param order An order from this view's sort.
     * @return Whether it was applied, false once a later sort's order landed or was
     *   applied, or the view's collection was set to an empty one after its sort started.
     */
    apply(order: SplatOrder): boolean;
    /** Frees the view and takes it off its renderer. */
    dispose(): void;
    /**
     * @internal SplatRenderer's, before a render in cpu mode, after
     * autoSort's step: the applied order's collection, with its indices
     */
    drawn(camera: THREE.Camera): {
        collection: SplatCollection;
        arrays: GpuArrays;
        visible: number;
    } | undefined;
    /** @internal The collections this view holds live: its own, and in cpu mode its orders' */
    collections(): SplatCollection[];
    /** @internal requestSort without onInvalidate (cpu mode only) */
    wantSort(): void;
    /** @internal The renderer switched to gpu: the orders go */
    dropOrders(): void;
    /**
     * @internal The view's collection or the renderer's was set: an empty one
     * has no sort to wait for, so the orders of earlier collections go
     */
    collectionSet(): void;
    private forgetOrders;
    private land;
    private checkDisposed;
    private autoSortStep;
    private unsorted;
    private needsSort;
}
