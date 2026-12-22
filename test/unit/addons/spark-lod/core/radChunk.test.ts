import { expect, test } from "vitest";
import { RadFile, Sh, ShPalette, type ArrayData } from "@sparkjsdev/radix/core";
import {
  LodRad,
  type LodFormat,
} from "@sparkjsdev/radix/addons/spark-lod/core";
import {
  needsPalette,
  RadChunkDecoder,
} from "../../../../../addons/spark-lod/core/radChunk.js";
import { RAD_F32, rng, treeSource } from "../helpers.js";

test("RadChunkDecoder keeps the palettes of the files it decoded for last, and says before it decodes that it lacks one", async () => {
  // A file of two chunks with clustered SH
  const count = 70000;
  const palette = ShPalette.create({ codec: "ext", degree: 2, size: 9 });
  const random = rng(7);
  const entries = Array.from({ length: 9 }, () =>
    Float32Array.from({ length: Sh.VALUES }, (_, k) =>
      k < Sh.COEFFICIENTS[2] * 3 ? random() - 0.5 : 0,
    ),
  );
  entries.forEach((coeffs, n) => palette.set(n, coeffs));
  const labeled = treeSource(count, { seed: 5 }) as ArrayData;
  const labels = labeled.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels
    .label.data as Uint16Array;
  labels.forEach((_, i) => (labels[i] = (i * 5) % 9));
  const file = await LodRad.write(labeled, {
    shPalette: palette,
    radEncodings: RAD_F32,
  });
  const header = RadFile.readHeader(file)!;
  const chunk = (index: number) => {
    const { offset, bytes } = header.chunks[index];
    return file.subarray(
      header.chunksStart + offset,
      header.chunksStart + offset + bytes,
    );
  };
  const perSplat: LodFormat = {
    layout: "extSplats",
    sh: { codec: "ext", degree: 2, palette: false },
  };
  expect(needsPalette(header, 0, perSplat)).toBe(false);
  expect(needsPalette(header, 1, perSplat)).toBe(true);
  expect(needsPalette(header, 1, { layout: "extSplats", sh: false })).toBe(
    false,
  );

  // Chunk 1 needs the palette that chunk 0 holds. A decoder without it says
  // so before it reads the chunk: these bytes would not decode.
  const decoder = new RadChunkDecoder();
  const junk = new Uint8Array(64).fill(0x55);
  expect(await decoder.decode(header, junk, perSplat, "a", true)).toBe(
    undefined,
  );
  // Chunk 0 comes with the palette, which the decoder keeps for its file
  const root = await decoder.decode(header, chunk(0), perSplat, "a", false);
  expect(root?.shPalette?.size).toBe(9);
  expect(decoder.kept).toBe(1);
  const second = await decoder.decode(header, chunk(1), perSplat, "a", true);
  // What is expanded with the kept palette comes with it: a page whose first
  // answer never arrived, as of a load that was stopped, gets it from any chunk
  expect(second!.shPalette).toBe(root!.shPalette);
  const rootAgain = await decoder.decode(
    header,
    chunk(0),
    perSplat,
    "a",
    false,
  );
  expect(rootAgain!.shPalette).toBe(root!.shPalette);
  expect(second!.splats.bundles.shLabel).toBeUndefined();
  expect(Sh.find(second!.splats.bundles)).toMatchObject({
    codec: "ext",
    degree: 2,
  });
  const out = Sh.decoder(second!.splats)(11, new Float32Array(Sh.VALUES));
  const expected = entries[labels[65536 + 11]];
  for (let k = 0; k < Sh.VALUES; k += 1) {
    expect(Math.abs(out[k] - expected[k])).toBeLessThanOrEqual(4e-3);
  }

  // The palettes of 8 more files, decoded from their chunk 0 or sent along:
  // the first file's was used longest ago, and goes
  for (let f = 0; f < 8; f += 1) {
    if (f % 2 === 0) {
      await decoder.decode(header, chunk(0), perSplat, `f${f}`, false);
    } else {
      decoder.keep(`f${f}`, root!.shPalette!);
    }
    expect(decoder.kept).toBe(Math.min(8, f + 2));
  }
  const lacks = async (key: string) =>
    (await decoder.decode(header, chunk(1), perSplat, key, true)) === undefined;
  expect(await lacks("a")).toBe(true);
  // A palette that is used is the newest again, so another goes before it
  expect(await lacks("f0")).toBe(false);
  decoder.keep("g", root!.shPalette!);
  expect(await lacks("f1")).toBe(true);
  expect(await lacks("f0")).toBe(false);
  expect(decoder.kept).toBe(8);

  // A pool of labels needs no palette to decode, so none is kept
  const labelPool: LodFormat = {
    layout: "extSplats",
    sh: { codec: "ext", degree: 2, palette: true },
  };
  const other = new RadChunkDecoder();
  const first = await other.decode(header, chunk(0), labelPool, "a", false);
  expect(first?.shPalette?.size).toBe(9);
  const later = await other.decode(header, chunk(1), labelPool, "a", false);
  expect(later!.splats.bundles.shLabel.channels.label.data[11]).toBe(
    labels[65536 + 11],
  );
  expect(other.kept).toBe(0);
});
