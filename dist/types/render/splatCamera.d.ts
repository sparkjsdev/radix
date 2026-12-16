import * as THREE from "three/webgpu";
import type { WebGPURenderer } from "three/webgpu";
import { type TslNode } from "../gpu/tsl.js";
/** An eye of the render's camera, as uniforms. */
export interface EyeNodes {
    /** A mat4 from head space to the eye's view space, the identity for an eye that is the head. */
    fromHead: TslNode;
    /** The rotation of fromHead as a quaternion. */
    fromHeadQuat: TslNode;
    projection: TslNode;
    isOrtho: TslNode;
    /** The size of the eye's image, in pixels. */
    renderSize: TslNode;
    /** The NDC depth of the near plane: -1 in WebGL's clip convention, 0 in WebGPU's. */
    ndcZMin: TslNode;
}
export interface EyeSetting {
    view: THREE.Matrix4;
    projection: THREE.Matrix4;
    ortho?: boolean;
}
export declare class SplatCamera {
    static readonly viewIndex: TslNode;
    static eyes: number;
    static readonly head: THREE.Matrix4;
    static eye(v: number | TslNode): EyeNodes;
    static set(renderer: WebGPURenderer, camera: THREE.Camera): void;
    static setViews({ head, eyes, size, ndcZMin, }: {
        head: THREE.Matrix4;
        eyes: EyeSetting[];
        size: THREE.Vector2;
        ndcZMin: number;
    }): void;
}
