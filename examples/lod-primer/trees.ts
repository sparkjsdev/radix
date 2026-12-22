// A whole tree as the lessons draw it: its levels counted for the picture of
// the tree, and the selector's cut repeated on this thread, so the picture can
// show how many nodes of each level a cut holds
import type { ArrayData } from "@sparkjsdev/radix";
import { LodCut, type LodFoveation } from "@sparkjsdev/radix/addons/spark-lod";
import type { Dots } from "./dots.js";
import { INK, hex, levelColor } from "./ink.js";
import { pacer } from "./pace.js";
import type { Rect, Stage } from "./stage.js";

export interface TreeInfo {
  count: number;
  // Each node's parent, -1 for the root
  parent: Int32Array;
  // A leaf's level is 0, and a node's is one more than its highest child's
  level: Uint8Array;
  // The root's level
  top: number;
  // The nodes at each level, and how many splats draw the tree cut at each level
  nodes: Uint32Array;
  splats: Uint32Array;
  // The first leaf under each node
  first: Uint32Array;
  leaves: Uint32Array;
}

// Reads a built tree's rows: each has a child count and the row of its first child
export async function treeInfo(splats: ArrayData): Promise<TreeInfo> {
  const rest = pacer();
  const tree = splats.bundles.lodTree.channels.node.data as Uint32Array;
  const count = splats.count;
  const parent = new Int32Array(count).fill(-1);
  const level = new Uint8Array(count);
  const first = new Uint32Array(count);
  let leafCount = 0;
  // Children come after their parents, so a pass from the end sees them first
  for (let node = count - 1; node >= 0; node -= 1) {
    if ((node & 0xffff) === 0) {
      await rest();
    }
    const children = tree[node * 2];
    const start = tree[node * 2 + 1];
    first[node] = children === 0 ? node : first[start];
    leafCount += children === 0 ? 1 : 0;
    for (let child = start; child < start + children; child += 1) {
      parent[child] = node;
      level[node] = Math.max(level[node], level[child] + 1);
    }
  }
  const top = level[0];
  const nodes = new Uint32Array(top + 1);
  const splatsAt = new Uint32Array(top + 1);
  const leaves = new Uint32Array(leafCount);
  let leaf = 0;
  for (let node = 0; node < count; node += 1) {
    if ((node & 0xffff) === 0) {
      await rest();
    }
    nodes[level[node]] += 1;
    if (tree[node * 2] === 0) {
      leaves[leaf] = node;
      leaf += 1;
    }
    // A node is drawn at the levels from its own up to just under its parent's
    const until = node === 0 ? top + 1 : level[parent[node]];
    for (let at = level[node]; at < until; at += 1) {
      splatsAt[at] += 1;
    }
  }
  return {
    count,
    parent,
    level,
    top,
    nodes,
    splats: splatsAt,
    first,
    leaves,
  };
}

const FAINT = hex(INK.faint);
const TEXT = hex(INK.text);

// Where the picture of a tree puts its rows in a rectangle
function rowsOf(rect: Rect, info: TreeInfo) {
  const rows = info.top + 1;
  const pitch = Math.min(16, rect.h / rows);
  return {
    pitch,
    // The middle of the root's row
    top: rect.y + (rect.h - rows * pitch) / 2 + pitch / 2,
    middle: rect.x + rect.w / 2,
    reach: Math.min(rect.w / 2 - 70, 330),
  };
}

// The level whose row of the picture is at a height, as a share of the way from the leaves to the root
export function levelAt(rect: Rect, info: TreeInfo, y: number) {
  const { pitch, top } = rowsOf(rect, info);
  const level = info.top - (y - top) / pitch;
  return Math.max(0, Math.min(1, level / Math.max(1, info.top)));
}

// The picture of a tree: a row for each level in the level's color, the
// root's on top, as wide as the level has nodes, with their number beside it.
// The row of a level set is marked, and a cut fills the share of each row
// that it holds.
export function drawTree(
  dots: Dots,
  rect: Rect,
  info: TreeInfo,
  { level, cut }: { level?: number; cut?: Uint32Array },
) {
  const { pitch, top, middle, reach } = rowsOf(rect, info);
  const most = Math.sqrt(info.nodes[0]);
  const thick = Math.min(4, pitch * 0.32);
  for (let at = info.top; at >= 0; at -= 1) {
    const y = top + (info.top - at) * pitch;
    const count = info.nodes[at];
    const half = Math.max(1.5, (reach * Math.sqrt(count)) / most);
    const color = levelColor(at / Math.max(1, info.top));
    const here = level !== undefined && Math.abs(level - at) < 0.5;
    // With a level set, the rows above it are yet to be climbed
    const lit =
      cut !== undefined ? 0.22 : level === undefined || at <= level ? 1 : 0.3;
    if (count <= 24) {
      // Few enough to show each node
      for (let k = 0; k < count; k += 1) {
        const x =
          count === 1 ? middle : middle - half + (2 * half * k) / (count - 1);
        dots.disc(x, y, Math.min(3, thick), color, lit);
      }
    } else {
      dots.box(middle, y, half, thick / 2, color, lit);
    }
    if (cut && cut[at] > 0) {
      // On the row's own scale, so a few nodes of a large level still show
      const part = Math.max(1.5, (reach * Math.sqrt(cut[at])) / most);
      dots.box(middle, y, part, thick / 2 + 0.6, color);
    }
    if (here) {
      // A pointer on either side of the level's row
      for (const side of [-1, 1]) {
        dots.head(middle + side * (half + 7), y, -side, 0, 6, 1.6, TEXT, 1, 3);
      }
    }
    dots.number(
      String(cut ? cut[at] : count),
      middle + reach + 60,
      y,
      Math.min(9, pitch * 0.7),
      here || (cut !== undefined && cut[at] > 0) ? TEXT : FAINT,
      1,
      true,
    );
  }
}

// The cut of a whole tree at the origin, made here as the selector's worker makes it
export class CutMirror {
  // The nodes of the latest cut at each level
  readonly byLevel: Uint32Array;
  private readonly cut = new LodCut();
  private readonly words: Uint32Array;
  private readonly info: TreeInfo;

  // words are the tree's nodes
  constructor(words: Uint32Array, info: TreeInfo) {
    this.words = words;
    this.info = info;
    this.byLevel = new Uint32Array(info.top + 1);
  }

  update(
    stage: Stage,
    options: {
      minPixels?: number;
      budget?: number;
      foveation?: Partial<LodFoveation>;
      // The instance's factor on every node's size
      detail?: number;
    },
  ) {
    const { camera } = stage.viewer;
    const pose = stage.viewer.pose;
    const facing = [
      -Math.sin(pose.yaw) * Math.cos(pose.pitch),
      Math.sin(pose.pitch),
      -Math.cos(pose.yaw) * Math.cos(pose.pitch),
    ] as const;
    const { lists } = this.cut.select(
      [
        {
          chunks: [this.words],
          origin: [pose.x, pose.y, pose.z],
          facing,
          scale: LodCut.scaleFor(
            options.minPixels ?? 1,
            camera.fov,
            stage.cameraPixels,
            options.detail,
          ),
        },
      ],
      { budget: options.budget, foveation: options.foveation },
    );
    this.byLevel.fill(0);
    const { indices } = lists[0];
    for (let i = 0; i < indices.length; i += 1) {
      this.byLevel[this.info.level[indices[i]]] += 1;
    }
  }
}
