import {
  Compression,
  RadFile,
  Sh,
  Splats,
  TextureLayout,
  type ArrayData,
  type BytesInput,
  type RadChunkColumns,
  type RadChunkOptions,
  type RadHeader,
  type RadWriteOptions,
  type ShPalette,
  type SplatData,
  type SplatLayout,
  type SplatReadOptions,
} from "@sparkjsdev/radix/core";
import { LodNodes, type LodNodesData } from "./LodNodes.js";
import { LodTree } from "./LodTree.js";

const RAD_CHUNK_MAGIC = 0x43444152; // "RADC"

/** A tree's splats with its nodes, as the LoD readers and the builder return them. */
export interface LodSplats<L extends SplatLayout = "extSplats"> {
  /** The splats, one row per node of the tree. */
  splats: SplatData<L>;
  /** The traversal's table of the same rows. */
  lodNodes: LodNodesData;
  /** The SH palette, when the file's SH is clustered. */
  shPalette?: ShPalette;
}

/** A file's splats, with their nodes when the file has a LoD tree. */
export type LodSplatsOrPlain<L extends SplatLayout = "extSplats"> = Omit<
  LodSplats<L>,
  "lodNodes"
> & {
  /** The traversal's table, of a file that has a tree. */
  lodNodes?: LodNodesData;
};

/** A tree's root splat, as a RAD file's header holds it and LodRad.root returns it. */
export interface LodRadRoot {
  /** The center, as [x, y, z]. */
  center: [number, number, number];
  /** The scales along the splat's own x, y and z axes. */
  scales: [number, number, number];
  /** The rotation, as a quaternion [x, y, z, w]. */
  quaternion: [number, number, number, number];
  /** The opacity, above 1 where the root's splats overlap. */
  opacity: number;
  /** The base color, as [r, g, b]. */
  rgb: [number, number, number];
  /** The SH coefficients of bands 1 to 4, three values each, of a tree with SH. */
  sh?: number[];
}

/** One chunk of a tree, as LodRad.readChunk returns it. */
export interface LodRadChunk<
  L extends SplatLayout = "extSplats",
> extends LodSplats<L> {
  /** The chunk's first node in the whole tree. */
  base: number;
}

// Packed splats keep opacities above 1 unless the caller chose
const withLodOpacity = <T extends { layout?: string; encoding?: object }>(
  target: T,
): T =>
  target.layout === "packedSplats" &&
  (target.encoding as { lodOpacity?: boolean } | undefined)?.lodOpacity ===
    undefined
    ? { ...target, encoding: { ...target.encoding, lodOpacity: true } }
    : target;

function childColumns({ columns }: RadChunkColumns) {
  const childCount = columns.child_count;
  const childStart = columns.child_start;
  if (!childCount || !childStart) {
    throw new Error("LodRad: the file has no LoD tree");
  }
  return { childCount, childStart };
}

// A chunk's nodes from the columns core decoded
function fillNodes(nodes: LodNodesData, row: number, chunk: RadChunkColumns) {
  const { columns, count } = chunk;
  LodNodes.fill(
    nodes,
    row,
    {
      center: columns.center,
      scales: columns.scales,
      opacity: columns.alpha,
      ...childColumns(chunk),
    },
    count,
  );
}

// Row 0 as plain numbers, with the SH the file is written with
function rootOf(
  data: ArrayData,
  { sh = true, shPalette }: Pick<RadWriteOptions, "sh" | "shPalette">,
): LodRadRoot {
  const s = Splats.decoder(Splats.get(data).bundle)(0, Splats.makeExtSplat());
  const { center, scales, quaternion, rgb } = s;
  const root: LodRadRoot = {
    center: [center.x, center.y, center.z],
    scales: [scales.x, scales.y, scales.z],
    quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
    opacity: s.opacity,
    rgb: [rgb.r, rgb.g, rgb.b],
  };
  const labels = shPalette && data.bundles.shLabel?.channels.label?.data;
  const found = sh && !labels ? Sh.find(data.bundles) : undefined;
  const degree = labels ? shPalette.degree : (found?.degree ?? 0);
  if (degree > 0) {
    const coeffs = new Float32Array(Sh.VALUES);
    if (labels) {
      shPalette.get(labels[0], coeffs);
    } else {
      Sh.decoder(data, found!)(0, coeffs);
    }
    root.sh = Array.from(coeffs.subarray(0, Sh.COEFFICIENTS[degree] * 3));
  }
  return root;
}

/**
 * Reads and writes RAD files that hold a LoD tree, the files Spark builds and
 * pages, on core's RadFile.
 */
