import * as THREE from "three/webgpu";
import type { ShDegree } from "../core/sh.js";
import { Splats, type BundleLike } from "../core/splats.js";
import type { GpuArrays } from "../gpu/GpuArrays.js";
import {
  SplatGenerator,
  type AnySplatGenerator,
  type StoredSplats,
} from "../gpu/splatGenerator.js";
import type { SplatObjectParams } from "./splatParams.js";

/** Splats of a generator placed in the world, one entry of a collection. */
export interface SplatObject<Data = unknown> {
  /** What makes the object's splats, in the object's own space. */
  readonly generator: SplatGenerator<Data>;
  /** What generator.bind gets before each of the object's dispatches. */
  readonly data?: Data;
  /** The number of splats, which the generator makes at indices 0 to count - 1. */
  readonly count: number;
  /**
   * The object's world transform, or a function returning it, read every render.
   *
   * @default the identity
   */
  matrixWorld?: THREE.Matrix4 | (() => THREE.Matrix4);
  /** Object params overriding the view's and the renderer's, read every render. */
  params?: Partial<SplatObjectParams>;
  /** What the projection's bind gets before each of the object's dispatches, read every render. */
  projectionData?: unknown;
  /**
   * Called once no renderer uses this object any more, to free or pool what it
   * owns. With the CPU sort that is a few frames after its collection is
   * replaced. A released object is not drawn again: make a new one. Data that
   * several objects read is freed by the app after the last of them.
   */
  release?: () => void;
}

/** A splat object of any data. */
export type AnySplatObject = Omit<SplatObject, "generator" | "data"> & {
  /** What makes the object's splats, in the object's own space. */
  readonly generator: AnySplatGenerator;
  /** What generator.bind gets before each of the object's dispatches. */
  readonly data?: unknown;
};

/** An object of a collection, at its offset in the projected splats. */
export interface MappedObject {
  /** The object given to the collection. */
  readonly object: AnySplatObject;
  /** The index of the object's first splat in the projected splats. */
  readonly offset: number;
}

const IDENTITY = new THREE.Matrix4();
const LOCKED = ["generator", "data", "count"] as const;

/**
 * An immutable, ordered list of the objects a renderer draws. A change in which
 * objects it holds or in their counts needs a new collection.
 */
export class SplatCollection {
  /** A collection with no objects, which draws nothing. */
  static readonly EMPTY = new SplatCollection([]);

  /** The objects in the order given, each with the offset of its first splat. */
  readonly objects: readonly MappedObject[];
  /** The number of splats in all objects. */
  readonly count: number;

  /**
   * Makes a collection, locking generator, data and count on each object.
   *
   * @param objects The objects, in drawing order. An undefined entry is left
   *   out, so a list with gaps needs no filter.
   */
  constructor(objects: readonly (AnySplatObject | undefined)[]) {
    let offset = 0;
    this.objects = Object.freeze(
      objects.flatMap((object) => {
        if (!object) {
          return [];
        }
        for (const key of LOCKED) {
          Object.defineProperty(object, key, {
            value: object[key],
            writable: false,
            configurable: false,
            enumerable: true,
          });
        }
        const mapped = Object.freeze({ object, offset });
        offset += object.count;
        return [mapped];
      }),
    );
    this.count = offset;
  }

  /**
   * Checks an object's data against its generator's type.
   *
   * @return The object, unchanged.
   */
  static object<Data>(object: SplatObject<Data>): SplatObject<Data> {
    return object;
  }

  /**
   * Makes an object for splat arrays, drawn with their spherical harmonics.
   *
   * @param [options] The object's other fields, and its spherical harmonics.
   * @param [options.count=arrays.count] The number of splats.
   * @param [options.sh=4] The highest spherical-harmonics degree drawn, 0 to 4,
   *   or false for none.
   * @param [options.shPalette] The arrays of an SH palette.
   */
  static arrays(
    arrays: GpuArrays,
    {
      sh,
      shPalette,
      ...object
    }: Partial<Omit<SplatObject, "generator" | "data">> & {
      sh?: ShDegree | 0 | false;
      shPalette?: GpuArrays;
    } = {},
  ): SplatObject<StoredSplats> {
    if (!Splats.findBundle(arrays.bundles as Record<string, BundleLike>)) {
      throw new Error(
        "SplatCollection.arrays: no splat bundle in these arrays",
      );
    }
    const generator = SplatGenerator.forArrays(arrays, { sh, shPalette });
    return {
      count: arrays.count,
      ...object,
      generator,
      data: { splats: arrays, shPalette },
    };
  }

  /**
   * Returns an object's world transform for this render.
   *
   * @return Its world transform, or the identity.
   */
  static matrixWorldOf(object: AnySplatObject): THREE.Matrix4 {
    return (
      (typeof object.matrixWorld === "function"
        ? object.matrixWorld()
        : object.matrixWorld) ?? IDENTITY
    );
  }
}
