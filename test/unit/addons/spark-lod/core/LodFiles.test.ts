import { expect, test } from "vitest";
import {
  ArrayData,
  RadFile,
  RdxFile,
  SplatFiles,
  Splats,
  defineBundle,
} from "@sparkjsdev/radix/core";
import { LodNodes, LodRad } from "@sparkjsdev/radix/addons/spark-lod/core";
import { LodFiles } from "../../../../../addons/spark-lod/core/LodFiles.js";
import { RAD_F32, treeSource } from "../helpers.js";

const wordsOf = (nodes: {
  bundles: { lodNodes: { channels: { node: { data: Uint32Array } } } };
}) => nodes.bundles.lodNodes.channels.node.data;

test("LodFiles.fetch shows only the file name of a URL given as the name", async () => {
  const url = "https://cdn.example/token=SECRET/tree.rad?sig=SECRET";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 404 });
  try {
    await expect(LodFiles.fetch(url, { name: url })).rejects.toThrow(
      /^Failed to load tree\.rad: 404$/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LodFiles.decode: splats without a lodTree bundle and their nodes, from RAD and RDX, other bundles kept", async () => {
  const count = 2500;
  const source = treeSource(count);
  const extra = defineBundle({ tag: "uint32" });
  const tags = (source as ArrayData).addBundle("tags", extra).bundles.tags
    .channels.tag.data;
  tags.forEach((_, i) => (tags[i] = i * 3));
  const expected = wordsOf(LodNodes.from(source)).subarray(0, count * 5);

  const rad = await LodFiles.decode(
    await LodRad.write(source, { radEncodings: RAD_F32 }),
  );
  expect(Object.keys(rad.splats.bundles)).toEqual(["extSplats"]);
  expect(wordsOf(rad.lodNodes).subarray(0, count * 5)).toMatchNodes(expected);

  const rdxBytes = await RdxFile.encode(source);
  const rdx = await LodFiles.decode(rdxBytes.slice());
  expect(Object.keys(rdx.splats.bundles).sort()).toEqual(["extSplats", "tags"]);
  expect(
    (rdx.splats as unknown as ArrayData).bundles.tags.channels.tag.data[7],
  ).toBe(21);
  expect(wordsOf(rdx.lodNodes).subarray(0, count * 5)).toEqualValues(expected);

  const packed = await LodFiles.decode(rdxBytes.slice(), {
    layout: "packedSplats",
  });
  expect(
    Splats.packedEncodingOf(packed.splats.bundles.packedSplats).lodOpacity,
    "an RDX tree packed",
  ).toBe(true);

  await expect(
    LodFiles.decode(await SplatFiles.encode(Splats.make(50), "ply")),
  ).rejects.toThrow("has no LoD tree");

  // One chunk of a file is a part of a tree, whether a tree is required or not
  const file = await LodRad.write(source, { chunkSize: 1000 });
  const header = RadFile.readHeader(file)!;
  const { offset, bytes } = header.chunks[1];
  const chunk = file.slice(
    header.chunksStart + offset,
    header.chunksStart + offset + bytes,
  );
  for (const tree of ["required", "optional"] as const) {
    await expect(LodFiles.decode(chunk.slice(), { tree })).rejects.toThrow(
      "one chunk of a RAD file",
    );
  }
});
