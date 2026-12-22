import * as THREE from "three";
import { Sh, type ProjectionMethod, type ShCodecName } from "@sparkjsdev/radix";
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
  // The layout the splats are stored in, ext by default
  layout?: "extSplats" | "packedSplats";
  sh?: { codec: ShCodecName; degree: 1 | 2 | 3 | 4; values: Float32Array[] };
}

// Drawn from a camera at the origin looking down -z
export interface Scene {
  name: string;
  fov: number;
  far?: number;
  // For an orthographic camera instead of fov: half the view's height
  orthographic?: number;
  methods?: ProjectionMethod[];
  parts: Part[];
}

const quaternion = (euler: Vec3): PlainSplat["quaternion"] => {
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(...euler, "ZYX"),
  );
  return [q.x, q.y, q.z, q.w];
};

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

function needles(): Scene {
  const random = rng(2);
  const fan = Array.from({ length: 48 }, (_, k) => {
    const angle = ((3.75 + k * 7.5) * Math.PI) / 180;
    return {
      center: [
        Math.cos(angle) * 0.8,
        Math.sin(angle) * 0.8,
        -2.5 - k * 0.013,
      ] as Vec3,
      scales: [0.5, 0.005, 0.0025] as Vec3,
      quaternion: quaternion([
        ((20 + ((k * 7) % 50)) * Math.PI) / 180,
        0,
        angle,
      ]),
      rgb: randomRgb(random, 0.05, 0.95),
      opacity: 0.85 + random() * 0.15,
    };
  });

  const dust = Array.from({ length: 24 * 18 }, (_, i) => {
    const [x, y] = [i % 24, Math.floor(i / 24)];
    const size = 0.003 + random() * 0.006;
    return {
      center: [
        (x - 11.5 + (random() - 0.5) * 0.6) * 0.17,
        (y - 8.5 + (random() - 0.5) * 0.6) * 0.17,
        -4 - random() * 0.5,
      ] as Vec3,
      scales: [size, size * 0.8, size * 0.6] as Vec3,
      quaternion: randomQuaternion(random),
      rgb: randomRgb(random),
      opacity: 0.3 + random() * 0.7,
    };
  });

  return {
    name: "needles and dust",
    fov: 60,
    parts: [{ splats: [...fan, ...dust] }],
  };
}

// The first column is below the renderer's default minAlpha of 0.5 / 255
const RAMP = [0.4 / 255, 0.6 / 255, 0.05, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1];

function ramps(orthographic?: number, layout?: Part["layout"]): Scene {
  const colors: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 1, 1],
    [0, 0, 0],
  ];

  const ramp = colors.flatMap((rgb, row) =>
    RAMP.map((opacity, k) => ({
      center: [
        -1.98 + k * 0.44,
        1.3 - row * 0.65,
        -3 - (row * 10 + k) * 0.001,
      ] as Vec3,
      scales: [0.13, 0.1, 0.1] as Vec3,
      quaternion: quaternion([0, 0, (20 * Math.PI) / 180]),
      rgb,
      opacity,
    })),
  );

  // Far enough to sort behind every splat, heights scaled so each band lies behind its row
  const scale = orthographic ? 1 : 5 / 3;
  const backdrop = colors.flatMap((_, row) =>
    [1, 0].map((value, k) => ({
      center: [
        0.03,
        (1.3 - row * 0.65 + (k === 0 ? 0.11 : -0.11)) * scale,
        -5 - (row * 2 + k) * 0.001,
      ] as Vec3,
      scales: [8, 0.13, 0.01] as Vec3,
      quaternion: quaternion([0, 0, (0.3 * Math.PI) / 180]),
      rgb: [value, value, value] as Vec3,
      opacity: 1,
    })),
  );

  return {
    name: `${orthographic ? "orthographic " : ""}color and opacity ramps${layout === "packedSplats" ? " of packed splats" : ""}`,
    fov: 60,
    orthographic,
    parts: [{ splats: [...ramp, ...backdrop], layout }],
  };
}

