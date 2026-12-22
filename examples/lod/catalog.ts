import * as THREE from "three";

// Shown in the corner while its asset is open: who made it, or where a file
// without a named author is from
export interface Credit {
  title: string;
  author?: string;
  from?: string;
  url?: string;
}

export const GROUPS = [
  "Scans",
  "Benchmark scenes",
  "Generated worlds",
] as const;

// A RAD file with a LoD tree, and how the viewer places and enters it. The
// panel's "Copy view" gives the camera's pose as a view.
export interface Asset {
  label: string;
  url: string;
  group: (typeof GROUPS)[number];
  credit?: Credit;
  // Camera mode it starts in (default fly)
  mode?: "orbit" | "fly";
  // Trained with the 3DGS screen-space dilation: pre-blur instead of blur
  preBlur?: boolean;
  sky?: boolean;
  // Stored y-up: no half turn about x (default y-down, as scans usually are)
  upright?: boolean;
  // The ground normal after the flip, turned to +y
  up?: [number, number, number];
  // The file's rotation as a quaternion, in place of the flip and up
  orientation?: [number, number, number, number];
  // World units per unit of the file (default 1)
  scale?: number;
  position?: [number, number, number];
  // The speed of keys and sticks it starts with, in world units per second (default 1)
  moveSpeed?: number;
  // Where the camera starts, in world units (else framed from outside)
  view?: {
    position: [number, number, number];
    target: [number, number, number];
    fov: number;
  };
}

export const ASSETS_ROOT =
  new URLSearchParams(location.search).get("assets") ??
  "https://storage.googleapis.com/forge-dev-public/asundqui";

// The files of the examples in World Labs' Spark 2.0 post, whose placements
// and start poses these entries take
const SPARK_ROOT = "https://wlt-ai-cdn.art/spark-2.0/rad";
const SPARK_POST = "World Labs' Spark 2.0 examples";

const VINCENT_WOO = "Vincent Woo";

