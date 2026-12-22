import type { ArrayData, RadHeader, ShPalette } from "@sparkjsdev/radix/core";
import { LodFormats, type LodChunk, type LodFormat } from "./LodFormat.js";
import { LodRad } from "./LodRad.js";

// What a chunk's decode reads of a file's header
export type RadChunkHeader = Pick<
  RadHeader,
  "maxSh" | "shCodeCount" | "lodOpacity"
>;

// The palettes a decoder keeps: those of the files it decoded for last
const PALETTES = 8;

// One chunk of a RAD file with a tree, in a pool's format. Of clustered SH into
// SH per splat, chunk 0 expands with its own palette and returns it, and the
// other chunks need it: without it they return undefined.
export async function decodeRadChunk(
  header: RadChunkHeader,
  bytes: Uint8Array,
  format: LodFormat,
  palette?: ShPalette,
): Promise<LodChunk | undefined> {
  const { layout, encoding, sh } = format;
  const perSplat = sh !== false && !sh.palette;
  const chunk = await LodRad.readChunk(header, bytes, {
    layout,
    encoding,
    sh: sh ? sh.codec : false,
    palette: perSplat ? palette : undefined,
  });
  const splats = chunk.splats as unknown as ArrayData;
  if (perSplat && splats.bundles.shLabel && !chunk.shPalette) {
    return undefined;
  }
  return {
    splats: LodFormats.fit(splats, format, chunk.shPalette),
    lodNodes: chunk.lodNodes,
    shPalette: chunk.shPalette,
  };
}

// Whether a chunk turns clustered SH into SH per splat with a palette that
// another chunk holds: every chunk but the first, which has the file's
export const needsPalette = (
  header: RadChunkHeader,
  chunk: number,
  { sh }: LodFormat,
) => sh !== false && !sh.palette && header.shCodeCount > 0 && chunk !== 0;

// The decodes of one worker, which keeps the palettes of the files it decoded
// for last, by a key of the file, so that a file's palette is sent to it once
export class RadChunkDecoder {
  // From the least recently used to the most
  private readonly palettes = new Map<string, ShPalette>();

  private paletteOf(key: string) {
    const palette = this.palettes.get(key);
    if (palette) {
      this.palettes.delete(key);
      this.palettes.set(key, palette);
    }
    return palette;
  }

  // Keeps a file's palette, in place of the one used longest ago
  keep(key: string, palette: ShPalette) {
    this.palettes.delete(key);
    this.palettes.set(key, palette);
    if (this.palettes.size > PALETTES) {
      this.palettes.delete(this.palettes.keys().next().value!);
    }
  }

  // The palettes kept
  get kept(): number {
    return this.palettes.size;
  }

  // One chunk, or undefined for a chunk that needs its file's palette while
  // this decoder has none: said before the decode, whose result would be
  // thrown away. A chunk expanded with the kept palette comes with it, for a
  // page that the palette never reached.
  async decode(
    header: RadChunkHeader,
    bytes: Uint8Array,
    format: LodFormat,
    key: string,
    needs: boolean,
  ): Promise<LodChunk | undefined> {
    const known = this.paletteOf(key);
    if (needs && !known) {
      return undefined;
    }
    const chunk = await decodeRadChunk(header, bytes, format, known);
    // A pool of labels needs no palette to decode, so none is kept
    if (!chunk || !format.sh || format.sh.palette) {
      return chunk;
    }
    // Chunk 0's own palette, for the chunks after it
    if (chunk.shPalette && !known) {
      this.keep(key, chunk.shPalette);
    }
    return { ...chunk, shPalette: chunk.shPalette ?? known };
  }
}
