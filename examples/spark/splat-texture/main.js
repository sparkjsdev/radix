// Spark's splat-texture, as it stood through Spark 2.1 (gone from 2.3.1): the
// valley scan with depth of field, each splat modulated by a 3D texture read at
// its uv and its view depth, so blurred splats become stars, hearts or discs.
// Spark's renderer had a splatTexture option; here it is a projection that
// extends ewa with a quad that never shrinks and a fragment stage of its own.
import GUI from "lil-gui";
import * as THREE from "three";
import {
  CameraControls,
  SplatCollection,
  SplatProjection,
  SplatRenderer,
  TSL,
} from "@sparkjsdev/radix";
import { asset } from "../js/assets.js";
import { examplePage, windowRenderer } from "../js/page.js";
import { fileObject, loadSplatFile } from "../js/files.js";

const {
  clamp,
  dot,
  exp,
  float,
  log2,
  max,
  mix,
  select,
  texture3D,
  uniform,
  vec3,
} = TSL;

const page = examplePage("splat-texture", {
  note: "Spark 2.1's example, as a projection",
});

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  60,
  innerWidth / innerHeight,
  0.01,
  100,
);

const renderer = await windowRenderer(camera);
const controls = new CameraControls({
  canvas: renderer.domElement,
  object: camera,
});

async function imageRgba(name        ) {
  const image = (await new THREE.TextureLoader().loadAsync(asset(name)))
    .image                    ;
  const canvas = Object.assign(document.createElement("canvas"), {
    width: image.width,
    height: image.height,
  });
  const context = canvas.getContext("2d") ;
  context.drawImage(image, 0, 0);
  return {
    rgba: context.getImageData(0, 0, image.width, image.height).data,
    width: image.width,
    height: image.height,
  };
}

const star = await imageRgba("star.png");
const heart = await imageRgba("heart.png");

// Layers from near to far. The first texture goes from a disc to the star, the
// second from the heart through a disc at the focal plane to the star.
const LAYERS = 32;
const { width, height } = star;
const [starData, heartData] = [
  new Uint8Array(4 * width * height * LAYERS),
  new Uint8Array(4 * width * height * LAYERS),
];
for (let z = 0; z < LAYERS; z += 1) {
  const t = z / (LAYERS - 1);
  const starOpacity = Math.max((t - 0.5) / 0.5, 0);
  const heartOpacity = Math.max((0.5 - t) / 0.5, 0);
  const discOpacity = Math.max(1 - Math.abs(t - 0.5) / 0.5, 0);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * 4;
      const to = ((z * height + y) * width + x) * 4;
      const disc =
        Math.hypot(x / width - 0.5, y / height - 0.5) / 0.5 < 1 ? 255 : 0;
      for (let c = 0; c < 4; c += 1) {
        starData[to + c] = Math.round(t * star.rgba[from + c] + (1 - t) * disc);
        heartData[to + c] = Math.min(
          255,
          Math.round(
            starOpacity * star.rgba[from + c] +
              heartOpacity * heart.rgba[from + c] +
              disc * discOpacity,
          ),
        );
      }
    }
  }
}
const textures = Object.fromEntries(
  [
    ["texture", starData],
    ["texture2", heartData],
  ].map(([name, data]) => {
    const map = new THREE.Data3DTexture(
      data              ,
      width,
      height,
      LAYERS,
    );
    map.needsUpdate = true;
    return [name, map];
  }),
)                                       ;

// The depths the texture's layers span, on Spark's log scale about the focal plane
const range = { near: uniform(1), mid: uniform(5), far: uniform(15) };
const map = texture3D(textures.texture);
const ewa = SplatProjection.get("ewa");

SplatProjection.define("splatTexture", {
  extends: "ewa",
  varyings: { viewDepth: "float" },
  vertex: {
    quadSize: SplatProjection.fixedQuadSize,
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      // A quad's corners share one w, the splat's view depth
      ctx.out.get("viewDepth").assign(ctx.out.get("position").w);
    },
  },
  fragment({ varyings: v, params }) {
    const far = max(range.far, range.near);
    const depth = log2(clamp(v.viewDepth, range.near, far).add(1.0)).toVar();
    const [near, mid, end] = [
      log2(range.near.add(1.0)),
      log2(clamp(range.mid, range.near, far).add(1.0)),
      log2(far.add(1.0)),
    ];
    const layer = select(
      depth.lessThanEqual(mid),
      depth.sub(near).div(mid.sub(near)).mul(0.5),
      depth.sub(mid).div(end.sub(mid)).mul(0.5).add(0.5),
    );

    // The quad spans maxStdDev either way, as Spark's default multiply and add
    const texel = map.sample(
      vec3(v.uv.div(params.maxStdDev).mul(0.5).add(0.5), float(1.0).sub(layer)),
    );
    const alpha = v.opacity
      .mul(texel.a)
      .mul(mix(1.0, exp(dot(v.uv, v.uv).mul(-0.5)), params.falloff));
    return SplatProjection.output(v.rgb.mul(texel.rgb), alpha);
  },
});

const splats = new SplatRenderer({
  renderer,
  method: "splatTexture",
  params: { maxStdDev: 1 },
});
scene.add(splats);

const settings = { selection: "texture", focalDistance: 4, apertureSize: 0.1 };
function updateAperture() {
  const { focalDistance, apertureSize } = settings;
  range.mid.value = focalDistance;
  range.near.value = focalDistance / 5;
  range.far.value = focalDistance * 5;
  splats.objectParams.focalDistance = focalDistance;
  // The tangent of half Spark's apertureAngle
  splats.objectParams.apertureTan =
    focalDistance > 0 ? (0.5 * apertureSize) / focalDistance : 0;
}
updateAperture();

const gui = new GUI({ title: "DoF settings" });
gui
  .add(settings, "selection", ["none", "texture", "texture2"])
  .name("Splat texture")
  .onChange((selection        ) => {
    splats.method = selection === "none" ? "ewa" : "splatTexture";
    map.value = textures[selection] ?? map.value;
  });
gui.add(splats.params, "maxStdDev", 0.1, 3, 0.1);
gui.add(splats.params, "falloff", 0, 1, 0.01).name("Gaussian falloff");
gui
  .add(settings, "focalDistance", 0, 15, 0.01)
  .name("Focal plane dist")
  .onChange(updateAperture);
gui
  .add(settings, "apertureSize", 0, 1, 0.01)
  .name("Aperture size")
  .onChange(updateAperture);

const valley = new THREE.Object3D();
valley.rotation.x = Math.PI;
valley.scale.setScalar(0.5);
scene.add(valley);

const file = await loadSplatFile(renderer, asset("valley.spz"), {
  onProgress: page.progress("valley"),
});
splats.collection = new SplatCollection([
  fileObject(file, { matrixWorld: valley.matrixWorld }),
]);
page.ready(renderer);

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
});


//# sourceURL=examples/spark/splat-texture/main.ts