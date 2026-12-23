import * as THREE from "three/webgpu";
import type { WebGPURenderer } from "three/webgpu";
import { ArrayData } from "../core/ArrayData.js";
import type { ShCodecName, ShDegree } from "../core/sh.js";
import { Splats, type BundleLike, type SplatLayout } from "../core/splats.js";
import { GpuArrayReader } from "./GpuArrayReader.js";
import { GpuArrays } from "./GpuArrays.js";
import { GpuShReader } from "./sh.tsl.js";
import { GpuSplatReader } from "./splatAccess.js";
import type { CovSplatNode, SplatNode } from "./splats.tsl.js";
import { TSL, type TslNode } from "./tsl.js";

const { uniform } = TSL;

/**
 * The object and viewpoint, as uniforms in the generator's or modifier's space.
 * Generators and modifiers run outside the render, where three's nodes for its
 * camera, scene, material or object do not work. Members may be added.
 */
export interface SplatGeneratorContext {
  /** The head's position, the camera's or the eyes' center. */
  viewOrigin: TslNode;
  /** The head's unit viewing direction. */
  viewForward: TslNode;
  /** A mat4 from this space to head space. */
  objectToHead: TslNode;
  /** A mat4 from head space to this space. */
  headToObject: TslNode;
  /** A mat4 from this space to world space. */
  objectToWorld: TslNode;
}

/**
 * SplatGeneratorContext's values for bind. They change for the next object, so
 * read them in bind.
 */
export interface SplatBindContext {
  /** The head's position, the camera's or the eyes' center. */
  viewOrigin: THREE.Vector3;
  /** The head's unit viewing direction. */
  viewForward: THREE.Vector3;
  /** The matrix from object space to head space. */
  objectToHead: THREE.Matrix4;
  /** The matrix from head space to object space. */
  headToObject: THREE.Matrix4;
  /** The matrix from object space to world space. */
  objectToWorld: THREE.Matrix4;
}

/**
 * Makes the splat of a given index in TSL. Its shader code is built once, and bind gives it an
 * object's data before each dispatch. Every splat it returns must have its index field set.
 */
export type SplatGenerator<Data = unknown> =
  | {
      /**
       * Makes a splat as scales and a rotation.
       *
       * @param [context=SplatGenerator.context] What Radix knows about the object
       *   and the viewpoint.
       * @return The splat, with its index field set.
       */
      generateSplat(index: TslNode, context?: SplatGeneratorContext): SplatNode;
      /**
       * Makes a splat as a covariance.
       *
       * @param [context=SplatGenerator.context] What Radix knows about the object
       *   and the viewpoint.
       * @return The splat, with its index field set.
       */
      generateCovSplat?(
        index: TslNode,
        context?: SplatGeneratorContext,
      ): CovSplatNode;
      /** Points the program at an object's data before its dispatch. */
      bind?: (data: Data, context?: SplatBindContext) => void;
    }
  | {
      /**
       * Makes a splat as scales and a rotation.
       *
       * @param [context=SplatGenerator.context] What Radix knows about the object
       *   and the viewpoint.
       * @return The splat, with its index field set.
       */
      generateSplat?(
        index: TslNode,
        context?: SplatGeneratorContext,
      ): SplatNode;
      /**
       * Makes a splat as a covariance.
       *
       * @param [context=SplatGenerator.context] What Radix knows about the object
       *   and the viewpoint.
       * @return The splat, with its index field set.
       */
      generateCovSplat(
        index: TslNode,
        context?: SplatGeneratorContext,
      ): CovSplatNode;
      /** Points the program at an object's data before its dispatch. */
      bind?: (data: Data, context?: SplatBindContext) => void;
    };

/** A generator of any data. */
export type AnySplatGenerator = SplatGenerator<never>;

/** A TSL function of a splat, with context in the modifier's space. */
export type SplatModifier = (
  splat: SplatNode,
  context?: SplatGeneratorContext,
) => SplatNode;
/** A SplatModifier of covariance splats. */
export type CovSplatModifier = (
  cov: CovSplatNode,
  context?: SplatGeneratorContext,
) => CovSplatNode;

/** The data of fromSplats objects. */
export interface StoredSplats {
  /** The splats in the generator's layout, with their SH or palette labels. */
  splats: GpuArrays;
  /** The index list for remap "indices". */
  indices?: GpuArrays;
  /** The palette for sh with palette. */
  shPalette?: GpuArrays;
}

/** SH for fromSplats, per splat or from a palette. */
export interface SplatShOptions {
  /** The codec the SH is stored in. SH in another is ignored. */
  codec: ShCodecName;
  /** The highest SH band to read. SH of a lower degree uses the bands it has. */
  degree: ShDegree;
  /**
   * Whether the SH comes from a palette.
   *
   * @default false
   */
  palette?: boolean;
}

function makeContext() {
  const values: SplatBindContext = {
    viewOrigin: new THREE.Vector3(),
    viewForward: new THREE.Vector3(0, 0, -1),
    objectToHead: new THREE.Matrix4(),
    headToObject: new THREE.Matrix4(),
    objectToWorld: new THREE.Matrix4(),
  };
  const nodes: SplatGeneratorContext = {
    viewOrigin: uniform(values.viewOrigin),
    viewForward: uniform(values.viewForward),
    objectToHead: uniform(values.objectToHead),
    headToObject: uniform(values.headToObject),
    objectToWorld: uniform(values.objectToWorld),
  };
  const set = (toWorld: THREE.Matrix4, toHead: THREE.Matrix4) => {
    values.objectToWorld.copy(toWorld);
    values.objectToHead.copy(toHead);
    values.headToObject.copy(toHead).invert();
    values.viewOrigin.setFromMatrixPosition(values.headToObject);
    values.viewForward.set(0, 0, -1).transformDirection(values.headToObject);
  };
  return { nodes, values, set };
}

