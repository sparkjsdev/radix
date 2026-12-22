// The subjects of lessons 1 to 4: a scan of a butterfly, upright and two units
// across, and a flight of such butterflies as one table of splats, each of
// which a tree can be built over
import * as THREE from "three";
import {
  ArrayData,
  Splats,
  loadSplats,
  type SplatData,
} from "@sparkjsdev/radix";
import { pacer } from "./pace.js";

// The scan with 546,112 splats, and the same butterfly with 167,811
const FINE =
  "https://storage.googleapis.com/forge-dev-public/asundqui/radix/261009/rdx/butterfly-ai.rdx";
const LIGHT = "https://sparkjs.dev/assets/splats/butterfly-ai.spz";

// The scan is one unit across
const SIZE = 2;

// A seeded generator, so a subject is the same on every visit
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const files = new Map<string, Promise<SplatData>>();

const file = (url: string) => {
  let loaded = files.get(url);
  if (!loaded) {
    loaded = loadSplats(url, { sh: false, worker: true });
    files.set(url, loaded);
    // A download that failed is tried again by the next lesson that asks
    loaded.catch(() => files.delete(url));
  }
  return loaded;
};

// Where a copy of the scan goes: its middle, a turn about the vertical, a bank
// back from upright, and a turn of its hues, in radians
interface Pose {
  at: [number, number, number];
  turn: number;
  bank: number;
  hue: number;
}

const UPRIGHT: Pose = { at: [0, 0, 0], turn: 0, bank: 0, hue: 0 };

// Copies the scan's splats into a table from a row on, posed
async function pose(from: SplatData, into: SplatData, start: number, to: Pose) {
  const source = Splats.get(from).bundle;
  const target = Splats.get(into).bundle;
  const splat = Splats.makeSplat();
  // The scan is stored with y down, so a half turn about x comes first
  const turned = new THREE.Quaternion()
    .setFromEuler(new THREE.Euler(to.bank + Math.PI, to.turn, 0, "YXZ"))
    .normalize();
  const point = new THREE.Vector3();
  const own = new THREE.Quaternion();
  // A turn of the hues is a turn of the colors about the grey axis
  const [c, s] = [Math.cos(to.hue), Math.sin(to.hue)];
  const [k, r] = [(1 - c) / 3, s / Math.sqrt(3)];
  const rest = pacer();
  for (let i = 0; i < from.count; i += 1) {
    if ((i & 4095) === 4095) {
      await rest();
    }
    Splats.load(source, i, splat);
    const { center, scales, quaternion, rgb } = splat;
    point
      .set(center.x, center.y, center.z)
      .applyQuaternion(turned)
      .multiplyScalar(SIZE);
    center.x = point.x + to.at[0];
    center.y = point.y + to.at[1];
    center.z = point.z + to.at[2];
    scales.x *= SIZE;
    scales.y *= SIZE;
    scales.z *= SIZE;
    own
      .set(quaternion.x, quaternion.y, quaternion.z, quaternion.w)
      .premultiply(turned);
    quaternion.x = own.x;
    quaternion.y = own.y;
    quaternion.z = own.z;
    quaternion.w = own.w;
    if (to.hue !== 0) {
      const { r: red, g: green, b: blue } = rgb;
      rgb.r = Math.max(0, (c + k) * red + (k - r) * green + (k + r) * blue);
      rgb.g = Math.max(0, (k + r) * red + (c + k) * green + (k - r) * blue);
      rgb.b = Math.max(0, (k - r) * red + (k + r) * green + (c + k) * blue);
    }
    Splats.store(target, start + i, splat);
  }
}

const table = (count: number) => {
  const data = new ArrayData({ capacity: count });
  Splats.add(data);
  data.count = count;
  return data as unknown as SplatData;
};

// The butterfly about the origin, facing +z. light takes the file with fewer splats.
export async function butterfly(light = false): Promise<SplatData> {
  const scan = await file(light ? LIGHT : FINE);
  const data = table(scan.count);
  await pose(scan, data, 0, UPRIGHT);
  return data;
}

// A flight of butterflies in rows, a spacing apart, each with its own height,
// turn, bank and hues
export async function flight(
  across: number,
  deep: number,
  spacing = 2.4,
): Promise<SplatData> {
  const scan = await file(LIGHT);
  const rand = random(19);
  const data = table(across * deep * scan.count);
  for (let row = 0; row < deep; row += 1) {
    for (let column = 0; column < across; column += 1) {
      await pose(scan, data, (row * across + column) * scan.count, {
        at: [
          (column - (across - 1) / 2) * spacing + (rand() - 0.5) * 0.6,
          1.3 + rand() * 1.3,
          -row * spacing + (rand() - 0.5) * 0.6,
        ],
        turn: (rand() - 0.5) * 1.6,
        bank: -0.3 - rand() * 0.7,
        hue: Math.floor(rand() * 6) * 1.05,
      });
    }
  }
  return data;
}
