import * as THREE from "three/webgpu";
import { StorageArrayTexture, type WebGPURenderer } from "three/webgpu";
import { ArrayData } from "../core/ArrayData.js";
import type { BundleDef, Schema } from "../core/bundles.js";
import { type ArrayFormat } from "../core/formats.js";
import { TextureLayout } from "../core/layout.js";
import type { ArrayWriter, WriteRange, WriterOutput } from "./GpuArrayWriter.js";
/** A channel of a GpuBundle, in an array texture. */
export interface GpuChannel {
    format: ArrayFormat;
    /** The format of a texel of packing elements, so uint32 packed 4 is uint32x4. */
    texelFormat: ArrayFormat;
    texture: THREE.DataArrayTexture | StorageArrayTexture;
    /** Whether compute can write it, in storage arrays and storable formats. */
    storage: boolean;
}
/** A bundle's channels on the GPU. */
export interface GpuBundle<D extends BundleDef = BundleDef> {
    def: D;
    /** The texture layout, ceil(capacity / packing) texels per channel. */
    layout: TextureLayout;
    channels: {
        [K in keyof D["channels"]]: GpuChannel;
    };
    /** The bundle's metadata, carried by upload, read and copyFrom. */
    meta: Record<string, unknown>;
}
/** The GPU bundles of a schema, by name. */
export type GpuBundles<S extends Schema> = {
    [K in keyof S]: GpuBundle<S[K]>;
};
/** The writers GpuArrays accept: compute writers with storage: true, fragment writers otherwise. */
export type WriterFor<Storage extends boolean> = [Storage] extends [true] ? ArrayWriter<Schema, true> : ArrayWriter<Schema, false>;
export declare function makeArrayTexture(name: string, format: ArrayFormat, layout: TextureLayout, { internalFormat, storage, }?: {
    internalFormat?: string;
    storage?: boolean;
}): THREE.DataArrayTexture | StorageArrayTexture;
/** An ArrayData schema on the GPU, one array texture per channel. */
export declare class GpuArrays<S extends Schema = Schema, Storage extends boolean = boolean> {
    readonly renderer: WebGPURenderer;
    readonly schema: S;
    /**
     * Whether storable channels are writable from compute, on WebGPU only.
     *
     * @default false
     */
    readonly storage: Storage;
    /** The valid elements. */
    count: number;
    /** The elements the textures hold, including the layout's padding. */
    capacity: number;
    /** Grows whenever these methods change the contents. */
    version: number;
    bundles: GpuBundles<S>;
    private targets;
    /**
     * Allocates the textures of a schema.
     *
     * @param [options.capacity=1] The elements to hold.
     * @param [options.storage=false] Whether storable channels are writable from
     *   compute, which needs WebGPU.
     */
    constructor({ renderer, bundles, capacity, storage, }: {
        renderer: WebGPURenderer;
        bundles: S;
        capacity?: number;
        storage?: Storage;
    });
    /** Tells whether every channel of a bundle can live on the GPU. */
    static supports(def: BundleDef): boolean;
    /**
     * Uploads data's GPU-capable bundles, or the named ones.
     *
     * @param [options.storage=false] Whether storable channels are writable from
     *   compute.
     */
    static fromData<S extends Schema, Storage extends boolean = false>(renderer: WebGPURenderer, data: ArrayData<S>, { bundles, storage, }?: {
        bundles?: string[];
        storage?: Storage;
    }): GpuArrays<S, Storage>;
    /**
     * Uploads elements of data, growing to fit when no range is given. Packed
     * starts must be multiples of the packing, and a range starting on a row
     * rounds up to whole rows.
     *
     * @param [options.bundles] The bundles to upload, by default those data
     *   holds.
     * @param [options.srcStart=0] The first element read.
     * @param [options.dstStart=0] The first element written.
     * @param [options.count=data.count - srcStart] The elements to upload.
     */
    upload(data: ArrayData, { bundles, srcStart, dstStart, count, }?: {
        bundles?: string[];
        srcStart?: number;
        dstStart?: number;
        count?: number;
    }): void;
    /**
     * Reads elements back into a new ArrayData, or into.
     *
     * @param [options.bundles] The bundles to read, by default all.
     * @param [options.start=0] The first element.
     * @param [options.count=count - start] The elements to read.
     */
    read({ bundles, start, count, into, }?: {
        bundles?: string[];
        start?: number;
        count?: number;
        into?: ArrayData;
    }): Promise<ArrayData>;
    /**
     * Copies elements from src on the GPU. The bundles must match.
     *
     * @param [options.bundles] The bundles to copy, by default those both hold.
     * @param [options.srcStart=0] The first element read.
     * @param [options.dstStart=0] The first element written.
     * @param [options.count=src.count - srcStart] The elements to copy.
     */
    copyFrom(src: GpuArrays, { bundles, srcStart, dstStart, count, }?: {
        bundles?: string[];
        srcStart?: number;
        dstStart?: number;
        count?: number;
    }): void;
    /**
     * Reallocates the textures, discarding the contents.
     *
     * @param capacity The elements to hold.
     * @return False when the layouts stay the same.
     */
    setCapacity(capacity: number): boolean;
    /**
     * Grows at least twofold when smaller than capacity, discarding the contents.
     *
     * @param capacity The elements needed.
     * @return Whether it reallocated.
     */
    ensureCapacity(capacity: number): boolean;
    /**
     * Narrows the type so compute writers are accepted.
     *
     * @return Whether compute can write these arrays.
     */
    hasStorage(): this is GpuArrays<S, true>;
    /** Runs a writer over a range, and count becomes at least its end. */
    write(writer: WriterFor<Storage>, range: WriteRange): void;
    /**
     * Runs each writer kind together. Ranges should not overlap.
     */
    writeBatch(items: (WriteRange & {
        writer: WriterFor<Storage>;
    })[]): void;
    /**
     * Swaps contents with other. Readers bound to either must be bound again.
     *
     * @param other Arrays of the same renderer and storage.
     */
    swap(other: GpuArrays<S, Storage>): void;
    /**
     * A cached render target over these channel textures. It throws for storage channels,
     * which three creates again when a render target marks them for update.
     */
    renderTarget(outputs: WriterOutput[]): THREE.RenderTarget;
    /** A bundle by name, throwing when it is missing. */
    bundle(name: string): GpuBundle;
    dispose(): void;
    private allocate;
    private releaseTextures;
    private get anyBundles();
}
