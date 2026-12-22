// A viewer for splat files with a LoD tree, on the spark-lod add-on
// (docs/spark-lod.md): one file at a time, streamed a chunk at a time into a
// pool and cut for the camera under a splat budget. Files come from the
// assets in catalog.ts, a URL, Open or a drop; a file without a tree gets one
// built in the page
//   ?asset=         grace (default) | another name in catalog.ts
//   ?url=           a .rad file with a LoD tree, streamed, or any splat file, unless ?asset= names an asset
//   ?assets=        a copy of the hosted folder that most assets are in (the Spark 2.0 post's are not)
//   ?budget=        the most splats a cut draws (default Spark's for the device, 2500000 on desktop)
//   ?minPixels=     the size on screen below which a node is not refined (default 1)
//   ?tint=          pages | size | off (default): splats tinted by their pool page or their size
//   ?megabytes=     the pool's GPU memory (default 1024, 512 on Android and headsets, 256 on iOS and iPadOS)
//   ?sh=            the highest SH degree the pool keeps, 0 to 4 (default 4)
//   ?layout=packed  a pool of 16-byte packed splats (default 32-byte ext splats)
//   ?method=        ewa (default) | 3dgut | htgs | raygs
//   ?bits=          16 | 24 (default) | 32: the sort key width
//   ?sort=cpu       the worker sort on WebGPU too (default gpu on WebGPU)
//   ?gpu=           webgpu | webgpu-gl (default WebGPU when available)
//   ?flip=0         opened files as stored (default a half turn about x: scans are usually y-down)
//   ?hdr=           0 | 1 on WebGPU (default HDR when the display has it)
//   ?dpr=0          pixel ratio 1 (default the device's)
//   ?stereo=1       two eyes side by side (default off)
//   ?profile=1      GPU timestamps from the start (default off, as they cost frame time)
//   ?debug=1        the pager and the selector check their invariants
//   radixLod        ready, error, stats(), settled(), checkPaging() (pagingCheck.ts), and the viewer's objects and actions
//   keys            1 2 3 the gizmo moves, turns or sizes the file, Esc puts it away; Space freezes the cuts; C makes one cut; T the next tint
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import {
  CameraControls,
  GpuProfiler,
  Sh,
  SplatCollection,
  SplatRenderer,
  Splats,
  createRenderer,
  getGpuCaps,
  type ArrayData,
  type ProjectionMethod,
  type ShDegree,
  type SortKeyBits,
} from "@sparkjsdev/radix";
import {
  LodChunkCache,
  LodMemorySource,
  LodNodes,
  LodPager,
  LodRad,
  LodSelector,
  RadSource,
  buildLod,
  loadLodSplats,
  type LodNodesData,
  type LodRadRoot,
  type LodSource,
  type LodTreeHandle,
} from "@sparkjsdev/radix/addons/spark-lod";
import {
  ASSETS,
  assetRotation,
  creditHtml,
  skyTexture,
  type Asset,
} from "./catalog.js";
import { makeGui } from "./gui.js";
import { checkPaging } from "./pagingCheck.js";
import { formatCount, makeQuickBar } from "./quickBar.js";
import { TINTS, setTint, tintModifier, type Tint } from "./tint.js";

const params = new URLSearchParams(location.search);
const status = document.getElementById("status")!;
const credit = document.getElementById("credit")!;
const toast = document.getElementById("toast")!;
const drop = document.getElementById("drop")!;
const picker = document.getElementById("picker") as HTMLInputElement;

const gpu = params.get("gpu");
const hdr = params.get("hdr");
const renderer = await createRenderer({
  backend: gpu === "webgpu" || gpu === "webgpu-gl" ? gpu : "auto",
  profile: true,
  hdr: hdr === "1" ? true : hdr === "0" ? false : "auto",
});
const caps = getGpuCaps(renderer);
const webgpu = caps.backend === "webgpu";
const profiler =
  renderer.inspector instanceof GpuProfiler ? renderer.inspector : undefined;
if (profiler) {
  profiler.active = params.get("profile") === "1";
}
document.body.prepend(renderer.domElement);

