// Spark's nonlod: one butterfly three times, its original splats on the left,
// LoD splats at a budget of 100,000 on the right, and either in the middle,
// colored by splat index in blocks of 4096. Radix builds the tree once with
// spark-lod's buildLod (both LoD butterflies are instances of it) and colors
// through one modifier, on the original's generator and on the instances.
//   ?budget=  the splat budget the page starts with (default 100000)
//   ?debug=1  the selector checks its invariants
import * as THREE from "three";
import GUI from "lil-gui";
import {
  CameraControls,
  GpuArrays,
  SplatCollection,
  SplatGenerator,
  SplatRenderer,
  TSL,
  loadSplats,
  type AnySplatObject,
  type SplatNode,
} from "@sparkjsdev/radix";
import {
  LodSelector,
  buildLod,
  type LodInstance,
} from "@sparkjsdev/radix/addons/spark-lod";
import { asset } from "../js/assets.js";
import { budgetOf, debug } from "../js/lod.js";
import { examplePage, windowRenderer } from "../js/page.js";

const { abs, clamp, float, fract, mix, mod, select, uint, uniform, vec3 } = TSL;

const page = examplePage("nonlod");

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

// Spark's debugColorHue: golden-ratio hues at saturation 0.85
const coloring = uniform(1);
const indexColor = (s: SplatNode) => {
  const out = s.toVar();
  const hue = fract(
    float(uint(s.get("index")).shiftRight(12)).mul(0.61803398875),
  );
  const rgb = clamp(
    abs(mod(hue.mul(6).add(vec3(0, 4, 2)), 6).sub(3)).sub(1),
    0,
    1,
  );
  const tint = mix(vec3(1), rgb, 0.85);
  out
    .get("rgb")
    .assign(
      select(
        coloring.greaterThan(0.5),
        out.get("rgb").mul(tint),
        out.get("rgb"),
      ),
    );
  return out;
};

const place = (x: number) => {
  const holder = new THREE.Object3D();
  holder.quaternion.set(1, 0, 0, 0);
  holder.position.set(x, 0, -1.5);
  holder.updateMatrixWorld();
  return holder.matrixWorld;
};

const data = await loadSplats(asset("butterfly-ai.spz"), {
  onProgress: page.progress("butterfly-ai"),
});
const arrays = GpuArrays.fromData(renderer, data);
const full = SplatGenerator.forArrays(arrays, { modifiers: [indexColor] });
const fullObject = (matrixWorld: THREE.Matrix4) =>
  SplatCollection.object({
    generator: full,
    data: { splats: arrays },
    count: arrays.count,
    matrixWorld,
  });
const left = fullObject(place(-1));
const middleFull = fullObject(place(0));

const settings = {
  enableLod: true,
  lodSplatCount: budgetOf(100000),
  coloring: true,
};
const selector = new LodSelector({
  renderer,
  minPixels: 1,
  budget: settings.lodSplatCount,
  debug,
  onError: page.fail,
});
page.status("building the LoD tree");
// The build copies the table, so the original splats stay drawn
const tree = selector.addTree(await buildLod(data));
const modifiers = [indexColor];
const right = { tree, matrixWorld: place(1), modifiers };
const middle = { tree, matrixWorld: place(0), modifiers };

const splats = new SplatRenderer({ renderer });
scene.add(splats);

const gui = new GUI({ title: "Settings" });
gui.add(settings, "enableLod").name("Enable LoD for non-LoD");
gui
  .add(settings, "lodSplatCount", 10000, 250000, 10000)
  .name("LoD splat count")
  .onChange((count: number) => (selector.budget = count));
gui
  .add(settings, "coloring")
  .name("Splat index coloring")
  .onChange((on: boolean) => (coloring.value = on ? 1 : 0));

page.ready(renderer);

// The last cut's objects by instance, and what is drawn
let cut: { right?: AnySplatObject; middle?: AnySplatObject } = {};
let shown: AnySplatObject[] = [];
renderer.setAnimationLoop(() => {
  controls.update();
  // With LoD off the middle list goes: one that is drawn is released by the
  // renderer as it leaves the collection, and one that landed since is released here
  if (!settings.enableLod && cut.middle) {
    if (!shown.includes(cut.middle)) {
      cut.middle.release?.();
    }
    cut.middle = undefined;
  }
  // The original splats until the middle one's first list is there
  const objects = [
    left,
    cut.right,
    (settings.enableLod && cut.middle) || middleFull,
  ].filter((object): object is AnySplatObject => object !== undefined);
  if (
    objects.length !== shown.length ||
    objects.some((object, i) => object !== shown[i])
  ) {
    shown = objects;
    splats.collection = new SplatCollection(objects);
  }
  // Asked once the last cut is in the collection, so that shownBy waits for its sort
  const instances: Record<string, LodInstance> = settings.enableLod
    ? { right, middle }
    : { right };
  if (selector.isDirty(camera, instances, { shownBy: splats })) {
    selector
      .traverse(camera, instances)
      ?.then((objects) => (cut = objects))
      .catch(page.fail);
  }
  renderer.render(scene, camera);
});
