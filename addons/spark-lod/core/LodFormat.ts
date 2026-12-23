import {
  ArrayData,
  Sh,
  Splats,
  type PackedEncoding,
  type ShCodecName,
  type ShDegree,
  type ShPalette,
} from "@sparkjsdev/radix/core";
import type { LodNodesData } from "./LodNodes.js";

/** What a pager's pool stores per splat, which sources decode their chunks into. */
export interface LodFormat {
  /** The pool's splat layout. */
  layout: "extSplats" | "packedSplats";
  /** The packed layout's encoding, with lodOpacity on. */
  encoding?: PackedEncoding;
  /**
   * The SH the pool keeps, or false for none: per splat in a codec at a degree,
   * or with palette the labels of a clustered file.
   */
  sh: false | { codec: ShCodecName; degree: ShDegree; palette: boolean };
}

/** One chunk of a streamed tree, as a LodSource loads it. */
export interface LodChunk {
  /** The chunk's splats from row 0, at most 65,536, in the format asked for. */
  splats: ArrayData;
  /** The chunk's nodes, whose children are indices into the whole tree. */
  lodNodes: LodNodesData;
  /**
   * The palette that the chunk's shLabel bundle indexes. A pool of labels
   * keeps the first one it is given, and any other pool expands the chunk
   * with it.
   */
  shPalette?: ShPalette;
}

// A table of its own over another's arrays, whose bundles can be changed
// while the other keeps its own
function sharing(table: ArrayData): ArrayData {
  const { count, capacity, meta } = table;
  const shared = new ArrayData({ count, capacity, meta });
  for (const [name, bundle] of Object.entries(table.bundles)) {
    shared.addBundle(name, bundle.def, {
      data: Object.fromEntries(
        Object.entries(bundle.channels).map(([label, channel]) => [
          label,
          channel.data,
        ]),
      ),
      meta: bundle.meta,
    });
  }
  return shared;
}

/** The form splats take in a pager's pool. */
export class LodFormats {
  /** The splats of a chunk, and of a pool's page. */
  static readonly CHUNK = 65536;

  /**
   * The bundles a pool of a format has: the splats, and the SH per splat or the
   * labels.
   */
  static bundles(format: LodFormat) {
    const { layout, sh } = format;
    return {
      [layout]: Splats.LAYOUTS[layout],
      ...(sh
        ? sh.palette
          ? { shLabel: Sh.LABEL }
          : { [Sh.bundleName(sh.codec)]: Sh.bundle(sh.codec, sh.degree) }
        : {}),
    };
  }

  /** The bytes a pool of a format keeps per splat. */
  static bytesPerSplat(format: LodFormat): number {
    const { layout, sh } = format;
    const splat = layout === "packedSplats" ? 16 : 32;
    return (
      splat + (sh ? (sh.palette ? 2 : Sh.texels(sh.codec, sh.degree) * 16) : 0)
    );
  }

  /**
   * Returns a chunk's splats in a format: its layout and encoding, and its SH
   * in the format's codec at its degree, with zeros for missing bands, or as
   * labels. A table already in the format is returned as it is, and any other
   * is left as it was: the result is a new table, which shares the arrays it
   * takes unchanged.
   *
   * @param palette The palette that the table's shLabel bundle indexes, to turn
   *   labels into SH per splat.
   */
  static fit(
    splats: ArrayData,
    format: LodFormat,
    palette?: ShPalette,
  ): ArrayData {
    const { layout, encoding, sh } = format;
    let data = Splats.convert(splats, { layout, encoding }) as ArrayData;
    const found = Sh.find(data.bundles);
    const labeled = data.bundles.shLabel !== undefined;
    const fits = !sh
      ? !found && !labeled
      : sh.palette
        ? !found && labeled
        : !labeled && found?.codec === sh.codec && found.degree === sh.degree;
    if (fits) {
      return data;
    }
    if (data === splats) {
      data = sharing(splats);
    }
    if (!sh || sh.palette) {
      if (found) {
        data.removeBundle(found.name);
      }
      if (!sh) {
        data.removeBundle("shLabel");
      } else if (!data.bundles.shLabel) {
        data.addBundle("shLabel", Sh.LABEL);
      }
      return data;
    }

    const labels = data.bundles.shLabel?.channels.label.data;
    if (labels && palette) {
      // SH per splat in place of the labels
      data = palette.expanded(data, sh.codec);
    } else if (labels) {
      data.removeBundle("shLabel");
    }
    const stored = Sh.find(data.bundles);
    if (stored?.codec === sh.codec && stored.degree === sh.degree) {
      return data;
    }
    const decode = stored && Sh.decoder(data, stored);
    if (stored) {
      data.removeBundle(stored.name);
    }
    // Decoded from the stored bundle's arrays, which the decoder keeps
    Sh.add(data, sh.codec, sh.degree);
    const encode = Sh.encoder(data);
    const coeffs = new Float32Array(Sh.VALUES);
    const kept = stored
      ? Sh.COEFFICIENTS[Math.min(stored.degree, sh.degree)] * 3
      : 0;
    for (let i = 0; i < data.count; i += 1) {
      decode?.(i, coeffs);
      coeffs.fill(0, kept);
      encode(i, coeffs);
    }
    return data;
  }
}
