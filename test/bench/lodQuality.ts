// Scores a LoD tree by the images its cuts draw, driven by scripts/bench-lod-quality.ts
//   radixLodQuality.prepare({ url, size })  loads the input, the reference of every score, and draws it from fixed views
//   radixLodQuality.score({ url, budgets })  the PSNR against it of a tree's leaves, and of its cuts at each budget
import * as THREE from "three";
import {
  GpuArrays,
  SplatCollection,
  SplatGenerator,
  SplatRenderer,
  Splats,
  createRenderer,
  loadSplats,
} from "@sparkjsdev/radix";
import {
  LodCut,
  LodNodes,
  loadLodSplats,
} from "@sparkjsdev/radix/addons/spark-lod";

export interface QualityConfig {
  url: string;
  // The most splats each cut may draw
  budgets: number[];
}

export interface QualityResult {
  leaves: number;
  nodes: number;
  // A row per view and budget, and one per view for the leaves alone, whose budget is Infinity
  rows: { view: number; budget: number; selected: number; psnr: number }[];
}

const renderer = await createRenderer({ backend: "webgpu" });
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
const splatRenderer = new SplatRenderer({ renderer });
scene.add(splatRenderer);

// The visual tests' whole-image score, over all four channels
function psnr(a: Uint8Array, b: Uint8Array) {
  let squares = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    squares += d * d;
  }
  return squares === 0
    ? Infinity
    : 10 * Math.log10((255 * 255 * a.length) / squares);
}

// The reference of every score: the input's splats drawn alone, from views
// that its own extent fixes
let reference:
  | {
      size: [number, number];
      middle: THREE.Vector3;
      views: THREE.Vector3[];
      images: Uint8Array[];
    }
  | undefined;

function cameraFor(width: number, height: number) {
  const camera = new THREE.PerspectiveCamera(60, width / height, 0.01, 1000);
  camera.coordinateSystem = renderer.coordinateSystem;
  camera.updateProjectionMatrix();
  return camera;
}

async function capture(
  camera: THREE.PerspectiveCamera,
  target: THREE.RenderTarget,
  collection: SplatCollection,
) {
  splatRenderer.collection = collection;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const pixels = (await renderer.readRenderTargetPixelsAsync(
    target,
    0,
    0,
    target.width,
    target.height,
  )) as Uint8Array;
  splatRenderer.collection = SplatCollection.EMPTY;
  return pixels;
}

// Loads the input, without SH, and draws it from each view
async function prepare({
  url,
  size = [1280, 720],
}: {
  url: string;
  size?: [number, number];
}) {
  const [width, height] = size;
  const splats = await loadSplats(url, { sh: false });
  const found = Splats.get(splats);

  // The middle 96% of the centers
  const samples = Math.min(splats.count, 65536);
  const axes = [0, 1, 2].map(() => new Float32Array(samples));
  const center = { x: 0, y: 0, z: 0 };
  for (let s = 0; s < samples; s += 1) {
    const row = Math.floor((s * splats.count) / samples);
    Splats.loadCenter(found.bundle, row, center);
    [axes[0][s], axes[1][s], axes[2][s]] = [center.x, center.y, center.z];
  }
  const [lo, hi] = [new THREE.Vector3(), new THREE.Vector3()];
  axes.forEach((values, axis) => {
    values.sort();
    lo.setComponent(axis, values[Math.floor(samples * 0.02)]);
    hi.setComponent(axis, values[Math.floor(samples * 0.98)]);
  });
  const middle = lo.clone().add(hi).multiplyScalar(0.5);
  const extent = hi.distanceTo(lo);
  // Four views from around the scene, and two from inside it
  const views = [
    [30, 25, 0.9],
    [120, 25, 0.9],
    [210, 25, 0.9],
    [300, 25, 0.9],
    [60, 10, 0.3],
    [200, 10, 0.3],
  ].map(([turn, lift, distance]) => {
    const [a, e] = [(turn * Math.PI) / 180, (lift * Math.PI) / 180];
    return new THREE.Vector3(
      Math.sin(a) * Math.cos(e),
      Math.sin(e),
      Math.cos(a) * Math.cos(e),
    )
      .multiplyScalar(distance * extent)
      .add(middle);
  });

  const arrays = GpuArrays.fromData(renderer, splats, {
    bundles: [found.name],
  });
  const collection = new SplatCollection([
    {
      generator: SplatGenerator.forArrays(arrays),
      data: { splats: arrays },
      count: splats.count,
    },
  ]);
  const camera = cameraFor(width, height);
  const target = new THREE.RenderTarget(width, height, {
    type: THREE.UnsignedByteType,
  });
  const images: Uint8Array[] = [];
  for (const eye of views) {
    camera.position.copy(eye);
    camera.lookAt(middle);
    camera.updateMatrixWorld();
    images.push((await capture(camera, target, collection)).slice());
  }
  target.dispose();
  arrays.dispose();
  reference = { size, middle, views, images };
  return { splats: splats.count };
}

async function score({ url, budgets }: QualityConfig): Promise<QualityResult> {
  if (!reference) {
    throw new Error("radixLodQuality.score: call prepare first");
  }
  const { size, middle, views, images } = reference;
  const [width, height] = size;
  const { splats, lodNodes } = await loadLodSplats(url, {
    sh: false,
    worker: false,
  });
  const found = Splats.get(splats);
  const arrays = GpuArrays.fromData(renderer, splats, {
    bundles: [found.name],
  });
  const generator = SplatGenerator.forArrays(arrays, { remap: "indices" });
  const words = lodNodes.bundles.lodNodes.channels.node.data;
  const leaves = LodNodes.leaves(lodNodes);

  const camera = cameraFor(width, height);
  const target = new THREE.RenderTarget(width, height, {
    type: THREE.UnsignedByteType,
  });
  const draw = async (indices: ArrayLike<number>, count: number) => {
    const list = SplatGenerator.indices(renderer, indices);
    const pixels = await capture(
      camera,
      target,
      new SplatCollection([
        { generator, data: { splats: arrays, indices: list }, count },
      ]),
    );
    list.dispose();
    return pixels;
  };

  const cutter = new LodCut();
  const facing = new THREE.Vector3();
  const rows: QualityResult["rows"] = [];
  for (const [view, eye] of views.entries()) {
    camera.position.copy(eye);
    camera.lookAt(middle);
    camera.updateMatrixWorld();
    camera.getWorldDirection(facing);
    // The tree's own leaves, which differ from the input by the file's
    // encodings and by the splats the build left out
    rows.push({
      view,
      budget: Infinity,
      selected: leaves.length,
      psnr: psnr(await draw(leaves, leaves.length), images[view]),
    });
    for (const budget of budgets) {
      // Half a pixel is finer than any budget here reaches, so the budget decides
      const { lists } = cutter.select(
        [
          {
            chunks: [words],
            origin: eye.toArray(),
            facing: facing.toArray(),
            scale: LodCut.scaleFor(0.5, camera.fov, height),
          },
        ],
        { budget, foveation: { coneFoveate: 1 } },
      );
      const { indices } = lists[0];
      rows.push({
        view,
        budget,
        selected: indices.length,
        psnr: psnr(await draw(indices.slice(), indices.length), images[view]),
      });
    }
  }
  target.dispose();
  arrays.dispose();
  return { leaves: leaves.length, nodes: lodNodes.count, rows };
}

Object.assign(window, { radixLodQuality: { prepare, score } });
