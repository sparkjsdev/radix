import {
  ArrayData,
  Encoding,
  Splats,
  defineBundle,
} from "@sparkjsdev/radix/core";
import { LodTree } from "./LodTree.js";

// Five words per node, interleaved for the traversal's cache:
//   0..2  center x, y, z as float32 bits
//   3     child count | half(ln size) << 16
//   4     first child's index in the whole tree
const LOD_NODES = defineBundle({ node: "uint32x5" }, { serialize: false });
const STRIDE = 5;
const MAX_CHILDREN = 0xffff;

/** A table of LoD nodes: an ArrayData with one lodNodes bundle. */
export type LodNodesData = ArrayData<{ lodNodes: typeof LOD_NODES }>;

// What an opacity above 1 adds to a node's size, after Spark's encode_lod_tree
const expansion = (opacity: number) =>
  opacity <= 1 ? 1 : 1 + 0.7 * (Math.min(opacity * 4 - 3, 5) - 1);

export const cutSize = (x: number, y: number, z: number, opacity: number) =>
  2 * expansion(opacity) * ((x + y + z) / 3);

// exp of every half float, so a size decodes with one load
let expHalfTable: Float32Array | undefined;
const expHalf = () => {
  if (!expHalfTable) {
    expHalfTable = new Float32Array(65536);
    for (let h = 0; h < 65536; h += 1) {
      expHalfTable[h] = Math.exp(Encoding.decodeHalf(h));
    }
  }
  return expHalfTable;
};

function tooMany(count: number, node: number): never {
  throw new Error(
    `LodNodes: node ${node} has ${count} children, more than ${MAX_CHILDREN}`,
  );
}

/**
 * The traversal's table of a LoD tree, in an ArrayData of its own (bundle
 * lodNodes, 20 bytes per node, never saved): per node its center, its size and
 * its children, which is all a traversal reads. It goes to a worker by itself,
 * and the splats can be dropped once they are on the GPU.
 *
 * A node's size is twice its mean scale, times what an opacity above 1 adds. A
 * table covers a whole tree, or one chunk of a streamed one.
 */
export class LodNodes {
  /** The lodNodes bundle: node, uint32x5, not serialized. */
  static readonly BUNDLE = LOD_NODES;
  /** Words per node. */
  static readonly STRIDE = STRIDE;

  /** Makes a table of count empty nodes. */
  static make(count: number): LodNodesData {
    return new ArrayData({ count }).addBundle("lodNodes", LOD_NODES);
  }

  /**
   * Builds the nodes of a table that has splats, of any layout, and a lodTree
   * bundle.
   *
   * @return A table with one node per splat row.
   */
  static from(data: ArrayData): LodNodesData {
    const tree = LodTree.find(data);
    if (!tree) {
      throw new Error("LodNodes.from: the table has no lodTree bundle");
    }
    const found = Splats.get(data);
    if (
      found.layout === "packedSplats" &&
      !Splats.packedEncodingOf(found.bundle).lodOpacity
    ) {
      console.warn(
        "LodNodes.from: packed splats without lodOpacity hold no opacity above 1, so merged nodes are too small",
      );
    }
    const count = data.count;
    const out = LodNodes.make(count);
    const words = out.bundles.lodNodes.channels.node.data;
    const floats = Encoding.floatView(words);
    const children = tree.channels.node.data;
    const decode = Splats.decoder(found.bundle);
    // Reused, so the loop allocates nothing
    const s = Splats.makeExtSplat();
    for (let i = 0; i < count; i += 1) {
      decode(i, s);
      const o = i * STRIDE;
      const childCount = children[i * 2];
      if (childCount > MAX_CHILDREN) {
        tooMany(childCount, i);
      }
      floats[o] = s.center.x;
      floats[o + 1] = s.center.y;
      floats[o + 2] = s.center.z;
      const { x, y, z } = s.scales;
      const size = cutSize(x, y, z, s.opacity);
      // A zero size is the half of -Infinity
      words[o + 3] =
        (childCount | (Encoding.encodeHalf(Math.log(size)) << 16)) >>> 0;
      words[o + 4] = children[i * 2 + 1];
    }
    return out;
  }

  /**
   * Fills nodes from columns of floats, as a file reader decodes them.
   *
   * @param nodes The table to fill.
   * @param row The first row filled.
   * @param columns The centers and scales, three floats per node, the opacities,
   *   and the child counts and first children.
   * @param count The number of nodes.
   */
  static fill(
    nodes: LodNodesData,
    row: number,
    columns: {
      center: ArrayLike<number>;
      scales: ArrayLike<number>;
      opacity: ArrayLike<number>;
      childCount: ArrayLike<number>;
      childStart: ArrayLike<number>;
    },
    count: number,
  ) {
    const words = nodes.bundles.lodNodes.channels.node.data;
    const floats = Encoding.floatView(words);
    const { center, scales, opacity, childCount, childStart } = columns;
    for (let i = 0, o = row * STRIDE; i < count; i += 1, o += STRIDE) {
      if (childCount[i] > MAX_CHILDREN) {
        tooMany(childCount[i], row + i);
      }
      floats[o] = center[i * 3];
      floats[o + 1] = center[i * 3 + 1];
      floats[o + 2] = center[i * 3 + 2];
      const size = cutSize(
        scales[i * 3],
        scales[i * 3 + 1],
        scales[i * 3 + 2],
        opacity[i],
      );
      words[o + 3] =
        (childCount[i] | (Encoding.encodeHalf(Math.log(size)) << 16)) >>> 0;
      words[o + 4] = childStart[i];
    }
  }

  /**
   * Lists the nodes without children, the splats a tree was built from.
   *
   * @return Their rows, in order.
   */
  static leaves(nodes: LodNodesData): Uint32Array<ArrayBuffer> {
    const words = nodes.bundles.lodNodes.channels.node.data;
    let count = 0;
    for (let i = 0; i < nodes.count; i += 1) {
      count += (words[i * STRIDE + 3] & 0xffff) === 0 ? 1 : 0;
    }
    const out = new Uint32Array(count);
    for (let i = 0, at = 0; i < nodes.count; i += 1) {
      if ((words[i * STRIDE + 3] & 0xffff) === 0) {
        out[at++] = i;
      }
    }
    return out;
  }

  /** Node i's size, in the tree's units. */
  static nodeSize(nodes: LodNodesData, i: number): number {
    return expHalf()[
      nodes.bundles.lodNodes.channels.node.data[i * STRIDE + 3] >>> 16
    ];
  }

  /** Node i's child count. */
  static childCount(nodes: LodNodesData, i: number): number {
    return nodes.bundles.lodNodes.channels.node.data[i * STRIDE + 3] & 0xffff;
  }

  /** Node i's first child, an index into the whole tree. */
  static childStart(nodes: LodNodesData, i: number): number {
    return nodes.bundles.lodNodes.channels.node.data[i * STRIDE + 4];
  }

  /** @internal exp of every half float */
  static readonly expHalf = expHalf;
}