const agent = navigator.userAgent;
// iPadOS reports a Mac, with touch, and a headset's browser a desktop Linux
const ios =
  /iPhone|iPad|iPod/.test(agent) ||
  (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
const mobile = /Android|OculusBrowser|Quest|Pico/i.test(agent);
const debug = params.get("debug") === "1";

// What the bar and the panel set beyond the splat renderer's own settings
export const state = {
  stereo: params.get("stereo") === "1",
  devicePixels: params.get("dpr") !== "0",
  gizmo: "off" as "off" | "translate" | "rotate" | "scale",
  sky: false,
  background: { r: 0, g: 0, b: 0 },
  // What a cut reads: the most splats it selects, the size on screen it
  // refines down to, and the cones of its foveation
  budget: Number(params.get("budget")) || LodSelector.deviceBudget(),
  minPixels: Number(params.get("minPixels")) || 1,
  foveation: { coneFov0: 90, coneFov: 120, coneFoveate: 0.4 },
  // No cuts are requested
  frozen: false,
  tint: (TINTS.find((tint) => tint === params.get("tint")) ?? "off") as Tint,
  // The pool: its GPU memory, its splats' layout, the highest SH degree it
  // keeps, and whether clustered SH stays as labels with the file's palette
  megabytes:
    Number(params.get("megabytes")) || (ios ? 256 : mobile ? 512 : 1024),
  layout: (params.get("layout") === "packed" ? "packedSplats" : "extSplats") as
    | "extSplats"
    | "packedSplats",
  poolSh: Math.min(4, Math.max(0, Number(params.get("sh") ?? 4) || 0)),
  palette: true,
  // How a file without a tree gets one
  buildMethod: "quick" as "quick" | "quality",
};
export type ViewerState = typeof state;

const pixelRatio = () => (state.devicePixels ? devicePixelRatio : 1);
renderer.setPixelRatio(pixelRatio());
renderer.setSize(innerWidth, innerHeight);

const scene = new THREE.Scene();
const background = new THREE.Color();
const camera = new THREE.PerspectiveCamera(
  60,
  innerWidth / innerHeight,
  0.01,
  1000,
);
camera.position.set(0, 0, 3);
const controls = new CameraControls({
  canvas: renderer.domElement,
  object: camera,
  settings: { mode: "fly" },
});
controls.lookAt(new THREE.Vector3());

// A file as opened: where its chunks come from, and what its header says
interface Opened {
  name: string;
  asset?: Asset;
  source: LodSource;
  // A RAD file streamed by range requests, or read from the file's bytes
  rad?: RadSource;
  // The file's SH degree, 0 without, and whether its SH is a palette
  shDegree: number;
  palette: boolean;
  nodes: number;
  // The splats the tree was built from, where the file says
  leaves?: number;
  // The range of the file's colors, for a packed pool
  rgb?: [number, number];
  // The box of the middle of the tree's largest nodes, in the file's frame
  box?: Promise<THREE.Box3>;
}

// The file shown: its pool, the selector that cuts it, and its tree there
interface Session {
  opened: Opened;
  pager: LodPager;
  selector: LodSelector;
  tree: LodTreeHandle;
  // Whether the latest cut's object has the tinting modifier
  tinted: boolean;
  // Whether a cut of it has been drawn
  drawn: boolean;
}
let session: Session | undefined;

// Chunks that leave a pool, or that a new pool needs again, are decoded from
// memory, not fetched again
const cache = new LodChunkCache();

// The file's transform (the gizmo moves it)
const model = new THREE.Object3D();
scene.add(model);

const VIEW = "main";
const splats = new SplatRenderer({
  renderer,
  method: (params.get("method") ?? "ewa") as ProjectionMethod,
  sortBits: Number(params.get("bits") ?? 24) as SortKeyBits,
  sortMode: webgpu && params.get("sort") !== "cpu" ? "gpu" : "cpu",
  autoSort: { distance: 0.05, angle: THREE.MathUtils.degToRad(5) },
  // One view for the camera and the stereo one. With a view each, the one no
  // longer drawn would keep its order, and with it the last cut it showed.
  viewKey: () => VIEW,
});
if (profiler) {
  splats.phase = (name, run) => profiler.phase(name, run);
}
// Before the gizmo, which it would otherwise cover
splats.renderOrder = -1;
scene.add(splats);

// A file's name without its folder or extension
const baseName = (name: string) =>
  name
    .replace(/[?#].*$/, "")
    .split("/")
    .pop()!
    .replace(/\.\w+$/, "") || name;

const tasks = new Map<object, string>();
function startTask(label: string) {
  const key = {};
  tasks.set(key, `${label}...`);
  return {
    progress: (fraction: number, stage: string) =>
      tasks.set(key, `${label}: ${stage} ${Math.round(fraction * 100)}%`),
    done: () => tasks.delete(key),
  };
}

function showError(message: string, note = false) {
  const item = Object.assign(document.createElement("div"), {
    className: note ? "toast-item note" : "toast-item",
    textContent: message,
  });
  const close = Object.assign(document.createElement("button"), {
    textContent: "×",
    title: "Dismiss",
    onclick: () => item.remove(),
  });
  item.append(close);
  toast.append(item);
  setTimeout(() => item.remove(), 12000);
}
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const handle: {
  ready: boolean;
  error?: string;
  [key: string]: unknown;
} = { ready: false };

function fail(error: unknown) {
  handle.error = errorText(error);
  showError(handle.error);
}

const flipFiles = params.get("flip") !== "0";
// The open under way, which the next one stops
let opening: AbortController | undefined;

// The splats a Spark-built file says its tree was built from
function inputCount(meta: Record<string, unknown>): number | undefined {
  try {
    const count = (
      JSON.parse(String(meta.comment)) as { input_splat_count?: unknown }
    ).input_splat_count;
    return typeof count === "number" ? count : undefined;
  } catch {
    return undefined;
  }
}

// A .rad file with a tree is paged: from its address by range requests, or
// from an opened file by slices of it. Any other file is read whole, with its
// tree or one built here, and paged from memory.
async function read(
  name: string,
  input: string | File,
  asset: Asset | undefined,
  progress: (fraction: number, stage: string) => void,
  signal: AbortSignal,
): Promise<Opened> {
  if (/\.rad$/i.test(name.replace(/[?#].*$/, ""))) {
    try {
      // An opened file is read a range at a time, as a URL is
      const rad = await RadSource.open(input, { cache, signal });
      const { count, maxSh, shCodeCount, meta } = rad.header;
      const { rgbMin, rgbMax } = (meta.splatEncoding ?? {}) as {
        rgbMin?: number;
        rgbMax?: number;
      };
      return {
        name,
        asset,
        source: rad,
        rad,
        shDegree: maxSh,
        palette: shCodeCount > 0,
        nodes: count,
        leaves: inputCount(meta),
        rgb:
          rgbMin !== undefined && rgbMax !== undefined
            ? [rgbMin, rgbMax]
            : undefined,
      };
    } catch (error) {
      if (signal.aborted || !errorText(error).includes("no LoD tree")) {
        throw error;
      }
    }
  }

  // A file without a tree comes as its splats, and gets a tree here
  const { splats, lodNodes, shPalette } = await loadLodSplats(input, {
    name,
    worker: true,
    tree: "optional",
    onProgress: progress,
    signal,
  });
  // A tree the file came with keeps its palette, and one built here merges
  // SH per splat
  const method = state.buildMethod;
  const tree: { splats: ArrayData; lodNodes: LodNodesData } = lodNodes
    ? { splats, lodNodes }
    : await buildLod(shPalette ? shPalette.expanded(splats) : splats, {
        method,
        transfer: true,
        onProgress: (fraction) =>
          progress(fraction, `building a ${method} tree`),
        signal,
      });
  const palette = lodNodes ? shPalette : undefined;
  let leaves = 0;
  for (let i = 0; i < tree.lodNodes.count; i += 1) {
    leaves += LodNodes.childCount(tree.lodNodes, i) === 0 ? 1 : 0;
  }
  return {
    name,
    asset,
    source: new LodMemorySource({ ...tree, shPalette: palette }),
    shDegree: palette?.degree ?? Sh.find(tree.splats.bundles)?.degree ?? 0,
    palette: palette !== undefined,
    nodes: tree.splats.count,
    leaves,
  };
}

// Stops drawing the file shown and frees its pool
function close() {
  const closing = session;
  if (!closing) {
    return;
  }
  session = undefined;
  // An empty collection holds no earlier one, so the cut's object is released
  splats.collection = new SplatCollection([]);
  closing.selector.dispose();
  closing.pager.dispose();
}

// A pool for a file, in the format the panel's settings give it, and a
// selector that cuts the file's tree out of it
function show(opened: Opened) {
  close();
  // Its pool starts empty, so cuts that stayed frozen would leave it so
  state.frozen = false;
  const degree = Math.min(opened.shDegree, state.poolSh) as ShDegree;
  // A packed pool has one range of colors: the file's, or a wide one
  const [rgbMin, rgbMax] = opened.rgb ?? [-0.1, 1.5];
  const pager = new LodPager({
    renderer,
    megabytes: state.megabytes,
    layout: state.layout,
    encoding: { rgbMin, rgbMax },
    sh:
      degree > 0 ? { degree, palette: opened.palette && state.palette } : false,
    debug,
    onError: fail,
    // A chunk that failed for good is left out while the rest streams on
    onLoadError: (error, { chunk, final }) => {
      const text = `${baseName(opened.name)}, chunk ${chunk}: ${errorText(error)}`;
      if (final) {
        fail(text);
      } else {
        console.warn(`${text} (tried again)`);
      }
    },
  });
  const selector = new LodSelector({
    renderer,
    pager,
    foveation: state.foveation,
    debug,
    onError: fail,
  });
  session = {
    opened,
    pager,
    selector,
    tree: selector.addTree(opened.source),
    tinted: false,
    drawn: false,
  };
}

// Opens a file in place of the one shown. An open still under way stops:
// its download, its read and its build.
async function open(name: string, input: string | File, asset?: Asset) {
  opening?.abort(new DOMException("another file was opened", "AbortError"));
  opening = new AbortController();
  const { signal } = opening;
  const task = startTask(baseName(name));
  try {
    const opened = await read(name, input, asset, task.progress, signal);
    if (signal.aborted) {
      return;
    }
    show(opened);
    credit.innerHTML = asset?.credit ? creditHtml(asset.credit) : "";
    place(asset);
    await resetView();
    gui.refresh();
  } catch (error) {
    // An open that another took the place of has nothing to report
    if (!signal.aborted) {
      fail(`${baseName(name)}: ${errorText(error)}`);
    }
  } finally {
    task.done();
  }
}

const openAsset = (name: string) => {
  const asset = ASSETS[name];
  if (asset) {
    void open(asset.url, asset.url, asset);
  }
};
const openUrl = (url: string) => void open(url, url);

// A new pool for the file shown, in the panel's settings, with the view kept
function reopen() {
  if (session) {
    show(session.opened);
    gui.refresh();
  }
}

picker.addEventListener("change", () => {
  const file = picker.files?.[0];
  if (file) {
    void open(file.name, file);
  }
  picker.value = "";
});

const dragsFiles = (event: DragEvent) =>
  event.dataTransfer?.types.includes("Files") === true;
addEventListener("dragover", (event) => {
  if (dragsFiles(event)) {
    event.preventDefault();
    drop.classList.add("visible");
  }
});
addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) {
    drop.classList.remove("visible");
  }
});
addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("visible");
  const file = event.dataTransfer?.files[0];
  if (file) {
    void open(file.name, file);
  }
});

function place(asset?: Asset) {
  model.position.set(...(asset?.position ?? [0, 0, 0]));
  model.scale.setScalar(asset?.scale ?? 1);
  model.quaternion.copy(
    asset
      ? assetRotation(asset)
      : flipFiles
        ? new THREE.Quaternion(1, 0, 0, 0)
        : new THREE.Quaternion(),
  );
  model.updateMatrixWorld();
  splats.objectParams.blurAmount = asset?.preBlur ? 0 : 0.3;
  splats.objectParams.preBlurAmount = asset?.preBlur ? 0.3 : 0;
  state.sky = asset?.sky ?? false;
  if (asset) {
    controls.mode = asset.mode ?? "fly";
    controls.set({ moveSpeed: asset.moveSpeed ?? 1 });
  }
}

async function resetView() {
  const view = session?.opened.asset?.view;
  if (!view) {
    await frame();
    return;
  }
  camera.fov = view.fov;
  camera.near = 0.01;
  camera.far = 1000;
  camera.updateProjectionMatrix();
  camera.position.fromArray(view.position);
  controls.lookAt(new THREE.Vector3(...view.target));
}

// The middle half per axis of the centers in a tree's first chunk. That chunk
// holds the tree's largest nodes from all over the scene, the far background
// included, which the outer quarters leave out.
async function boxOf(source: LodSource): Promise<THREE.Box3> {
  const chunk = await source.load(0, {
    signal: new AbortController().signal,
    format: { layout: "extSplats", sh: false },
  });
  const { bundle } = Splats.get(chunk.splats);
  const count = chunk.splats.count;
  const axes = [0, 1, 2].map(() => new Float32Array(count));
  const center = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < count; i += 1) {
    Splats.loadCenter(bundle, i, center);
    axes[0][i] = center.x;
    axes[1][i] = center.y;
    axes[2][i] = center.z;
  }
  const [lo, hi] = [new THREE.Vector3(), new THREE.Vector3()];
  axes.forEach((values, axis) => {
    values.sort();
    lo.setComponent(axis, values[Math.floor(count * 0.25)] ?? 0);
    hi.setComponent(axis, values[Math.floor(count * 0.75)] ?? 0);
  });
  return new THREE.Box3(lo, hi);
}