export const ASSETS: Record<string, Asset> = {
  // Its chunks are files beside the header, and its SH a palette of 65,536 entries
  grace: {
    label: "Grace Cathedral, interior (10M, SH3)",
    url: `${ASSETS_ROOT}/grace-temp/4-14-2-interior-10m-cleaned-lod/4-14-2-interior-10m-cleaned-lod.rad`,
    group: "Scans",
    view: { position: [-14, 8, -3], target: [-4, 8, -3], fov: 60 },
    credit: {
      title: "Grace Cathedral",
      url: "https://vincentwoo.com/3d/grace_cathedral/",
      author: VINCENT_WOO,
    },
  },
  "grace-all": {
    label: "Grace Cathedral, inside and out (6M, SH3)",
    url: `${ASSETS_ROOT}/grace-temp/4-23-combined-6m-lod/4-23-combined-6m-lod.rad`,
    group: "Scans",
    sky: true,
    view: { position: [-14, 8, -3], target: [-4, 8, -3], fov: 60 },
    credit: {
      title: "Grace Cathedral",
      url: "https://vincentwoo.com/3d/grace_cathedral/",
      author: VINCENT_WOO,
    },
  },
  coit: {
    label: "Coit Tower (40M, SH1)",
    url: `${ASSETS_ROOT}/rad/260327/coit2-40m-sh1-lod.rad`,
    group: "Scans",
    sky: true,
    scale: 0.1,
    view: {
      position: [11.3, 16, -7.7],
      target: [7.88, 13.2, 1.27],
      fov: 75,
    },
    credit: {
      title: "Coit Tower, San Francisco",
      url: "https://vincentwoo.com/",
      author: VINCENT_WOO,
    },
  },
  sutro: {
    label: "Sutro Tower (2M, SH3)",
    url: `${ASSETS_ROOT}/rad/260217/sutro_2m-lod.rad`,
    group: "Scans",
    sky: true,
    view: { position: [0, 1.5, -1.2], target: [0, 1.5, 0], fov: 60 },
    credit: {
      title: "Sutro Tower",
      url: "https://vincentwoo.com/2025/02/18/sutro-tower-in-3d/",
      author: "Vincent Woo and Daylen Yang",
    },
  },
  poland: {
    label: "Jastrzębia Góra, Poland (106M)",
    url: `${ASSETS_ROOT}/rad/260217/poland-lod.rad`,
    group: "Scans",
    sky: true,
    scale: 0.05,
    view: {
      position: [43.7, -3.5, -1.7],
      target: [41.44, -5.68, -5.59],
      fov: 75,
    },
    credit: {
      title: "Jastrzębia Góra, Poland",
      url: "https://www.linkedin.com/in/andrii-shramko/",
      author: "Andrii Shramko (Teleportour)",
    },
  },
  garden: {
    label: "Garden (5.8M, SH3)",
    url: `${ASSETS_ROOT}/test/260411/garden-lod.rad`,
    group: "Benchmark scenes",
    preBlur: true,
    sky: true,
    up: [-0.01, 0.877, 0.48],
    view: {
      position: [-3.15, 0.43, 0.36],
      target: [1.5, -2.81, -0.36],
      fov: 50,
    },
  },
  bicycle: {
    label: "Bicycle (6.1M, SH3)",
    url: `${ASSETS_ROOT}/test/260411/bicycle-lod.rad`,
    group: "Benchmark scenes",
    preBlur: true,
    sky: true,
    up: [-0.015, 0.97, 0.244],
    view: { position: [-3.5, 0.9, 0], target: [0, -0.7, 0], fov: 55 },
  },
  stump: {
    label: "Stump (5M, SH3)",
    url: `${SPARK_ROOT}/stump-lod.rad`,
    group: "Benchmark scenes",
    preBlur: true,
    sky: true,
    orientation: [0.912, 0, 0, 0.411],
    view: { position: [0, 0, 3], target: [0, -1.18, 0.24], fov: 65 },
  },
  playroom: {
    label: "Playroom (2.5M, SH3)",
    url: `${SPARK_ROOT}/playroom-lod.rad`,
    group: "Benchmark scenes",
    preBlur: true,
    orientation: [0.98, 0, 0, 0.2],
    view: { position: [0, 0, 3], target: [0, 0, 0], fov: 65 },
  },
  hobbiton: {
    label: "Hobbiton (24M)",
    url: `${ASSETS_ROOT}/rad/260219/tijerin_w6_hobbiton-lod.rad`,
    group: "Generated worlds",
    sky: true,
    view: { position: [0, 0, 0], target: [0, 0, -1], fov: 75 },
    credit: { title: "Hobbiton", author: "Tijerin, with World Labs Marble" },
  },
  spaceship: {
    label: "Cozy spaceship (5.8M)",
    url: `${ASSETS_ROOT}/rad/260217/cozy-spaceship_2-lod.rad`,
    group: "Generated worlds",
    upright: true,
    position: [0, -6.5, 0],
    view: { position: [0, 0, 0], target: [0, 0, -1], fov: 75 },
    credit: {
      title: "Cozy Spaceship",
      author: "Britt Casado, with World Labs Marble",
    },
  },
  "haunted-house": {
    label: "Haunted house (2.5M)",
    url: `${ASSETS_ROOT}/test/260409/haunted-house-lod.rad`,
    group: "Generated worlds",
    view: { position: [0, 0, 0], target: [0, 0, -1], fov: 75 },
    credit: { title: "Haunted house", author: "Ian Curtis" },
  },
  cave: {
    label: "Cave (73M)",
    url: `${SPARK_ROOT}/cave-lod.rad`,
    group: "Generated worlds",
    upright: true,
    moveSpeed: 1.5,
    view: {
      position: [28.5, 0.2, 36.5],
      target: [24.51, 1.1, 33.62],
      fov: 65,
    },
    credit: { title: "Cave", from: SPARK_POST },
  },
  ruins: {
    label: "Ruins (26M)",
    url: `${SPARK_ROOT}/ruins-lod.rad`,
    group: "Generated worlds",
    upright: true,
    moveSpeed: 5,
    view: {
      position: [-55, 20, -38.3],
      target: [-45.01, 19.72, -38.58],
      fov: 65,
    },
    credit: { title: "Ruins", from: SPARK_POST },
  },
};

export const creditHtml = ({ title, url, author, from }: Credit) => {
  const name = url
    ? `<a href="${url}" target="_blank" rel="noopener">${title}</a>`
    : title;
  return author ? `${name} by ${author}` : `${name}, from ${from}`;
};

// The file's own rotation, or the half turn of a y-down file, then the up correction
export function assetRotation({ up, upright, orientation }: Asset) {
  if (orientation) {
    return new THREE.Quaternion(...orientation).normalize();
  }
  const stored = upright
    ? new THREE.Quaternion()
    : new THREE.Quaternion(1, 0, 0, 0);
  return up
    ? new THREE.Quaternion()
        .setFromUnitVectors(
          new THREE.Vector3(...up).normalize(),
          new THREE.Vector3(0, 1, 0),
        )
        .multiply(stored)
    : stored;
}

let sky: THREE.CanvasTexture | undefined;
export function skyTexture() {
  if (!sky) {
    const canvas = Object.assign(document.createElement("canvas"), {
      width: 4,
      height: 512,
    });
    const g = canvas.getContext("2d")!;
    const gradient = g.createLinearGradient(0, 0, 0, 512);
    gradient.addColorStop(0, "#2f6fb8");
    gradient.addColorStop(0.3, "#6fa6dc");
    gradient.addColorStop(0.49, "#d6e7f5");
    gradient.addColorStop(0.52, "#c9cfd4");
    gradient.addColorStop(1, "#5d6166");
    g.fillStyle = gradient;
    g.fillRect(0, 0, 4, 512);
    sky = new THREE.CanvasTexture(canvas);
    sky.mapping = THREE.EquirectangularReflectionMapping;
    sky.colorSpace = THREE.SRGBColorSpace;
  }
  return sky;
}
