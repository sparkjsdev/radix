import {
  boundCorner,
  boundFromCov,
  clipBoundToScreen,
  cullClipXY,
  cullDepth,
  cullInvisible,
  decodeAngle12,
  decodeBound,
  decodeCenter,
  decodeDepth20,
  decodeLogScale,
  decodeNdc,
  decodeOpacity,
  depthSortDistance,
  encodeAngle12,
  encodeBound,
  encodeCenter,
  encodeDepth20,
  encodeLogScale,
  encodeNdc,
  encodeOpacity,
  eyeFrame,
  fixedQuadSize,
  fragmentAlpha,
  frameQuat,
  gaussianAlpha,
  gaussianQuadSize,
  mahalanobis2,
  makeBound,
  mipInflate,
  output,
  radialSortDistance,
  rayDensity,
  rayVertex,
  screenBound,
  sortDistance,
  splatInView,
  storedOpacity,
  unproject,
  viewBasis,
  viewCov,
  weighted,
  type SplatForm,
} from "./projection.tsl.js";
import type {
  BuiltinProjection,
  BuiltinSplatProjection,
  ProjectionInputs,
  ResolvedSplatProjection,
  SplatProjectionDef,
} from "./projections.tsl.js";
import { SplatProjectionProgram } from "./SplatProjectionProgram.js";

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
export class SplatProjection {
  /** The built-in methods. */
  static readonly METHODS: readonly BuiltinProjection[] =
    SplatProjectionProgram.BUILTIN;

  /** The most uint32 words a projection writes per splat, for the eye count in use. */
  static readonly MAX_WORDS = SplatProjectionProgram.MAX_WORDS;

  /**
   * Registers a projection under a name. A name already registered is replaced,
   * and renderers using it rebuild at their next render.
   *
   * @param name The method name renderers use. A built-in name throws.
   * @return The definition after extends, with its defaults set.
   */
  static define<B extends BuiltinProjection>(
    name: string,
    def: SplatProjectionDef<ProjectionInputs[B]> & { extends: B },
  ): ResolvedSplatProjection<ProjectionInputs[B]>;
  static define<F extends SplatForm>(
    name: string,
    def: SplatProjectionDef<F>,
  ): ResolvedSplatProjection<F>;
  static define(
    name: string,
    def: SplatProjectionDef,
  ): ResolvedSplatProjection {
    return SplatProjectionProgram.define(name, def).def;
  }

  /**
   * Returns a registered projection's definition, frozen.
   *
   * @param name A registered name. An unknown one throws.
   */
  static get<M extends BuiltinProjection>(
    name: M,
  ): BuiltinSplatProjection<ProjectionInputs[M]>;
  static get(name: string): ResolvedSplatProjection;
  static get(name: string): ResolvedSplatProjection {
    return SplatProjectionProgram.of(name).def;
  }

  /** Lists every registered name, the built-in methods first. */
  static names(): string[] {
    return SplatProjectionProgram.names();
  }

  /**
   * Unregisters a projection and frees its programs. A renderer still set to the
   * name throws at its next render.
   *
   * @param name A registered name that is not built in.
   */
  static remove(name: string) {
    SplatProjectionProgram.remove(name);
  }

  /** The default quadSize part: undoes the LoD stretch and shrinks the quad to where a Gaussian falls below minAlpha. */
  static readonly gaussianQuadSize = gaussianQuadSize;
  /** A quadSize part that undoes the LoD stretch and never shrinks the quad. */
  static readonly fixedQuadSize = fixedQuadSize;
  /** The default alpha part: discards past the cutoff, then the Gaussian falloff of distanceSquared. */
  static readonly gaussianAlpha = gaussianAlpha;
  /**
   * The fragment stage's tail, for inside a fragment: the minAlpha discard, the
   * linear encoding where the target is linear, and the premultiply.
   *
   * @param rgb The sRGB color.
   * @param alpha The alpha, drawn as 1 when above it.
   * @return The premultiplied vec4.
   */
  static readonly output = output;
  /**
   * A named output that blends as the color does, so the target sums value
   * times alpha and the coverage. A float fills r, g and b.
   *
   * @return vec4(value * alpha, alpha).
   */
  static readonly weighted = weighted;

  /** The default sortDistance: radial or by depth, as sortRadial says. */
  static readonly sortDistance = sortDistance;
  /** A sortDistance: the distance from the head. */
  static readonly radialSortDistance = radialSortDistance;
  /** A sortDistance: the depth along the head's viewing direction plus sortDepthBias. */
  static readonly depthSortDistance = depthSortDistance;