// The same box from the root splat in a file's header, with no chunk loaded:
// the root is the Gaussian of the whole tree, and the middle half of a
// Gaussian is within 0.674 standard deviations of its center
function boxOfRoot({ center, scales, quaternion }: LodRadRoot): THREE.Box3 {
  const axes = new THREE.Matrix4().makeRotationFromQuaternion(
    new THREE.Quaternion(...quaternion),
  ).elements;
  const half = new THREE.Vector3(
    ...[0, 1, 2].map(
      (row) =>
        0.674 *
        Math.hypot(
          axes[row] * scales[0],
          axes[4 + row] * scales[1],
          axes[8 + row] * scales[2],
        ),
    ),
  );
  const middle = new THREE.Vector3(...center);
  return new THREE.Box3(middle.clone().sub(half), middle.clone().add(half));
}

// Frames the file shown from outside
async function frame() {
  const framed = session;
  if (!framed) {
    return;
  }
  const { opened } = framed;
  const root = opened.rad && LodRad.root(opened.rad.header);
  const box = (
    await (opened.box ??= root
      ? Promise.resolve(boxOfRoot(root))
      : boxOf(opened.source))
  ).clone();
  if (session?.opened !== opened) {
    return;
  }
  model.updateMatrixWorld();
  box.applyMatrix4(model.matrixWorld);
  const middle = box.getCenter(new THREE.Vector3());
  const size = Math.max(box.getSize(new THREE.Vector3()).length(), 1e-3);
  camera.fov = 60;
  camera.near = size / 1000;
  camera.far = size * 50;
  camera.updateProjectionMatrix();
  camera.position
    .copy(middle)
    .add(new THREE.Vector3(0, size * 0.3, size * 1.5));
  controls.lookAt(middle);
}

