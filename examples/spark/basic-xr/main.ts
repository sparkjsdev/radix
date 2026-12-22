// Spark's basic-xr: a cozy cottage on the desktop or in WebXR, rendering paused
// after 30 seconds without movement. Radix cuts the file's LoD tree with
// spark-lod at Spark's splat budget for the device, from the one camera on
// the desktop and in the headset (in a session the selector cuts from the
// middle of the headset's eyes, in the frame the camera stands in). It
// loads the cottage's RAD file whole, since Radix reads no LoD tree from SPZ.
//   ?budget=      the splat budget (default Spark's for the device)
//   ?debug=1      the selector checks its invariants
//   radixBasicXr  selector, splats, camera, instances and localFrame, the frame the camera stands in
import * as THREE from "three";
import GUI from "lil-gui";
import {
  CameraControls,
  SplatCollection,
  SplatRenderer,
} from "@sparkjsdev/radix";
import { LodSelector, loadLodSplats } from "@sparkjsdev/radix/addons/spark-lod";
import { asset } from "../js/assets.js";
import { budgetOf, cutWhenDirty, debug } from "../js/lod.js";
import { examplePage, windowRenderer } from "../js/page.js";
import { setupXr, xrBackend } from "../js/xr.js";

const RENDER_TIMEOUT_MS = 30 * 1000;

const page = examplePage("basic-xr");

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.01,
  1000,
);
const localFrame = new THREE.Group();
localFrame.add(camera);
scene.add(localFrame);

const renderer = await windowRenderer(camera, {
  xr: true,
  backend: xrBackend(),
});
const controls = new CameraControls({
  canvas: renderer.domElement,
  object: camera,
});

const splats = new SplatRenderer({
  renderer,
  params: { maxStdDev: Math.sqrt(4) },
});
scene.add(splats);
setupXr(renderer, [splats], controls);

const world = new THREE.Object3D();
world.position.set(0, -1, 0);
scene.add(world);
world.updateMatrixWorld();

const selector = new LodSelector({
  renderer,
  minPixels: 1,
  budget: budgetOf(),
  debug,
  onError: page.fail,
});
// Packed splats, with opacities above 1 for the tree's merged nodes
const tree = selector.addTree(
  await loadLodSplats(asset("cozy-cottage-lod.rad"), {
    layout: "packedSplats",
    onProgress: page.progress("cozy cottage"),
  }),
);
const instances = [{ tree, matrixWorld: world.matrixWorld }];

let renderEnabled = true;
const gui = new GUI({ title: "Settings" });
gui
  .add({ disableRender: () => (renderEnabled = false) }, "disableRender")
  .name("Disable render");
gui.add(splats.params, "maxStdDev", 1, Math.sqrt(8), 0.01);

page.ready(renderer);

let lastMoved = 0;
const lastPos = new THREE.Vector3().setScalar(-Infinity);
const lastDir = new THREE.Vector3();
const pos = new THREE.Vector3();
const dir = new THREE.Vector3();

renderer.setAnimationLoop((time) => {
  controls.update();
  camera.getWorldPosition(pos);
  camera.getWorldDirection(dir);
  if (pos.distanceTo(lastPos) > 0.0001 || dir.dot(lastDir) < 0.9999) {
    lastMoved = time;
    renderEnabled = true;
    lastPos.copy(pos);
    lastDir.copy(dir);
  }
  if (time - lastMoved > RENDER_TIMEOUT_MS) {
    renderEnabled = false;
  }
  if (renderEnabled || renderer.xr.isPresenting) {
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

Object.assign(window, {
  radixBasicXr: { selector, splats, camera, localFrame, instances },
});