// Opacities above 1, as the merged nodes of a LoD tree have, over a backdrop:
// ext splats hold them, and the draw makes such a splat larger and opaque
function overlaps(): Scene {
  const levels = [1, 1.125, 1.25, 1.375, 1.5, 1.625, 1.75, 1.875, 255 / 128];
  const colors: Vec3[] = [
    [1, 0.4, 0.1],
    [0.2, 0.6, 1],
    [1, 1, 1],
  ];
  const rows = colors.flatMap((rgb, row) =>
    levels.map((opacity, k) => ({
      center: [
        -1.76 + k * 0.44,
        0.8 - row * 0.8,
        -3 - (row * 10 + k) * 0.001,
      ] as Vec3,
      scales: [0.1, 0.07, 0.07] as Vec3,
      quaternion: quaternion([0, 0, (20 * Math.PI) / 180]),
      rgb,
      opacity,
    })),
  );
  const backdrop = [0.6, 0.15].map((value, k) => ({
    center: [0.03, k === 0 ? 0.9 : -0.9, -5 - k * 0.001] as Vec3,
    scales: [8, 0.5, 0.01] as Vec3,
    quaternion: quaternion([0, 0, (0.3 * Math.PI) / 180]),
    rgb: [value, value, value] as Vec3,
    opacity: 1,
  }));
  return {
    name: "opacities above 1",
    fov: 60,
    parts: [{ splats: [...rows, ...backdrop] }],
  };
}

function shBands(orthographic?: number): Scene {
  const random = rng(4);
  const parts = (["ext", "packed"] as const).flatMap((codec, row) =>
    ([1, 2, 3, 4] as const).map((degree, column) => {
      const splats = Array.from({ length: 20 }, (_, i) => ({
        center: [
          -2.4 + column * 1.6 + ((i % 5) - 2) * 0.25,
          1.1 - row * 2.2 + (Math.floor(i / 5) - 1.5) * 0.25,
          -2 - random() * 0.3,
        ] as Vec3,
        scales: [
          0.08 + random() * 0.03,
          0.08 + random() * 0.03,
          0.05 + random() * 0.03,
        ] as Vec3,
        quaternion: randomQuaternion(random),
        rgb: randomRgb(random, 0.15, 0.85),
        opacity: 0.7 + random() * 0.3,
      }));
      const values = splats.map(() =>
        Float32Array.from({ length: Sh.VALUES }, () => (random() - 0.5) * 0.6),
      );
      return { splats, sh: { codec, degree, values } };
    }),
  );
  return {
    name: `${orthographic ? "orthographic " : ""}SH bands`,
    fov: 100,
    orthographic,
    parts,
  };
}

function surround(): Scene {
  const random = rng(5);
  const count = 3000;
  const splats = Array.from({ length: count }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    const distance =
      i % 10 === 0 ? 0.08 + random() * 0.06 : 0.5 + random() * 4.5;
    const size = distance * (0.02 + random() * 0.03);
    return {
      center: [
        Math.cos(phi) * r * distance,
        y * distance,
        Math.sin(phi) * r * distance,
      ] as Vec3,
      scales: [size, size * (0.4 + random() * 0.6), size * 0.5] as Vec3,
      quaternion: randomQuaternion(random),
      rgb: randomRgb(random),
      opacity: 0.3 + random() * 0.7,
    };
  });
  return {
    name: "surround",
    fov: 120,
    // Every method: the bounds of 3dgut and htgs fall back to the screen for
    // splats around the camera
    methods: ["ewa", "3dgut", "htgs", "raygs"],
    parts: [{ splats }],
  };
}

function depthLayers(): Scene {
  const random = rng(6);
  const layers = [1, 10, 100].flatMap((distance, layer) =>
    Array.from({ length: 12 * 9 }, (_, i) => {
      const [x, y] = [i % 12, Math.floor(i / 12)];
      const cell = distance * 0.128;
      return {
        center: [
          (x - 5.5 + layer * 0.3) * cell,
          (y - 4 + layer * 0.3) * cell,
          -distance * (1 + (random() - 0.5) * 0.004),
        ] as Vec3,
        scales: [cell * 0.25, cell * 0.15, cell * 0.05] as Vec3,
        quaternion: randomQuaternion(random),
        rgb: randomRgb(random),
        opacity: 0.5 + random() * 0.3,
      };
    }),
  );

  const near = {
    center: [0.15, -0.1, -0.5] as Vec3,
    scales: [0.12, 0.08, 0.01] as Vec3,
    quaternion: quaternion([0, 0, (25 * Math.PI) / 180]),
    rgb: [0.9, 0.6, 0.1] as Vec3,
    opacity: 0.6,
  };

  return {
    name: "depth layers",
    fov: 60,
    far: 1000,
    parts: [{ splats: [...layers, near] }],
  };
}

export const SCENES: Scene[] = [
  crowd(),
  needles(),
  ramps(),
  ramps(1.75),
  ramps(undefined, "packedSplats"),
  overlaps(),
  shBands(),
  shBands(2.4),
  surround(),
  depthLayers(),
];
