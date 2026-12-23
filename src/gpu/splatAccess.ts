import type { BundleDef } from "../core/bundles.js";
import { Splats, type BundleLike, type SplatLayout } from "../core/splats.js";
import { GpuArrayReader } from "./GpuArrayReader.js";
import type { GpuArrays } from "./GpuArrays.js";
import { GpuEncoding } from "./encoding.tsl.js";
import {
  GpuSplats,
  type CovSplatNode,
  type PbrNode,
  type SplatNode,
} from "./splats.tsl.js";
import { TSL, type TslNode } from "./tsl.js";

const { float, uint, uintBitsToFloat, uniform, vec3, vec4 } = TSL;

// name, else the standard name, else any bundle of the layout
function splatBundleName(
  arrays: GpuArrays,
  layout: SplatLayout,
  name?: string,
) {
  const bundles = arrays.bundles as Record<string, BundleLike>;
  const match = (
    name !== undefined ? [name] : [layout, ...Object.keys(bundles)]
  ).find((n) => bundles[n] && Splats.layoutOf(bundles[n]) === layout);
  if (match === undefined) {
    throw new Error(
      name !== undefined
        ? `Bundle ${name} is not ${layout}`
        : `No ${layout} bundle in these arrays`,
    );
  }
  return match;
}

/** Splat reads in TSL, one class per layout, whose loads read zero past count and set the index. */
export abstract class GpuSplatReader<
  D extends BundleDef = BundleDef,
> extends GpuArrayReader<D> {
  /** The splat layout it reads, which tells an AnyGpuSplatReader's class. */
  abstract readonly layout: SplatLayout;

  /** Makes a reader of a layout. It reads zero until bind is called. */
  static for(layout: "extSplats"): GpuExtSplatReader;
  static for(layout: "covSplats"): GpuCovSplatReader;
  static for(layout: "packedSplats"): GpuPackedSplatReader;
  static for(layout: SplatLayout): AnyGpuSplatReader;
  static for(layout: SplatLayout): AnyGpuSplatReader {
    return layout === "extSplats"
      ? new GpuExtSplatReader()
      : layout === "covSplats"
        ? new GpuCovSplatReader()
        : new GpuPackedSplatReader();
  }

  /**
   * Returns a reader for the splats in these arrays. Its layout tells its class.
   *
   * @param [name] The bundle, by default a standard name, else any splat
   *   bundle.
   */
  static from(arrays: GpuArrays, name?: string): AnyGpuSplatReader {
    const found = Splats.findBundle(
      arrays.bundles as Record<string, BundleLike>,
      name,
    );
    if (!found) {
      throw new Error(
        name !== undefined
          ? `Bundle ${name} is not a splat bundle`
          : "No extSplats, covSplats or packedSplats bundle in these arrays",
      );
    }
    return GpuSplatReader.for(found.layout).bind(arrays, found.name);
  }

  /**
   * Reads a splat bundle of arrays from now on.
   *
   * @param [arrays] The arrays, or none to read zero.
   * @param [name] The bundle, by default the layout's standard one, else any of
   *   the layout.
   */
  bind(arrays?: GpuArrays, name?: string): this {
    return super.bind(
      arrays,
      arrays && splatBundleName(arrays, this.layout, name),
    );
  }

  /** Loads a splat as scales and a rotation, converting a stored covariance. */
  abstract loadSplat(index: TslNode): SplatNode;
  /** Loads a splat as a covariance, converting stored scales and a rotation. */
  abstract loadCovSplat(index: TslNode): CovSplatNode;
  /** Loads a splat's center, a vec3 in object space. */
  abstract loadCenter(index: TslNode): TslNode;
  /** Loads a splat's base color. */
  abstract loadRgb(index: TslNode): TslNode;
  /** Loads a splat's opacity. 1 is opaque, and merged LoD splats can be higher. */
  abstract loadOpacity(index: TslNode): TslNode;
}

/** Reads extSplats bundles. */
export class GpuExtSplatReader extends GpuSplatReader<typeof Splats.EXT> {
  /** The splat layout it reads. */
  readonly layout = "extSplats";

  /** Builds a reader of extSplats bundles. It reads zero until bind is called. */
  constructor() {
    super(Splats.EXT);
  }

  /** Loads a splat as scales and a rotation, as stored. */
  loadSplat(index: TslNode) {
    return GpuSplats.withIndex(
      GpuSplats.decodeExt(this.load("extA", index), this.load("extB", index)),
      index,
    );
  }

  /** Loads a splat as a covariance, computed from its scales and rotation. */
  loadCovSplat(index: TslNode) {
    return GpuSplats.toCov(this.loadSplat(index));
  }

  /** Loads a splat's normal, roughness and metallic. */
  loadPbr(index: TslNode): PbrNode {
    return GpuSplats.decodeExtPbr(
      this.load("extA", index),
      this.load("extB", index),
    );
  }

  /** Loads a splat's center, a vec3, from extA alone. */
  loadCenter(index: TslNode) {
    return uintBitsToFloat(this.load("extA", index).xyz);
  }

