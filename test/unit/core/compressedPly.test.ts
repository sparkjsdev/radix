import {
  ArrayData,
  CompressedPlyFile,
  PlyFile,
  Sh,
  Splats,
  type Vec3,
} from "@sparkjsdev/radix/core";
import {
  check,
  closeSplats,
  fileSource,
  COMPRESSED_BOUNDS,
} from "./helpers.js";

check("compressed PLY round trip in table order", async () => {
  const source = fileSource(3000, false);
  const bytes = CompressedPlyFile.write(source, { sort: false });
  const { splats: loaded } = await PlyFile.read(bytes);
  const headerLength =
    new TextDecoder().decode(bytes.subarray(0, 4096)).indexOf("end_header\n") +
    "end_header\n".length;
  if (
    bytes.byteLength !==
    headerLength + Math.ceil(3000 / 256) * 18 * 4 + 3000 * 16
  ) {
    return `size ${bytes.byteLength}`;
  }
  return (
    closeSplats(source, loaded, COMPRESSED_BOUNDS) ??
    (loaded.meta.format === "ply" &&
    loaded.meta.compressed === true &&
    loaded.meta.ignoredShDegree === 0
      ? undefined
      : "meta")
  );
});

check(
  "compressed PLY in Morton order: the same splats, in smaller chunks",
  async () => {
    const source = fileSource(3000, false);
    const { splats: sorted } = await PlyFile.read(
      CompressedPlyFile.write(source),
    );
    const { splats: unsorted } = await PlyFile.read(
      CompressedPlyFile.write(source, { sort: false }),
    );
    const [from, inSorted, inUnsorted] = [
      source.bundles.extSplats,
      sorted.bundles.extSplats,
      unsorted.bundles.extSplats,
    ];

    // Each sorted splat's source: the nearest center of the same color, used once
    const centers = Array.from({ length: source.count }, (_, j) =>
      Splats.loadCenter(from, j, { x: 0, y: 0, z: 0 }),
    );
    const colors = Array.from(
      { length: source.count },
      (_, j) => Splats.decodeExt(from, j, Splats.makeExtSplat()).rgb,
    );
    const color = Splats.makeExtSplat();
    const sameColor = (j: number) =>
      Math.max(
        Math.abs(colors[j].r - color.rgb.r),
        Math.abs(colors[j].g - color.rgb.g),
        Math.abs(colors[j].b - color.rgb.b),
      ) <= COMPRESSED_BOUNDS.rgb;
    const reordered = new ArrayData({
      bundles: { extSplats: Splats.EXT },
      count: source.count,
      meta: {},
    });
    const used = new Uint8Array(source.count);
    const [s, c] = [Splats.makeExtSplat(), { x: 0, y: 0, z: 0 }];
    const error = (a: Vec3, b: Vec3) =>
      Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
    let [sortedError, unsortedError] = [0, 0];
    for (let i = 0; i < source.count; i += 1) {
      Splats.loadCenter(inSorted, i, c);
      Splats.decodeExt(inSorted, i, color);
      let nearest = -1;
      for (let j = 0; j < source.count; j += 1) {
        if (
          sameColor(j) &&
          (nearest < 0 || error(centers[j], c) < error(centers[nearest], c))
        ) {
          nearest = j;
        }
      }
      if (nearest < 0) {
        return `no source splat for sorted splat ${i}`;
      }
      if (used[nearest]) {
        return `source splat ${nearest} written twice`;
      }
      used[nearest] = 1;
      sortedError += error(centers[nearest], c);
      unsortedError += error(centers[i], Splats.loadCenter(inUnsorted, i, c));
      Splats.encodeExt(
        reordered.bundles.extSplats,
        i,
        Splats.decodeExt(from, nearest, s),
      );
    }
    // The mean only, as chunks across octant boundaries still span the whole scene
    return sortedError < unsortedError * 0.75
      ? closeSplats(reordered, sorted, COMPRESSED_BOUNDS)
      : `mean center errors ${sortedError / source.count} sorted, ${unsortedError / source.count} not`;
  },
);

check(
  "compressed PLY of older SuperSplat files: no color ranges, an sh element",
  async () => {
    const header = [
      "ply",
      "format binary_little_endian 1.0",
      "element chunk 1",
      ...[
        "min_x",
        "min_y",
        "min_z",
        "max_x",
        "max_y",
        "max_z",
        "min_scale_x",
        "min_scale_y",
        "min_scale_z",
        "max_scale_x",
        "max_scale_y",
        "max_scale_z",
      ].map((name) => `property float ${name}`),
      "element vertex 2",
      ...[
        "packed_position",
        "packed_rotation",
        "packed_scale",
        "packed_color",
      ].map((name) => `property uint ${name}`),
      "element sh 2",
      ...Array.from({ length: 9 }, (_, k) => `property uchar f_rest_${k}`),
      "end_header",
      "",
    ].join("\n");
    const bytes = new Uint8Array(header.length + 12 * 4 + 2 * 16 + 2 * 9);
    bytes.set(new TextEncoder().encode(header));
    const view = new DataView(bytes.buffer, header.length);
    [0, 0, 0, 2, 4, 6, -1, -1, -1, 1, 1, 1].forEach((value, k) =>
      view.setFloat32(k * 4, value, true),
    );
    const words = [
      // (2, 4, 0); 90 degrees about x (x largest, w code 1023); ln scales -1, 1, 1; rgb (1, 0, 0.2), opacity 1
      2047 * 2 ** 21 + 1023 * 2 ** 11,
      2 ** 30 + 1023 * 2 ** 20 + 512 * 2 ** 10 + 512,
      1023 * 2 ** 11 + 2047,
      255 * 2 ** 24 + 51 * 2 ** 8 + 255,
      // (0, 0, 6); about identity (w largest); ln scales about 0; rgb (0, 1, 0), opacity 128 / 255
      2047,
      512 * 2 ** 20 + 512 * 2 ** 10 + 512,
      1023 * 2 ** 21 + 512 * 2 ** 11 + 1023,
      255 * 2 ** 16 + 128,
    ];
    words.forEach((word, k) => view.setUint32(48 + k * 4, word, true));
    const { splats: loaded } = await PlyFile.read(bytes);

    const expected = new ArrayData({
      bundles: { extSplats: Splats.EXT },
      count: 2,
      meta: {},
    });
    const e = Splats.makeExtSplat();
    Object.assign(e, {
      center: { x: 2, y: 4, z: 0 },
      scales: { x: Math.exp(-1), y: Math.E, z: Math.E },
      quaternion: { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 },
      rgb: { r: 1, g: 0, b: 0.2 },
      opacity: 1,
    });
    Splats.encodeExt(expected.bundles.extSplats, 0, e);
    Object.assign(e, {
      center: { x: 0, y: 0, z: 6 },
      scales: { x: 1, y: 1, z: 1 },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      rgb: { r: 0, g: 1, b: 0 },
      opacity: 128 / 255,
    });
    Splats.encodeExt(expected.bundles.extSplats, 1, e);
    return (
      closeSplats(expected, loaded, {
        center: 1e-3,
        ln: 2 ** -8,
        rgb: 2 / 255,
        opacity: 1 / 128,
        degrees: 0.2,
      }) ??
      (loaded.meta.compressed === true && Sh.find(loaded.bundles)?.degree === 1
        ? undefined
        : "meta")
    );
  },
);
