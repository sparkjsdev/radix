import { expect, test } from "vitest";
import {
  Encoding,
  RadFile,
  Sh,
  Splats,
  type ArrayData,
} from "@sparkjsdev/radix/core";
import {
  LodNodes,
  LodRad,
  LodTree,
} from "@sparkjsdev/radix/addons/spark-lod/core";
import { RAD_F32, checker, treeSource } from "../helpers.js";

const wordsOf = (nodes: {
  bundles: { lodNodes: { channels: { node: { data: Uint32Array } } } };
}) => nodes.bundles.lodNodes.channels.node.data;

const headerOf = (file: Uint8Array) => RadFile.readHeader(file)!;
const chunkOf = (file: Uint8Array<ArrayBuffer>, index: number) => {
  const header = headerOf(file);
  const { offset, bytes } = header.chunks[index];
  const at = header.chunksStart + offset;
  return { header, bytes: file.subarray(at, at + bytes) };
};
const chunkMeta = (chunk: Uint8Array) =>
  JSON.parse(
    new TextDecoder().decode(
      chunk.subarray(
        8,
        8 + new DataView(chunk.buffer, chunk.byteOffset).getUint32(4, true),
      ),
    ),
  ) as {
    lodTree?: boolean;
    properties: { property: string; encoding: string; compression: string }[];
  };

test("LodRad round trip: the tree and nodes read back, whole and by chunk, with the fields Spark reads", async () => {
  const count = 150000;
  const source = treeSource(count);
  Sh.add(source, "ext", 1);
  // Float32 columns, which keep every value
  const file = await LodRad.write(source, { radEncodings: RAD_F32 });
  const header = headerOf(file);
  expect(header.meta.lodTree).toBe(true);
  expect(header.lodOpacity).toBe(true);
  expect(header.chunkSize).toBe(65536);
  expect(header.chunks.length).toBe(3);
  expect(typeof header.meta.allChunkBytes).toBe("number");

  // The header holds the root splat, node 0, as plain numbers: the whole
  // tree as one splat, before any chunk is read
  const root = LodRad.root(header)!;
  const first = Splats.decodeExt(
    source.bundles.extSplats,
    0,
    Splats.makeExtSplat(),
  );
  expect(root.center).toEqual([first.center.x, first.center.y, first.center.z]);
  expect(root.scales).toEqual([first.scales.x, first.scales.y, first.scales.z]);
  expect(root.quaternion).toEqual([
    first.quaternion.x,
    first.quaternion.y,
    first.quaternion.z,
    first.quaternion.w,
  ]);
  expect(root.opacity).toBe(first.opacity);
  expect(root.opacity).toBeGreaterThan(1);
  expect(root.rgb).toEqual([first.rgb.r, first.rgb.g, first.rgb.b]);
  const coeffs = Sh.decoder(source)(0, new Float32Array(Sh.VALUES));
  expect(root.sh).toEqual([...coeffs.subarray(0, 9)]);
  expect(
    header.bounds!.min.every((low, axis) => low <= root.center[axis]),
  ).toBe(true);
  // Of a tree with SH of degree 4, every band
  const deep = treeSource(500) as ArrayData;
  const deepSh = Float32Array.from({ length: Sh.VALUES }, (_, k) => k / 72);
  Sh.prepare(deep, 4)!(0, deepSh);
  const deepRoot = LodRad.root(headerOf(await LodRad.write(deep)))!;
  expect(deepRoot.sh).toHaveLength(72);
  expect(deepRoot.sh!).toBeCloseToValues(deepSh, 4e-3);
  // Without SH there is none, and a file without a tree has no root
  const bare = LodRad.root(headerOf(await LodRad.write(source, { sh: false })));
  expect(bare?.sh).toBeUndefined();
  expect(bare?.center).toEqual(root.center);
  expect(
    LodRad.root(RadFile.readHeader(await RadFile.write(source))!),
  ).toBeUndefined();

  const meta = chunkMeta(chunkOf(file, 1).bytes);
  expect(meta.lodTree).toBe(true);
  expect(
    meta.properties
      .filter(({ property }) => property.startsWith("child"))
      .map(({ property, encoding, compression }) => [
        property,
        encoding,
        compression,
      ]),
  ).toEqual([
    ["child_count", "u16", "gz"],
    ["child_start", "u32", "gz"],
  ]);

  const { splats, lodNodes } = await LodRad.read(file);
  expect(splats).toMatchSplats(source, {
    center: 1e-4,
    ln: 2 ** -9,
    rgb: 2 / 255,
    opacity: 1 / 128,
    degrees: 0.1,
  });
  expect(
    LodTree.find(splats)!.channels.node.data.subarray(0, count * 2),
  ).toEqualValues(
    source.bundles.lodTree.channels.node.data.subarray(0, count * 2),
  );
  const expected = LodNodes.from(source);
  expect(wordsOf(lodNodes).subarray(0, count * 5)).toMatchNodes(
    wordsOf(expected).subarray(0, count * 5),
  );

  // Core reads the same file as plain splats, merged nodes included
  const plain = await RadFile.read(file);
  expect(plain.splats.count).toBe(count);
  expect(Object.keys(plain.splats.bundles)).toEqual(["extSplats", "extSh"]);

  for (const [index, n] of [65536, 65536, count - 2 * 65536].entries()) {
    const { bytes } = chunkOf(file, index);
    const chunk = await LodRad.readChunk(header, bytes, { sh: false });
    expect(chunk.base).toBe(index * 65536);
    expect(chunk.splats.count).toBe(n);
    expect(Object.keys(chunk.splats.bundles), "no lodTree bundle").toEqual([
      "extSplats",
    ]);
    expect(chunk.lodNodes.count).toBe(n);
    expect(wordsOf(chunk.lodNodes).subarray(0, n * 5)).toMatchNodes(
      wordsOf(expected).subarray(chunk.base * 5, (chunk.base + n) * 5),
    );
    expect(
      chunk.splats.bundles.extSplats.channels.extA.data.subarray(0, n * 4),
    ).toEqualValues(
      splats.bundles.extSplats.channels.extA.data.subarray(
        chunk.base * 4,
        (chunk.base + n) * 4,
      ),
    );
  }

  // A chunk by itself is a part of the tree, whose nodes name children in
  // other chunks: it is no file to read
  await expect(LodRad.read(chunkOf(file, 2).bytes.slice())).rejects.toThrow(
    "one chunk of a RAD file",
  );
});

