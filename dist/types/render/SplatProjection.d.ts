import { boundCorner, boundFromCov, clipBoundToScreen, cullClipXY, cullDepth, cullInvisible, decodeAngle12, decodeBound, decodeDepth20, decodeLogScale, decodeNdc, decodeOpacity, depthSortDistance, encodeAngle12, encodeBound, encodeCenter, encodeDepth20, encodeLogScale, encodeNdc, encodeOpacity, eyeFrame, fixedQuadSize, fragmentAlpha, frameQuat, gaussianAlpha, gaussianQuadSize, mahalanobis2, makeBound, mipInflate, output, radialSortDistance, rayDensity, rayVertex, screenBound, sortDistance, splatInView, storedOpacity, viewBasis, viewCov, weighted, type SplatForm } from "./projection.tsl.js";
import type { BuiltinProjection, BuiltinSplatProjection, ProjectionInputs, ResolvedSplatProjection, SplatProjectionDef } from "./projections.tsl.js";
/**
 * The projections a SplatRenderer's method can name, and what a projection is
 * built from. A projection turns each splat into uint words in one program, and
 * the draw places and shades a quad from them.
 *
 * - define registers a projection under a name, on its own or extending another.
 * - The built-in methods are registered the same way: get returns their parts,
 *   to call or wrap.
 * - The word codecs follow the built-in methods' word layouts, which may change.
 */
