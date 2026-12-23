import {
  SplatFiles,
  type ArrayData,
  type Progress,
  type SplatLayout,
  type SplatLoadOptions,
} from "@sparkjsdev/radix/core";
import { fileName } from "./loadErrors.js";
import { LodNodes } from "./LodNodes.js";
import { LodRad, type LodSplats, type LodSplatsOrPlain } from "./LodRad.js";
import { LodTree } from "./LodTree.js";

// A sub-step's progress as [from, to] of its parent's
const span = (
  onProgress: Progress | undefined,
  from: number,
  to: number,
): Progress | undefined =>
  onProgress &&
  ((fraction, stage) =>
    onProgress(from + (to - from) * Math.min(1, Math.max(0, fraction)), stage));

const RAD_MAGIC = 0x30444152; // "RAD0"
const RAD_CHUNK_MAGIC = 0x43444152; // "RADC"
const RDX_MAGIC = 0x48584452; // "RDXH"

const join = (parts: Uint8Array[], length: number) => {
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
};

// What a file without a tree does: "required" rejects, "optional" gives its splats alone
export type LodTreeNeed = "required" | "optional";

const missing = (name: string) =>
  new Error(
    `loadLodSplats: ${name || "the file"} has no LoD tree (use loadSplats)`,
  );

// The file's bytes, the download stopped once its first bytes show no tree
// where one is required. content-length is the transferred size, so the
// fraction is an estimate
async function readResponse(
  response: Response,
  name: string,
  need: LodTreeNeed,
  onProgress?: Progress,
) {
  if (!response.body) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const total = Number(response.headers.get("content-length") ?? 0);
  const parts: Uint8Array[] = [];
  let read = 0;
  let tree: boolean | undefined;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    parts.push(value);
    read += value.byteLength;
    if (tree === undefined && need === "required") {
      tree = LodFiles.hasTree(
        parts.length === 1 ? value : join(parts, read),
        name,
      );
      if (tree === false) {
        void reader.cancel().catch(() => {});
        throw missing(name);
      }
    }
    if (total > 0) {
      onProgress?.(Math.min(1, read / total), "downloading");
    }
  }
  return join(parts, read);
}

// Files with a LoD tree on this thread. loadLodSplats runs them on a worker
export class LodFiles {
  // Whether a file stores a LoD tree, from its first bytes: a RAD header's
  // lodTree, or an RDX header's lodTree bundle. undefined asks for more bytes
  static hasTree(bytes: Uint8Array, name = ""): boolean | undefined {
    if (bytes.byteLength < 16) {
      return undefined;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    const at =
      magic === RDX_MAGIC
        ? 16
        : magic === RAD_MAGIC || magic === RAD_CHUNK_MAGIC
          ? 8
          : undefined;
    if (at === undefined) {
      // No other format holds a tree
      SplatFiles.detectFormat(bytes, name);
      return false;
    }
    const length = view.getUint32(4, true);
    if (bytes.byteLength < at + length) {
      return undefined;
    }
    const meta = JSON.parse(
      new TextDecoder().decode(bytes.subarray(at, at + length)),
    ) as {
      lodTree?: boolean;
      lod_tree?: boolean;
      bundles?: Record<string, unknown>;
    };
    return magic === RDX_MAGIC
      ? meta.bundles?.lodTree !== undefined
      : (meta.lodTree ?? meta.lod_tree) === true;
  }

  // A file's splats and nodes, without the lodTree bundle: a RAD file's nodes
  // as it decodes, any other format's from its lodTree bundle. With tree
  // "optional", a file without a tree gives its splats alone.
  static async decode<L extends SplatLayout = "extSplats">(
    bytes: Uint8Array<ArrayBuffer>,
    options?: SplatLoadOptions<L> & { tree?: "required" },
  ): Promise<LodSplats<L>>;
  static async decode<L extends SplatLayout = "extSplats">(
    bytes: Uint8Array<ArrayBuffer>,
    options: SplatLoadOptions<L> & { tree?: LodTreeNeed },
  ): Promise<LodSplatsOrPlain<L>>;
  static async decode<L extends SplatLayout = "extSplats">(
    bytes: Uint8Array<ArrayBuffer>,
    {
      name = "",
      tree = "required",
      onProgress,
      layout = "extSplats" as L,
      encoding,
      sh,
      coordinateSystem,
    }: SplatLoadOptions<L> & { tree?: LodTreeNeed } = {},
  ): Promise<LodSplatsOrPlain<L>> {
    const options = { onProgress, layout, encoding, sh, coordinateSystem };
    if (!LodFiles.hasTree(bytes, name)) {
      if (tree === "required") {
        throw missing(name);
      }
      return SplatFiles.decode(bytes, { ...options, name });
    }
    if (SplatFiles.detectFormat(bytes, name) === "rad") {
      const loaded = await LodRad.read(bytes, options);
      (loaded.splats as unknown as ArrayData).removeBundle("lodTree");
      return loaded;
    }
    const { splats, shPalette } = await SplatFiles.decode(bytes, {
      ...options,
      name,
    });
    const table = splats as unknown as ArrayData;
    if (!LodTree.find(table)) {
      if (tree === "required") {
        throw missing(name);
      }
      return { splats, shPalette };
    }
    const lodNodes = LodNodes.from(table);
    table.removeBundle("lodTree");
    return { splats, lodNodes, shPalette };
  }

  // Downloads, the first 40% of the progress, and decodes
  static async fetch<L extends SplatLayout = "extSplats">(
    url: string,
    options?: SplatLoadOptions<L> & { init?: RequestInit; tree?: "required" },
  ): Promise<LodSplats<L>>;
  static async fetch<L extends SplatLayout = "extSplats">(
    url: string,
    options: SplatLoadOptions<L> & { init?: RequestInit; tree?: LodTreeNeed },
  ): Promise<LodSplatsOrPlain<L>>;
  static async fetch<L extends SplatLayout = "extSplats">(
    url: string,
    {
      init,
      onProgress,
      name,
      tree = "required",
      ...target
    }: SplatLoadOptions<L> & { init?: RequestInit; tree?: LodTreeNeed } = {},
  ): Promise<LodSplatsOrPlain<L>> {
    const file = fileName(name ?? url);
    const response = await fetch(url, init);
    if (!response.ok) {
      throw new Error(`Failed to load ${file}: ${response.status}`);
    }
    const bytes = await readResponse(
      response,
      file,
      tree,
      span(onProgress, 0, 0.4),
    );
    return LodFiles.decode(bytes, {
      ...target,
      name: file,
      tree,
      onProgress: span(onProgress, 0.4, 1),
    });
  }
}
