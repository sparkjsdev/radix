// Spark's lod-on-demand: the woobles scan without LoD, its colors changed on the
// CPU, and a LoD tree built on request from the colors shown, drawn at a budget
// of 50,000 splats so the merged splats show. Radix builds it with spark-lod's
// buildLod on a worker, which copies the table, so the original stays drawn. A
// tree built again takes the last one's place in the selector.
//   ?budget=  the splat budget the page starts with (default 50000)
//   ?debug=1  the selector checks its invariants
import * as THREE from "three";
import GUI from "lil-gui";
import {
  CameraControls,
  GpuArrays,
  SplatCollection,
  SplatRenderer,
  Splats,
  loadSplats,
  type AnySplatObject,
  type ArrayData,
} from "@sparkjsdev/radix";
import {
  LodSelector,
  buildLod,
  type LodTreeHandle,
} from "@sparkjsdev/radix/addons/spark-lod";
import { asset } from "../js/assets.js";
import { budgetOf, debug } from "../js/lod.js";
import { examplePage, windowRenderer } from "../js/page.js";

const page = examplePage("lod-on-demand");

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

const holder = new THREE.Object3D();
holder.quaternion.set(1, 0, 0, 0);
holder.position.set(0, -0.5, -2);
holder.updateMatrixWorld();

const original = await loadSplats(asset("woobles.spz"), {
  onProgress: page.progress("woobles"),
});
let colored: ArrayData = original;
const arrays = GpuArrays.fromData(renderer, original);
const nonLod = SplatCollection.arrays(arrays, {
  matrixWorld: holder.matrixWorld,
});

const settings = { enableLod: false, lodSplatCount: budgetOf(50000) };
const selector = new LodSelector({
  renderer,
  minPixels: 1,
  budget: settings.lodSplatCount,
  debug,
  onError: page.fail,
});
const splats = new SplatRenderer({
  renderer,
  collection: new SplatCollection([nonLod]),
});
scene.add(splats);

// The original colors times a random color, on the CPU as Spark's forEachSplat does
function newColors() {
  const modulate = new THREE.Color(Math.random(), Math.random(), Math.random());
  colored = original.clone();
  const decode = Splats.decoder(Splats.get(original).bundle);
  const encode = Splats.encoder(Splats.get(colored).bundle);
  const s = Splats.makeExtSplat();
  for (let i = 0; i < original.count; i += 1) {
    decode(i, s);
    s.rgb.r *= modulate.r;
    s.rgb.g *= modulate.g;
    s.rgb.b *= modulate.b;
    encode(i, s);
  }
  arrays.upload(colored);
}

let tree: LodTreeHandle | undefined;
// The cut that is drawn, and whether a tree was built since
let cut: AnySplatObject | undefined;
let rebuilt = false;
const overlay = page.legend("");
overlay.hidden = true;

async function createLod() {
  if (!overlay.hidden) {
    return;
  }
  overlay.hidden = false;
  overlay.textContent = "Creating LoD splats...";
  try {
    const built = await buildLod(colored);
    // The selector frees the last tree's arrays once no list reads them
    tree?.remove();
    tree = selector.addTree(built);
    rebuilt = true;
    settings.enableLod = true;
  } finally {
    overlay.hidden = true;
  }
}

const gui = new GUI({ title: "Settings" });
gui.add({ newColors }, "newColors").name("Change non-LoD splat colors");
gui
  .add({ createLod: () => createLod().catch(page.fail) }, "createLod")
  .name("Create LoD splats");
gui
  .add(settings, "enableLod")
  .name("Show LoD splats")
  .listen()
  .onChange((enable: boolean) => {
    if (enable && !tree) {
      settings.enableLod = false;
      alert("Create LoD splats first!");
    }
  });
gui
  .add(settings, "lodSplatCount", 10000, 600000, 10000)
  .name("LoD splat count")
  .onChange((count: number) => (selector.budget = count));

page.ready(renderer);

const show = (object: AnySplatObject) => {
  if (splats.collection.objects[0]?.object !== object) {
    splats.collection = new SplatCollection([object]);
  }
};
renderer.setAnimationLoop(() => {
  controls.update();
  const lod = settings.enableLod && tree;
  if (!lod) {
    // A cut that landed and was hidden before a frame drew it reached no renderer
    if (cut && splats.collection.objects[0]?.object !== cut) {
      cut.release?.();
    }
    cut = undefined;
  }
  show(lod && cut ? cut : nonLod);
  // Asked once the last cut is in the collection, so that shownBy waits for its sort
  if (lod) {
    const instances = [{ tree: lod, matrixWorld: holder.matrixWorld }];
    // A cut that is not drawn was released, so showing the tree again needs a new one
    const due =
      !selector.isBusy() &&
      (rebuilt ||
        !cut ||
        selector.isDirty(camera, instances, { shownBy: splats }));
    if (due) {
      rebuilt = false;
      selector
        .traverse(camera, instances)
        ?.then(([object]) => {
          // Hidden meanwhile: the object reaches no renderer, so it is released here
          if (settings.enableLod) {
            cut = object;
          } else {
            object?.release?.();
          }
        })
        .catch(page.fail);
    }
  }
  renderer.render(scene, camera);
});
