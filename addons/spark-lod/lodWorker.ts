// The code of spark-lod's workers (workers.ts), on the library's core module
import {
  ArrayData,
  ShPalette,
  type CoordinateSystem,
  type Progress,
  type ProgressStage,
  type ShTarget,
  type SplatRequestInit,
  type SplatTarget,
  type TransferableArrayData,
} from "@sparkjsdev/radix/core";
import { LodBuilder, type LodBuildOptions } from "./core/LodBuilder.js";
import { LodFiles, type LodTreeNeed } from "./core/LodFiles.js";
import { LodForest, type LodCutRequest } from "./core/LodForest.js";
import type { LodFormat } from "./core/LodFormat.js";
import { RadChunkDecoder, type RadChunkHeader } from "./core/radChunk.js";

export interface LodWorkerContext {
  // Throws once the call is cancelled
  progress: Progress;
  signal: AbortSignal;
}

// This worker's chunk decodes, with the palettes of the files it decoded for last
const decoder = new RadChunkDecoder();

// The trees of the selector this worker serves, if it serves one
let forest: LodForest | undefined;
const trees = () => (forest ??= new LodForest());

export const handlers = {
  // Answers at once, or after a wait in milliseconds
  ping({ value, wait }: { value: number; wait?: number }) {
    return wait
      ? new Promise<{ value: number }>((resolve) =>
          setTimeout(() => resolve({ value }), wait),
        )
      : { value };
  },

  // A file with a LoD tree: its splats without the lodTree bundle, and its
  // nodes. One without a tree: its splats, where the tree is optional.
  async loadLodSplats(
    {
      url,
      bytes,
      name,
      layout,
      encoding,
      sh,
      coordinateSystem,
      request,
      tree,
    }: SplatTarget & {
      url?: string;
      bytes?: Uint8Array<ArrayBuffer>;
      name?: string;
      sh?: ShTarget;
      coordinateSystem?: CoordinateSystem;
      request?: SplatRequestInit;
      tree?: LodTreeNeed;
    },
    { progress, signal }: LodWorkerContext,
  ) {
    const options = {
      onProgress: progress,
      layout,
      encoding,
      sh,
      coordinateSystem,
      name,
      tree,
    };
    const { splats, lodNodes, shPalette } = bytes
      ? await LodFiles.decode(bytes, options)
      : await LodFiles.fetch(url!, {
          ...options,
          init: { ...request, signal },
        });
    return {
      splats: splats.toTransferable(),
      lodNodes: lodNodes?.toTransferable(),
      shPalette: shPalette?.data.toTransferable(),
    };
  },

  // One RAD chunk in a pool's format, with its nodes. A chunk that needs its
  // file's palette, which this worker does not have, comes back as its bytes,
  // undecoded, for a call that sends the palette along.
  async decodeChunk({
    header,
    bytes,
    format,
    paletteKey,
    palette,
    needsPalette,
    hasPalette,
  }: {
    header: RadChunkHeader;
    bytes: Uint8Array<ArrayBuffer>;
    format: LodFormat;
    paletteKey: string;
    palette?: TransferableArrayData;
    // Whether the chunk expands with a palette that another chunk holds
    needsPalette: boolean;
    // Whether the page has the file's palette, so none is sent back
    hasPalette: boolean;
  }) {
    if (palette) {
      decoder.keep(
        paletteKey,
        new ShPalette(ArrayData.fromTransferable(palette)),
      );
    }
    const chunk = await decoder.decode(
      header,
      bytes,
      format,
      paletteKey,
      needsPalette,
    );
    if (!chunk) {
      return { bytes };
    }
    return {
      splats: chunk.splats.toTransferable(),
      lodNodes: chunk.lodNodes.toTransferable(),
      // A copy, since the worker keeps the palette
      shPalette: hasPalette
        ? undefined
        : chunk.shPalette?.data.clone().toTransferable(),
    };
  },

  // A tree over a table's splats
  buildLod(
    {
      data,
      ...options
    }: { data: TransferableArrayData } & Omit<LodBuildOptions, "onProgress">,
    { progress }: LodWorkerContext,
  ) {
    const { splats, lodNodes } = LodBuilder.build(
      ArrayData.fromTransferable(data),
      { ...options, onProgress: (fraction) => progress(fraction, "encoding") },
    );
    return {
      splats: splats.toTransferable(),
      lodNodes: lodNodes.toTransferable(),
    };
  },

  // A selector's messages, each answered in the order sent, which is what a
  // pager's acknowledgements rely on

  addTree({ tree, nodes }: { tree: number; nodes: Uint32Array }) {
    trees().addTree(tree, nodes);
  },

  addStreamed({ tree, chunks }: { tree: number; chunks: number }) {
    trees().addStreamed(tree, chunks);
  },

  removeTree({ tree }: { tree: number }) {
    trees().removeTree(tree);
  },

  addChunk({
    tree,
    chunk,
    slot,
    nodes,
  }: {
    tree: number;
    chunk: number;
    slot: number;
    nodes: Uint32Array;
  }) {
    trees().addChunk(tree, chunk, slot, nodes);
  },

  hideChunk({ tree, chunk }: { tree: number; chunk: number }) {
    trees().hideChunk(tree, chunk);
  },

  showChunk({ tree, chunk }: { tree: number; chunk: number }) {
    trees().showChunk(tree, chunk);
  },

  forgetChunk({ tree, chunk }: { tree: number; chunk: number }) {
    trees().forgetChunk(tree, chunk);
  },

  cut(request: LodCutRequest) {
    return trees().cut(request);
  },
};

export type LodWorkerHandlers = typeof handlers;

type Handler = (args: unknown, context: LodWorkerContext) => unknown;

function throttled(id: number): Progress {
  let last = 0;
  let lastStage: ProgressStage | undefined;
  let highest = 0;
  return (fraction, stage) => {
    highest = Math.max(highest, fraction);
    const now = performance.now();
    if (now - last >= 50 || stage !== lastStage || highest >= 1) {
      last = now;
      lastStage = stage;
      self.postMessage({ id, progress: [highest, stage] });
    }
  };
}

// A worker's message loop: { id, name, args } runs a handler and answers
// { id, result } or { id, error }, and { id, cancel } aborts that call's signal.
// Handlers that return no promise answer in the order of their messages.
export function serve() {
  const calls = new Map<number, AbortController>();
  self.onmessage = async (
    event: MessageEvent<{
      id: number;
      name: string;
      args: unknown;
      cancel?: boolean;
    }>,
  ) => {
    const { id, name, args, cancel } = event.data;
    if (cancel) {
      calls.get(id)?.abort();
      return;
    }
    const controller = new AbortController();
    calls.set(id, controller);
    const post = throttled(id);
    try {
      if (!Object.hasOwn(handlers, name)) {
        throw new Error(`Unknown worker call ${name}`);
      }
      const handler = (handlers as unknown as Record<string, Handler>)[name];
      const result = await handler(args, {
        progress: (fraction, stage) => {
          controller.signal.throwIfAborted();
          post(fraction, stage);
        },
        signal: controller.signal,
      });
      self.postMessage(
        { id, result },
        { transfer: ArrayData.transferables(result) },
      );
    } catch (error) {
      self.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      calls.delete(id);
    }
  };
}
