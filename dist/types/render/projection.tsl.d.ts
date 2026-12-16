import type { AlphaContext, QuadSize, QuadSizeContext, SortDistanceContext } from "./projections.tsl.js";
import { type SplatParamNodes } from "./splatParams.js";
import type { CovSplatNode, SplatNode } from "../gpu/splats.tsl.js";
import { type TslNode } from "../gpu/tsl.js";
export declare const NDC_RANGE = 2;
/** The form of a splat a projection reads: "splat" holds scales and a rotation, "cov" a covariance. */
export type SplatForm = "splat" | "cov";
export type SplatNodeOf<F extends SplatForm> = F extends "cov" ? CovSplatNode : SplatNode;
/** A splat in head space, ready to project. */
export interface PreparedSplat<F extends SplatForm = SplatForm> {
    form: F;
    /** The splat struct, a var, grown by the LoD inflation. */
    splat: SplatNodeOf<F>;
    /** The opacity after the LoD stretch, 0 to 5. */
    opacity: TslNode;
    /** The standard deviations the splat is drawn to, which grow with a stretched opacity. */
    stdDev: TslNode;
}
export declare function prepareSplat<F extends SplatForm>(source: SplatNodeOf<F>, form: F, params: SplatParamNodes): PreparedSplat<F>;
export declare function cullInvisible({ form, splat, opacity }: PreparedSplat, params: SplatParamNodes): TslNode;
export declare const storedOpacity: (opacity: TslNode) => any;
/** The frame of the head or of an eye: its place relative to the head, and its lens. */
export interface ViewFrame {
    /** A mat4 from head space to this frame, unset for the head itself. */
    matrix?: TslNode;
    /** The rotation of matrix as a quaternion, unset for the head itself. */
    quat?: TslNode;
    projection: TslNode;
    isOrtho: TslNode;
    /** The size of the eye's image, in pixels. */
    renderSize: TslNode;
    /** The NDC depth of the near plane: -1 in WebGL's clip convention, 0 in WebGPU's. */
    ndcZMin: TslNode;
}
export declare function eyeFrame(v: number | TslNode): ViewFrame;
export declare function headFrame(): ViewFrame;
export declare const frameQuat: (frame: ViewFrame, q: TslNode) => any;
/** A splat's center in a frame. */
export interface SplatInView {
    frame: ViewFrame;
    /** The center in the frame's view space. */
    center: TslNode;
    clip: TslNode;
    /** The center's NDC x and y, or 0 behind the eye. */
    ndc: TslNode;
    /** The anti-aliasing blur in pixel area units, widened by depth of field. */
    blur: TslNode;
}
export declare function splatInView(s: PreparedSplat, frame: ViewFrame, params: SplatParamNodes): SplatInView;
export declare function cullDepth({ center, clip, frame }: SplatInView): TslNode;
export declare function cullClipXY({ clip }: SplatInView, params: SplatParamNodes): TslNode;
export declare function inSortGuard({ form, splat }: PreparedSplat, head: SplatInView, guard: TslNode, params: SplatParamNodes): TslNode;
export declare function viewCov(s: PreparedSplat<"cov">, frame: ViewFrame): TslNode;
export declare function viewBasis(s: PreparedSplat<"splat">, frame: ViewFrame): {
    quat: TslNode;
    scales: TslNode;
};
export declare function mipInflate(v: SplatInView, quat: TslNode, scales: TslNode, opacity: TslNode, params: SplatParamNodes): void;
export declare const mahalanobis2: (center: TslNode, quat: TslNode, scales: TslNode) => any;
/** A 2D bound of a splat in an eye's image: a rotated box. */
export interface Bound {
    /** The center, in NDC. */
    ndc: TslNode;
    /** The angle of the first axis, in radians. */
    angle: TslNode;
    /** The half extents along the two axes, in pixels. */
    scales: TslNode;
}
export declare const makeBound: () => Bound;
export declare const eigenvector2: any;
export declare function boundFromCov(a: TslNode, b: TslNode, d: TslNode, stdDev: TslNode, params: SplatParamNodes, bound: Bound): TslNode;
export declare function screenBound(frame: ViewFrame, params: SplatParamNodes, bound: Bound): void;
export declare function clipBoundToScreen(renderSize: TslNode, bound: Bound): TslNode;
export declare const encodeNdc: (ndc: TslNode) => any;
export declare const decodeNdc: (word: TslNode) => any;
export declare const encodeDepth20: (viewZ: TslNode) => any;
export declare const decodeDepth20: (code: TslNode) => any;
export declare const encodeAngle12: (angle: TslNode) => any;
export declare const decodeAngle12: (code: TslNode) => any;
export declare function encodeLogScale(scale: TslNode, bits: number, outward?: boolean): any;
export declare function decodeLogScale(code: TslNode, bits: number): any;
export declare const encodeOpacity: (opacity: TslNode) => any;
export declare const decodeOpacity: (byte: TslNode) => any;
export declare function encodeCenter(center: TslNode): [TslNode, TslNode, TslNode];
export declare const decodeCenter: any;
export declare function encodeBound(bound: Bound): [TslNode, TslNode];
export declare function decodeBound(w0: TslNode, w1: TslNode): Bound;
/** A projection's varying nodes by name: the ones it declares, and rgb, opacity and cutoff. */
export type SplatVaryings = Record<string, TslNode>;
/**
 * What a vertex stage assigns for one corner, by name: position (a vec4 in clip
 * space), the declared varyings, and rgb, opacity and cutoff.
 */
export interface VertexOutputs {
    /** The node of an output, to assign or read. A name that is not an output throws. */
    get(name: string): TslNode;
}
export declare const clipW: (viewZ: TslNode, projection: TslNode) => any;
export declare const clipZ: (viewZ: TslNode, projection: TslNode) => any;
export declare const unproject: any;
export declare function boundCorner(bound: Bound, center: TslNode, corner: TslNode, projection: TslNode, renderSize: TslNode, out: VertexOutputs): any;
export declare function rayVertex(bound: Bound, center: TslNode, quat: TslNode, scales: TslNode, cornerIn: TslNode, shrink: TslNode, projection: TslNode, isOrtho: TslNode, renderSize: TslNode, out: VertexOutputs): void;
export declare function rayDensity(v: SplatVaryings): TslNode;
export declare function fragmentAlpha(z2: TslNode, opacity: TslNode, falloff: TslNode): TslNode;
export declare function gaussianQuadSize({ opacity, params, }: QuadSizeContext): QuadSize;
export declare function fixedQuadSize({ opacity, params }: QuadSizeContext): QuadSize;
export declare function gaussianAlpha({ varyings, distanceSquared, params, }: AlphaContext): TslNode;
export declare const outputLinear: any;
export declare const drawnAlpha: (alpha: TslNode) => TslNode;
export declare function premultiplied(rgb: TslNode, a: TslNode): TslNode;
export declare const output: (rgb: TslNode, alpha: TslNode) => TslNode;
export declare const weighted: (value: TslNode, alpha: TslNode) => TslNode;
export declare const radialSortDistance: ({ head }: SortDistanceContext) => TslNode;
export declare const depthSortDistance: ({ head, sortDepthBias, }: SortDistanceContext) => TslNode;
export declare const sortDistance: (ctx: SortDistanceContext) => TslNode;
