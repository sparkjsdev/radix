# @sparkjsdev/radix

> [!CAUTION]
> ⚠️ **Radix is experimental.** Its API may change completely in any version.

An advanced WebGPU 3D Gaussian Splatting renderer for three.js.

Built by [World Labs](https://www.worldlabs.ai).

## Features

- Runs on WebGPU or WebGL2, from the same TSL shaders.
- Sorts the splats of all objects together and draws them in one call.
- On WebGPU, sorts and draws entirely on the GPU.
- Makes each splat in the projection shader, so it can come from a file, from arrays a GPU simulation writes, or from a formula.
- In XR, projects and sorts the splats once for both eyes.
- Reads and writes [PLY](https://github.com/graphdeco-inria/gaussian-splatting) (also [compressed](https://blog.playcanvas.com/compressing-gaussian-splats/#compressed-ply-format)), [SPZ](https://github.com/nianticlabs/spz), [RAD](https://sparkjs.dev/docs/new-features-2.0/) and [RDX](docs/rdx.md).

## Getting Started

### Copy Code

Copy the following code into an `index.html` file and serve it over http(s). It draws a butterfly on WebGPU, or on the WebGL2 backend where WebGPU is missing.

```html
<style> body {margin: 0;} </style>
<script type="importmap">
  {
    "imports": {
      "three": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.webgpu.js",
      "three/webgpu": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.webgpu.js",
      "three/tsl": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.tsl.js",
      "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/",
      "@sparkjsdev/radix": "https://cdn.jsdelivr.net/npm/@sparkjsdev/radix@0.0.1/dist/radix.module.js"
    }
  }
</script>
<script type="module">
  import * as THREE from "three";
  import { GpuArrays, SplatCollection, SplatRenderer, createRenderer, loadSplats } from "@sparkjsdev/radix";

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 1000);
  const renderer = await createRenderer();
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.appendChild(renderer.domElement);

  const splatURL = "https://storage.googleapis.com/forge-dev-public/asundqui/radix/261009/rdx/butterfly-ai.rdx";
  const data = await loadSplats(splatURL);
  const butterfly = new THREE.Object3D();
  butterfly.rotation.x = Math.PI;
  butterfly.position.set(0, 0, -3);
  scene.add(butterfly);

  const collection = new SplatCollection([
    SplatCollection.arrays(GpuArrays.fromData(renderer, data), { matrixWorld: butterfly.matrixWorld }),
  ]);
  scene.add(new SplatRenderer({ renderer, collection }));

  renderer.setAnimationLoop(function animate(time) {
    renderer.render(scene, camera);
    butterfly.rotation.y += 0.01;
  });
</script>
```

### CDN

```html
<script type="importmap">
  {
    "imports": {
      "three": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.webgpu.js",
      "three/webgpu": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.webgpu.js",
      "three/tsl": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.tsl.js",
      "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/",
      "@sparkjsdev/radix": "https://cdn.jsdelivr.net/npm/@sparkjsdev/radix@0.0.1/dist/radix.module.js"
    }
  }
</script>
```

Radix imports `three`, `three/webgpu` and `three/tsl`, so the map names all three. The workers' code is inlined into the bundle, so there is no separate worker file to serve.

### NPM

```sh
npm install three@0.186 @sparkjsdev/radix
```

From a local checkout instead (npm builds `dist/` on install through the `prepare` script):

```sh
cd radix && npm install          # also builds dist/
cd ../my-app && npm install three@0.186 ../radix
```

TypeScript apps need TypeScript 5.7 or newer, and the WebGPU types: TypeScript 6's DOM types include them, older versions need `@webgpu/types`.

## Use

```ts
import * as THREE from "three";
import { CameraControls, GpuArrays, SplatCollection, SplatRenderer, createRenderer, loadSplats } from "@sparkjsdev/radix";

const renderer = await createRenderer();
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.01, 1000);
camera.position.set(0, 0, 3);
const controls = new CameraControls({ canvas: renderer.domElement, object: camera, settings: { mode: "orbit" } });
controls.lookAt(new THREE.Vector3(0, 0, 0));

const url = "https://sparkjs.dev/assets/splats/butterfly.spz";
const splats = GpuArrays.fromData(renderer, await loadSplats(url));
// Most captures are stored y down
const matrixWorld = new THREE.Matrix4().makeRotationX(Math.PI);
const collection = new SplatCollection([SplatCollection.arrays(splats, { matrixWorld })]);
scene.add(new SplatRenderer({ renderer, collection }));

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
});
```

This loads a butterfly from sparkjs.dev and draws it with orbit controls. [The quickstart](docs/quickstart.md) explains each step.

`@sparkjsdev/radix` is the whole library, with `three` as a peer dependency. `@sparkjsdev/radix/core` is its CPU part alone, with the readers and writers for PLY, compressed PLY, SPZ, RAD and RDX ([docs/files.md](docs/files.md)). It needs neither three.js nor a browser, so it runs in workers and in Node, for example to convert a PLY file to SPZ:

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { SplatFiles } from "@sparkjsdev/radix/core";

const { splats } = await SplatFiles.decode(new Uint8Array(readFileSync("scene.ply")), { name: "scene.ply" });
writeFileSync("scene.spz", await SplatFiles.encode(splats, "spz"));
```

The bundles leave `three`, `three/webgpu` and `three/tsl` to your bundler, or to an import map on a page without one. The workers' code is inlined into the bundle, so there is no separate worker file to serve.

## Docs and examples

The docs are the Markdown pages in `docs/`, listed in [docs/overview.md](docs/overview.md).

To build and serve the docs and the examples from a checkout, use Node 22.15 or newer:

```sh
npm install
npm run build   # the library, the examples and the docs' reference pages
npm run serve   # the repo on port 8000
```

Then open `http://localhost:8000/docs/index.html`. Its top bar links to the guide, the reference and the examples, which load their splat files over the network.

## Credits

The library follows these papers, formats and projects:

- `ewa`, the default projection method: [3D Gaussian Splatting for Real-Time Radiance Field Rendering](https://arxiv.org/abs/2308.04079) (Kerbl et al., SIGGRAPH 2023) and [EWA Volume Splatting](https://vcg.seas.harvard.edu/publications/20011001-ewa-volume-splatting) (Zwicker et al., IEEE Visualization 2001).
- `3dgut`: [3DGUT: Enabling Distorted Cameras and Secondary Rays in Gaussian Splatting](https://arxiv.org/abs/2412.12507) (Wu et al., CVPR 2025). Its ray evaluation, which `htgs` shares, is the maximum response of [3D Gaussian Ray Tracing](https://arxiv.org/abs/2407.07090) (Moenne-Loccoz et al., SIGGRAPH Asia 2024).
- `htgs`: the exact outline of [Efficient Perspective-Correct 3D Gaussian Splatting Using Hybrid Transparency](https://arxiv.org/abs/2410.08129) (Hahlbohm et al., Eurographics 2025), without its hybrid-transparency blending.
- `raygs`, and the anti-aliasing of `3dgut` and `htgs`: [Hardware-Rasterized Ray-Based Gaussian Splatting](https://arxiv.org/abs/2503.18682) (Rota Bulò et al., CVPR 2025).
- PLY: the layout of the 3DGS reference implementation, [graphdeco-inria/gaussian-splatting](https://github.com/graphdeco-inria/gaussian-splatting).
- SPZ: Niantic's format and its coordinate systems, [nianticlabs/spz](https://github.com/nianticlabs/spz).
- Compressed PLY: the format of PlayCanvas's [SuperSplat](https://github.com/playcanvas/supersplat), with the scale and SH mappings of [splat-transform](https://github.com/playcanvas/splat-transform).
- The quaternion of a rotation basis: `Quat::from_rotation_axes` in [glam](https://github.com/bitshifter/glam-rs), after `XMQuaternionRotationMatrix` in [DirectXMath](https://github.com/microsoft/DirectXMath).
- The FSE coding of the Zstandard encoder: `fse_compress.c` and `fse.h` in [zstd](https://github.com/facebook/zstd).

The examples also follow:

- MPM water: Yuanming Hu's [mpm88](https://github.com/taichi-dev/taichi/blob/master/python/taichi/examples/simulation/mpm88.py) (Taichi), in the units of nialltl's [MPM guide](https://nialltl.neocities.org/articles/mpm_guide), with the position clamp of nialltl's [incremental_mpm](https://github.com/nialltl/incremental_mpm) and the fixed-point grid sums of [WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean).
- SOG viewer: PlayCanvas's [SOG format](https://developer.playcanvas.com/user-manual/gaussian-splatting/formats/sog/), and level-of-detail selection and streaming after the [PlayCanvas engine](https://github.com/playcanvas/engine).
- Effect editor: Inigo Quilez's [distance functions](https://www.shadertoy.com/view/Xds3zN) and [palettes](https://www.shadertoy.com/view/ll2GD3), Matt Zucker's [polynomial approximations of matplotlib colormaps](https://www.shadertoy.com/view/WlfXRN), five colormaps of [CMasher](https://github.com/1313e/CMasher), Melissa O'Neill's [PCG](https://www.pcg-random.org/) hash in the GPU form of [Hash Functions for GPU Rendering](https://jcgt.org/published/0009/03/02/) (Jarzynski and Olano, JCGT 2020), and bryc's [cyrb53](https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js).

The examples load this third-party sample data:

- [Knock Community Hall](https://superspl.at/scene/0ff2e6dc) by [scbenoit](https://superspl.at/user/scbenoit), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Sunnyvale Heritage Park Museum](https://superspl.at/scene/d5d397aa) by [zeitgeistarchivescans](https://superspl.at/user/zeitgeistarchivescans), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Cluster fly](https://github.com/danybittel/splats/releases/tag/splat) by [Dany Bittel](https://danybittel.ch/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), reduced in size.
- [SharedTestModels](https://github.com/raymondyfei/SharedTestModels), [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
- Food scans by [Tipatat](https://x.com/tipatat).
- [Sutro Tower](https://vincentwoo.com/2025/02/18/sutro-tower-in-3d/) by Vincent Woo and Daylen Yang.
- [Grace Cathedral](https://vincentwoo.com/3d/grace_cathedral/) by Vincent Woo.

## License

MIT
