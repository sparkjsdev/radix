import * as head from "@sparkjsdev/radix";
import * as base from "radix-base";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { expect, inject } from "vitest";
import { commands } from "vitest/browser";
import { backend, test } from "../fixtures.js";
import { drawWith } from "../helpers.js";
import { SCENES, type Part, type Scene } from "./scenes.js";
import { score, type Scores } from "./scores.js";

declare module "vitest" {
  export interface ProvidedContext {
    report: boolean;
  }
}

type Radix = typeof head;

const W = 512;
const H = 384;

const METHODS: head.ProjectionMethod[] = ["ewa", "raygs"];

const TILE_SIZE = 32;
const WHOLE = 60;
const TILE = 60;

const report = inject("report");

function upload(radix: Radix, renderer: WebGPURenderer, part: Part) {
  const data = new radix.ArrayData({ count: part.splats.length });
  const encode = radix.Splats.encoder(
    radix.Splats.add(data, { layout: part.layout }),
  );
  const s = radix.Splats.makeExtSplat();

  part.splats.forEach((p, i) => {
    s.center = { x: p.center[0], y: p.center[1], z: p.center[2] };
    s.scales = { x: p.scales[0], y: p.scales[1], z: p.scales[2] };
    const [x, y, z, w] = p.quaternion;
    s.quaternion = { x, y, z, w };
    s.rgb = { r: p.rgb[0], g: p.rgb[1], b: p.rgb[2] };
    s.opacity = p.opacity;
    encode(i, s);
  });

  if (part.sh) {
    radix.Sh.add(data, part.sh.codec, part.sh.degree);
    const encodeSh = radix.Sh.encoder(data);
    part.sh.values.forEach((values, i) => encodeSh(i, values));
  }

  return radix.GpuArrays.fromData(renderer, data);
}

async function draw(
  radix: Radix,
  renderer: WebGPURenderer,
  scene: Scene,
  method: head.ProjectionMethod,
) {
  const arrays = scene.parts.map((part) => upload(radix, renderer, part));
  const splats = new radix.SplatRenderer({
    renderer,
    method,
    autoSort: false,
    collection: new radix.SplatCollection(
      arrays.map((a) => radix.SplatCollection.arrays(a)),
    ),
  });

  const height = scene.orthographic;
  const camera = height
    ? new THREE.OrthographicCamera(
        (-height * W) / H,
        (height * W) / H,
        height,
        -height,
        0.1,
        100,
      )
    : new THREE.PerspectiveCamera(scene.fov, W / H, 0.1, scene.far ?? 100);
  camera.coordinateSystem = renderer.coordinateSystem;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();

  try {
    const pixels = await drawWith(renderer, splats, camera, {
      width: W,
      height: H,
    });
    if (radix.getGpuCaps(renderer).backend === "webgpu") {
      return pixels;
    }

    // WebGL2 reads rows from the bottom
    const flipped = new Uint8Array(pixels.length);
    for (let y = 0; y < H; y += 1) {
      flipped.set(
        pixels.subarray((H - 1 - y) * W * 4, (H - y) * W * 4),
        y * W * 4,
      );
    }
    return flipped;
  } finally {
    splats.dispose();
    arrays.forEach((a) => a.dispose());
  }
}

// The pixels are premultiplied, so the PNG shows them over black
async function png(pixels: Uint8Array) {
  const rgb = Uint8ClampedArray.from(pixels, (v, i) => (i % 4 === 3 ? 255 : v));
  const canvas = new OffscreenCanvas(W, H);
  canvas.getContext("2d")!.putImageData(new ImageData(rgb, W, H), 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const url = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(",") + 1);
}

const difference = (a: Uint8Array, b: Uint8Array) =>
  a.map((_, i) => {
    const p = i - (i % 4);
    if (i % 4 === 3) {
      return 255;
    }
    let d = 0;
    for (let c = 0; c < 4; c += 1) {
      d = Math.max(d, Math.abs(a[p + c] - b[p + c]));
    }
    return Math.min(255, d * 8);
  });

function outlineWorstTile(pixels: Uint8Array, scores: Scores) {
  if (scores.differing === 0) {
    return pixels;
  }
  const [x0, y0] = scores.at;
  const last = TILE_SIZE - 1;
  for (let i = 0; i < TILE_SIZE; i += 1) {
    for (const [x, y] of [
      [x0 + i, y0],
      [x0 + i, y0 + last],
      [x0, y0 + i],
      [x0 + last, y0 + i],
    ]) {
      pixels.set([255, 0, 0, 255], (y * W + x) * 4);
    }
  }
  return pixels;
}

let baseRenderer: WebGPURenderer;

test.beforeAll(async () => {
  baseRenderer = await base.createRenderer({ backend });
});

test.afterAll(() => baseRenderer.dispose());

test.for(
  SCENES.flatMap((scene) =>
    (scene.methods ?? METHODS).map((method) => ({ scene, method })),
  ),
)(
  "$scene.name, $method",
  async ({ scene, method }, { renderer, skip, annotate }) => {
    const want = await draw(base, baseRenderer, scene, method).catch(
      (error: unknown) => String(error),
    );
    if (typeof want === "string") {
      return skip(`The base cannot draw it: ${want}`);
    }

    const got = await draw(head, renderer, scene, method);
    const scores = score(want, got, W, H, TILE_SIZE);
    const measures = [
      `whole image ${scores.whole.toFixed(1)} dB`,
      `worst tile ${scores.tile.toFixed(1)} dB at x ${scores.at[0]}, y ${scores.at[1]}`,
      `${scores.differing} pixels (${Number((scores.share * 100).toPrecision(2))}%) differ, by up to ${scores.largest} in ${scores.channel}`,
    ].join(", ");

    const file = `build/visual/${backend}/${scene.name.replaceAll(" ", "-")}-${method}`;
    const failed = scores.whole < WHOLE || scores.tile < TILE;
    if (report) {
      await annotate(measures);
    }
    if (failed || report) {
      const images = {
        base: want,
        head: got,
        difference: outlineWorstTile(difference(want, got), scores),
      };
      for (const [name, pixels] of Object.entries(images)) {
        const body = await png(pixels);
        if (failed) {
          await commands.writeFile(`${file}-${name}.png`, body, "base64");
        }
        if (report) {
          await annotate(name, { contentType: "image/png", body });
        }
      }
    }

    const message = `${measures}, images in ${file}-*.png`;
    expect(scores.whole, message).toBeGreaterThanOrEqual(WHOLE);
    expect(scores.tile, message).toBeGreaterThanOrEqual(TILE);
  },
);
