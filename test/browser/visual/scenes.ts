import * as THREE from "three";
import { rng } from "../helpers.js";

type Vec3 = [number, number, number];

interface PlainSplat {
  center: Vec3;
  scales: Vec3;
  quaternion: [number, number, number, number];
  rgb: Vec3;
  opacity: number;
}

export interface Part {
  splats: PlainSplat[];
}

// Drawn from a camera at the origin looking down -z
export interface Scene {
  name: string;
  fov: number;
  far?: number;
  parts: Part[];
}

const randomQuaternion = (random: () => number) => {
  const axis = new THREE.Vector3(
    random() - 0.5,
    random() - 0.5,
    random() - 0.5,
  ).normalize();
  const q = new THREE.Quaternion().setFromAxisAngle(
    axis,
    random() * Math.PI * 2,
  );
  return [q.x, q.y, q.z, q.w] as PlainSplat["quaternion"];
};

const randomRgb = (random: () => number, low = 0, high = 1): Vec3 => [
  low + random() * (high - low),
  low + random() * (high - low),
  low + random() * (high - low),
];

function crowd(): Scene {
  const random = rng(1);
  const splats = Array.from({ length: 20000 }, () => ({
    center: [
      (random() - 0.5) * 4,
      (random() - 0.5) * 3,
      -2 - random() * 6,
    ] as Vec3,
    scales: [
      0.01 + random() * 0.1,
      0.01 + random() * 0.1,
      0.01 + random() * 0.05,
    ] as Vec3,
    quaternion: randomQuaternion(random),
    rgb: randomRgb(random),
    opacity: 0.01 + random() * 0.99,
  }));
  return {
    name: "crowd",
    fov: 60,
    parts: [{ splats }],
  };
}

export const SCENES: Scene[] = [crowd()];
