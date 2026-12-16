import type { NodeMaterial } from "three/webgpu";
import type { SplatBindContext } from "../gpu/splatGenerator.js";
import type { EyeNodes } from "./splatCamera.js";
import type { SplatParamNodes } from "./splatParams.js";
import { type PreparedSplat, type SplatForm, type SplatInView, type SplatVaryings, type VertexOutputs } from "./projection.tsl.js";
import { type TslNode } from "../gpu/tsl.js";
/** The projection methods Radix defines. */
export type BuiltinProjection = "ewa" | "3dgut" | "htgs" | "raygs";
/** How a renderer projects splats: a built-in method, or a name registered with SplatProjection.define. */
export type ProjectionMethod = BuiltinProjection | (string & Record<never, never>);
export interface ProjectionInputs {
    ewa: "cov";
    "3dgut": "splat";
    htgs: "splat";
    raygs: "splat";
}
/** The type of a varying. Float types interpolate, and integer types are flat. */
export type SplatVaryingType = "float" | "vec2" | "vec3" | "vec4" | "uint" | "uvec2" | "uvec3" | "uvec4" | "int" | "ivec2" | "ivec3" | "ivec4";
/** What a projection's project gets: one splat, in the program that projects every splat. */
export interface ProjectContext<F extends SplatForm = SplatForm> {
    /** The splat in head space, in the projection's input form. */
    splat: PreparedSplat<F>;
    /** The splat in the head's view, with the first eye's lens. */
    head: SplatInView;
    /** The number of eyes, 1 or 2, known when the program is built. */
    eyes: number;
    params: SplatParamNodes;
}
/** What a projection's project returns: the uint words the draw reads. */
export interface ProjectedWords {
    /** The words every eye shares, headWords of them. */
    head: TslNode[];
    /** Each eye's words, eyeWords of them per eye. */
    eyes: TslNode[][];
    /** A bool node, true when any eye shows the splat. */
    visible: TslNode;
}
/** What a projection's sortDistance gets. */
export interface SortDistanceContext {
    /** The splat in the head's view. */
    head: SplatInView;
    params: SplatParamNodes;
    /** A bool node: the renderer's or view's sortRadial. */
    sortRadial: TslNode;
    /** A float node: the renderer's or view's sortDepthBias. */
    sortDepthBias: TslNode;
}
/** What the decode part returns for one eye of a splat. */
export interface SplatLook {
    /** A bool node: whether this eye draws the splat. */
    visible: TslNode;
    rgb: TslNode;
    /** The stored opacity, where a value above 1 is a LoD stretch. */
    opacity: TslNode;
}
/** What the quadSize part gets. */
export interface QuadSizeContext {
    /** The opacity decode returned. */
    opacity: TslNode;
    params: SplatParamNodes;
}
/** What the quadSize part returns. */
export interface QuadSize {
    /** The opacity to draw with. */
    opacity: TslNode;
    /** The standard deviations the projected bound covers. */
    boundStdDev: TslNode;
    /** The standard deviations the quad should cover, at most boundStdDev. */
    cutoffStdDev: TslNode;
}
/** What the vertex stage gets for one corner of a splat's quad. */
export interface VertexContext {
    /** The splat's head words. */
    head: TslNode[];
    /** The splat's words of the eye being drawn. */
    eye: TslNode[];
    /** The eye being drawn. */
    view: EyeNodes;
    /** The corner, a vec2 in [-1, 1]^2. */
    corner: TslNode;
    params: SplatParamNodes;
    /** What the stage assigns: out.get("position") in clip space, and each varying by name. */
    out: VertexOutputs;
}
/** What the placeCorner part gets. */
export interface PlaceCornerContext extends VertexContext {
    boundStdDev: TslNode;
    cutoffStdDev: TslNode;
}
/** The vertex stage in parts, run in this order. */
export interface VertexParts {
    /** Reads whether an eye draws the splat, and its color and opacity, from its words. */
    decode(ctx: {
        head: TslNode[];
        eye: TslNode[];
    }): SplatLook;
    /**
     * Gives the opacity to draw with and how much of the bound the quad covers.
     *
     * @default SplatProjection.gaussianQuadSize
     */
    quadSize?(ctx: QuadSizeContext): QuadSize;
    /**
     * The splat's center in the eye's view space, as a vec3. The stage does not call it: it is for
     * a placeCorner that moves the quad or makes its own. The built-in methods have it.
     */
    center?(ctx: Pick<VertexContext, "head" | "eye" | "view">): TslNode;
    /** Assigns the corner's position and the declared varyings on out. */
    placeCorner(ctx: PlaceCornerContext): void;
}
/** What the fragment stage gets. */
export interface FragmentContext {
    /** The declared varyings, and rgb, opacity and cutoff. */
    varyings: SplatVaryings;
    params: SplatParamNodes;
    /** The eye being drawn. */
    view: EyeNodes;
}
/** What the alpha part gets. */
export interface AlphaContext extends FragmentContext {
    /** What the distanceSquared part returned, when it is set. */
    distanceSquared?: TslNode;
}
/** What the color and outputs parts get. */
export interface ShadeContext extends FragmentContext {
    rgb: TslNode;
    alpha: TslNode;
}
/** The fragment stage in parts, run in this order. */
export interface FragmentParts {
    /** The fragment's squared Mahalanobis distance from the splat's center, which the default alpha needs. */
    distanceSquared?(ctx: FragmentContext): TslNode;
    /**
     * The fragment's alpha. It may discard.
     *
     * @default SplatProjection.gaussianAlpha
     */
    alpha?(ctx: AlphaContext): TslNode;
    /**
     * The fragment's final color and alpha.
     *
     * @default the splat's rgb and the alpha, unchanged
     */
    color?(ctx: ShadeContext): {
        rgb: TslNode;
        alpha: TslNode;
    };
    /**
     * Named values for the targets of a multiple-render-target pass, each a vec4.
     *
     * @default none
     */
    outputs?(ctx: ShadeContext): Record<string, TslNode>;
}
/** What a whole fragment stage returns: the premultiplied color, alone or as output beside named values. */
export type FragmentResult = TslNode | ({
    output: TslNode;
} & Record<string, TslNode>);
/**
 * A projection: how splats become uint words, and how the draw places and
 * shades a quad from them. Unset members come from the projection it extends.
 *
 * - project runs once per splat, in the program that also writes its sort key.
 * - vertex and fragment run in the draw. Each is a function, the whole stage, or
 *   an object of parts, where an unset part keeps the base's or its default.
 */