function flip() {
  model.quaternion.multiply(new THREE.Quaternion(1, 0, 0, 0));
  gui.refresh();
}

// The camera's pose as an asset's view in catalog.ts, on the clipboard
function copyView() {
  const list = (v: THREE.Vector3) =>
    `[${v
      .toArray()
      .map((x) => Number(x.toFixed(3)))
      .join(", ")}]`;
  const target = camera
    .getWorldDirection(new THREE.Vector3())
    .multiplyScalar(5)
    .add(camera.position);
  const view = `view: { position: ${list(camera.position)}, target: ${list(target)}, fov: ${Math.round(camera.fov)} },`;
  void navigator.clipboard?.writeText(view);
  showError(view, true);
  return view;
}

// One cut is made whatever the view, also while frozen
let cutOnce = false;

const TINTED = [tintModifier];
// A frozen cut has the tinting modifier too, so the tint can change while no
// cut is made
const tinting = () => state.tint !== "off" || state.frozen;
// What every cut of the file is made of
const instancesOf = (tree: LodTreeHandle) => [
  {
    tree,
    matrixWorld: model.matrixWorld,
    modifiers: tinting() ? TINTED : undefined,
  },
];

// Cuts the file's tree when the selector says a cut is due: the view or a
// setting changed, chunks arrived or left, and with the CPU sort the last cut
// is on screen
function cut(shown: THREE.Camera) {
  const cutting = session;
  if (!cutting || cutting.selector.error) {
    return;
  }
  const { selector, tree } = cutting;
  selector.budget = state.budget;
  selector.minPixels = state.minPixels;
  const tinted = tinting();
  const instances = instancesOf(tree);
  const options = { shownBy: splats };
  const forced = cutOnce || tinted !== cutting.tinted;
  if (
    forced
      ? selector.isBusy()
      : (state.frozen && cutting.drawn) ||
        !selector.isDirty(shown, instances, options)
  ) {
    return;
  }
  cutOnce = false;
  cutting.tinted = tinted;
  selector.traverse(shown, instances, { ...options, queue: true }).then(
    ([object]) => {
      if (session !== cutting) {
        object?.release?.();
        return;
      }
      // A selector that stopped gives nothing: its last cut stays up
      if (selector.error) {
        return;
      }
      splats.collection = new SplatCollection([object]);
      cutting.drawn ||= object !== undefined;
    },
    // A cut rejects only when its list could not be uploaded
    fail,
  );
}