export class LodRad {
  /**
   * Reads a RAD file with a LoD tree, building its nodes as it decodes. Into
   * packed splats, lodOpacity is on unless the encoding sets it. It rejects
   * for one chunk of a file, whose nodes name children in other chunks:
   * readChunk reads those.
   *
   * @return The splats, with the tree in their lodTree bundle, and the nodes.
   */
  static async read<L extends SplatLayout = "extSplats">(
    input: BytesInput,
    options: SplatReadOptions<L> = {},
  ): Promise<LodSplats<L>> {
    const bytes = await Compression.readBytes(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength >= 4 && view.getUint32(0, true) === RAD_CHUNK_MAGIC) {
      throw new Error(
        "LodRad.read: the bytes are one chunk of a RAD file, a part of its tree. Read the file of its header, or the chunk with LodRad.readChunk",
      );
    }
    // A file's header and a chunk's both give their count
    const { count } = JSON.parse(
      new TextDecoder().decode(bytes.subarray(8, 8 + view.getUint32(4, true))),
    ) as { count: number };
    const lodNodes = LodNodes.make(count);
    const tree = new Uint32Array(TextureLayout.alignCapacity(count) * 2);
    const { splats, shPalette } = await RadFile.read(bytes, {
      ...withLodOpacity(options),
      onChunk: (chunk) => {
        const { row } = chunk;
        const { childCount, childStart } = childColumns(chunk);
        fillNodes(lodNodes, row, chunk);
        for (let i = 0; i < chunk.count; i += 1) {
          tree[(row + i) * 2] = childCount[i];
          tree[(row + i) * 2 + 1] = childStart[i];
        }
      },
    });
    (splats as unknown as ArrayData).addBundle("lodTree", LodTree.BUNDLE, {
      data: { node: tree },
    });
    return { splats, lodNodes, shPalette };
  }

  /**
   * Reads one chunk of a RAD file with a LoD tree, for paging: its splats from
   * row 0, without a lodTree bundle, and its nodes, whose children are indices
   * into the whole tree.
   *
   * @param header The file's header, from RadFile.readHeader, of which it
   *   reads these three fields.
   * @param bytes The chunk's bytes.
   * @param format The layout, its encoding, the SH codec and clustered SH's palette.
   */
  static async readChunk<L extends SplatLayout = "extSplats">(
    header: Pick<RadHeader, "maxSh" | "shCodeCount" | "lodOpacity">,
    bytes: Uint8Array,
    format: Omit<RadChunkOptions<L>, "onChunk"> = {},
  ): Promise<LodRadChunk<L>> {
    let lodNodes: LodNodesData | undefined;
    const { splats, shPalette, base } = await RadFile.readChunk(header, bytes, {
      ...withLodOpacity(format),
      onChunk: (chunk) => {
        lodNodes = LodNodes.make(chunk.count);
        fillNodes(lodNodes, 0, chunk);
      },
    });
    if (!lodNodes) {
      throw new Error("LodRad.readChunk: the chunk was not decoded");
    }
    return { splats, lodNodes, shPalette, base };
  }

  /**
   * The root splat a header holds: node 0, which stands for the whole tree, so
   * a file can be framed, or drawn as one splat, before any chunk is fetched.
   *
   * @return The root, or undefined for a file written without one.
   */
  static root(header: RadHeader): LodRadRoot | undefined {
    const root = header.meta.root as Partial<LodRadRoot> | undefined;
    const numbers = (value: unknown, length: number) =>
      Array.isArray(value) &&
      value.length === length &&
      value.every((each) => typeof each === "number");
    return root &&
      numbers(root.center, 3) &&
      numbers(root.scales, 3) &&
      numbers(root.quaternion, 4) &&
      numbers(root.rgb, 3) &&
      typeof root.opacity === "number"
      ? (root as LodRadRoot)
      : undefined;
  }

  /**
   * Writes a table's splats, SH and LoD tree as a RAD file that Spark loads,
   * whole or paged, with the root splat in its header. The table needs a
   * lodTree bundle, and no node may have more than 65,535 children.
   */
  static async write(
    data: ArrayData,
    options: Omit<RadWriteOptions, "columns" | "meta"> = {},
  ): Promise<Uint8Array<ArrayBuffer>> {
    const tree = LodTree.find(data);
    if (!tree) {
      throw new Error("LodRad.write: the table has no lodTree bundle");
    }
    const nodes = tree.channels.node.data;
    const root = data.count > 0 ? rootOf(data, options) : undefined;
    return RadFile.write(data, {
      ...options,
      columns: (base, count) => {
        // Spark reads child counts as u16 only
        const counts = new Uint16Array(count);
        const starts = new Uint32Array(count);
        for (let i = 0; i < count; i += 1) {
          const children = nodes[(base + i) * 2];
          if (children > 0xffff) {
            throw new Error(
              `LodRad.write: node ${base + i} has ${children} children, more than 65535`,
            );
          }
          counts[i] = children;
          starts[i] = nodes[(base + i) * 2 + 1];
        }
        return [
          { property: "child_count", data: counts },
          { property: "child_start", data: starts },
        ];
      },
      meta: {
        header: { lodTree: true, root, splatEncoding: { lodOpacity: true } },
        chunk: { lodTree: true },
      },
    });
  }
}
