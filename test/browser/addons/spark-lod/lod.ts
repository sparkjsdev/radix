// What the pager and selector checks share: a streamed tree kept in memory
// whose loads can be late or fail, cuts computed on this thread to compare
// with, and the source rows behind the pool rows a list indexes
import * as THREE from "three";
import {
  ArrayData,
  SplatCollection,
  type AnySplatObject,
  type GpuArrays,
  type SplatRenderer,
  type StoredSplats,
} from "@sparkjsdev/radix";
import {
  LodCut,
  LodMemorySource,
  LodNodes,
  type LodChunk,
  type LodFoveation,
  type LodLoadOptions,
} from "@sparkjsdev/radix/addons/spark-lod";
import type { WebGPURenderer } from "three/webgpu";
import { renderPixels } from "../../helpers.js";

export const CHUNK = 65536;

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// The nodes of a table with a lodTree bundle, as words
export function wordsOf(data: ArrayData): Uint32Array {
  const nodes = LodNodes.from(data);
  return nodes.bundles.lodNodes.channels.node.data.slice(0, nodes.count * 5);
}

// A streamed tree over a table in memory. Its loads take delay() milliseconds
// and fail when fails() says so.
export class MemorySource extends LodMemorySource {
  loads = 0;
  failed = 0;
  aborted = 0;
  touched: number[] = [];
  delay: () => number = () => 0;
  fails: () => boolean = () => false;

  constructor(data: ArrayData) {
    super({ splats: data, lodNodes: LodNodes.from(data) });
  }

  async load(chunk: number, options: LodLoadOptions): Promise<LodChunk> {
    this.loads += 1;
    const ms = this.delay();
    if (ms > 0) {
      await sleep(ms);
    }
    if (options.signal.aborted) {
      this.aborted += 1;
      throw new Error("aborted");
    }
    if (this.fails()) {
      this.failed += 1;
      throw new Error(`MemorySource: chunk ${chunk} failed on purpose`);
    }
    return super.load(chunk, options);
  }

  touch(chunks: ArrayLike<number>) {
    this.touched = Array.from(chunks);
  }
}

export interface CutView {
  camera: THREE.PerspectiveCamera;
  // The viewport height the cut is measured against
  height: number;
  minPixels?: number;
  budget?: number;
  foveation?: Partial<LodFoveation>;
  detail?: number;
  matrixWorld?: THREE.Matrix4;
}

// The cut of a whole tree on this thread, as the selector asks its worker for it: the nodes, sorted
export function referenceCut(words: Uint32Array, view: CutView): number[] {
  const { camera, height, minPixels = 1, detail = 1 } = view;
  camera.updateWorldMatrix(true, false);
  const inverse = (view.matrixWorld ?? new THREE.Matrix4()).clone().invert();
  const origin = new THREE.Vector3()
    .setFromMatrixPosition(camera.matrixWorld)
    .applyMatrix4(inverse);
  const facing = new THREE.Vector3(0, 0, -1)
    .transformDirection(camera.matrixWorld)
    .transformDirection(inverse);
  const { lists } = new LodCut().select(
    [
      {
        chunks: [words],
        origin: origin.toArray(),
        facing: facing.toArray(),
        scale:
          (detail * height * camera.projectionMatrix.elements[5]) /
          (2 * minPixels),
      },
    ],
    { budget: view.budget, foveation: view.foveation },
  );
  return [...lists[0].indices].sort((a, b) => a - b);
}

// Whether a set of nodes is a cut of the tree: every path from the root to a
// leaf meets exactly one of them
export function cutProblem(
  words: Uint32Array,
  nodes: number[],
): string | undefined {
  const chosen = new Set(nodes);
  if (chosen.size !== nodes.length) {
    return "a node is selected twice";
  }
  let reached = 0;
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (chosen.has(node)) {
      reached += 1;
      continue;
    }
    const children = words[node * 5 + 3] & 0xffff;
    if (children === 0) {
      return `leaf ${node} is under no selected node`;
    }
    const first = words[node * 5 + 4];
    for (let child = first; child < first + children; child += 1) {
      stack.push(child);
    }
  }
  return reached === nodes.length
    ? undefined
    : `${nodes.length - reached} selected nodes lie under another`;
}

// Finds the source row of a splat by its center's bits
export class SourceRows {
  private readonly rows = new Map<string, number>();
  private readonly a: Uint32Array;
  private readonly b: Uint32Array;

  constructor(data: ArrayData) {
    const { extA, extB } = data.bundles.extSplats.channels;
    this.a = extA.data as Uint32Array;
    this.b = extB.data as Uint32Array;
    for (let row = 0; row < data.count; row += 1) {
      this.rows.set(this.key(this.a, row), row);
    }
  }

  private key(a: Uint32Array, row: number) {
    return `${a[row * 4]}:${a[row * 4 + 1]}:${a[row * 4 + 2]}`;
  }

  // The source rows of the splats a list draws, sorted. Throws for a row that
  // is not the source's.
  async of(object: AnySplatObject): Promise<number[]> {
    const { splats, indices } = object.data as StoredSplats;
    const list = await indices!.read();
    const index = list.bundles.indices.channels.index.data as Uint32Array;
    const pool = await splats.read({ bundles: ["extSplats"] });
    const a = pool.bundles.extSplats.channels.extA.data as Uint32Array;
    const b = pool.bundles.extSplats.channels.extB.data as Uint32Array;
    const rows: number[] = [];
    for (let i = 0; i < object.count; i += 1) {
      const at = index[i];
      if (at >= pool.count) {
        throw new Error(`entry ${i} indexes row ${at} of ${pool.count}`);
      }
      const row = this.rows.get(this.key(a, at));
      if (row === undefined) {
        throw new Error(`entry ${i} draws row ${at}, which is no source row`);
      }
      for (let k = 0; k < 4; k += 1) {
        if (
          a[at * 4 + k] !== this.a[row * 4 + k] ||
          b[at * 4 + k] !== this.b[row * 4 + k]
        ) {
          throw new Error(
            `entry ${i} draws row ${at}, unlike source row ${row}`,
          );
        }
      }
      rows.push(row);
    }
    return rows.sort((x, y) => x - y);
  }
}

// Draws objects with a renderer: the collection, the CPU sort's order when it
// has one, and a render
export async function show(
  renderer: WebGPURenderer,
  splats: SplatRenderer,
  camera: THREE.Camera,
  objects: readonly (AnySplatObject | undefined)[],
  scene: THREE.Scene,
): Promise<Uint8Array> {
  splats.collection = new SplatCollection(objects);
  if (splats.sortMode === "cpu") {
    const view = splats.viewFor(camera);
    view.apply(await view.sort(camera));
  }
  return renderPixels(renderer, scene, camera);
}

export const indicesOf = async (arrays: GpuArrays, count: number) => {
  const read = await arrays.read();
  return [
    ...(read.bundles.indices.channels.index.data as Uint32Array).subarray(
      0,
      count,
    ),
  ].sort((a, b) => a - b);
};
