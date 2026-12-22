// Spark's streaming-lod: one of four large worlds streamed from a paged RAD
// file at a splat budget. Radix reads each file with spark-lod's RadSource
// into one LodPager for the page (a pool of ext splats with SH of degree 1,
// Coit Tower's, for every world) and cuts with Spark's cones and 1-pixel
// limit. Spark's behindFoveate of 0.2 is left out: behind the viewer the
// factor stays at coneFoveate.
//   ?world=      hobbiton | spaceship | coit | poland (default coit, as in Spark)
//   ?megabytes=  the pool's GPU memory (default spark-lod's for the device), or ?pages=
//   ?budget=     the splat budget (default Spark's for the device)
//   ?reserve=, ?window=, ?placeLimit=  the pager's options of those names (default spark-lod's)
//   ?debug=1     the pager and the selector check their invariants
//   radixSparkLod  ready, stats(), settled(), checkPaging() (js/lodCheck.ts), goTo(i): 0 the world's start, 1 turned around (js/lod.ts)
import * as THREE from "three";
import GUI from "lil-gui";
import {
  CameraControls,
  SplatCollection,
  SplatRenderer,
} from "@sparkjsdev/radix";
import {
  LodChunkCache,
  LodPager,
  LodSelector,
  RadSource,
  type LodTreeHandle,
} from "@sparkjsdev/radix/addons/spark-lod";
import {
  budgetOf,
  cutWhenDirty,
  debug,
  loadErrors,
  mobile,
  poolOf,
  sparkLodHandle,
} from "../js/lod.js";
import { examplePage, windowRenderer } from "../js/page.js";

interface World {
  name: string;
  url: string;
  quaternion?: THREE.Vector4Tuple;
  position?: THREE.Vector3Tuple;
  scale?: number;
  cameraPosition?: THREE.Vector3Tuple;
  cameraQuaternion?: THREE.Vector4Tuple;
  background: string;
  lodSplatScale?: number;
  highDpi?: boolean;
  description: string;
}

const RAD = "https://storage.googleapis.com/forge-dev-public/asundqui/rad";
const WORLDS: Record<string, World> = {
  hobbiton: {
    name: "Hobbiton",
    url: `${RAD}/260219/tijerin_w6_hobbiton-lod.rad`,
    quaternion: [1, 0, 0, 0],
    background: "#cafefe",
    description: "24M splats created by Tijerin with World Labs Marble",
  },
  spaceship: {
    name: "Cozy Spaceship",
    url: `${RAD}/260217/cozy-spaceship_2-lod.rad`,
    position: [0, -6.5, 0],
    background: "#000000",
    description: "6M splats created by Britt Casado with World Labs Marble",
  },
  coit: {
    name: "Coit Tower, SF",
    url: `${RAD}/260217/coit-40m-sh1-lod.rad`,
    quaternion: [1, 0, 0, 0],
    scale: 10,
    cameraPosition: [-0.858, 2.203, -1.128],
    cameraQuaternion: [-0.043, -0.909, -0.097, 0.402],
    background: "#cafefe",
    lodSplatScale: 1.5,
    highDpi: !mobile,
    description: "40M splats scanned by Vincent Woo",
  },
  poland: {
    name: "Jastrzębia Góra, Poland",
    url: `${RAD}/260217/poland-lod.rad`,
    quaternion: [1, 0, 0, 0],
    scale: 0.05,
    cameraPosition: [43.7, -3.5, -1.7],
    cameraQuaternion: [-0.23, 0.241, 0.006, 0.943],
    background: "#cafefe",
    highDpi: !mobile,
    description: "100M splats scanned by Andrii Shramko",
  },
};

const params = new URLSearchParams(location.search);
const startKey = params.get("world") ?? "coit";
if (!WORLDS[startKey]) {
  throw new Error(
    `Unknown world ${startKey}: ${Object.keys(WORLDS).join(" | ")}`,
  );
}

const page = examplePage("streaming-lod");

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.01,
  1000,
);
const renderer = await windowRenderer(camera);
const controls = new CameraControls({
  canvas: renderer.domElement,
  object: camera,
});

