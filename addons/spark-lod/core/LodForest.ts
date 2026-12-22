// What a selector's worker keeps, its methods the worker's messages in the order they were sent
import { TextureLayout } from "@sparkjsdev/radix/core";
import {
  LodCut,
  type LodCutTree,
  type LodFoveation,
  type LodPoint,
} from "./LodCut.js";
import { LodPageTable } from "./LodPageTable.js";

// One instance of a cut request: a tree, with the viewpoint in its frame
export interface LodCutInstance {
  tree: number;
  origin: LodPoint;
  facing: LodPoint;
  scale: number;
  ortho?: boolean;
  foveation?: Partial<LodFoveation>;
}

export interface LodCutRequest {
  instances: LodCutInstance[];
  budget?: number;
  // The viewpoint, whose last cut says whether the budget is expected to bind
  key?: number;
}

// One instance's list, in buffers of its own
export interface LodForestList {
  // Positions in the pool, or the tree's nodes, zero-padded to whole texture rows
  indices: Uint32Array<ArrayBuffer>;
  count: number;
  // For a streamed tree: the chunks the cut gave a priority, with LodPageTable's flags
  chunks?: Uint32Array<ArrayBuffer>;
  priorities?: Float32Array<ArrayBuffer>;
  flags?: Uint8Array<ArrayBuffer>;
}

export interface LodCutReply {
  // A list per instance, or undefined for a tree that is gone or has no root
  lists: (LodForestList | undefined)[];
  selected: number;
  visited: number;
  bound: boolean;
  ms: number;
}

interface Tree {
  chunks: (Uint32Array | undefined)[];
  floats: (Float32Array | undefined)[];
  // For a streamed tree, each chunk's slot
  slots?: Int32Array;
  // Chunks the pager retired, kept until it says whether they come back
  hidden: Map<number, Uint32Array>;
}

const floatsOf = (words: Uint32Array) =>
  new Float32Array(words.buffer, words.byteOffset, words.length);

const now = () =>
  typeof performance === "undefined" ? Date.now() : performance.now();

export class LodForest {
  private readonly trees = new Map<number, Tree>();
  private readonly cutter = new LodCut();
  private readonly bound = new Map<number, boolean>();

  // A whole tree: every node at once
  addTree(tree: number, nodes: Uint32Array) {
    this.trees.set(tree, {
      chunks: [nodes],
      floats: [floatsOf(nodes)],
      hidden: new Map(),
    });
  }

  // A streamed tree: its chunks come one at a time
  addStreamed(tree: number, chunks: number) {
    this.trees.set(tree, {
      chunks: new Array<Uint32Array | undefined>(chunks).fill(undefined),
      floats: new Array<Float32Array | undefined>(chunks).fill(undefined),
      slots: new Int32Array(chunks).fill(-1),
      hidden: new Map(),
    });
  }

  removeTree(tree: number) {
    this.trees.delete(tree);
  }

  // A chunk whose splats are in a slot of the pool
  addChunk(tree: number, chunk: number, slot: number, nodes: Uint32Array) {
    const entry = this.trees.get(tree);
    if (entry?.slots) {
      entry.chunks[chunk] = nodes;
      entry.floats[chunk] = floatsOf(nodes);
      entry.slots[chunk] = slot;
      entry.hidden.delete(chunk);
    }
  }

  // No cut reads the chunk from now on
  hideChunk(tree: number, chunk: number) {
    const entry = this.trees.get(tree);
    const nodes = entry?.chunks[chunk];
    if (entry && nodes) {
      entry.hidden.set(chunk, nodes);
      entry.chunks[chunk] = undefined;
      entry.floats[chunk] = undefined;
    }
  }

  // A hidden chunk is read again, from the slot it kept
  showChunk(tree: number, chunk: number) {
    const entry = this.trees.get(tree);
    const nodes = entry?.hidden.get(chunk);
    if (entry && nodes) {
      entry.hidden.delete(chunk);
      entry.chunks[chunk] = nodes;
      entry.floats[chunk] = floatsOf(nodes);
    }
  }

  // A hidden chunk's slot is free: its nodes go
  forgetChunk(tree: number, chunk: number) {
    const entry = this.trees.get(tree);
    if (entry?.slots && entry.hidden.delete(chunk)) {
      entry.slots[chunk] = -1;
    }
  }

  cut({ instances, budget, key }: LodCutRequest): LodCutReply {
    const start = now();
    // The instances whose trees are here
    const present: number[] = [];
    const views: LodCutTree[] = [];
    instances.forEach((instance, i) => {
      const tree = this.trees.get(instance.tree);
      if (tree) {
        present.push(i);
        views.push({
          chunks: tree.chunks,
          floats: tree.floats,
          slots: tree.slots,
          origin: instance.origin,
          facing: instance.facing,
          scale: instance.scale,
          ortho: instance.ortho,
          foveation: instance.foveation,
        });
      }
    });
    const result = this.cutter.select(views, {
      budget,
      bound: key !== undefined && this.bound.get(key) === true,
    });
    if (key !== undefined) {
      this.bound.set(key, result.bound);
    }

    const lists = new Array<LodForestList | undefined>(instances.length).fill(
      undefined,
    );
    present.forEach((i, at) => {
      const list = result.lists[at];
      if (list.rootless) {
        return;
      }
      const count = list.indices.length;
      const indices = new Uint32Array(TextureLayout.alignCapacity(count));
      indices.set(list.indices);
      const made: LodForestList = { indices, count };
      const { priorities, reads } = list;
      if (priorities && reads) {
        const { chunks } = views[at];
        let claimed = 0;
        for (let c = 0; c < priorities.length; c += 1) {
          claimed += priorities[c] > 0 ? 1 : 0;
        }
        made.chunks = new Uint32Array(claimed);
        made.priorities = new Float32Array(claimed);
        made.flags = new Uint8Array(claimed);
        for (let c = 0, n = 0; c < priorities.length; c += 1) {
          if (priorities[c] > 0) {
            made.chunks[n] = c;
            made.priorities[n] = priorities[c];
            made.flags[n] =
              (reads[c] ? LodPageTable.READ : 0) |
              (chunks[c] ? 0 : LodPageTable.MISSING);
            n += 1;
          }
        }
      }
      lists[i] = made;
    });
    return {
      lists,
      selected: result.selected,
      visited: result.visited,
      bound: result.bound,
      ms: now() - start,
    };
  }
}
