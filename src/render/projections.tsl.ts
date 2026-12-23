// The projection definition and the four built-in methods, after Spark's sparkProjections
import type { NodeMaterial } from "three/webgpu";
import type { SplatBindContext } from "../gpu/splatGenerator.js";
import type { EyeNodes } from "./splatCamera.js";
import type { SplatParamNodes } from "./splatParams.js";
import {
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
  eigenvector2,
  encodeAngle12,
  encodeBound,
  encodeCenter,
  encodeDepth20,
  encodeLogScale,
  encodeNdc,
  encodeOpacity,
  eyeFrame,
  frameQuat,
  mahalanobis2,
  makeBound,
  mipInflate,
  rayDensity,
  rayVertex,
  boundCorner,
  screenBound,
  splatInView,
  storedOpacity,
  unproject,
  viewBasis,
  viewCov,
  type Bound,
  type PreparedSplat,
  type SplatForm,
  type SplatInView,
  type SplatVaryings,
  type VertexOutputs,
} from "./projection.tsl.js";
import { GpuEncoding } from "../gpu/encoding.tsl.js";
import { GpuSplatMath } from "../gpu/math.tsl.js";
import { TSL, type TslNode } from "../gpu/tsl.js";

const { basisToQuat, quatConj, quatMul, quatRotate, scaleQuatMatrix } =
  GpuSplatMath;
const {
  decodeExtRgb,
  decodeHalf,
  decodeHalf2,
  decodeQuatOct32,
  encodeExtRgb,
  encodeHalf,
  encodeHalf2,
  encodeQuatOct32,
} = GpuEncoding;

const {
  If,
  bool,
  cross,
  dot,
  exp,
  float,
  floatBitsToUint,
  inverseSqrt,
  length,
  log,
  mat3,
  mat4,
  max,
  normalize,
  select,
  sqrt,
  transpose,
  uint,
  uintBitsToFloat,
  vec2,
  vec3,
  vec4,
} = TSL;

/** The projection methods Radix defines. */
export type BuiltinProjection = "ewa" | "3dgut" | "htgs" | "raygs";

/** How a renderer projects splats: a built-in method, or a name registered with SplatProjection.define. */
export type ProjectionMethod =
  | BuiltinProjection
  | (string & Record<never, never>);

/** The splat form each built-in method reads, by the method's name. */
export interface ProjectionInputs {
  /** Reads a covariance. */
  ewa: "cov";
  /** Reads scales and a rotation. */
  "3dgut": "splat";
  /** Reads scales and a rotation. */
  htgs: "splat";
  /** Reads scales and a rotation. */
  raygs: "splat";
}

/** The type of a varying. Float types interpolate, and integer types are flat. */
export type SplatVaryingType =
  | "float"
  | "vec2"
  | "vec3"
  | "vec4"
  | "uint"
  | "uvec2"
  | "uvec3"
  | "uvec4"
  | "int"
  | "ivec2"
  | "ivec3"
  | "ivec4";

/** What a projection's project gets: one splat, in the program that projects every splat. */
export interface ProjectContext<F extends SplatForm = SplatForm> {
  /** The splat in head space, in the projection's input form. */
  splat: PreparedSplat<F>;
  /** The splat in the head's view, with the first eye's lens. */
  head: SplatInView;
  /** The number of eyes, 1 or 2, known when the program is built. */
  eyes: number;
  /** The view and object params as uniform nodes. */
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
  /** The view and object params as uniform nodes. */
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
  /** The sRGB color. */
  rgb: TslNode;
  /** The stored opacity, where a value above 1 is a LoD stretch. */
  opacity: TslNode;
}

/** What the quadSize part gets. */
export interface QuadSizeContext {
  /** The opacity decode returned. */
  opacity: TslNode;
  /** The view and object params as uniform nodes. */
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
  /** The view and object params as uniform nodes. */
  params: SplatParamNodes;
  /** What the stage assigns: out.get("position") in clip space, and each varying by name. */
  out: VertexOutputs;
}

/** What the placeCorner part gets. */
export interface PlaceCornerContext extends VertexContext {
  /** The standard deviations the projected bound covers, from quadSize. */
  boundStdDev: TslNode;
  /** The standard deviations the quad should cover, from quadSize. */
  cutoffStdDev: TslNode;
}

