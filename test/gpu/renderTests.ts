// Checks of the sorts, the projection methods and rendered images
import { type WebGPURenderer } from "three/webgpu";
import { sortSplatKeys } from "@sparkjsdev/radix";
import { rng, type Check } from "./renderUtils.js";

export async function runRenderTests(renderer: WebGPURenderer, check: Check) {
  await check("sortSplatKeys: a worker and this thread agree", async () => {
    const random = rng(9);
    const keys = new Uint32Array(50000).map(() =>
      random() < 0.1 ? 0xffffff : Math.floor(random() * 0xfeffff),
    );
    const here = await sortSplatKeys(keys.slice(), { bits: 24, worker: false });
    const there = await sortSplatKeys(keys.slice(), { bits: 24, worker: true });
    if (
      here.visible !== there.visible ||
      here.ordering.length !== there.ordering.length
    ) {
      return `visible ${here.visible} vs ${there.visible}`;
    }
    const at = here.ordering.findIndex(
      (value, i) => there.ordering[i] !== value,
    );
    return at >= 0
      ? `index ${at}`
      : there.keys.length === keys.length
        ? undefined
        : "keys not returned";
  });
}
