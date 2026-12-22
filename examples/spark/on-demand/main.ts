// Spark's on-demand: Coit Tower streamed from a paged RAD file with no animation
// loop, rendering only when the camera moves or Radix asks. Spark's onDirty is
// two callbacks here: the LodSelector's onInvalidate (a chunk arrived or was
// retired under what is drawn) and the SplatRenderer's (a CPU sort's order
// landed). A render asks the selector whether a cut is due, and a cut that
// lands asks for a render.
//   ?megabytes=  the pool's GPU memory (default spark-lod's for the device), or ?pages=
//   ?budget=     the splat budget (default Spark's for the device)
//   ?reserve=, ?window=, ?placeLimit=  the pager's options of those names (default spark-lod's)
//   ?debug=1     the pager and the selector check their invariants
//   radixSparkLod  ready, stats(), settled(), checkPaging() (js/lodCheck.ts), goTo(i): 0 Spark's pose, 1 turned around (js/lod.ts)
import * as THREE from "three";
import GUI from "lil-gui";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SplatCollection, SplatRenderer } from "@sparkjsdev/radix";
import {
  LodPager,
  LodSelector,
  RadSource,
} from "@sparkjsdev/radix/addons/spark-lod";
import {
  budgetOf,
  debug,
  loadErrors,
  poolOf,
  sparkLodHandle,
} from "../js/lod.js";
import { examplePage, windowRenderer } from "../js/page.js";

const page = examplePage("on-demand");
page.legend(
  '<b>On-demand rendering</b><br>No animation loop: frames render only when the camera moves or Radix asks (a cut landed, a chunk arrived, a sort finished).<div id="stats"></div>',
);
const statsLine = document.getElementById("stats")!;

const scene = new THREE.Scene();
scene.background = new THREE.Color("#cafefe");
const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.01,
  1000,
);
const renderer = await windowRenderer(camera);

let scheduled = false;
let renders = 0;
let invalidations = 0;
let ticks = 0;

const invalidate = () => {
  invalidations += 1;
  requestRender();
};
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
  budget: budgetOf(),
  onInvalidate: invalidate,
  debug,
  onError: page.fail,
});
const splats = new SplatRenderer({ renderer, onInvalidate: invalidate });
scene.add(splats);

const world = new THREE.Object3D();
world.quaternion.set(1, 0, 0, 0);
world.scale.setScalar(10);
world.updateMatrixWorld();
const source = await RadSource.open(
  "https://storage.googleapis.com/forge-dev-public/asundqui/rad/260217/coit-40m-sh1-lod.rad",
);
const instances = [
  { tree: selector.addTree(source), matrixWorld: world.matrixWorld },
];
const options = { shownBy: splats };

function updateStats() {
  statsLine.textContent = `renders: ${renders} / animation frames: ${ticks} | invalidations: ${invalidations} | LoD splats shown: ${selector.stats().selected.toLocaleString()}`;
}

// At most once per animation frame, and only when asked
function requestRender() {
  if (scheduled) {
    return;
  }
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    renders += 1;
    if (selector.isDirty(camera, instances, options)) {
      selector
        .traverse(camera, instances, options)
        ?.then((objects) => {
          splats.collection = new SplatCollection(objects);
          requestRender();
        })
        .catch(page.fail);
    }
    renderer.render(scene, camera);
    handle.frame();
    updateStats();
  });
}

const start = new THREE.Quaternion(-0.043, -0.909, -0.097, 0.402).normalize();
const turned = start
  .clone()
  .multiply(
    new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      Math.PI,
    ),
  );
const handle = sparkLodHandle({
  selector,
  pager,
  sources: () => [source],
  camera,
  request: () => ({ instances, options }),
  onPose: () => requestRender(),
  poses: [
    {
      position: [-0.858, 2.203, -1.128],
      quaternion: start.toArray() as THREE.Vector4Tuple,
    },
    {
      position: [-0.858, 2.203, -1.128],
      quaternion: turned.toArray() as THREE.Vector4Tuple,
    },
  ],
});
handle.handle.goTo(0);

// The app's own changes request a render too: Radix sees them only in a render
const controls = new OrbitControls(camera, renderer.domElement);
controls.target
  .copy(camera.position)
  .add(camera.getWorldDirection(new THREE.Vector3()));
controls.update();
controls.addEventListener("change", requestRender);
addEventListener("resize", requestRender);

const gui = new GUI({ title: "Settings" });
gui
  .add({ lodSplatScale: 1 }, "lodSplatScale", 0.01, 2.5, 0.001)
  .name("Level of Detail")
  .onChange((scale: number) => {
    selector.budget = Math.round(budgetOf() * scale);
    requestRender();
  });

// Counts animation frames, to show how many were skipped
function tick() {
  ticks += 1;
  if (ticks % 30 === 0) {
    updateStats();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

page.ready(renderer);
requestRender();