  /**
   * The frame of an eye: its matrix from head space and its lens.
   *
   * @param v The eye, 0 or 1, as a number or a uint node.
   */
  static readonly eyeFrame = eyeFrame;
  /** A splat's center in a frame: in view space, in clip space and as NDC, with its depth of field blur. */
  static readonly splatInView = splatInView;
  /** A head-space rotation in a frame, normalized. */
  static readonly frameQuat = frameQuat;

  /** Whether a splat shows in no view: no opacity, an opacity below minAlpha, or no size. */
  static readonly cullInvisible = cullInvisible;
  /** Whether a center is behind the eye or outside the depth range. */
  static readonly cullDepth = cullDepth;
  /** Whether a center is further outside the frustum than clipXY. */
  static readonly cullClipXY = cullClipXY;

  /** A covariance splat's 3x3 covariance in a frame. */
  static readonly viewCov = viewCov;
  /** A splat's rotation and scales in a frame, with a sliver of thickness for flat splats. */
  static readonly viewBasis = viewBasis;
  /** Anti-aliasing for ray evaluation: grows the scales by the pixel footprint and lowers the opacity to match, in place. */
  static readonly mipInflate = mipInflate;

  /** Makes a 2D bound: vars for its NDC center, its angle and its half extents in pixels. */
  static readonly makeBound = makeBound;
  /**
   * Sets a bound's angle and half extents from a 2D covariance in pixels.
   *
   * @return A bool node, false when the bound is too small to draw.
   */
  static readonly boundFromCov = boundFromCov;
  /** Sets a bound that covers the screen, for a camera inside a splat. */
  static readonly screenBound = screenBound;
  /**
   * Clips a bound to the screen, in place.
   *
   * @return A bool node, false when the bound is off screen.
   */
  static readonly clipBoundToScreen = clipBoundToScreen;
  /**
   * Assigns the position of a bound's corner, at the depth of a view-space center.
   *
   * @return The corner's NDC.
   */
  static readonly boundCorner = boundCorner;

  /** Encodes NDC within 2 of the center as 2 x 16 bits. */
  static readonly encodeNdc = encodeNdc;
  /** Decodes encodeNdc's word. */
  static readonly decodeNdc = decodeNdc;
  /** Encodes a negative view z as 20 bits of its float. */
  static readonly encodeDepth20 = encodeDepth20;
  /** Decodes encodeDepth20's code to a view z. */
  static readonly decodeDepth20 = decodeDepth20;
  /** Encodes an angle on [0, pi) as 12 bits. */
  static readonly encodeAngle12 = encodeAngle12;
  /** Decodes encodeAngle12's code. */
  static readonly decodeAngle12 = decodeAngle12;
  /**
   * Encodes a pixel scale as a log2 code of the given bits, never 0.
   *
   * @param [outward=false] Whether to round up, for bounds that must cover.
   */
  static readonly encodeLogScale = encodeLogScale;
  /** Decodes encodeLogScale's code of the given bits. */
  static readonly decodeLogScale = decodeLogScale;
  /** Encodes an opacity up to 2 as a byte, never 0, so that a zero byte can mark a culled eye. */
  static readonly encodeOpacity = encodeOpacity;
  /** Decodes encodeOpacity's byte. */
  static readonly decodeOpacity = decodeOpacity;
  /** Squashes a LoD-stretched opacity of 1 to 5 back to 1 to 2, for encodeOpacity. */
  static readonly storedOpacity = storedOpacity;
  /**
   * Encodes a head-space center as a direction of 20 + 20 bits and a float distance.
   *
   * @return The direction word, the distance word, and the direction's low bits
   *   in bits 24 to 31, to OR into another word.
   */
  static readonly encodeCenter = encodeCenter;
  /** Decodes encodeCenter's direction word, distance word and the word holding the low bits. */
  static readonly decodeCenter = decodeCenter;
  /** Encodes a bound as 2 words, rounded outward. A zero second word marks a culled eye. */
  static readonly encodeBound = encodeBound;
  /** Decodes encodeBound's words. */
  static readonly decodeBound = decodeBound;

  /** Places a bound's corner and assigns the localDir and localCross varyings of its ray in the splat's whitened frame. */
  static readonly rayVertex = rayVertex;
  /** The squared Mahalanobis distance of a ray's closest approach, from the localDir and localCross varyings. */
  static readonly rayDensity = rayDensity;
  /** The squared Mahalanobis distance of a view-space center from the eye. */
  static readonly mahalanobis2 = mahalanobis2;
  /** The view-space point at a view depth under an NDC position. */
  static readonly unproject = unproject;
  /** The alpha of a squared Mahalanobis distance, with Spark's shaping for LoD opacities above 1. */
  static readonly fragmentAlpha = fragmentAlpha;
}
