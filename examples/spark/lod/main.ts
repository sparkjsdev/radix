// Spark's lod: a valley scan and two butterflies drawn through LoD trees built on
// load, at Spark's splat budget, with rendering paused 20 seconds after the
// camera last moved. Radix builds the trees with spark-lod's buildLod on
// workers and cuts them with one LodSelector at Spark's cones: full detail
// within 90 degrees, down to 0.4 at 120. Spark's behindFoveate is left out,
// so the factor stays at 0.4 past the cones, where Spark's example brings it
// back to 1 behind the viewer for the valley and down to 0.3 for the
// butterflies. Its outsideFoveate is an option that Spark no longer reads.
//   ?budget=  the splat budget (default Spark's for the device)
//   ?debug=1  the selector checks its invariants
import * as THREE from "three";
import GUI from "lil-gui";
import {
  CameraControls,
  SplatCollection,
  SplatRenderer,
  loadSplats,
} from "@sparkjsdev/radix";
import {
  LodSelector,
  buildLod,
  type LodInstance,
} from "@sparkjsdev/radix/addons/spark-lod";
import { asset } from "../js/assets.js";
import { budgetOf, cutWhenDirty, debug } from "../js/lod.js";
import { examplePage, windowRenderer } from "../js/page.js";

const RENDER_TIMEOUT_MS = 20000;

const page = examplePage("lod");

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.01,
  1000,
);
camera.position.set(0, 0, 1);
const renderer = await windowRenderer(camera);
const controls = new CameraControls({
  canvas: renderer.domElement,
  object: camera,
});

const selector = new LodSelector({
  renderer,
  minPixels: 1,
  budget: budgetOf(),
  debug,
  onError: page.fail,
});
const splats = new SplatRenderer({ renderer });
scene.add(splats);

// A tree built on a worker, as Spark's lod: true builds one
const treeOf = async (name: string) =>
  selector.addTree(
    await buildLod(
      await loadSplats(asset(`${name}.spz`), {
        onProgress: page.progress(name),
      }),
      { transfer: true },
    ),
  );
const [valley, butterfly, butterflyAi] = await Promise.all(
  ["valley", "butterfly", "butterfly-ai"].map(treeOf),
);

const place = (position: THREE.Vector3Tuple, scale: number) => {
  const holder = new THREE.Object3D();
  holder.quaternion.set(1, 0, 0, 0);
  holder.position.set(...position);
  holder.scale.setScalar(scale);
  holder.updateMatrixWorld();
  return holder.matrixWorld;
};
const instances: LodInstance[] = [
  { tree: valley, matrixWorld: place([0, 0, 0], 1) },
  ...[butterfly, butterflyAi].map((tree, i) => ({
    tree,
    matrixWorld: place(
      [0.3 * (i % 3) - 1, 0, 0.3 * Math.floor(i / 3) - 2],
      0.3,
    ),
  })),
];

const renderEnable = { value: true };
let lastMoved = performance.now();
const gui = new GUI({ title: "Settings" });
gui
  .add(renderEnable, "value")
  .name("Enable render")
  .listen()
  .onChange((enabled: boolean) => {
    if (enabled) {
      lastMoved = performance.now();
    }
  });

page.ready(renderer);

const lastPos = new THREE.Vector3().setScalar(-Infinity);
const lastDir = new THREE.Vector3();
const dir = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  controls.update();
  const now = performance.now();
  camera.getWorldDirection(dir);
  if (camera.position.distanceTo(lastPos) > 0.001 || dir.dot(lastDir) < 0.999) {
    lastMoved = now;
    renderEnable.value = true;
    lastPos.copy(camera.position);
    lastDir.copy(dir);
  }
  if (now - lastMoved > RENDER_TIMEOUT_MS) {
    renderEnable.value = false;
  }
  if (renderEnable.value) {
    cutWhenDirty(
      selector,
      camera,
      instances,
      { shownBy: splats },
      (objects) => (splats.collection = new SplatCollection(objects)),
      page.fail,
    );
    renderer.render(scene, camera);
  }
});