test("LodRad.write in its default encodings: a smaller file with the same tree, and nodes within the encodings' steps", async () => {
  const count = 80000;
  const source = treeSource(count);
  const exact = await LodRad.write(source, { radEncodings: RAD_F32 });
  const file = await LodRad.write(source);
  expect(file.byteLength).toBeLessThan(0.8 * exact.byteLength);
  const meta = chunkMeta(chunkOf(file, 0).bytes);
  expect(
    meta.properties.map(({ property, encoding }) => [property, encoding]),
  ).toEqual([
    ["center", "f32_lebytes"],
    // The tree's merged nodes have opacities above 1
    ["alpha", "f16"],
    ["rgb", "r8_delta"],
    ["scales", "ln_0r8"],
    ["orientation", "oct88r8"],
    ["child_count", "u16"],
    ["child_start", "u32"],
  ]);

  const { splats, lodNodes } = await LodRad.read(file);
  expect(splats).toMatchSplats(source, {
    center: 1e-4,
    ln: 21 / 254 / 2 + 2 ** -9,
    rgb: 1 / 255 + 2 / 255,
    opacity: 1 / 128,
    degrees: 2.6,
  });
  expect(
    LodTree.find(splats)!.channels.node.data.subarray(0, count * 2),
  ).toEqualValues(
    source.bundles.lodTree.channels.node.data.subarray(0, count * 2),
  );
  // Centers and children as they were, and sizes within the scales' 8 bits
  const [read, expected] = [wordsOf(lodNodes), wordsOf(LodNodes.from(source))];
  const same = checker();
  let worst = 0;
  for (let i = 0; i < count; i += 1) {
    same.that(
      [0, 1, 2, 4].every((k) => read[i * 5 + k] === expected[i * 5 + k]) &&
        (read[i * 5 + 3] & 0xffff) === (expected[i * 5 + 3] & 0xffff),
      () => `node ${i}: its center or its children`,
    );
    worst = Math.max(
      worst,
      Math.abs(
        Encoding.decodeHalf(read[i * 5 + 3] >>> 16) -
          Encoding.decodeHalf(expected[i * 5 + 3] >>> 16),
      ),
    );
  }
  expect(same.problem).toBeUndefined();
  expect(worst).toBeLessThan(21 / 254 / 2 + 0.01);
});

test("LodRad into packed splats turns lodOpacity on unless asked, and refuses files and tables without a tree", async () => {
  const source = treeSource(3000);
  const file = await LodRad.write(source);
  const flag = async (encoding?: { lodOpacity: boolean }) => {
    const { splats } = await LodRad.read(file.slice(), {
      layout: "packedSplats",
      encoding,
    });
    return Splats.packedEncodingOf(splats.bundles.packedSplats).lodOpacity;
  };
  expect(await flag()).toBe(true);
  expect(await flag({ lodOpacity: false })).toBe(false);
  const { header, bytes } = chunkOf(file, 0);
  const chunk = await LodRad.readChunk(header, bytes, {
    layout: "packedSplats",
  });
  expect(
    Splats.packedEncodingOf(chunk.splats.bundles.packedSplats).lodOpacity,
  ).toBe(true);
  const s = Splats.makeSplat();
  expect(
    Splats.load(chunk.splats.bundles.packedSplats, 0, s).opacity,
    "the root's opacity",
  ).toBeGreaterThan(1);

  const plain = Splats.make(100);
  await expect(LodRad.write(plain)).rejects.toThrow("no lodTree bundle");
  await expect(LodRad.read(await RadFile.write(plain))).rejects.toThrow(
    "no LoD tree",
  );
  const wide = treeSource(10);
  wide.bundles.lodTree.channels.node.data[2] = 65536;
  await expect(LodRad.write(wide)).rejects.toThrow("65536 children");
});
