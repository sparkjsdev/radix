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
- Draws with one of four projection methods (`ewa`, `3dgut`, `htgs`, `raygs`) or with one you define in TSL, from a changed color or shape to a G-buffer of your own ([projection docs](https://sparkjs.dev/radix/docs/ref/projection.html#writing-a-projection)).
- Reads and writes [PLY](https://github.com/graphdeco-inria/gaussian-splatting) (also [compressed](https://blog.playcanvas.com/compressing-gaussian-splats/#compressed-ply-format)), [SPZ](https://github.com/nianticlabs/spz), [RAD](https://sparkjs.dev/docs/new-features-2.0/) and [RDX](https://sparkjs.dev/radix/docs/ref/rdx.html).
- Draws scenes too large to draw whole through an add-on, `@sparkjsdev/radix/addons/spark-lod`: level-of-detail trees built on a worker, streamed from RAD files into a GPU pool, and cut for each view under a splat budget ([spark-lod docs](https://sparkjs.dev/radix/docs/ref/spark-lod.html)). The package's command builds such files, in a project that has `@sparkjsdev/radix` installed: `npx spark-build-lod scene.ply`.

## Getting Started

### Copy Code

Copy the following code into an `index.html` file and serve it over http(s). It draws a butterfly with orbit controls, on WebGPU or on the WebGL2 backend where WebGPU is missing.

```html
<style> body {margin: 0;} </style>
<script type="importmap">
  {
    "imports": {
      "@sparkjsdev/radix": "https://cdn.jsdelivr.net/npm/@sparkjsdev/radix@0.0.2/dist/radix.module.js",
      "three/tsl": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.tsl.js",
      "three/webgpu": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.webgpu.js"
    }
  }
</script>
<script type="module">
  import * as THREE from "three/webgpu";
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
</script>
```

### CDN

```html
<script type="importmap">
  {
    "imports": {
      "@sparkjsdev/radix": "https://cdn.jsdelivr.net/npm/@sparkjsdev/radix@0.0.2/dist/radix.module.js",
      "three/tsl": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.tsl.js",
      "three/webgpu": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.webgpu.js"
    }
  }
</script>
```

Radix imports `three/webgpu` and `three/tsl`, so the map names both. The workers' code is inlined into the bundle, so there is no separate worker file to serve.

### NPM

```sh
npm install three@0.187 @sparkjsdev/radix
```

From a local checkout instead (npm builds `dist/` on install through the `prepare` script):

```sh
cd radix && npm install          # also builds dist/
cd ../my-app && npm install three@0.187 ../radix
```

TypeScript apps need TypeScript 5.7 or newer. TypeScript 5.7 to 5.9 also need `@webgpu/types`. TypeScript 6 and newer include WebGPU in the DOM types.

### Without three.js

`@sparkjsdev/radix` is the whole library, with `three` as a peer dependency. `@sparkjsdev/radix/core` is its CPU part alone, with the readers and writers for PLY, compressed PLY, SPZ, RAD and RDX ([files docs](https://sparkjs.dev/radix/docs/ref/files.html)). It needs neither three.js nor a browser, so it runs in workers and in Node, for example to convert a PLY file to SPZ:

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { SplatFiles } from "@sparkjsdev/radix/core";

const { splats } = await SplatFiles.decode(new Uint8Array(readFileSync("scene.ply")), { name: "scene.ply" });
writeFileSync("scene.spz", await SplatFiles.encode(splats, "spz"));
```

## Docs and examples

The docs are at [sparkjs.dev/radix/docs](https://sparkjs.dev/radix/docs/), built from the Markdown pages in `docs/`.

To build and serve the docs and the examples from a checkout, use Node 26, the version in `.nvmrc` (`nvm use` switches to it):

```sh
npm install
npm run build   # the library, the examples and the docs' reference pages
npm start       # the repo on port 8000
```

Then open `http://localhost:8000/docs/index.html`. Its top bar links to the guide, the reference and the examples, which load their splat files over the network. Among the examples, the projection primer (`http://localhost:8000/build/examples/projection-primer/index.html`) teaches how to write a projection of your own in eight short lessons, and the LoD primer (`http://localhost:8000/build/examples/lod-primer/index.html`) how to draw worlds too large to draw whole, with the spark-lod add-on, in nine more.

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
- The spark-lod add-on: the level-of-detail trees of [Spark](https://github.com/sparkjsdev/spark), their traversal, both of its tree builders, its chunk layout and its paged RAD files.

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
- [Sutro Tower](https://vincentwoo.com/2025/02/18/sutro-tower-in-3d/) by [Vincent Woo](https://vincentwoo.com/about/) and Daylen Yang.
- [Grace Cathedral](https://vincentwoo.com/3d/grace_cathedral/) by [Vincent Woo](https://vincentwoo.com/about/).
- Coit Tower, San Francisco, by [Vincent Woo](https://vincentwoo.com/about/).
- Jastrzębia Góra, Poland, by [Andrii Shramko](https://www.linkedin.com/in/andrii-shramko/) (Teleportour).
- Hobbiton by Tijerin, Cozy Spaceship by Britt Casado and 100 smaller worlds, made with [World Labs](https://www.worldlabs.ai) Marble.
- Haunted house by Ian Curtis.
- The bicycle and garden scenes of [Mip-NeRF 360](https://jonbarron.info/mipnerf360/) (Barron et al., CVPR 2022).
- The cave and ruins worlds of World Labs' Spark 2.0 examples, and their files of the Mip-NeRF 360 stump and the Deep Blending playroom.

## License

MIT
