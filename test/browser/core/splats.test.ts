import * as THREE from "three";
import {
  ArrayData,
  Splats,
  type ExtSplat,
  type Pbr,
  type Splat,
} from "@sparkjsdev/radix";
import { expect, test } from "vitest";

test("splat access with THREE.Vector3 / Quaternion / Color", () => {
  const data = new ArrayData({ bundles: { extSplats: Splats.EXT }, count: 1 });
  const source: ExtSplat = {
    ...Splats.makeExtSplat(),
    center: { x: 1.5, y: -2, z: 3.25 },
    quaternion: { x: 0, y: Math.sin(0.3), z: 0, w: Math.cos(0.3) },
    rgb: { r: 0.2, g: 0.5, b: 1.5 },
    normal: { x: 0, y: 1, z: 0 },
  };
  Splats.encodeExt(data.bundles.extSplats, 0, source);

  const plain = Splats.decodeExt(
    data.bundles.extSplats,
    0,
    Splats.makeExtSplat(),
  );
  const three: Splat = {
    ...Splats.makeSplat(),
    center: new THREE.Vector3(),
    scales: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    rgb: new THREE.Color(),
  };
  const pbr: Pbr = { ...Splats.makePbr(), normal: new THREE.Vector3() };
  Splats.load(data.bundles.extSplats, 0, three);
  Splats.loadPbr(data.bundles.extSplats, 0, pbr);
  expect((three.center as THREE.Vector3).toArray()).toEqual([1.5, -2, 3.25]);
  expect((three.rgb as THREE.Color).g).toBe(plain.rgb.g);
  expect(three.quaternion.y).toBe(plain.quaternion.y);
  expect((pbr.normal as THREE.Vector3).y).toBeGreaterThan(0.999);
});