export declare class SplatProjection {
    /** The built-in methods. */
    static readonly METHODS: readonly BuiltinProjection[];
    /** The most uint32 words a projection writes per splat, for the eye count in use. */
    static readonly MAX_WORDS = 12;
    /**
     * Registers a projection under a name. A name already registered is replaced,
     * and renderers using it rebuild at their next render.
     *
     * @param name The method name renderers use. A built-in name throws.
     * @return The definition after extends, with its defaults set.
     */
    static define<B extends BuiltinProjection>(name: string, def: SplatProjectionDef<ProjectionInputs[B]> & {
        extends: B;
    }): ResolvedSplatProjection<ProjectionInputs[B]>;
    static define<F extends SplatForm>(name: string, def: SplatProjectionDef<F>): ResolvedSplatProjection<F>;
    /**
     * Returns a registered projection's definition, frozen.
     *
     * @param name A registered name. An unknown one throws.
     */
    static get<M extends BuiltinProjection>(name: M): BuiltinSplatProjection<ProjectionInputs[M]>;
    static get(name: string): ResolvedSplatProjection;
    /** Lists every registered name, the built-in methods first. */
    static names(): string[];
    /**
     * Unregisters a projection and frees its programs. A renderer still set to the
     * name throws at its next render.
     *
     * @param name A registered name that is not built in.
     */
    static remove(name: string): void;
    /** The default quadSize part: undoes the LoD stretch and shrinks the quad to where a Gaussian falls below minAlpha. */
    static readonly gaussianQuadSize: typeof gaussianQuadSize;
    /** A quadSize part that undoes the LoD stretch and never shrinks the quad. */
    static readonly fixedQuadSize: typeof fixedQuadSize;
    /** The default alpha part: discards past the cutoff, then the Gaussian falloff of distanceSquared. */
    static readonly gaussianAlpha: typeof gaussianAlpha;
    /**
     * The fragment stage's tail, for inside a fragment: the minAlpha discard, the
     * linear encoding where the target is linear, and the premultiply.
     *
     * @param rgb The sRGB color.
     * @param alpha The alpha, drawn as 1 when above it.
     * @return The premultiplied vec4.
     */
    static readonly output: typeof output;
    /**
     * A named output that blends as the color does, so the target sums value
     * times alpha and the coverage. A float fills r, g and b.
     *
     * @return vec4(value * alpha, alpha).
     */
    static readonly weighted: typeof weighted;
    /** The default sortDistance: radial or by depth, as sortRadial says. */
    static readonly sortDistance: typeof sortDistance;
    /** A sortDistance: the distance from the head. */
    static readonly radialSortDistance: typeof radialSortDistance;
    /** A sortDistance: the depth along the head's viewing direction plus sortDepthBias. */
    static readonly depthSortDistance: typeof depthSortDistance;
    /**
     * The frame of an eye: its matrix from head space and its lens.
     *
     * @param v The eye, 0 or 1, as a number or a uint node.
     */
    static readonly eyeFrame: typeof eyeFrame;
    /** A splat's center in a frame: in view space, in clip space and as NDC, with its depth of field blur. */
    static readonly splatInView: typeof splatInView;
    /** A head-space rotation in a frame, normalized. */
    static readonly frameQuat: typeof frameQuat;
    /** Whether a splat shows in no view: no opacity, an opacity below minAlpha, or no size. */
    static readonly cullInvisible: typeof cullInvisible;
    /** Whether a center is behind the eye or outside the depth range. */
    static readonly cullDepth: typeof cullDepth;
    /** Whether a center is further outside the frustum than clipXY. */
    static readonly cullClipXY: typeof cullClipXY;
    /** A covariance splat's 3x3 covariance in a frame. */
    static readonly viewCov: typeof viewCov;
    /** A splat's rotation and scales in a frame, with a sliver of thickness for flat splats. */
    static readonly viewBasis: typeof viewBasis;
    /** Anti-aliasing for ray evaluation: grows the scales by the pixel footprint and lowers the opacity to match, in place. */
    static readonly mipInflate: typeof mipInflate;
    /** Makes a 2D bound: vars for its NDC center, its angle and its half extents in pixels. */
    static readonly makeBound: typeof makeBound;
    /**
     * Sets a bound's angle and half extents from a 2D covariance in pixels.
     *
     * @return A bool node, false when the bound is too small to draw.
     */
    static readonly boundFromCov: typeof boundFromCov;
    /** Sets a bound that covers the screen, for a camera inside a splat. */
    static readonly screenBound: typeof screenBound;
    /**
     * Clips a bound to the screen, in place.
     *
     * @return A bool node, false when the bound is off screen.
     */
    static readonly clipBoundToScreen: typeof clipBoundToScreen;
    /**
     * Assigns the position of a bound's corner, at the depth of a view-space center.
     *
     * @return The corner's NDC.
     */
    static readonly boundCorner: typeof boundCorner;
    /** Encodes NDC within 2 of the center as 2 x 16 bits. */
    static readonly encodeNdc: typeof encodeNdc;
    /** Decodes encodeNdc's word. */
    static readonly decodeNdc: typeof decodeNdc;
    /** Encodes a negative view z as 20 bits of its float. */
    static readonly encodeDepth20: typeof encodeDepth20;
    /** Decodes encodeDepth20's code to a view z. */
    static readonly decodeDepth20: typeof decodeDepth20;
    /** Encodes an angle on [0, pi) as 12 bits. */
    static readonly encodeAngle12: typeof encodeAngle12;
    /** Decodes encodeAngle12's code. */
    static readonly decodeAngle12: typeof decodeAngle12;
    /**
     * Encodes a pixel scale as a log2 code of the given bits, never 0.
     *
     * @param [outward=false] Whether to round up, for bounds that must cover.
     */
    static readonly encodeLogScale: typeof encodeLogScale;
    /** Decodes encodeLogScale's code of the given bits. */
    static readonly decodeLogScale: typeof decodeLogScale;
    /** Encodes an opacity up to 2 as a byte, never 0, so that a zero byte can mark a culled eye. */
    static readonly encodeOpacity: typeof encodeOpacity;
    /** Decodes encodeOpacity's byte. */
    static readonly decodeOpacity: typeof decodeOpacity;
    /** Squashes a LoD-stretched opacity of 1 to 5 back to 1 to 2, for encodeOpacity. */
    static readonly storedOpacity: typeof storedOpacity;
    /**
     * Encodes a head-space center as a direction of 20 + 20 bits and a float distance.
     *
     * @return The direction word, the distance word, and the direction's low bits
     *   in bits 24 to 31, to OR into another word.
     */
    static readonly encodeCenter: typeof encodeCenter;
    /** Decodes encodeCenter's direction word, distance word and the word holding the low bits. */
    static readonly decodeCenter: any;
    /** Encodes a bound as 2 words, rounded outward. A zero second word marks a culled eye. */
    static readonly encodeBound: typeof encodeBound;
    /** Decodes encodeBound's words. */
    static readonly decodeBound: typeof decodeBound;
    /** Places a bound's corner and assigns the localDir and localCross varyings of its ray in the splat's whitened frame. */
    static readonly rayVertex: typeof rayVertex;
    /** The squared Mahalanobis distance of a ray's closest approach, from the localDir and localCross varyings. */
    static readonly rayDensity: typeof rayDensity;
    /** The squared Mahalanobis distance of a view-space center from the eye. */
    static readonly mahalanobis2: typeof mahalanobis2;
    /** The view-space point at a view depth under an NDC position. */
    static readonly unproject: any;
    /** The alpha of a squared Mahalanobis distance, with Spark's shaping for LoD opacities above 1. */
    static readonly fragmentAlpha: typeof fragmentAlpha;
}