const pager = new LodPager({
  renderer,
  ...poolOf({}),
  sh: { degree: 1 },
  debug,
  onError: page.fail,
  onLoadError: loadErrors(page.fail),
});
const selector = new LodSelector({
  renderer,
  pager,
  minPixels: 1,
  foveation: { coneFov0: 70, coneFov: 120, coneFoveate: 0.4 },
  debug,
  onError: page.fail,
});
const splats = new SplatRenderer({ renderer });
scene.add(splats);
// Chunks that leave the pool are decoded again from memory, not fetched again
const cache = new LodChunkCache();

const settings = { world: startKey, lodSplatScale: 1 };
const setBudget = () =>
  (selector.budget = Math.round(budgetOf() * settings.lodSplatScale));

const legend = page.legend("");
const holder = new THREE.Object3D();
scene.add(holder);
// The world shown, and the open under way, which the next one stops
let current: { tree: LodTreeHandle; source: RadSource } | undefined;
let opening: AbortController | undefined;

async function selectWorld(key: string) {
  const world = WORLDS[key];
  opening?.abort(new DOMException("another world was chosen", "AbortError"));
  opening = new AbortController();
  const { signal } = opening;
  // The last world leaves first: its objects are placed by the holder, so
  // they would jump with it. The background shows until the new root loads.
  splats.collection = new SplatCollection([]);
  current?.tree.remove();
  current = undefined;
  // What the last world failed to load goes with it
  page.status("");

  holder.quaternion.set(...(world.quaternion ?? [0, 0, 0, 1])).normalize();
  holder.position.set(...(world.position ?? [0, 0, 0]));
  holder.scale.setScalar(world.scale ?? 1);
  holder.updateMatrixWorld();
  scene.background = new THREE.Color(world.background);
  camera.position.set(...(world.cameraPosition ?? [0, 0, 0]));
  camera.quaternion
    .set(...(world.cameraQuaternion ?? [0, 0, 0, 1]))
    .normalize();
  settings.lodSplatScale = world.lodSplatScale ?? 1;
  setBudget();
  renderer.setPixelRatio(world.highDpi ? devicePixelRatio : 1);
  renderer.setSize(innerWidth, innerHeight);
  legend.innerHTML = `<b>${world.name}</b><br>${world.description}`;

  try {
    const source = await RadSource.open(world.url, { cache, signal });
    if (!signal.aborted) {
      current = { tree: selector.addTree(source), source };
    }
  } catch (error) {
    // The open of a world that another took the place of has nothing to report
    if (!signal.aborted) {
      throw error;
    }
  }
}

await selectWorld(startKey);

const gui = new GUI({ title: "Settings" });
gui
  .add(
    settings,
    "world",
    Object.fromEntries(
      Object.entries(WORLDS).map(([key, world]) => [world.name, key]),
    ),
  )
  .name("World")
  .onChange((key: string) => {
    selectWorld(key).catch(page.fail);
  });
gui
  .add(settings, "lodSplatScale", 0.01, 2.5, 0.001)
  .name("Level of Detail")
  .listen()
  .onChange(setBudget);

const request = () => ({
  instances: current
    ? [{ tree: current.tree, matrixWorld: holder.matrixWorld }]
    : [],
  options: { shownBy: splats },
});
const start = WORLDS[startKey];
const turned = new THREE.Quaternion(...(start.cameraQuaternion ?? [0, 0, 0, 1]))
  .normalize()
  .multiply(
    new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      Math.PI,
    ),
  );
const handle = sparkLodHandle({
  selector,
  pager,
  sources: () => (current ? [current.source] : []),
  camera,
  request,
  poses: [
    {
      position: start.cameraPosition ?? [0, 0, 0],
      quaternion: start.cameraQuaternion ?? [0, 0, 0, 1],
    },
    {
      position: start.cameraPosition ?? [0, 0, 0],
      quaternion: turned.toArray() as THREE.Vector4Tuple,
    },
  ],
});
page.ready(renderer);

renderer.setAnimationLoop(() => {
  controls.update();
  const { instances, options } = request();
  cutWhenDirty(
    selector,
    camera,
    instances,
    options,
    (objects) => (splats.collection = new SplatCollection(objects)),
    page.fail,
  );
  renderer.render(scene, camera);
  handle.frame();
});
