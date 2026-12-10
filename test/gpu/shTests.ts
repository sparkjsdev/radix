import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  Sh,
  ShPalette,
  loadSplatFile,
  loadSplats,
  writeSplats,
} from "@sparkjsdev/radix";
import { randomSplats, rng, splatData, type Check } from "./renderUtils.js";

const COUNT = 1500;

function coefficients(count: number, seed: number) {
  const random = rng(seed);
  return Array.from({ length: count }, (_, i) =>
    Float32Array.from(
      { length: Sh.VALUES },
      () => (random() - 0.5) * (i % 97 === 0 ? 6 : 0.5),
    ),
  );
}

export async function runShTests(renderer: WebGPURenderer, check: Check) {
  const values = coefficients(COUNT, 7);
  const splats = randomSplats(COUNT, 11);

  await check(
    "SH: RAD clustered SH through workers: the palette written there and back, loaded there as here, and expanded per splat by loadSplats",
    async () => {
      const size = 100;
      const palette = ShPalette.create({ codec: "ext", degree: 3, size });
      values.slice(0, size).forEach((c, n) => palette.set(n, c));
      const data = splatData(splats);
      data
        .addBundle("shLabel", Sh.LABEL)
        .bundles.shLabel.channels.label.data.forEach(
          (_, i, l) => (l[i] = (i * 3) % size),
        );
      const entries = (p?: ShPalette) =>
        p?.data.bundles.shPalette.channels.shEntries.data.subarray(
          0,
          p.data.count * 4,
        );
      const words = entries(palette)!.slice();
      const rad = await writeSplats(data, "rad", {
        worker: true,
        shPalette: palette,
        radSh: "f32",
      });
      if (entries(palette)!.some((w, i) => w !== words[i])) {
        return "the palette did not come back from the worker";
      }
      const [there, here] = [
        await loadSplatFile(rad.slice(), { name: "x.rad", worker: true }),
        await loadSplatFile(rad.slice(), { name: "x.rad", worker: false }),
      ];
      // The same words there and here, and the source's values, as ext may pick another exponent
      const [a, b] = [entries(there.shPalette), entries(here.shPalette)];
      if (!a || !b || a.length !== b.length || a.some((w, i) => w !== b[i])) {
        return `palettes: ${a?.length} words there, ${b?.length} here`;
      }
      for (let n = 0; n < size; n += 1) {
        const [x, y] = [there.shPalette!.get(n), palette.get(n)];
        if (x.some((v, k) => v !== y[k])) {
          return `entry ${n} differs from the source`;
        }
      }
      // data's arrays came back from the worker as new ones
      const sent = data.bundles.shLabel.channels.label.data;
      const [la, lb] = [
        (there.splats as ArrayData).bundles.shLabel?.channels.label.data,
        (here.splats as ArrayData).bundles.shLabel?.channels.label.data,
      ];
      if (
        !la ||
        !lb ||
        !la.every((l, i) => l === lb[i] && (i >= COUNT || l === sent[i]))
      ) {
        return "labels differ";
      }
      // Within ext's steps of the entry, as the expansion encodes it again
      const [ea, eb]: ArrayData[] = [
        await loadSplats(rad.slice(), { name: "x.rad", worker: true }),
        await loadSplats(rad.slice(), { name: "x.rad", worker: false }),
      ];
      const found = Sh.find(ea.bundles);
      if (ea.bundles.shLabel || found?.codec !== "ext" || found.degree !== 3) {
        return `loadSplats: shLabel ${Boolean(ea.bundles.shLabel)}, SH ${found?.codec} ${found?.degree}`;
      }
      const [da, db] = [Sh.decoder(ea), Sh.decoder(eb)];
      const [x, y, z] = [
        new Float32Array(Sh.VALUES),
        new Float32Array(Sh.VALUES),
        new Float32Array(Sh.VALUES),
      ];
      for (let i = 0; i < ea.count; i += 1) {
        da(i, x);
        db(i, y);
        there.shPalette!.get(la[i], z);
        if (
          x.some(
            (v, k) =>
              v !== y[k] ||
              Math.abs(v - z[k]) > 0.01 * Math.max(1, Math.abs(z[k])),
          )
        ) {
          return `loadSplats: splat ${i} differs from its palette entry`;
        }
      }
      return undefined;
    },
  );
}