const gui = makeGui({
  state,
  webgpu,
  hdr: caps.hdr,
  renderer,
  profiler,
  splats,
  model,
  controls,
  actions: {
    reopen,
    cutOnce: () => (cutOnce = true),
    flip,
    frame: () => void frame(),
    resetView: () => void resetView(),
    copyView,
  },
});
const bar = makeQuickBar(document.getElementById("bar")!, {
  state,
  webgpu,
  splats,
  controls,
  asset: () => session?.opened.asset,
  shDegree: () => (session?.pager.format.sh || { degree: 0 }).degree,
  actions: { pickFile: () => picker.click(), openUrl, openAsset },
});

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.addEventListener(
  "dragging-changed",
  (event) => (controls.enabled = !event.value),
);
gizmo.addEventListener("objectChange", () => gui.refresh());
scene.add(gizmo.getHelper());

addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement | null;
  if (
    target?.tagName === "INPUT" ||
    target?.tagName === "TEXTAREA" ||
    event.metaKey ||
    event.ctrlKey
  ) {
    return;
  }
  const mode = (
    {
      Digit1: "translate",
      Digit2: "rotate",
      Digit3: "scale",
      Escape: "off",
    } as Record<string, ViewerState["gizmo"]>
  )[event.code];
  if (mode) {
    state.gizmo = mode;
  } else if (event.code === "Space") {
    state.frozen = !state.frozen;
    event.preventDefault();
  } else if (event.code === "KeyC") {
    cutOnce = true;
  } else if (event.code === "KeyT") {
    state.tint = TINTS[(TINTS.indexOf(state.tint) + 1) % TINTS.length];
  } else {
    return;
  }
  gui.refresh();
});

