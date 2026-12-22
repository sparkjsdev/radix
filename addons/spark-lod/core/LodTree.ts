import {
  defineBundle,
  type ArrayBundle,
  type ArrayData,
} from "@sparkjsdev/radix/core";

const LOD_TREE = defineBundle({ node: "uint32x2" });

/**
 * A LoD tree as files store it: one node per splat row, holding its child count
 * and the row of its first child. Row 0 is the root, a node's children are
 * consecutive rows after it, and a row without children is one of the input
 * splats.
 */
export class LodTree {
  /** The lodTree bundle: node, uint32x2. */
  static readonly BUNDLE = LOD_TREE;

  /** Finds the lodTree bundle beside the splats. */
  static find(data: ArrayData): ArrayBundle<typeof LOD_TREE> | undefined {
    const bundle = data.bundles.lodTree;
    return bundle?.channels.node?.format === "uint32x2"
      ? (bundle as ArrayBundle<typeof LOD_TREE>)
      : undefined;
  }
}
