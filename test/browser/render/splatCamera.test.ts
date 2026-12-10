import * as THREE from "three";
import { GpuArrays } from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import {
  H,
  SplatCamera,
  W,
  collectionOf,
  differ,
  makeCamera,
  makeSplats,
  project,
  randomSplats,
  readProjection,
  splatData,
  type Projection,
} from "../helpers.js";

const scene = randomSplats(600, 21);

let camera: THREE.PerspectiveCamera;
let arrays: GpuArrays;
test.beforeAll(({ renderer }) => {
  camera = makeCamera(renderer);
  arrays = GpuArrays.fromData(renderer, splatData(scene));
});
test.afterAll(() => arrays.dispose());

test("SplatCamera: a camera in the other clip convention projects like one in the renderer's, unchanged", async ({
  renderer,
}) => {
  const other = onWebGPU
    ? THREE.WebGLCoordinateSystem
    : THREE.WebGPUCoordinateSystem;
  const foreign = new THREE.PerspectiveCamera(60, W / H, 0.1, 100);
  foreign.coordinateSystem = other;
  foreign.updateProjectionMatrix();
  foreign.updateMatrixWorld();
  const before = [...foreign.projectionMatrix.elements];
  const splats = makeSplats(renderer);
  const collection = collectionOf(arrays);
  try {
    const results: Projection[] = [];
    for (const eye of [foreign, camera]) {
      SplatCamera.set(renderer, eye);
      const projected = project(renderer, splats, collection);
      results.push(await readProjection(projected, splats.method, 1));
      projected.dispose();
    }
    expect(foreign.coordinateSystem).toBe(other);
    expect(foreign.projectionMatrix.elements).toEqual(before);
    expect(differ(splats.method, results[0], results[1])).toBeUndefined();
  } finally {
    splats.dispose();
  }
});
