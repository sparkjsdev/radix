import {
  ArrayData,
  ArrayFormats,
  Sh,
  Splats,
  type ShPalette,
  type TypedArray,
} from "@sparkjsdev/radix";
import { fatal } from "./core/loadErrors.js";
import { LodFormats, type LodChunk } from "./core/LodFormat.js";
import { LodNodes, type LodNodesData } from "./core/LodNodes.js";
import type { LodLoadOptions, LodSource } from "./LodSource.js";

const CHUNK = LodFormats.CHUNK;
const STRIDE = LodNodes.STRIDE;

const taken = () =>
  new Error(
    "LodMemorySource: lodNodes is empty, as a table is once addTree took its nodes. A tree is added whole or through a source, not both",
  );

/**
 * A LodSource over a tree in memory, as loadLodSplats and buildLod return one.
 * Added through it, a tree is paged: a pager keeps the chunks its views need
 * in its pool, where addTree with the tree itself uploads every splat.
 */
export class LodMemorySource implements LodSource {
  /** The number of nodes in the tree. */
  readonly count: number;
  /** The number of chunks. The last one may have fewer nodes. */
  readonly chunks: number;
  private readonly splats: ArrayData;
  private readonly nodes: Uint32Array;
  private readonly shPalette?: ShPalette;
  // The bundles a chunk has: the splats, and their SH or labels
  private readonly bundles: string[];

  /**
   * Makes a source of a tree. It keeps the tree's arrays and copies a chunk's
   * rows at each load, so the tree is not given to addTree as well, which
   * empties lodNodes.
   *
   * @param tree.splats The tree's splats, a row per node, with their SH, or
   *   with their labels when there is a palette.
   * @param tree.lodNodes The tree's nodes.
   * @param [tree.shPalette] The palette of clustered SH, which every chunk
   *   comes with.
   */
  constructor({
    splats,
    lodNodes,
    shPalette,
  }: {
    splats: ArrayData;
    lodNodes: LodNodesData;
    shPalette?: ShPalette;
  }) {
    if (splats.count !== lodNodes.count) {
      throw new Error(
        `LodMemorySource: ${splats.count} splats for ${lodNodes.count} nodes`,
      );
    }
    this.splats = splats;
    this.nodes = lodNodes.bundles.lodNodes.channels.node.data;
    this.count = splats.count;
    if (this.nodes.length < this.count * STRIDE) {
      throw taken();
    }
    this.chunks = Math.max(1, Math.ceil(this.count / CHUNK));
    const labeled = shPalette !== undefined && splats.bundles.shLabel;
    this.shPalette = labeled ? shPalette : undefined;
    const sh = labeled ? undefined : Sh.find(splats.bundles);
    this.bundles = [
      Splats.get(splats).name,
      ...(sh ? [sh.name] : []),
      ...(labeled ? ["shLabel"] : []),
    ];
  }

  /** Copies one chunk's splats and nodes out of the tree. */
  load(
    chunk: number,
    { signal }: Partial<LodLoadOptions> = {},
  ): LodChunk | Promise<LodChunk> {
    signal?.throwIfAborted();
    if (!Number.isInteger(chunk) || chunk < 0 || chunk >= this.chunks) {
      throw fatal(
        new Error(`LodMemorySource: no chunk ${chunk} of ${this.chunks}`),
      );
    }
    if (this.nodes.length < this.count * STRIDE) {
      throw fatal(taken());
    }
    const base = chunk * CHUNK;
    const count = Math.min(CHUNK, this.count - base);
    const splats = new ArrayData({ count });
    for (const name of this.bundles) {
      const bundle = this.splats.bundles[name];
      const data: Record<string, TypedArray> = {};
      for (const [label, channel] of Object.entries(bundle.channels)) {
        const { components } = ArrayFormats.info(channel.format);
        data[label] = channel.data.slice(
          base * components,
          (base + count) * components,
        ) as TypedArray;
      }
      splats.addBundle(name, bundle.def, { data, meta: { ...bundle.meta } });
    }
    // A copy, since the pager hands a chunk's nodes to its selector's worker
    const lodNodes = LodNodes.make(count);
    lodNodes.bundles.lodNodes.channels.node.data.set(
      this.nodes.subarray(base * STRIDE, (base + count) * STRIDE),
    );
    return { splats, lodNodes, shPalette: this.shPalette };
  }
}