/** The vertex stage in parts, run in this order. */
export interface VertexParts {
  /** Reads whether an eye draws the splat, and its color and opacity, from its words. */
  decode(ctx: { head: TslNode[]; eye: TslNode[] }): SplatLook;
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
  /** The view and object params as uniform nodes. */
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
  /** The splat's sRGB color. The outputs part gets the one that the color part returned. */
  rgb: TslNode;
  /** The alpha part's result. The outputs part gets the alpha drawn, at most 1. */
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
  color?(ctx: ShadeContext): { rgb: TslNode; alpha: TslNode };
  /**
   * Named values for the targets of a multiple-render-target pass, each a vec4.
   *
   * @default none
   */
  outputs?(ctx: ShadeContext): Record<string, TslNode>;
}

/** What a whole fragment stage returns: the premultiplied color, alone or as output beside named values. */
export type FragmentResult =
  | TslNode
  | ({
      /** The fragment's premultiplied color, as a vec4. */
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
  /** The name it is registered under. */
  readonly name: string;
  /** The splat form project gets: "splat" has scales and a rotation, "cov" a covariance. */
  readonly input: F;
  /** The uint32 words per splat that every eye shares. */
  readonly headWords: number;
  /** The uint32 words per splat for each eye. */
  readonly eyeWords: number;
  /**
   * The declared varyings with their types, the base's included, but not rgb, opacity and cutoff.
   */
  readonly varyings: Readonly<Record<string, SplatVaryingType>>;
  /**
   * Makes one splat's words. A projection that extends this one can call it from its own project.
   */
  project(ctx: ProjectContext<F>): ProjectedWords;
  /** The distance the sort key is made from, 0 or more, where larger draws first. */
  sortDistance(ctx: SortDistanceContext): TslNode;
  /**
   * Sets the uniforms project reads, before each object's dispatch. Unset when neither the
   * definition nor its base has one.
   */
  readonly bind?: (data: unknown, context: SplatBindContext) => void;
  /** The vertex stage: parts with their defaults set, or one function. */
  readonly vertex:
    | Readonly<ResolvedVertexParts>
    | ((ctx: VertexContext) => void);
  /** The fragment stage: parts with their defaults set, or one function. */
  readonly fragment:
    | Readonly<ResolvedFragmentParts>
    | ((ctx: FragmentContext) => FragmentResult);
  /**
   * Sets the draw material's state, such as its blending. Unset when neither the definition nor its
   * base has one.
   */
  readonly material?: (material: NodeMaterial) => void;
}

/** Vertex parts with their defaults set. Only center may be unset. */
export type ResolvedVertexParts = Required<Omit<VertexParts, "center">> &
  Pick<VertexParts, "center">;

/** Fragment parts with their defaults set. Only distanceSquared may be unset. */
export type ResolvedFragmentParts = Required<
  Omit<FragmentParts, "distanceSquared">
> &
  Pick<FragmentParts, "distanceSquared">;

/** A built-in projection, whose stages are parts. */
export interface BuiltinSplatProjection<
  F extends SplatForm = SplatForm,
> extends ResolvedSplatProjection<F> {
  /** The vertex stage's parts, all set. */
  readonly vertex: Readonly<Required<VertexParts>>;
  /** The fragment stage's parts, all set. */
  readonly fragment: Readonly<Required<FragmentParts>>;
}

const zeroWords = (n: number) =>
  Array.from({ length: n }, () => uint(0).toVar());

function assignWords(words: TslNode[], values: TslNode[]) {
  values.forEach((value, i) => words[i].assign(value));
}

const ewa: SplatProjectionDef<"cov"> = {
  input: "cov",
  headWords: 0,
  eyeWords: 4,
  varyings: { uv: "vec2" },

  project({ splat: s, eyes, params }) {
    const words: TslNode[][] = [];
    const visible = bool(false).toVar();

    for (let v = 0; v < eyes; v += 1) {
      const eye = splatInView(s, eyeFrame(v), params);
      const out = zeroWords(4);

      // The 2D Gaussian is only valid near its center, so cull on the center
      const ok = cullInvisible(s, params)
        .or(cullDepth(eye))
        .or(cullClipXY(eye, params))
        .not()
        .toVar();
      If(ok, () => {
        const { frame, center } = eye;
        const cov3D = viewCov(s, frame).toVar();
        const focal = frame.renderSize
          .mul(0.5)
          .mul(
            vec2(frame.projection.element(0).x, frame.projection.element(1).y),
          )
          .toVar();

        const J = mat3(vec3(0.0), vec3(0.0), vec3(0.0)).toVar();
        If(frame.isOrtho, () => {
          J.assign(
            mat3(vec3(focal.x, 0.0, 0.0), vec3(0.0, focal.y, 0.0), vec3(0.0)),
          );
        }).Else(() => {
          const invZ = float(1.0).div(center.z).toVar();
          const J1 = focal.mul(invZ).toVar();
          const J2 = J1.mul(center.xy).negate().mul(invZ).toVar();
          J.assign(
            mat3(vec3(J1.x, 0.0, J2.x), vec3(0.0, J1.y, J2.y), vec3(0.0)),
          );
        });

        const cov2D = transpose(J).mul(cov3D).mul(J).toVar();
        const a = cov2D.element(0).x.add(params.preBlurAmount).toVar();
        const d = cov2D.element(1).y.add(params.preBlurAmount).toVar();
        const b = cov2D.element(0).y.toVar();

        // Convolve with the anti-aliasing blur, compensating the opacity
        const detOrig = a.mul(d).sub(b.mul(b)).toVar();
        a.addAssign(eye.blur);
        d.addAssign(eye.blur);
        const opacity = s.opacity
          .mul(sqrt(max(0.0, detOrig.div(a.mul(d).sub(b.mul(b))))))
          .toVar();

        const contribution = opacity
          .mul(2 * Math.PI)
          .mul(sqrt(max(0.0, a.mul(d).sub(b.mul(b)))));
        const bound = makeBound();
        ok.assign(
          opacity
            .greaterThanEqual(params.minAlpha)
            .and(contribution.greaterThanEqual(params.minContribution))
            .and(boundFromCov(a, b, d, s.stdDev, params, bound)),
        );
        If(ok, () => {
          assignWords(out, [
            encodeNdc(eye.ndc),
            encodeDepth20(center.z).bitOr(
              encodeAngle12(bound.angle).shiftLeft(uint(20)),
            ),
            encodeExtRgb(s.splat.get("rgb")),
            encodeOpacity(storedOpacity(opacity))
              .bitOr(encodeLogScale(bound.scales.x, 12).shiftLeft(uint(8)))
              .bitOr(encodeLogScale(bound.scales.y, 12).shiftLeft(uint(20))),
          ]);
          visible.assign(true);
        });
      });

      words.push(out);
    }
    return { head: [], eyes: words, visible };
  },

  vertex: {
    decode: ({ eye }) => {
      const byte = eye[3].bitAnd(uint(0xff));
      return {
        visible: byte.notEqual(uint(0)),
        rgb: decodeExtRgb(eye[2]),
        opacity: decodeOpacity(byte),
      };
    },

    // The bound's center is the splat's
    center: ({ eye, view }) =>
      unproject(
        decodeNdc(eye[0]),
        decodeDepth20(eye[1].bitAnd(uint(0xfffff))),
        view.projection,
      ),

    placeCorner({ eye, view, corner, boundStdDev, cutoffStdDev, out }) {
      const bound: Bound = {
        ndc: decodeNdc(eye[0]),
        angle: decodeAngle12(eye[1].shiftRight(uint(20))),
        scales: vec2(
          decodeLogScale(eye[3].shiftRight(uint(8)).bitAnd(uint(0xfff)), 12),
          decodeLogScale(eye[3].shiftRight(uint(20)), 12),
        ),
      };

      // The bound is centered on the splat, so shrink the quad to the cutoff
      boundCorner(
        bound,
        vec3(0.0, 0.0, decodeDepth20(eye[1].bitAnd(uint(0xfffff)))),
        corner.mul(cutoffStdDev.div(boundStdDev)),
        view.projection,
        view.renderSize,
        out,
      );
      out.get("uv").assign(corner.mul(cutoffStdDev));
    },
  },

  fragment: { distanceSquared: ({ varyings: v }) => dot(v.uv, v.uv) },
};

// An encodeCenter center in an eye's view space. last is the word that holds the direction's low bits.
const eyeCenter = (
  view: EyeNodes,
  dir: TslNode,
  distance: TslNode,
  last: TslNode,
): TslNode =>
  view.fromHead.mul(vec4(decodeCenter(dir, distance, last), 1.0)).xyz;

// MIP-inflated once, in head space
function headBasis({ splat: s, head, params }: ProjectContext<"splat">) {
  const ok = cullInvisible(s, params).not().toVar();
  const opacity = s.opacity.toVar();
  const { quat, scales } = viewBasis(s, head.frame);
  mipInflate(head, quat, scales, opacity, params);
  ok.assign(ok.and(opacity.greaterThanEqual(params.minAlpha)));
  return { ok, opacity, quat, scales };
}

// Unscented transform of the 7 sigma points
function gutBound(
  eye: SplatInView,
  quat: TslNode,
  scales: TslNode,
  stdDev: TslNode,
  params: SplatParamNodes,
  bound: Bound,
): TslNode {
  const ok = bool(true).toVar();
  const basis = scaleQuatMatrix(scales.mul(Math.sqrt(3)), quat).toVar();
  const c = eye.center;
  const points = [
    c,
    c.add(basis.element(0)),
    c.sub(basis.element(0)),
    c.add(basis.element(1)),
    c.sub(basis.element(1)),
    c.add(basis.element(2)),
    c.sub(basis.element(2)),
  ];

  const halfSize = eye.frame.renderSize.mul(0.5).toVar();
  const inFront = bool(true).toVar();
  const pixels = points.map((point) => {
    const clip = eye.frame.projection.mul(vec4(point, 1.0)).toVar();
    inFront.assign(inFront.and(clip.w.greaterThan(0.0)));
    return clip.xy.div(clip.w).mul(halfSize).toVar();
  });

  If(inFront.not(), () => {
    screenBound(eye.frame, params, bound);
  }).Else(() => {
    const mean = vec2(0.0).toVar();
    for (let i = 1; i < 7; i += 1) {
      mean.addAssign(pixels[i].mul(1 / 6));
    }

    const d0 = pixels[0].sub(mean).toVar();
    const a = d0.x.mul(d0.x).mul(2.0).toVar();
    const b = d0.x.mul(d0.y).mul(2.0).toVar();
    const d = d0.y.mul(d0.y).mul(2.0).toVar();
    for (let i = 1; i < 7; i += 1) {
      const di = pixels[i].sub(mean).toVar();
      a.addAssign(di.x.mul(di.x).mul(1 / 6));
      b.addAssign(di.x.mul(di.y).mul(1 / 6));
      d.addAssign(di.y.mul(di.y).mul(1 / 6));
    }

    ok.assign(boundFromCov(a, b, d, stdDev, params, bound));
    bound.ndc.assign(mean.div(halfSize));
  });
  return ok;
}

// Exact dual-quadric outline of the stdDev-ellipsoid
function htgsBound(
  eye: SplatInView,
  quat: TslNode,
  scales: TslNode,
  stdDev: TslNode,
  params: SplatParamNodes,
  bound: Bound,
): TslNode {
  const ok = bool(true).toVar();
  const basis = scaleQuatMatrix(scales.mul(stdDev), quat).toVar();
  const T = eye.frame.projection
    .mul(
      mat4(
        vec4(basis.element(0), 0.0),
        vec4(basis.element(1), 0.0),
        vec4(basis.element(2), 0.0),
        vec4(eye.center, 1.0),
      ),
    )
    .toVar();
  const xs = vec3(T.element(0).x, T.element(1).x, T.element(2).x).toVar();
  const ys = vec3(T.element(0).y, T.element(1).y, T.element(2).y).toVar();
  const ws = vec3(T.element(0).w, T.element(1).w, T.element(2).w).toVar();
  const c3 = T.element(3).toVar();
  const qww = dot(ws, ws).sub(c3.w.mul(c3.w)).toVar();

  // An ellipse only if the camera is outside the ellipsoid
  const valid = qww.lessThan(0.0).and(c3.w.greaterThan(0.0)).toVar();
  const center = vec2(0.0).toVar();
  const a = float(0.0).toVar();
  const b = float(0.0).toVar();
  const d = float(0.0).toVar();
  If(valid, () => {
    const u = xs.mul(c3.w).sub(ws.mul(c3.x)).toVar();
    const v = ys.mul(c3.w).sub(ws.mul(c3.y)).toVar();
    const sww = dot(ws, ws).toVar();
    const xw = dot(xs, ws).toVar();
    const yw = dot(ys, ws).toVar();
    const invC2 = float(1.0).div(qww.mul(qww)).toVar();
    const halfSize = eye.frame.renderSize.mul(0.5).toVar();

    a.assign(
      dot(u, u)
        .sub(sww.mul(dot(xs, xs)).sub(xw.mul(xw)))
        .mul(invC2)
        .mul(halfSize.x)
        .mul(halfSize.x),
    );
    b.assign(
      dot(u, v)
        .sub(sww.mul(dot(xs, ys)).sub(xw.mul(yw)))
        .mul(invC2)
        .mul(halfSize.x)
        .mul(halfSize.y),
    );
    d.assign(
      dot(v, v)
        .sub(sww.mul(dot(ys, ys)).sub(yw.mul(yw)))
        .mul(invC2)
        .mul(halfSize.y)
        .mul(halfSize.y),
    );
    center.assign(eye.ndc.add(vec2(dot(ws, u), dot(ws, v)).div(c3.w.mul(qww))));
    valid.assign(
      a
        .greaterThan(0.0)
        .and(d.greaterThan(0.0))
        .and(a.mul(d).sub(b.mul(b)).greaterThan(0.0)),
    );
  });

  If(valid.not(), () => {
    screenBound(eye.frame, params, bound);
  }).Else(() => {
    ok.assign(boundFromCov(a, b, d, float(1.0), params, bound));
    bound.ndc.assign(center);
  });
  return ok;
}

type BoundOf = typeof gutBound;

// 3dgut and htgs: a 2D bound per eye, then max-response ray evaluation
function rayProjection(
  boundOf: BoundOf,
  shrinkToCutoff: boolean,
): SplatProjectionDef<"splat"> {
  return {
    input: "splat",
    headWords: 6,
    eyeWords: 2,
    // The ray in the splat's whitened frame, and its origin crossed with it
    varyings: { localDir: "vec3", localCross: "vec3" },

    project(ctx) {
      const { splat: s, eyes, params } = ctx;
      const { ok, opacity, quat, scales } = headBasis(ctx);
      const head = zeroWords(6);
      const words: TslNode[][] = [];
      const visible = bool(false).toVar();

      for (let v = 0; v < eyes; v += 1) {
        const eye = splatInView(s, eyeFrame(v), params);
        const out = zeroWords(2);

        If(ok.and(cullDepth(eye).not()), () => {
          const bound = makeBound();
          const eyeQuat = frameQuat(eye.frame, s.splat.get("quaternion"));
          If(
            boundOf(eye, eyeQuat, scales, s.stdDev, params, bound).and(
              clipBoundToScreen(eye.frame.renderSize, bound),
            ),
            () => {
              assignWords(out, encodeBound(bound));
              visible.assign(true);
            },
          );
        });

        words.push(out);
      }

      If(ok, () => {
        const [dir, distance, low] = encodeCenter(ctx.head.center);
        assignWords(head, [
          dir,
          distance,
          encodeExtRgb(s.splat.get("rgb")),
          encodeQuatOct32(quat),
          encodeHalf2(log(scales.xy)),
          encodeHalf(log(scales.z))
            .bitOr(encodeOpacity(storedOpacity(opacity)).shiftLeft(uint(16)))
            .bitOr(low),
        ]);
      });
      return { head, eyes: words, visible };
    },

    vertex: {
      decode: ({ head, eye }) => ({
        visible: eye[1].notEqual(uint(0)),
        rgb: decodeExtRgb(head[2]),
        opacity: decodeOpacity(head[5].shiftRight(uint(16)).bitAnd(uint(0xff))),
      }),

      center: ({ head, view }) => eyeCenter(view, head[0], head[1], head[5]),

      placeCorner({ head, eye, view, corner, boundStdDev, cutoffStdDev, out }) {
        const center = eyeCenter(view, head[0], head[1], head[5]).toVar();
        const quat = quatMul(
          view.fromHeadQuat,
          decodeQuatOct32(head[3]),
        ).toVar();
        const scales = exp(
          vec3(decodeHalf2(head[4]), decodeHalf(head[5])),
        ).toVar();

        // The 3dgut bound is centered on the splat, so it shrinks to the cutoff.
        // The htgs outline's center drifts with the std dev under perspective.
        const shrink = shrinkToCutoff
          ? cutoffStdDev.div(boundStdDev)
          : float(1.0);
        rayVertex(
          decodeBound(eye[0], eye[1]),
          center,
          quat,
          scales,
          corner,
          shrink,
          view.projection,
          view.isOrtho,
          view.renderSize,
          out,
        );
      },
    },

    fragment: { distanceSquared: ({ varyings }) => rayDensity(varyings) },
  };
}

// Every corner in front of the camera and outside the same edge
function quadOffScreen(
  projection: TslNode,
  mu: TslNode,
  axis0: TslNode,
  axis1: TslNode,
): TslNode {
  const c = projection.mul(vec4(mu, 1.0)).toVar();
  const a0 = projection.mul(vec4(axis0, 0.0)).toVar();
  const a1 = projection.mul(vec4(axis1, 0.0)).toVar();

  const inFront = bool(true).toVar();
  const outside = [
    bool(true).toVar(),
    bool(true).toVar(),
    bool(true).toVar(),
    bool(true).toVar(),
  ];
  for (let i = 0; i < 4; i += 1) {
    const clip = c
      .add((i & 1) === 0 ? a0.negate() : a0)
      .add((i & 2) === 0 ? a1.negate() : a1)
      .toVar();
    inFront.assign(inFront.and(clip.w.greaterThan(0.0)));
    outside[0].assign(outside[0].and(clip.x.lessThan(clip.w.negate())));
    outside[1].assign(outside[1].and(clip.x.greaterThan(clip.w)));
    outside[2].assign(outside[2].and(clip.y.lessThan(clip.w.negate())));
    outside[3].assign(outside[3].and(clip.y.greaterThan(clip.w)));
  }
  return inFront.and(outside[0].or(outside[1]).or(outside[2]).or(outside[3]));
}

// ok is false when the camera is inside the splat or the quad is off screen
function raygsFrame(
  eye: SplatInView,
  quat: TslNode,
  scales: TslNode,
  stdDev: TslNode,
) {
  const ok = bool(true).toVar();
  const kappa = stdDev.mul(stdDev).toVar();
  const c2 = mahalanobis2(eye.center, quat, scales).toVar();
  const muHat = vec3(0.0).toVar();
  If(eye.frame.isOrtho, () => {
    // Parallel rays: whiten the view direction instead of the center
    muHat.assign(
      normalize(quatRotate(quatConj(quat), vec3(0.0, 0.0, -1.0)).div(scales)),
    );
    c2.assign(1e18);
  }).Else(() => {
    // Skip the splat when the camera is inside its support, paper Sec. 3.2
    ok.assign(c2.greaterThan(kappa.mul(1.0001)));
    muHat.assign(
      quatRotate(quatConj(quat), eye.center).div(scales).mul(inverseSqrt(c2)),
    );
  });

  // Orthonormal basis of the plane orthogonal to mu_hat (Householder)
  const t = muHat
    .add(
      vec3(
        0.0,
        0.0,
        select(muHat.z.greaterThanEqual(0.0), float(1.0), float(-1.0)),
      ),
    )
    .toVar();
  const invDen = float(2.0).div(dot(t, t)).toVar();
  const q0 = quatRotate(
    quat,
    scales.mul(t.mul(t.x.mul(invDen)).sub(vec3(1.0, 0.0, 0.0))),
  ).toVar();
  const q1 = quatRotate(
    quat,
    scales.mul(t.mul(t.y.mul(invDen)).sub(vec3(0.0, 1.0, 0.0))),
  ).toVar();

  // Major eigenvector of Q^T Q, and u0 rotated 90 degrees from it
  const bxx = dot(q0, q0).toVar();
  const bxy = dot(q0, q1).toVar();
  const byy = dot(q1, q1).toVar();
  const diff = bxx.sub(byy);
  const eig1 = bxx
    .add(byy)
    .mul(0.5)
    .add(sqrt(max(0.0, diff.mul(diff).mul(0.25).add(bxy.mul(bxy)))))
    .toVar();
  const u1 = eigenvector2(bxx, bxy, byy, eig1).toVar();
  const u0 = vec2(u1.y.negate(), u1.x).toVar();

  const axis0 = q0.mul(u0.x).add(q1.mul(u0.y)).toVar();
  const axis1 = q0.mul(u1.x).add(q1.mul(u1.y)).toVar();
  const lengths = vec2(length(axis0), length(axis1)).toVar();
  ok.assign(ok.and(lengths.x.greaterThan(0.0)).and(lengths.y.greaterThan(0.0)));

  const zScale = stdDev
    .mul(inverseSqrt(max(float(1.0).sub(kappa.div(c2)), 1e-4)))
    .toVar();
  ok.assign(
    ok.and(
      quadOffScreen(
        eye.frame.projection,
        eye.center,
        axis0.mul(zScale),
        axis1.mul(zScale),
      ).not(),
    ),
  );

  const n0 = axis0.div(lengths.x).toVar();
  const n1 = axis1.div(lengths.y).toVar();
  return { ok, quat: basisToQuat(mat3(n0, n1, cross(n0, n1))), lengths, c2 };
}

// A tilted 3D quad with interpolated ray evaluation
const raygs: SplatProjectionDef<"splat"> = {
  input: "splat",
  headWords: 4,
  eyeWords: 3,
  varyings: { uv: "vec2", c2: "float" },

  project(ctx) {
    const { splat: s, eyes, params } = ctx;
    const { ok, opacity, scales } = headBasis(ctx);
    const head = zeroWords(4);
    const words: TslNode[][] = [];
    const visible = bool(false).toVar();

    for (let v = 0; v < eyes; v += 1) {
      const eye = splatInView(s, eyeFrame(v), params);
      const out = zeroWords(3);

      If(ok.and(cullDepth(eye).not()), () => {
        const eyeQuat = frameQuat(eye.frame, s.splat.get("quaternion"));
        const frame = raygsFrame(eye, eyeQuat, scales, s.stdDev);
        If(frame.ok, () => {
          assignWords(out, [
            encodeQuatOct32(frame.quat),
            floatBitsToUint(frame.c2),
            encodeHalf2(log(frame.lengths)),
          ]);
          visible.assign(true);
        });
      });

      words.push(out);
    }

    If(ok, () => {
      const [dir, distance, low] = encodeCenter(ctx.head.center);
      assignWords(head, [
        dir,
        distance,
        encodeExtRgb(s.splat.get("rgb")),
        encodeOpacity(storedOpacity(opacity)).bitOr(low),
      ]);
    });
    return { head, eyes: words, visible };
  },

  vertex: {
    decode: ({ head, eye }) => ({
      visible: eye[1].notEqual(uint(0)),
      rgb: decodeExtRgb(head[2]),
      opacity: decodeOpacity(head[3].bitAnd(uint(0xff))),
    }),

    center: ({ head, view }) => eyeCenter(view, head[0], head[1], head[3]),

    // z = (sqrt(kappa) / b) * corner with b = sqrt(1 - kappa / c^2). The quad is
    // built around the center, so the tighter cutoff applies directly.
    placeCorner({ head, eye, view, corner, cutoffStdDev, out }) {
      const center = eyeCenter(view, head[0], head[1], head[3]).toVar();
      const quat = decodeQuatOct32(eye[0]).toVar();
      const c2 = uintBitsToFloat(eye[1]).toVar();
      const lengths = exp(decodeHalf2(eye[2])).toVar();

      const kappa = cutoffStdDev.mul(cutoffStdDev);
      const z = corner
        .mul(
          cutoffStdDev.mul(
            inverseSqrt(max(float(1.0).sub(kappa.div(c2)), 1e-4)),
          ),
        )
        .toVar();
      const offset = quatRotate(
        quat,
        vec3(lengths.x.mul(z.x), lengths.y.mul(z.y), 0.0),
      );

      // The center's NDC depth with the corner's true w keeps interpolation
      // perspective-correct while avoiding near-plane clipping
      const centerClip = view.projection.mul(vec4(center, 1.0)).toVar();
      const clip = centerClip
        .add(view.projection.mul(vec4(offset, 0.0)))
        .toVar();
      out
        .get("position")
        .assign(
          vec4(clip.xy, centerClip.z.div(centerClip.w).mul(clip.w), clip.w),
        );
      out.get("uv").assign(z);
      out.get("c2").assign(c2);
    },
  },

  fragment: {
    // D = 1 / (1/c^2 + 1/|z|^2)
    distanceSquared({ varyings: v }) {
      const zz = dot(v.uv, v.uv).toVar();
      return zz.mul(v.c2).div(v.c2.add(zz));
    },
  },
};

export const BUILTIN_PROJECTIONS: {
  [M in BuiltinProjection]: SplatProjectionDef<ProjectionInputs[M]>;
} = {
  ewa,
  "3dgut": rayProjection(gutBound, true),
  htgs: rayProjection(htgsBound, false),
  raygs,
};