// Two eyes 64 mm apart, side by side
const eyes = [0, 1].map(() =>
  Object.assign(new THREE.PerspectiveCamera(), {
    viewport: new THREE.Vector4(),
  }),
);
const stereoCamera = new THREE.ArrayCamera(eyes);
stereoCamera.add(...eyes);

function updateStereoCamera() {
  camera.getWorldPosition(stereoCamera.position);
  camera.getWorldQuaternion(stereoCamera.quaternion);
  const width = innerWidth / 2;
  eyes.forEach((eye, i) => {
    eye.position.set((i * 2 - 1) * 0.032, 0, 0);
    eye.viewport.set(i * width, 0, width, innerHeight);
    eye.fov = camera.fov;
    eye.near = camera.near;
    eye.far = camera.far;
    eye.aspect = width / innerHeight;
    eye.updateProjectionMatrix();
  });
  stereoCamera.updateMatrixWorld();
  return stereoCamera;
}

let frames = 0;
let lastReport = performance.now();

function report() {
  const now = performance.now();
  const fps = (frames * 1000) / (now - lastReport);
  frames = 0;
  lastReport = now;
  void profiler?.collect().then((profile) => gui.profile(profile));
  if (!session) {
    bar.monitor(fps, 0, 0);
    gui.monitor({ file: "none", tree: "", cut: "", pool: "", loads: "" });
    return;
  }
  const { opened, pager, selector } = session;
  const { selected, bound, cutMs, landMs, cuts } = selector.stats();
  const pool = pager.stats();
  const { sh, layout } = pager.format;
  const requests = opened.rad?.requests;
  bar.monitor(fps, selected, opened.nodes);
  gui.monitor({
    file: `${baseName(opened.name)}\n${layout === "extSplats" ? "ext" : "packed"}${sh ? `, SH ${sh.degree} ${sh.palette ? "as labels" : sh.codec}` : ""}`,
    tree: `${formatCount(opened.nodes)} nodes\n${opened.leaves ? `over ${formatCount(opened.leaves)} splats` : ""}\n${opened.source.chunks} chunks`,
    cut: `${formatCount(selected)} by ${bound ? "the budget" : "min pixels"}\n${cutMs.toFixed(0)} + ${landMs.toFixed(1)} ms, ${cuts} cuts`,
    pool: `${pool.resident} of ${pool.pages} pages, ${Math.round(pool.megabytes)} MB\n${pool.retiring} retiring, ${pool.free} free`,
    loads: `${pool.loading} loading, ${pool.staged} staged\n${pool.wanted} wanted, ${pool.retired} retired${pool.failing ? `, ${pool.failing} failing` : ""}`,
    network: requests
      ? `${(requests.bytes / 1e6).toFixed(0)} MB in ${requests.ranges + requests.files} requests\ncache ${(cache.bytes / 1e6).toFixed(0)} MB`
      : "in memory",
  });
  const show = (drawn: number) =>
    gui.monitor({
      drawn: `${formatCount(drawn)} of ${formatCount(selected)}`,
    });
  if (splats.sortMode === "gpu") {
    void splats.readSortedCount().then(show);
  } else {
    const order = splats.views.get(VIEW)?.order;
    show(order?.collection === splats.collection ? order.visible : 0);
  }
}