// render/ sets both before each dispatch, since gpu/ cannot import it
export const generatorContext = makeContext();
export const modifierContext = makeContext();

/** Generator templates, under the same name as the SplatGenerator type. */
export const SplatGenerator = {
  /** The generator context, for code outside a generator call. */
  context: generatorContext.nodes,

  /**
   * A generator of stored splats at remap(i). Make it once, so every object
   * shares one program.
   *
   * @param [options.layout="extSplats"] The layout of the splat arrays.
   * @param [options.remap] "indices" to read an index list, or a TSL function
   *   of the index, by default the index itself.
   * @param [options.modifiers=[]] Functions run in turn after the SH is added.
   */
  fromSplats({
    layout = "extSplats",
    remap,
    modifiers = [],
    sh,
  }: {
    layout?: SplatLayout;
    remap?: "indices" | ((index: TslNode) => TslNode);
    modifiers?: SplatModifier[];
    sh?: SplatShOptions;
  } = {}): SplatGenerator<StoredSplats> {
    const reader = GpuSplatReader.for(layout);
    const list =
      remap === "indices" ? new GpuArrayReader(ArrayData.INDICES) : undefined;
    const shReader = sh ? new GpuShReader(sh) : undefined;
    const at = (i: TslNode) =>
      list ? list.load("index", i) : typeof remap === "function" ? remap(i) : i;
    const bind = ({ splats, indices, shPalette }: StoredSplats) => {
      reader.bind(splats);
      shReader?.bind(splats, shPalette);
      if (list) {
        if (!indices) {
          throw new Error(
            'SplatGenerator.fromSplats: remap "indices" needs { splats, indices } as data',
          );
        }
        list.bind(indices, "indices");
      }
    };
    const withSh =
      <N extends SplatNode | CovSplatNode>(load: (i: TslNode) => N) =>
      (i: TslNode, context = generatorContext.nodes): N => {
        if (!shReader) {
          return load(at(i));
        }
        const stored = at(i).toVar();
        return shReader.apply(load(stored), stored, context.viewOrigin);
      };
    const loadSplat = withSh((i) => reader.loadSplat(i));
    if (modifiers.length === 0) {
      return {
        generateSplat: loadSplat,
        generateCovSplat: withSh((i) => reader.loadCovSplat(i)),
        bind,
      };
    }
    return {
      generateSplat: (i, context = generatorContext.nodes) =>
        modifiers.reduce(
          (splat, modifier) => modifier(splat, context),
          loadSplat(i, context),
        ),
      bind,
    };
  },

  /**
   * Returns a fromSplats generator for the arrays' layout and SH, shared by arrays of the same kind
   * unless modifiers are given. With modifiers each call makes a generator with its own shader
   * programs: keep it, and free it with SplatProjector.dispose.
   *
   * @param [options.remap] "indices" to read an index list.
   * @param [options.modifiers] Functions run in turn on each splat.
   * @param [options.sh=4] Caps the SH degree, 0 or false for none.
   */
  forArrays(
    arrays: GpuArrays,
    {
      remap,
      modifiers,
      sh,
      shPalette,
    }: {
      remap?: "indices";
      modifiers?: SplatModifier[];
      sh?: ShDegree | 0 | false;
      shPalette?: GpuArrays;
    } = {},
  ): SplatGenerator<StoredSplats> {
    const layout = Splats.findBundle(
      arrays.bundles as Record<string, BundleLike>,
    )?.layout;
    if (!layout) {
      throw new Error(
        "SplatGenerator.forArrays: no splat bundle in these arrays",
      );
    }
    const found =
      sh === false || sh === 0
        ? undefined
        : GpuShReader.find(arrays, shPalette);
    const shOptions = found && {
      codec: found.codec,
      degree: Math.min(sh || 4, found.degree) as ShDegree,
      palette: found.palette,
    };
    if (modifiers) {
      return SplatGenerator.fromSplats({
        layout,
        remap,
        modifiers,
        sh: shOptions,
      });
    }
    const key = `${layout}|${remap ?? ""}|${shOptions ? `${shOptions.codec}|${shOptions.degree}|${shOptions.palette}` : ""}`;
    let generator = shared.get(key);
    if (!generator) {
      generator = SplatGenerator.fromSplats({ layout, remap, sh: shOptions });
      shared.set(key, generator);
    }
    return generator;
  },

  /**
   * An index list as GpuArrays.
   *
   * @param [into] Arrays to upload into instead of new ones.
   */
  indices(
    renderer: WebGPURenderer,
    list: ArrayLike<number>,
    into?: GpuArrays,
  ): GpuArrays {
    const data = new ArrayData({ count: list.length }).addBundle(
      "indices",
      ArrayData.INDICES,
    );
    data.bundles.indices.channels.index.data.set(list);
    const arrays =
      into ??
      new GpuArrays({ renderer, bundles: { indices: ArrayData.INDICES } });
    arrays.upload(data);
    return arrays;
  },

  /**
   * Sets the context uniforms for an object's dispatch. The renderer calls it.
   *
   * @param [space] A modifier space's matrices to world and head.
   */
  setContext(
    objectToWorld: THREE.Matrix4,
    worldToHead: THREE.Matrix4,
    space?: { toWorld: THREE.Matrix4; toHead: THREE.Matrix4 },
  ) {
    generatorContext.set(
      objectToWorld,
      scratch.multiplyMatrices(worldToHead, objectToWorld),
    );
    if (space) {
      modifierContext.set(space.toWorld, space.toHead);
    }
  },
};

const shared = new Map<string, SplatGenerator<StoredSplats>>();
const scratch = new THREE.Matrix4();
