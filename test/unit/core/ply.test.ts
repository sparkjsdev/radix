import { PlyFile, Sh, Splats } from "@sparkjsdev/radix/core";
import { check, closeSplats, fileSource } from "./helpers.js";

check("PLY round trip, with and without PBR", async () => {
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
  return (
    closeSplats(source, plain, { ...bounds, pbr: undefined }) ??
    closeSplats(source, pbr, bounds) ??
    (pbr.meta.format === "ply" && plain.meta.ignoredShDegree === 0
      ? undefined
      : "meta")
  );
});

check("PLY point clouds and SH degree", async () => {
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
  if (
    s.center.x !== 2 ||
    Math.abs(s.rgb.r - 1) > 1 / 255 ||
    s.rgb.g !== 0 ||
    Math.abs(s.scales.x - 0.001) > 1e-5
  ) {
    return `point ${JSON.stringify(s)}`;
  }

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
  return Sh.find(read.bundles)?.degree === 2 &&
    read.meta.ignoredShDegree === 0 &&
    !Sh.find(skipped.bundles) &&
    skipped.meta.ignoredShDegree === 2
    ? undefined
    : "SH degree";
});
