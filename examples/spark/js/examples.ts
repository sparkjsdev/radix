// Spark v2.3.1's examples and their ports, read by index.html and test/e2e/examples.spec.ts
//   listed     shown on sparkjs.dev
//   gone       ported from an earlier Spark: v2.3.1 has no source to link
//   xr         needs an XR session to show everything
//   smoke      the query string the examples index links its pages with, and the smoke check loads
//   check      a query string the smoke check adds: small pools and budgets, and invariant checks
//   smokeWait  ms the smoke check waits before its screenshot, default 1500
//   license    the license of the scan it shows, after its link on the examples index
export interface Example {
  name: string;
  title: string;
  status: "ported" | "partial" | "blocked" | "removed";
  listed?: boolean;
  gone?: boolean;
  pages?: string[];
  uses?: string;
  gaps?: string;
  xr?: boolean;
  smoke?: string;
  check?: string;
  smokeWait?: number;
  license?: string;
}

export const EXAMPLES: Example[] = [
  {
    name: "hello-world",
    title: "Hello World",
    status: "ported",
    listed: true,
    pages: ["hello-world/index.html", "hello-world/carousel.html"],
    uses: "loadSplats, SplatCollection.arrays, per-object opacity through the generator's bind (carousel)",
  },
  {
    name: "envmap",
    title: "Environment Map",
    status: "ported",
    listed: true,
    uses: "a CubeCamera rendering the splats (one GPU sort per face) into the duck's envMap",
  },
  {
    name: "interactivity",
    title: "Interactivity",
    status: "ported",
    listed: true,
    uses: "per-object opacity fades, splats depth-tested against a lit GLB table with shadows, the scans' degree-3 spherical harmonics (Radix's, seen from each view)",
  },
  {
    name: "multiple-splats",
    title: "Multiple Splats",
    status: "ported",
    listed: true,
    uses: "one GpuArrays drawn as six objects with their own matrices",
  },
  {
    name: "multiple-viewpoints",
    title: "Multiple Viewpoints",
    status: "ported",
    listed: true,
    uses: "one SplatRenderer rendered from three cameras into render targets",
  },
  {
    name: "procedural-splats",
    title: "Procedural Splats",
    status: "ported",
    listed: true,
    uses: "splats built on the CPU (Splats.make / encoder): a 500k Sierpinski pyramid, stars, text and image splats",
  },
  {
    name: "raycasting",
    title: "Raycasting",
    status: "ported",
    listed: true,
    uses: "THREE.Raycaster against splats (a CPU ellipsoid test, js/raycast.js), per-object tint",
  },
  {
    name: "dynamic-lighting",
    title: "Dynamic Lighting",
    status: "ported",
    listed: true,
    uses: "Spark's SDF edits as a world-space modifier (js/sdf.js)",
  },
  {
    name: "particle-animation",
    title: "Particle Animation",
    status: "ported",
    listed: true,
    uses: "CPU-built splats re-uploaded every frame (GpuArrays.upload)",
  },
  {
    name: "particle-simulation",
    title: "Particle Simulation",
    status: "ported",
    listed: true,
    uses: "Spark's snowBox as a TSL generator (js/snow.js), sorted with a scan",
  },
  {
    name: "splat-painter",
    title: "Splat Painter",
    status: "ported",
    listed: true,
    uses: "a GpuArrayWriter brush rewriting stored splats, restore by copyFrom, readback and SPZ export",
  },
  {
    name: "splat-reveal-effects",
    title: "Splat Reveal Effects",
    status: "ported",
    listed: true,
    smokeWait: 8000,
    uses: "object-space TSL modifiers driven by uniforms",
    gaps: "Sutro (SOGS zip) is left out",
  },
  {
    name: "splat-shader-effects",
    title: "Splat Shader Effects",
    status: "ported",
    listed: true,
    uses: "object-space TSL modifiers driven by uniforms",
  },
  {
    name: "splat-dissolve-effects",
    title: "Splat Dissolve Effects",
    status: "ported",
    listed: true,
    uses: "an object-space TSL modifier driven by time",
    license: "CC BY 4.0",
  },
  {
    name: "splat-transitions",
    title: "Splat Transitions",
    status: "ported",
    listed: true,
    uses: "four effect demos: world-space modifiers over several objects, text splats, GLB environments",
  },
  {
    name: "stochastic",
    title: "Stochastic",
    status: "removed",
    listed: true,
    gaps: "listed on sparkjs.dev but no longer in Spark's examples",
  },
  {
    name: "sogs",
    title: "SOGS Compression",
    status: "blocked",
    listed: true,
    gaps: "Radix reads PLY, SPZ, RAD and RDX only: no SOG / SOGS (.sog, .zip) decoder",
  },
  {
    name: "webxr",
    title: "WebXR",
    status: "ported",
    listed: true,
    xr: true,
    uses: "WebXR on either backend, hand joints as a generator, fingertip SDF edits",
  },
  {
    name: "glsl",
    title: "GLSL Shaders",
    status: "ported",
    listed: true,
    uses: "an object modifier (fromSplats modifiers) plus a world modifier (the renderer's)",
  },
  {
    name: "debug-color",
    title: "Debug Coloring",
    status: "ported",
    listed: true,
    uses: "GpuSplats.normalOf and view-space depth in per-object modifiers",
  },
  {
    name: "depth-of-field",
    title: "Depth of Field",
    status: "ported",
    listed: true,
    uses: "the focalDistance and apertureTan params",
  },
  {
    name: "splat-texture",
    title: "Splat Texture",
    status: "ported",
    listed: true,
    gone: true,
    uses: "a projection that extends ewa (SplatProjection.define): a quad that never shrinks and a fragment stage sampling a 3D texture by splat uv and view depth",
    gaps: "no longer in Spark's examples: ported from Spark 2.1's, which drew with OldSparkRenderer.splatTexture",
  },
  {
    name: "editor",
    title: "Editor",
    status: "partial",
    listed: true,
    smoke: "?url=https://sparkjs.dev/assets/splats/butterfly.spz",
    uses: "several files, per-file transforms and opacity, text and grid splats, bounds, normal color and clip box, render params, layouts, the four methods",
    gaps: "the port builds and cuts no LoD tree (a LoD file draws its leaves), no .splat / .ksplat / .zip / .sog",
  },
  {
    name: "viewer",
    title: "Viewer",
    status: "ported",
    listed: true,
    smoke: "?url=https://sparkjs.dev/assets/splats/butterfly.spz",
    uses: "drag and drop, URLs, PLY / SPZ / RAD / RDX, SPZ export (writeSplats)",
    gaps: "no .splat / .ksplat / .zip / .sog",
  },
  {
    name: "basic-xr",
    title: "Basic XR",
    status: "ported",
    listed: true,
    xr: true,
    check: "?budget=600000&debug=1",
    uses: "WebXR on either backend with CameraControls' XR rig; the file's LoD tree cut by spark-lod's LodSelector at Spark's budget, the same cut for the desktop and the headset",
  },
  {
    name: "interactive-holes",
    title: "Interactive Holes",
    status: "ported",
    listed: true,
    uses: "a uniform array of 128 click spheres over the stored centers, raycasts through the holes (centers edited in the picker's CPU copy, as Spark edits only its CPU array)",
  },
  {
    name: "lofi",
    title: "Lofi Worlds",
    status: "partial",
    listed: true,
    uses: "a cache of worlds as GpuArrays freed in release, a generator blending two worlds by splat index, world modifiers, snow and rain, audio",
    gaps: "WebXR hands and spotlights checked in the emulator only",
  },
  {
    name: "mobile-joystick",
    title: "Mobile On-Screen Joystick",
    status: "ported",
    listed: true,
    uses: "CameraControls plus a touch joystick",
  },
  {
    name: "render-cube-depth",
    title: "Render Cube Depthmap",
    status: "ported",
    listed: true,
    uses: "cube renders read back, depth as color from a view-space modifier, falloff 0",
  },
  {
    name: "lod-on-demand",
    title: "LoD-on-demand",
    status: "ported",
    listed: true,
    check: "?debug=1",
    uses: "colors changed on the CPU (Splats.decoder / encoder), then a tree built from them on a worker (spark-lod's buildLod) and cut at a 50,000-splat budget; a tree built again takes the last one's place",
  },
  {
    name: "nonlod",
    title: "Simultaneous Non-LoD + LoD",
    status: "ported",
    listed: true,
    check: "?debug=1",
    uses: "one tree built with buildLod in two instances beside the original splats, index coloring as a modifier on both generators",
    gaps: "the LoD butterflies are colored by the built tree's rows, where Spark colors by its own tree's",
  },
  {
    name: "extsplats",
    title: "Extended Splats encoding",
    status: "ported",
    listed: true,
    uses: "packedSplats (half-float centers) against extSplats (float32) 1000 units out",
  },
  {
    name: "streaming-lod",
    title: "Streaming LoDs",
    status: "ported",
    listed: true,
    check: "?world=spaceship&megabytes=96&budget=600000&debug=1",
    uses: "spark-lod's RadSource, LodPager and LodSelector: four worlds of 6M to 150M splats paged over range requests into one GPU pool, Spark's cones and 1-pixel limit; ?world=, ?megabytes=, ?budget=",
    gaps: "no behindFoveate: behind the viewer the foveation stays at coneFoveate",
  },
  {
    name: "multi-lod",
    title: "Multiple Streaming LoDs",
    status: "ported",
    listed: true,
    check: "?count=50&pages=64&budget=500000&debug=1",
    uses: "100 paged RAD files as streamed trees in one LodPager (Spark's pool of 256 pages, without SH as the files are), cut in one call into 100 objects under one budget; ?count=, ?pages=, ?budget=",
  },
  {
    name: "on-demand",
    title: "On-demand Rendering",
    status: "ported",
    listed: true,
    check: "?megabytes=128&budget=800000&debug=1",
    uses: "no animation loop: renders on OrbitControls changes, LodSelector.onInvalidate (chunks arrived or retired) and SplatRenderer.onInvalidate (CPU orders), over a 40M-splat paged RAD",
  },
  {
    name: "interactive-deform",
    title: "Interactive Deform",
    status: "ported",
    uses: "a raycast hit and drag driving a world-space deformation",
  },
  {
    name: "interactive-ripples",
    title: "Interactive Ripples",
    status: "ported",
    uses: "a raycast hit starting an object-space shockwave",
  },
  {
    name: "splat-flow",
    title: "Splat Flow",
    status: "ported",
    uses: "a world modifier over three objects keyed on splat index, CPU bounds, a GLB environment",
  },
  {
    name: "splat-portal",
    title: "Splat Portal",
    status: "ported",
    uses: "two scenes with their own SplatRenderers rendered into targets shown through portal meshes",
    gaps: "Sutro (SOGS zip) swapped for another scan",
  },
  {
    name: "lod",
    title: "LoD",
    status: "ported",
    check: "?debug=1",
    uses: "trees built on load with buildLod (a valley and two butterflies), one LodSelector at Spark's cones, rendering paused 20 s after the last move",
    gaps: "no behindFoveate: past the cones the foveation stays at coneFoveate, where Spark's example sets 1 for the valley and 0.3 for the butterflies behind the viewer",
  },
  {
    name: "portal",
    title: "Portal",
    status: "partial",
    smokeWait: 4000,
    uses: "Spark's disk clip as the alpha part of a projection that extends ewa, one SplatRenderer drawn from two cameras a frame with the disk's uniforms set before each, the teleport",
    gaps: "no SplatSkinning (the characters stand still), no fade-in, LoD files draw their leaves",
  },
  {
    name: "newportal",
    title: "Multi-Portal",
    status: "blocked",
    gaps: "needs SparkPortals (linked portal passes)",
  },
];

export function pagesOf(example: Example) {
  return example.pages ?? [`${example.name}/index.html`];
}