renderer.setAnimationLoop(() => {
  gui.frameBegin();
  profiler?.beginFrame();
  if (renderer.getPixelRatio() !== pixelRatio()) {
    renderer.setPixelRatio(pixelRatio());
  }
  controls.update();
  bar.refresh();

  scene.background = state.sky
    ? skyTexture()
    : background.setRGB(
        state.background.r,
        state.background.g,
        state.background.b,
        THREE.SRGBColorSpace,
      );
  gizmo.enabled = state.gizmo !== "off";
  if (state.gizmo === "off") {
    gizmo.detach();
  } else {
    gizmo.attach(model);
    gizmo.setMode(state.gizmo);
  }

  const shown = state.stereo ? updateStereoCamera() : camera;
  model.updateMatrixWorld();
  setTint(state.tint, model.scale.x);
  cut(shown);
  const draw = () => renderer.render(scene, shown);
  if (profiler) {
    profiler.phase("draw", draw);
  } else {
    draw();
  }
  handle.ready ||= session?.drawn === true;

  frames += 1;
  if (performance.now() - lastReport > 500) {
    report();
  }
  status.textContent =
    tasks.size > 0
      ? [...tasks.values()].join("\n")
      : !session
        ? "Drop a .rad, .ply, .spz or .rdx file anywhere, or Open..."
        : session.drawn
          ? ""
          : session.tree.error
            ? "The tree's first chunk did not load."
            : "Loading the tree's first chunk...";
  gui.frameEnd();
});

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const stats = () => ({
  selector: session?.selector.stats(),
  pager: session?.pager.stats(),
  requests: session?.opened.rad?.requests,
});

// Resolves with the stats once the file that is open is at rest: its cut is
// shown, no cut is due and nothing loads
async function settled(timeoutMs = 120_000) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    // A file that is opening has no cut yet, and one whose root failed for
    // good never has
    while (!session?.drawn) {
      signal.throwIfAborted();
      if (session?.tree.error) {
        throw session.tree.error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await session.selector.settled(
      state.stereo ? stereoCamera : camera,
      instancesOf(session.tree),
      { shownBy: splats, signal },
    );
    return stats();
  } catch (error) {
    throw signal.aborted
      ? new Error(
          `not settled after ${timeoutMs} ms: ${JSON.stringify(stats())}`,
        )
      : error;
  }
}

const name = params.get("asset") ?? "";
const url = params.get("url") ?? undefined;
if (url && !ASSETS[name]) {
  openUrl(url);
} else {
  openAsset(ASSETS[name] ? name : "grace");
}

const radixLod = Object.assign(handle, {
  renderer,
  scene,
  camera,
  controls,
  splats,
  model,
  gizmo,
  state,
  gui,
  bar,
  cache,
  open,
  openUrl,
  openAsset,
  reopen,
  frame,
  resetView,
  flip,
  copyView,
  stats,
  settled,
  session: () => session,
});
Object.assign(window, {
  radixLod: Object.assign(radixLod, {
    checkPaging: () => checkPaging(radixLod),
  }),
});
