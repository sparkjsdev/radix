import { ArrayData, Sh, Splats } from "@sparkjsdev/radix";
import {
  LodBuilder,
  type LodBuildOptions,
  type LodBuilt,
} from "./core/LodBuilder.js";
import type { LodNodesData } from "./core/LodNodes.js";
import { LodWorkers } from "./workers.js";

/** Options of buildLod: those of LodBuilder.build, on one of the add-on's workers. */
export interface BuildLodOptions extends LodBuildOptions {
  /**
   * Whether the table is handed to the worker, which leaves it empty, for a
   * large one that is not needed again. Otherwise its splats and SH are copied.
   *
   * @default false
   */
  transfer?: boolean;
  /**
   * Whether the build runs on one of the add-on's workers.
   *
   * @default true where workers are available
   */
  worker?: boolean;
  /**
   * Stops the build, which then rejects: its worker is terminated and another
   * takes its place. A build on the calling thread runs to its end, since
   * nothing can abort the signal while it runs.
   */
  signal?: AbortSignal;
}

/**
 * Builds a LoD tree over a table's splats on a worker, as LodBuilder.build
 * does on the calling thread.
 *
 * @param data A table with splats of any layout, which stays usable unless
 *   options.transfer is set.
 * @return The tree's splats with their lodTree bundle, and its nodes.
 */
export async function buildLod(
  data: ArrayData,
  {
    transfer = false,
    worker,
    signal,
    onProgress,
    ...options
  }: BuildLodOptions = {},
): Promise<LodBuilt> {
  signal?.throwIfAborted();
  if (worker === false || !LodWorkers.available) {
    if (worker === true) {
      throw new Error("Workers are unavailable here");
    }
    return LodBuilder.build(data, {
      ...options,
      onProgress: (fraction) => {
        signal?.throwIfAborted();
        onProgress?.(fraction);
      },
    });
  }

  let sent = data;
  if (!transfer) {
    // Only what a build reads
    const sh = Sh.find(data.bundles);
    const names = [Splats.get(data).name, ...(sh ? [sh.name] : [])];
    sent = new ArrayData({ count: data.count, meta: { ...data.meta } });
    for (const name of names) {
      const bundle = data.bundles[name];
      sent.addBundle(name, bundle.def, {
        data: Object.fromEntries(
          Object.entries(bundle.channels).map(([label, channel]) => [
            label,
            channel.data.slice(),
          ]),
        ),
        meta: structuredClone(bundle.meta),
      });
    }
  }
  const built = await LodWorkers.call(
    "buildLod",
    { data: sent.toTransferable(), ...options },
    {
      onProgress: onProgress && ((fraction) => onProgress(fraction)),
      signal,
      // The builder runs to its end without reading a message
      terminate: true,
    },
  );
  return {
    splats: ArrayData.fromTransferable(built.splats),
    lodNodes: ArrayData.fromTransferable(built.lodNodes) as LodNodesData,
  };
}