  /** Loads a splat's base color, a vec3, from extB alone. */
  loadRgb(index: TslNode) {
    return GpuEncoding.decodeExtRgb(this.load("extB", index).x);
  }

  /** Loads a splat's opacity, up to 255 / 128, from extA alone. */
  loadOpacity(index: TslNode) {
    return GpuEncoding.decodeLodOpacity(
      this.load("extA", index).w.shiftRight(uint(24)),
    );
  }
}

/** Reads covSplats bundles. */
export class GpuCovSplatReader extends GpuSplatReader<typeof Splats.COV> {
  /** The splat layout it reads. */
  readonly layout = "covSplats";

  /** Builds a reader of covSplats bundles. It reads zero until bind is called. */
  constructor() {
    super(Splats.COV);
  }

  /** Loads a splat as scales and a rotation, by a Jacobi eigendecomposition per call. */
  loadSplat(index: TslNode) {
    return GpuSplats.fromCov(this.loadCovSplat(index));
  }

  /** Loads a splat as a covariance, as stored. */
  loadCovSplat(index: TslNode) {
    return GpuSplats.withIndex(
      GpuSplats.decodeCov(this.load("covA", index), this.load("covB", index)),
      index,
    );
  }

  /** Loads a splat's center, a vec3, from covA alone. */
  loadCenter(index: TslNode) {
    return uintBitsToFloat(this.load("covA", index).xyz);
  }

  /** Loads a splat's base color, a vec3, from covB alone. */
  loadRgb(index: TslNode) {
    return GpuEncoding.decodeExtRgb(this.load("covB", index).x);
  }

  /** Loads a splat's opacity, up to 255 / 128, from covA alone. */
  loadOpacity(index: TslNode) {
    return GpuEncoding.decodeLodOpacity(
      this.load("covA", index).w.shiftRight(uint(24)),
    );
  }
}

/** Reads packedSplats bundles. */
export class GpuPackedSplatReader extends GpuSplatReader<typeof Splats.PACKED> {
  /** The splat layout it reads. */
  readonly layout = "packedSplats";
  /** vec4(rgbMin, rgbMax, lnScaleMin, lnScaleMax), set by bind. */
  readonly encoding: TslNode;
  /** What the opacity byte is scaled by, 2 with lodOpacity and else 1, set by bind. */
  readonly opacityScale: TslNode;

  /** Builds a reader of packedSplats bundles. It reads zero until bind is called. */
  constructor() {
    super(Splats.PACKED);
    const { rgbMin, rgbMax, lnScaleMin, lnScaleMax } =
      Splats.DEFAULT_PACKED_ENCODING;
    this.encoding = uniform(vec4(rgbMin, rgbMax, lnScaleMin, lnScaleMax));
    this.opacityScale = uniform(1);
  }

  /**
   * Reads a splat bundle of arrays from now on.
   *
   * @param [arrays] The arrays, or none to read zero.
   * @param [name] The bundle, by default the layout's standard one, else any of
   *   the layout.
   */
  bind(arrays?: GpuArrays, name?: string): this {
    const bundle = arrays && splatBundleName(arrays, this.layout, name);
    super.bind(arrays, bundle);
    const { rgbMin, rgbMax, lnScaleMin, lnScaleMax, lodOpacity } =
      arrays && bundle
        ? Splats.packedEncodingOf(arrays.bundle(bundle))
        : Splats.DEFAULT_PACKED_ENCODING;
    this.encoding.value.set(rgbMin, rgbMax, lnScaleMin, lnScaleMax);
    this.opacityScale.value = lodOpacity ? 2 : 1;
    return this;
  }

  /** Loads a splat as scales and a rotation, as stored. */
  loadSplat(index: TslNode) {
    return GpuSplats.withIndex(
      GpuSplats.decodePacked(
        this.load("packed", index),
        this.encoding,
        this.opacityScale,
      ),
      index,
    );
  }

  /** Loads a splat as a covariance, computed from its scales and rotation. */
  loadCovSplat(index: TslNode) {
    return GpuSplats.toCov(this.loadSplat(index));
  }

  /** Loads a splat's center, a vec3. */
  loadCenter(index: TslNode) {
    const p = this.load("packed", index).toVar();
    return vec3(
      GpuEncoding.decodeHalf(p.y),
      GpuEncoding.decodeHalf(p.y.shiftRight(uint(16))),
      GpuEncoding.decodeHalf(p.z),
    );
  }

  /** Loads a splat's base color, a vec3, by decoding the whole splat. */
  loadRgb(index: TslNode) {
    return this.loadSplat(index).get("rgb");
  }

  /** Loads a splat's opacity, up to 1, or up to 2 with lodOpacity. */
  loadOpacity(index: TslNode) {
    return float(this.load("packed", index).x.shiftRight(uint(24)))
      .div(255.0)
      .mul(this.opacityScale);
  }
}

/** A reader of any layout, whose layout tells its class. */
export type AnyGpuSplatReader =
  | GpuExtSplatReader
  | GpuCovSplatReader
  | GpuPackedSplatReader;
