import { WebGPURenderer } from "three/webgpu";
/** The backend a renderer runs on, WebGPU or three's WebGL2 backend. */
export type GpuBackend = "webgpu" | "webgpu-gl";
/** A WebGPU limit to request, capped at the adapter's, or "adapter" for its full limit. */
export type LimitRequest = number | "adapter";
/** The options of createRenderer. */
export interface CreateRendererOptions {
    /**
     * The backend, where "auto" uses WebGPU when available, else WebGL2.
     *
     * @default "auto"
     */
    backend?: GpuBackend | "auto";
    canvas?: HTMLCanvasElement;
    antialias?: boolean;
    /**
     * Whether to enable renderer.xr before init, so the WebGPU adapter is
     * XR-compatible.
     *
     * @default false
     */
    xr?: boolean;
    /**
     * Whether to make GPU timestamp queries, which WebGL2 keeps only with
     * profile.
     *
     * @default false
     */
    timing?: boolean;
    /**
     * Whether to add timestamp queries and a GpuProfiler as renderer.inspector.
     *
     * @default false
     */
    profile?: boolean;
    /**
     * Whether to draw both XR eyes at once, on WebGL2 with OVR_multiview2 only.
     *
     * @default false
     */
    multiview?: boolean;
    /**
     * Whether to draw without a linear target or output pass, so materials write
     * sRGB-encoded colors.
     *
     * @default true
     */
    directCanvas?: boolean;
    /**
     * Whether to make an rgba16float canvas with extended tone mapping on WebGPU,
     * or "auto" for HDR displays.
     *
     * @default false
     */
    hdr?: boolean | "auto";
    /** WebGPU limits added to or replacing the baselines. */
    limits?: Record<string, LimitRequest>;
    /**
     * Whether to use a logarithmic depth buffer.
     *
     * @default false
     */
    logarithmicDepthBuffer?: boolean;
}
/**
 * Creates a WebGPURenderer on WebGPU or WebGL2, requesting the device
 * baselines.
 *
 * @return The renderer, once initialized.
 */
export declare function createRenderer(options?: CreateRendererOptions): Promise<WebGPURenderer>;
/** What a renderer's device supports. */
export interface GpuCaps {
    backend: GpuBackend;
    /** Whether compute shaders and storage resources are available, on WebGPU only. */
    compute: boolean;
    /** The largest texture width or height, in texels. */
    maxTextureSize: number;
    maxTextureLayers: number;
    maxColorAttachments: number;
    /**
     * The most sampled textures per shader stage, on WebGL2 the lower of the
     * fragment and vertex units.
     */
    maxTexturesPerStage: number;
    /** The most storage textures per shader stage, 0 on WebGL2. */
    maxStorageTexturesPerStage: number;
    /** The most storage buffers per shader stage, 0 on WebGL2. */
    maxStorageBuffersPerStage: number;
    /** Workgroup storage in bytes, 0 on WebGL2. */
    maxWorkgroupStorage: number;
    float32Blendable: boolean;
    float32Filterable: boolean;
    subgroups: boolean;
    /** Both XR eyes in one draw, with OVR_multiview2 on WebGL2 or the WebGPU feature. */
    multiview: "ovr" | "webgpu" | false;
    /** Whether the canvas shows values above 1 brighter than white. */
    hdr: boolean;
}
/** Reads what the device of an initialized renderer supports. */
export declare function getGpuCaps(renderer: WebGPURenderer): GpuCaps;