export interface SplatProjectionDef<F extends SplatForm = SplatForm> {
    /** The registered projection that unset members come from. Its varyings and parts merge with this one's. */
    extends?: string;
    /** The splat form project gets: "splat" has scales and a rotation, "cov" a covariance. */
    input?: F;
    /** The uint32 words per splat that every eye shares. */
    headWords?: number;
    /** The uint32 words per splat for each eye. */
    eyeWords?: number;
    /** What the vertex stage writes and the fragment stage reads, beside rgb, opacity and cutoff. */
    varyings?: Record<string, SplatVaryingType>;
    /** Makes one splat's words. */
    project?(ctx: ProjectContext<F>): ProjectedWords;
    /**
     * The value of 0 or more that the sort key is made from, where larger draws first.
     *
     * @default SplatProjection.sortDistance
     */
    sortDistance?(ctx: SortDistanceContext): TslNode;
    /**
     * Called before each object's dispatch, to set the uniforms project reads.
     *
     * @param data The object's projectionData.
     * @param context The object and viewpoint, as a generator's bind gets.
     */
    bind?(data: unknown, context: SplatBindContext): void;
    /** The vertex stage: a function for one quad corner, or parts. */
    vertex?: Partial<VertexParts> | ((ctx: VertexContext) => void);
    /** The fragment stage: a function returning the premultiplied color, or parts. */
    fragment?: FragmentParts | ((ctx: FragmentContext) => FragmentResult);
    /**
     * Sets the draw material's state, after Radix's own, each time a renderer starts drawing with
     * the projection. It throws if it replaces vertexNode or fragmentNode, which come from the stages.
     */
    material?(material: NodeMaterial): void;
}
/** A registered projection: its definition after extends, with every default set. */
export interface ResolvedSplatProjection<F extends SplatForm = SplatForm> {
    readonly name: string;
    readonly input: F;
    readonly headWords: number;
    readonly eyeWords: number;
    readonly varyings: Readonly<Record<string, SplatVaryingType>>;
    project(ctx: ProjectContext<F>): ProjectedWords;
    sortDistance(ctx: SortDistanceContext): TslNode;
    readonly bind?: (data: unknown, context: SplatBindContext) => void;
    readonly vertex: Readonly<ResolvedVertexParts> | ((ctx: VertexContext) => void);
    readonly fragment: Readonly<ResolvedFragmentParts> | ((ctx: FragmentContext) => FragmentResult);
    readonly material?: (material: NodeMaterial) => void;
}
/** Vertex parts with their defaults set. Only center may be unset. */
export type ResolvedVertexParts = Required<Omit<VertexParts, "center">> & Pick<VertexParts, "center">;
/** Fragment parts with their defaults set. Only distanceSquared may be unset. */
export type ResolvedFragmentParts = Required<Omit<FragmentParts, "distanceSquared">> & Pick<FragmentParts, "distanceSquared">;
/** A built-in projection, whose stages are parts. */
export interface BuiltinSplatProjection<F extends SplatForm = SplatForm> extends ResolvedSplatProjection<F> {
    readonly vertex: Readonly<Required<VertexParts>>;
    readonly fragment: Readonly<Required<FragmentParts>>;
}
export declare const BUILTIN_PROJECTIONS: {
    [M in BuiltinProjection]: SplatProjectionDef<ProjectionInputs[M]>;
};
