import {
  ArrayData,
  ShPalette,
  type LoadSplatsOptions,
  type Progress,
  type SplatData,
  type SplatLayout,
  type SplatSource,
} from "@sparkjsdev/radix";
import { LodFiles } from "./core/LodFiles.js";
import type { LodNodesData } from "./core/LodNodes.js";
import type { LodSplats, LodSplatsOrPlain } from "./core/LodRad.js";
import { LodWorkers } from "./workers.js";

/** Options of loadLodSplats: those of loadSplats, on the add-on's own workers. */
export type LoadLodSplatsOptions<L extends SplatLayout = "extSplats"> = Omit<
  LoadSplatsOptions<L>,
  "worker"
> & {
  /**
   * Whether the load runs on one of the add-on's workers.
   *
   * @default true where workers are available
   */
  worker?: boolean;
  /**
   * What a file without a LoD tree does. "required" rejects once its first
   * bytes show that, with a message that says "has no LoD tree". "optional"
   * decodes it as plain splats, from the one download or read, and resolves
   * without lodNodes.
   *
   * @default "required"
   */
  tree?: "required" | "optional";
};

/**
 * Loads a file that has a LoD tree as its splats and its nodes, decoded
 * together. The splats keep the file's other bundles and have no lodTree
 * bundle.
 *
 * @param source A URL, a Blob or the file's bytes, which a worker takes over.
 * @return The splats, the nodes for LodSelector.addTree, and a palette for
 *   clustered SH. With tree "optional", a file without a tree gives no nodes.
 */
export function loadLodSplats<L extends SplatLayout = "extSplats">(
  source: SplatSource,
  options?: LoadLodSplatsOptions<L> & { tree?: "required" },
): Promise<LodSplats<L>>;
export function loadLodSplats<L extends SplatLayout = "extSplats">(
  source: SplatSource,
  options: LoadLodSplatsOptions<L>,
): Promise<LodSplatsOrPlain<L>>;
export async function loadLodSplats<L extends SplatLayout = "extSplats">(
  source: SplatSource,
  {
    name,
    worker,
    tree = "required",
    onProgress,
    layout = "extSplats" as L,
    encoding,
    sh,
    coordinateSystem,
    request,
    signal,
  }: LoadLodSplatsOptions<L> = {},
): Promise<LodSplatsOrPlain<L>> {
  signal?.throwIfAborted();
  let url: string | undefined;
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  if (typeof source === "string" || source instanceof URL) {
    url =
      typeof location !== "undefined"
        ? new URL(source, location.href).href
        : String(source);
  } else if (source instanceof Blob) {
    bytes = new Uint8Array(await source.arrayBuffer());
    name ??= (source as File).name;
  } else {
    bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
  }
  // Checked here, so a file without a tree leaves the caller its bytes
  if (bytes && tree === "required" && !LodFiles.hasTree(bytes, name)) {
    throw new Error(
      `loadLodSplats: ${name || "the file"} has no LoD tree (use loadSplats)`,
    );
  }

  if (worker === false || !LodWorkers.available) {
    if (worker === true) {
      throw new Error("Workers are unavailable here");
    }
    // Decoders report progress often, so aborts stop there
    const progress: Progress | undefined = signal
      ? (fraction, stage) => {
          signal.throwIfAborted();
          onProgress?.(fraction, stage);
        }
      : onProgress;
    const into = {
      layout,
      encoding,
      sh,
      coordinateSystem,
      onProgress: progress,
      name,
      tree,
    };
    const loaded = bytes
      ? await LodFiles.decode(bytes, into)
      : await LodFiles.fetch(url!, { ...into, init: { ...request, signal } });
    signal?.throwIfAborted();
    return loaded;
  }
  // A Headers object cannot be cloned to a worker
  const sent = request?.headers
    ? { ...request, headers: Object.fromEntries(new Headers(request.headers)) }
    : request;
  const result = await LodWorkers.call(
    "loadLodSplats",
    {
      url,
      bytes,
      name,
      layout,
      encoding,
      sh,
      coordinateSystem,
      request: sent,
      tree,
    },
    { onProgress, signal },
  );
  return {
    splats: ArrayData.fromTransferable(
      result.splats,
    ) as unknown as SplatData<L>,
    lodNodes:
      result.lodNodes &&
      (ArrayData.fromTransferable(result.lodNodes) as LodNodesData),
    shPalette:
      result.shPalette &&
      new ShPalette(ArrayData.fromTransferable(result.shPalette)),
  };
}
