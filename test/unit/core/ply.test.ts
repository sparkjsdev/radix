import { expect, test } from "vitest";
import { PlyFile, Sh, Splats } from "@sparkjsdev/radix/core";
import { expectEachRejected, fileSource, replaceText } from "./helpers.js";

test("PLY round trip, with and without PBR", async () => {
  const source = fileSource(3000, false);
  const { splats: plain } = await PlyFile.read(PlyFile.write(source));
  const { splats: pbr } = await PlyFile.read(
    PlyFile.write(source, { pbr: true }),
  );
  // f32 floats of the decoded values: one code off at most
  const bounds = {
    center: 1e-4,
    ln: 2 ** -9,
    rgb: 2 / 255,
    opacity: 1 / 128,
    degrees: 0.1,
    pbr: 1 / 255,
  };
  expect(plain).toMatchSplats(source, { ...bounds, pbr: undefined });
  expect(pbr).toMatchSplats(source, bounds);
  expect(pbr.meta.format).toBe("ply");
  expect(plain.meta.ignoredShDegree).toBe(0);
});

test("PLY point clouds and SH degree", async () => {
  const header =
    "ply\nformat binary_little_endian 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\n" +
    "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n";
  const bytes = new Uint8Array(header.length + 2 * 15);
  bytes.set(new TextEncoder().encode(header));
  const view = new DataView(bytes.buffer, header.length);
  view.setFloat32(15, 2, true);
  view.setUint8(15 + 12, 255);
  const { splats: cloud } = await PlyFile.read(bytes);
  const s = Splats.makeSplat();
  Splats.load(cloud.bundles.extSplats, 1, s);
  expect(s.center.x, "point center x").toBe(2);
  expect(Math.abs(s.rgb.r - 1), "point red").toBeLessThanOrEqual(1 / 255);
  expect(s.rgb.g, "point green").toBe(0);
  expect(Math.abs(s.scales.x - 0.001), "point scale").toBeLessThanOrEqual(1e-5);

  const names = [
    "x",
    "y",
    "z",
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
    "opacity",
    "f_dc_0",
    "f_dc_1",
    "f_dc_2",
    ...Array.from({ length: 24 }, (_, k) => `f_rest_${k}`),
  ];
  const shHeader = `ply\nformat binary_little_endian 1.0\nelement vertex 1\n${names.map((n) => `property float ${n}`).join("\n")}\nend_header\n`;
  const sh = new Uint8Array(shHeader.length + names.length * 4);
  sh.set(new TextEncoder().encode(shHeader));
  const { splats: read } = await PlyFile.read(sh);
  const { splats: skipped } = await PlyFile.read(sh, { sh: false });
  expect(Sh.find(read.bundles)?.degree, "SH degree").toBe(2);
  expect(read.meta.ignoredShDegree, "ignored SH degree").toBe(0);
  expect(Sh.find(skipped.bundles), "sh false: SH").toBeUndefined();
  expect(skipped.meta.ignoredShDegree, "sh false: ignored SH degree").toBe(2);
});

test("PLY rejects broken files: cut short, header lines missing or edited", async () => {
  const file = PlyFile.write(fileSource(300, false));
  await expectEachRejected(PlyFile.read, [
    ["cut in the header", file.slice(0, 60)],
    ["cut in the splats", file.slice(0, Math.floor(file.byteLength / 2))],
    ["cut by one byte", file.slice(0, -1)],
    ["no end_header", replaceText(file, "end_header", "end_headex")],
    [
      "no format line",
      replaceText(file, "format binary_little_endian 1.0\n", ""),
    ],
    ["ASCII format", replaceText(file, "binary_little_endian", "ascii")],
    ["unknown property type", replaceText(file, "float x", "float128 x")],
    ["no opacity", replaceText(file, "float opacity", "float opacitx")],
    [
      "no vertex element",
      replaceText(file, "element vertex", "element points"),
    ],
    [
      "one splat more than the file holds",
      replaceText(file, "element vertex 300", "element vertex 301"),
    ],
  ]);
});
