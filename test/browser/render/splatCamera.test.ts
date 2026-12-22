import * as THREE from "three";
import { GpuArrays, SplatRenderer } from "@sparkjsdev/radix";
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
  presentXr,
  project,
  randomSplats,
  readProjection,
  setCamera,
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

test("SplatCamera: in an XR session the head is the middle of the two eyes, under the rig, and three's camera is left as it is", async ({
  renderer,
}) => {
  const rig = new THREE.Group();
  rig.position.set(4, 1, 14);
  rig.rotation.y = 0.5;
  const eyes = [-0.03, 0.03].map((x) => {
    const eye = makeCamera(renderer, [x, 1.6, 0]);
    eye.rotation.set(-0.1, x, 0);
    return Object.assign(eye, { viewport: new THREE.Vector4(0, 0, W, H) });
  });
  const session = presentXr(renderer, rig, eyes);
  const { headset } = session;
  const left = [...headset.matrixWorld.elements];
  // Between the eyes, turned halfway from one to the other
  const middle = makeCamera(renderer, [0, 1.6, 0]);
  middle.rotation.set(-0.1, 0, 0);
  middle.updateMatrix();
  const expected = rig.matrixWorld.clone().multiply(middle.matrix);
  const apart = (a: THREE.Matrix4, b: THREE.Matrix4) =>
    Math.max(...a.elements.map((value, k) => Math.abs(value - b.elements[k])));

  const splats = makeSplats(renderer);
  const collection = collectionOf(arrays);
  try {
    const head = SplatRenderer.headOf(renderer, headset);
    expect(apart(head, expected), "the head").toBeLessThan(1e-4);
    expect(apart(head, eyes[0].matrixWorld), "from an eye").toBeGreaterThan(
      0.01,
    );

    const results: Projection[] = [];
    SplatCamera.set(renderer, headset);
    expect(SplatCamera.eyes).toBe(2);
    expect(apart(SplatCamera.head.clone().invert(), head)).toBeLessThan(1e-9);
    expect(headset.matrixWorld.elements, "three's camera").toEqual(left);
    let projected = project(renderer, splats, collection);
    results.push(await readProjection(projected, splats.method, 2));
    projected.dispose();

    // The same eyes around a head placed there by hand
    const plain = makeCamera(renderer);
    plain.matrixWorld.copy(head);
    plain.matrixWorldInverse.copy(head).invert();
    setCamera(renderer, eyes, plain);
    projected = project(renderer, splats, collection);
    results.push(await readProjection(projected, splats.method, 2));
    projected.dispose();
    expect(differ(splats.method, results[0], results[1])).toBeUndefined();

    // One eye is the head
    headset.cameras = [eyes[1]];
    expect(
      SplatRenderer.headOf(renderer, headset).equals(eyes[1].matrixWorld),
    ).toBe(true);
    headset.cameras = eyes;

    // Outside a session a camera is its own head, where the app put it
    session.end();
    headset.position.set(1, 2, 3);
    expect(
      SplatRenderer.headOf(renderer, headset).equals(headset.matrixWorld),
    ).toBe(true);
    expect(headset.matrixWorld.elements.slice(12, 15)).toEqual([1, 2, 3]);
  } finally {
    session.end();
    splats.dispose();
  }
});
