// Files that may have a LoD tree, for the ports that open any file or draw a
// LoD file without a cut: the leaves of its tree, on the spark-lod add-on
import type { WebGPURenderer } from "three/webgpu";
import type { ArrayData, ShPalette, SplatSource } from "@sparkjsdev/radix";
import { LodNodes, loadLodSplats } from "@sparkjsdev/radix/addons/spark-lod";
import { fileOf, type LoadOptions, type LoadedFile } from "./files.js";

// A file's table, and the leaves of a file with a LoD tree: such a file loads
// with its nodes, and any other as its splats alone
export async function readSplats(
  source: SplatSource,
  options: LoadOptions = {},
): Promise<{
  splats: ArrayData;
  shPalette?: ShPalette;
  leaves?: Uint32Array;
}> {
  const { splats, lodNodes, shPalette } = await loadLodSplats(source, {
    ...options,
    tree: "optional",
  });
  return {
    splats,
    shPalette,
    leaves: lodNodes && LodNodes.leaves(lodNodes),
  };
}

// A file on the GPU, a LoD file's leaves as its index list
export async function loadLeaves(
  renderer: WebGPURenderer,
  url: string,
  { layout, encoding, onProgress, sh, name }: LoadOptions = {},
): Promise<LoadedFile> {
  const { splats, shPalette, leaves } = await readSplats(url, {
    layout,
    encoding,
    onProgress,
    sh,
    name,
  });
  return fileOf(renderer, splats, shPalette, leaves);
}
