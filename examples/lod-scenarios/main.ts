// Level of detail with the spark-lod add-on (docs/spark-lod.md): one scenario at
// a time, each another combination of pagers, selectors, cameras and
// instances, drawn from two cameras that the pointer steers, one in a small
// view over the other's, beside a panel of the scenario's parts, what they are
// doing now, and their settings
//   ?scenario=     basic (default) | views | pools | independent | instances | subset | source
//   ?budget=       the most splats a cut draws (default 1000000)
//   ?minPixels=    the size on screen below which a node is not refined (default 3, which ends the small view's cut before the budget does)
//   ?coneFov0=     the cone of full detail, in degrees (default 90)
//   ?coneFov=      the cone at whose edge detail is down to coneFoveate (default 120)
//   ?coneFoveate=  the detail outside the cones; 1 is no foveation (default 0.4)
//   ?tint=         pages (or 1) | size | off (default): splats tinted by the pool page or the selector they came from, or by their size
//   ?layout=side   the two views side by side (default inset: one small over the other)
//   ?small=B       the camera in the small view (default A)
//   ?inset=        the small view's height, as a part of the window's (default 0.3)
//   ?megabytes=    a pool's GPU memory (default 128)
//   ?reserve=      a pager's slots kept free (default 8)
//   ?window=       a pager's chunks loading at once (default 6)
//   ?placeLimit=   a pager's uploads per step (default 8)
//   ?orbit=0       camera B stays put (default it circles the scene until it is steered)
//   ?panel=0       the panel starts closed (default open in a window 1000 px wide or more)
//   ?sort=cpu      the worker sort on WebGPU too (default gpu on WebGPU)
//   ?gpu=          webgpu | webgpu-gl (default WebGPU when available)
//   ?debug=0       no invariant checks in the pagers and selectors (default on)
//   ?world=        the streamed RAD file (default the cozy cottage)
//   ?tree=         the RAD file loaded whole (default the butterfly with a tree)
//   ?plain=        the file a tree is built over in the page (default the butterfly)
//   keys           Space freezes the cuts, C cuts once while frozen, T steps the tint, X swaps the views, O toggles B's circling, R resets the cameras, P the panel
//   radixLodScenarios ready, error, stats(), settled(), checkCuts() (cutsCheck.ts), and the renderer, cameras, settings, parts and demo
import * as THREE from "three";
import {
  SplatRenderer,
  createRenderer,
  getGpuCaps,
  loadSplats,
} from "@sparkjsdev/radix";
import {
  LodChunkCache,
  LodPager,
  LodSelector,
  RadSource,
  loadLodSplats,
} from "@sparkjsdev/radix/addons/spark-lod";
import { Cameras, SIDE_COLORS, type Rect, type Side } from "./cameras.js";
import { Controls, type ViewLayout } from "./controls.js";
import { checkCuts } from "./cutsCheck.js";
import { Live } from "./live.js";
import { action, count, el, list, put, section, text } from "./panel.js";
import {
  SCENARIOS,
  type LodContext,
  type LodDemo,
  type LodSettings,
} from "./scenarios.js";
import { showLoop, showSetup, type LodParts } from "./setup.js";
import { TINTS, setTint } from "./tints.js";

const FORGE = "https://storage.googleapis.com/forge-dev-public/asundqui";
const PANEL = 420;
const SIDES = ["A", "B"] as const;
// The small view's distance from the canvas's edges, and its width over its height
const INSET = { margin: 12, aspect: 1.6 };
const DEFAULTS = {
  budget: 1_000_000,
  minPixels: 3,
  coneFov0: 90,
  coneFov: 120,
  coneFoveate: 0.4,
};
const params = new URLSearchParams(location.search);
const name = SCENARIOS[params.get("scenario") ?? ""]
  ? params.get("scenario")!
  : "basic";
const bar = document.getElementById("bar")!;
const panel = document.getElementById("panel")!;
const notice = document.getElementById("notice")!;
const hint = document.getElementById("hint")!;
// A parameter that is a number, 0 only where it means something
const number = (key: string, fallback: number, least = 1e-6) => {
  const value = Number(params.get(key));
  return params.get(key) && value >= least ? value : fallback;
};
// A file's name without its address, whose path or query may hold a token
const nameOf = (url: string) =>
  new URL(url, location.href).pathname.split("/").pop() || "the file";
const fileOf = (url: string) => `\`${nameOf(url)}\``;
const worldUrl =
  params.get("world") ?? `${FORGE}/rad/260217/cozy_cottage-lod.rad`;
const treeUrl =
  params.get("tree") ?? `${FORGE}/rad/260217/butterfly-ai-lod.rad`;
const plainUrl =
  params.get("plain") ?? `${FORGE}/radix/261009/rdx/butterfly-ai.rdx`;
const megabytes = number("megabytes", 128);
// A pager's settings, those the address gives: the others are the add-on's
const limits = {
  reserve: params.has("reserve") ? number("reserve", 8, 0) : undefined,
  window: params.has("window") ? number("window", 6) : undefined,
  placeLimit: params.has("placeLimit") ? number("placeLimit", 8) : undefined,
};
const debug = params.get("debug") !== "0";
const tintParam = params.get("tint") === "1" ? "pages" : params.get("tint");

const settings: LodSettings = {
  budget: number("budget", DEFAULTS.budget),
  minPixels: number("minPixels", DEFAULTS.minPixels),
  foveation: {
    coneFov0: number("coneFov0", DEFAULTS.coneFov0, 0),
    coneFov: number("coneFov", DEFAULTS.coneFov, 0),
    coneFoveate: number("coneFoveate", DEFAULTS.coneFoveate),
  },
  tint: TINTS.find((tint) => tint === tintParam) ?? "off",
  frozen: false,
  step: 0,
  paced: true,
};
setTint(settings.tint);
const views: ViewLayout = {
  mode: params.get("layout") === "side" ? "side by side" : "inset",
  small: params.get("small") === "B" ? "B" : "A",
  size: Math.min(0.7, number("inset", 0.3, 0.1)),
};
let revision = 0;

const handle: {
  ready: boolean;
  error?: string;
  settled(timeoutMs?: number): Promise<void>;
  [key: string]: unknown;
} = {
  ready: false,
  settled: () => Promise.reject(new Error("the scenario is not made yet")),
};
Object.assign(window, { radixLodScenarios: handle });
const fail = (error: unknown) => {
  handle.error = error instanceof Error ? error.message : String(error);
  notice.hidden = false;
  notice.textContent = `Failed: ${handle.error}`;
  console.error(error);
};

const gpu = params.get("gpu");
const renderer = await createRenderer({
  backend: gpu === "webgpu" || gpu === "webgpu-gl" ? gpu : "auto",
});
const webgpu = getGpuCaps(renderer).backend === "webgpu";
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const background = new THREE.Color(0x101014);
// Behind the small view. On WebGPU a clear takes the whole canvas, scissor or not.
const backdrop = new THREE.Mesh(
  new THREE.PlaneGeometry(2, 2),
  new THREE.MeshBasicMaterial({
    color: background,
    depthTest: false,
    depthWrite: false,
  }),
);
backdrop.position.z = -0.5;
backdrop.frustumCulled = false;
const backdropCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const cameras = new Cameras(renderer.domElement, scene);
cameras.orbiting = params.get("orbit") !== "0";

// Over each camera's part of the canvas: which camera it is, and its cut

function caption(side: Side) {
  const view = document.getElementById(`view${side}`)!;
  view.style.setProperty("--side", SIDE_COLORS[side]);
  const title = el("b", "", `Camera ${side}`);
  const mode = el("span");
  const head = el("div", "", title, " ", mode);
  const now = el("div", "now");
  view.append(el("div", "caption", head, now));
  return { view, head, mode, now };
}
const captions = { A: caption("A"), B: caption("B") };
const circling = action(
  captions.B.head,
  "",
  () => cameras.setOrbiting(!cameras.orbiting),
  "whether camera B circles the scene by itself (O)",
);

// The panel docks beside the canvas in a wide window, and lies over it in a
// narrow one. The views are one small over the other, or side by side.
let panelOpen =
  params.get("panel") === null
    ? innerWidth >= 1000
    : params.get("panel") !== "0";
const layout = () => {
  const docked = panelOpen && innerWidth >= 1000 ? PANEL : 0;
  panel.hidden = !panelOpen;
  document.body.style.setProperty("--dock", `${docked}px`);
  // The captions start below the bar, however many lines it takes
  document.body.style.setProperty("--top", `${bar.offsetHeight + 14}px`);
  const [width, height] = [innerWidth - docked, innerHeight];
  renderer.setSize(width, height);

  const whole = { x: 0, y: 0, width, height };
  const over = views.mode === "inset" ? views.small : undefined;
  const tall = Math.round(height * views.size);
  const small = {
    x: INSET.margin,
    y: height - tall - INSET.margin,
    width: Math.round(Math.min(tall * INSET.aspect, width * 0.6)),
    height: tall,
  };
  const left = { ...whole, width: width / 2 };
  const rects: Record<Side, Rect> = over
    ? { A: over === "A" ? small : whole, B: over === "B" ? small : whole }
    : { A: left, B: { ...left, x: width / 2 } };
  cameras.place(rects, over);
  for (const side of SIDES) {
    const rect = rects[side];
    Object.assign(captions[side].view.style, {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    captions[side].view.classList.toggle("inset", side === over);
  }
  // A cut is made for its view's height
  revision += 1;
};
layout();
addEventListener("resize", layout);

let sortMode: "gpu" | "cpu" =
  webgpu && params.get("sort") !== "cpu" ? "gpu" : "cpu";
const parts: LodParts = { pagers: [], selectors: [], trees: [], renderers: [] };
const cache = new LodChunkCache();
// What a loaded tree or a source is, in words, for the panel
const origins = new WeakMap<object, string>();

type Query = Record<string, string | undefined>;
const href = (changes: Query) => {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
  }
  return `?${next}`;
};
// The address keeps the settings that differ from the defaults, written after
// a pause, since a browser limits how often a page may change its address
let written = 0;
const keep = (changes: Query) => {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) {
      params.delete(key);
    } else {
      params.set(key, value);
    }
  }
  clearTimeout(written);
  written = setTimeout(() => history.replaceState(null, "", `?${params}`), 300);
};

// The top bar: the scenarios, and what the whole page runs on

const lit: (() => void)[] = [];
const refresh = () => lit.forEach((light) => light());
const button = (
  label: string,
  onClick: () => void,
  active: () => boolean,
  { disabled = false, title = "" } = {},
) => {
  const element = action(
    bar,
    label,
    () => {
      onClick();
      refresh();
    },
    title,
  );
  element.disabled = disabled;
  lit.push(() => element.classList.toggle("active", active()));
};

for (const each of Object.keys(SCENARIOS)) {
  const link = bar.appendChild(el("a", each === name ? "active" : "", each));
  lit.push(() => (link.href = href({ scenario: each })));
}
bar.append(el("span", "gap"));
for (const mode of ["gpu", "cpu"] as const) {
  button(
    `${mode} sort`,
    () => {
      sortMode = mode;
      parts.renderers.forEach((each) => (each.sortMode = mode));
      keep({ sort: mode });
    },
    () => sortMode === mode,
    {
      disabled: mode === "gpu" && !webgpu,
      title:
        mode === "gpu"
          ? "sorted on the GPU every frame (WebGPU): a cut is drawn in the frame it lands"
          : "the WebGL2 fallback's sort on a worker: a cut is drawn once its order lands",
    },
  );
}
for (const [backend, label] of [
  ["webgpu", "WebGPU"],
  ["webgpu-gl", "WebGL2"],
] as const) {
  button(
    label,
    () =>
      (location.search = href({
        gpu: backend,
        sort:
          backend === "webgpu-gl"
            ? undefined
            : (params.get("sort") ?? undefined),
      })),
    () => (backend === "webgpu") === webgpu,
    { title: "reloads the page on this backend" },
  );
}
bar.append(el("span", "gap"));
const togglePanel = () => {
  panelOpen = !panelOpen;
  keep({ panel: panelOpen ? "1" : "0" });
  layout();
  refresh();
};
button("panel", togglePanel, () => panelOpen, {
  title: "shows or hides the panel (P)",
});
refresh();
layout();

let demo: LodDemo | undefined;
// After a setting that a cut depends on
const changed = () => {
  revision += 1;
  const { budget, minPixels, foveation } = settings;
  for (const { selector } of parts.selectors) {
    Object.assign(selector, { budget, minPixels, foveation: { ...foveation } });
  }
  cameras.cones = Object.fromEntries(
    (demo?.views ?? []).map((view) => [view.side, foveation]),
  );
  const unless = (value: number, usual: number) =>
    value === usual ? undefined : String(Number(value.toPrecision(4)));
  keep({
    budget: unless(budget, DEFAULTS.budget),
    minPixels: unless(minPixels, DEFAULTS.minPixels),
    coneFov0: unless(foveation.coneFov0, DEFAULTS.coneFov0),
    coneFov: unless(foveation.coneFov, DEFAULTS.coneFov),
    coneFoveate: unless(foveation.coneFoveate, DEFAULTS.coneFoveate),
  });
};

const about = section(panel, `Scenario: ${name}`);
const controls = new Controls(
  panel,
  settings,
  views,
  cameras,
  {
    megabytes,
    reserve: limits.reserve ?? 8,
    window: limits.window ?? 6,
    placeLimit: limits.placeLimit ?? 8,
  },
  {
    changed,
    tinted() {
      setTint(settings.tint);
      keep({ tint: settings.tint === "off" ? undefined : settings.tint });
    },
    placed() {
      layout();
      keep({
        layout: views.mode === "inset" ? undefined : "side",
        small: views.small === "A" ? undefined : "B",
        inset: views.size === 0.3 ? undefined : String(views.size),
      });
    },
    reload: (query) => (location.search = href(query)),
  },
);
cameras.onChange = () => {
  for (const side of SIDES) {
    captions[side].view.classList.toggle("active", cameras.active === side);
  }
  put(circling, cameras.orbiting ? "circling: stop" : "circle the scene");
  controls.setOrbiting(cameras.orbiting);
  keep({ orbit: cameras.orbiting ? undefined : "0" });
};
cameras.onChange();

const context: LodContext = {
  fail,
  A: cameras.A,
  B: cameras.B,
  settings,
  revision: () => revision,
  height: (side) =>
    Math.round(cameras.rects[side].height * renderer.getPixelRatio()),
  megabytes,
  progress: (words) => (notice.textContent = words),
  splatRenderer() {
    const made = new SplatRenderer({ renderer, sortMode });
    parts.renderers.push(made);
    scene.add(made);
    return made;
  },
  pager(label, options = {}) {
    const made = new LodPager({
      renderer,
      debug,
      onError: fail,
      // A chunk that failed for good leaves a gap, so the page says so
      onLoadError: (error, { chunk, final }) => {
        const text = `${label}, chunk ${chunk}: ${error instanceof Error ? error.message : String(error)}`;
        if (final) {
          fail(text);
        } else {
          console.warn(`${text} (tried again)`);
        }
      },
      ...limits,
      ...(options.pages === undefined ? { megabytes } : {}),
      ...options,
    });
    parts.pagers.push({ name: label, pager: made });
    return made;
  },
  selector(label, options = {}) {
    const invalidations = new Map<string, number>();
    const made = new LodSelector({
      renderer,
      budget: settings.budget,
      minPixels: settings.minPixels,
      foveation: { ...settings.foveation },
      debug,
      onError: fail,
      onInvalidate: (tree) => {
        const of = context.nameOf(tree);
        invalidations.set(of, (invalidations.get(of) ?? 0) + 1);
      },
      ...options,
    });
    parts.selectors.push({ name: label, selector: made, invalidations });
    return made;
  },
  tree(label, selector, from, options = {}) {
    const made =
      "load" in from
        ? selector.addTree(from, { pager: options.pager })
        : selector.addTree(from);
    parts.trees.push({
      name: label,
      handle: made,
      selector,
      from: options.from ?? origins.get(from) ?? "The page's own",
      requests: from instanceof RadSource ? () => from.requests : undefined,
    });
    return made;
  },
  nameOf: (tree) =>
    parts.trees.find((each) => each.handle === tree)?.name ?? "a tree",
  async world() {
    const source = await RadSource.open(worldUrl, { cache });
    origins.set(
      source,
      `${fileOf(worldUrl)}, read by a \`RadSource\` through range requests, one for the header and one per chunk`,
    );
    return source;
  },
  async whole() {
    const loaded = await loadLodSplats(treeUrl, {
      onProgress: (fraction, stage) =>
        (notice.textContent = `${nameOf(treeUrl)}: ${stage} ${Math.round(fraction * 100)}%`),
    });
    origins.set(
      loaded,
      `${fileOf(treeUrl)}, downloaded and decoded in one piece by \`loadLodSplats\``,
    );
    return loaded;
  },
  plain: () =>
    loadSplats(plainUrl, {
      worker: true,
      onProgress: (fraction, stage) =>
        (notice.textContent = `${nameOf(plainUrl)}: ${stage} ${Math.round(fraction * 100)}%`),
    }),
  range: (label, options) => controls.own(label, options),
  look: (eye, at, around) => cameras.look(eye, at, around),
};

const stats = () => ({
  pagers: Object.fromEntries(
    parts.pagers.map(({ name: label, pager }) => [label, pager.stats()]),
  ),
  selectors: Object.fromEntries(
    parts.selectors.map(({ name: label, selector }) => [
      label,
      selector.stats(),
    ]),
  ),
});

const KEYS: Record<string, () => void> = {
  Space: () => controls.toggleFrozen(),
  KeyC: () => controls.cutOnce(),
  KeyT: () => controls.stepTint(),
  KeyX: () => controls.swapViews(),
  KeyO: () => cameras.setOrbiting(!cameras.orbiting),
  KeyR: () => cameras.reset(),
  KeyP: togglePanel,
};
addEventListener("keydown", (event) => {
  const tag = (event.target as HTMLElement | null)?.tagName ?? "";
  const typing = /^(INPUT|SELECT|TEXTAREA|BUTTON|SUMMARY)$/.test(tag);
  const chord = event.ctrlKey || event.metaKey || event.altKey;
  if (KEYS[event.code] && !typing && !chord && !event.repeat) {
    event.preventDefault();
    KEYS[event.code]();
  }
});

try {
  notice.textContent = `Loading ${name}...`;
  const made = await SCENARIOS[name](context);
  demo = made;
  changed();

  text(about, made.about);
  about.append(el("h4", "", "The two cameras"));
  list(about, [
    `A: ${made.cameras.A}`,
    `B: ${made.cameras.B}`,
    "Each view steers its own camera: a press, the wheel and the keys go to the view the pointer is in. Each camera is drawn in the other's view.",
    "A camera that is cut from gets a cut for the height of its own view, so the small view's camera gets a coarser one.",
  ]);
  about.append(el("h4", "", "Things to try"));
  list(about, made.tryThis);
  const code = el("a", "", "scenarios.js");
  code.href = "./scenarios.js";
  about.append(
    el("p", "help", `The scenario's code is ${name}() in `, code, "."),
  );

  showSetup(panel, parts, made);
  showLoop(panel);
  let fps = 0;
  const live = new Live(panel, parts, made, {
    fps: () => fps,
    backend: webgpu ? "WebGPU" : "WebGL2",
    sortMode: () => sortMode,
    settings,
    cache,
  });
  // Scenario, setup, how it works, now, controls, log, and a row of buttons that go to each
  panel.insertBefore(controls.element, panel.lastElementChild);
  const jumps = el("nav");
  for (const part of panel.querySelectorAll<HTMLDetailsElement>(
    ":scope > details",
  )) {
    const title = part.querySelector("summary")!.textContent!.split(":")[0];
    action(jumps, title, () => {
      part.open = true;
      part.scrollIntoView();
    });
  }
  panel.prepend(jumps);
  live.note(`Scenario \`${name}\` loaded`);

  const size = new THREE.Vector2();
  const draw = (side: Side) => {
    const { x, y, width, height } = cameras.rects[side];
    renderer.setViewport(x, y, width, height);
    renderer.setScissor(x, y, width, height);
    if (side === cameras.over) {
      renderer.render(backdrop, backdropCamera);
    }
    renderer.render(scene, cameras[side]);
  };

  const STATES = {
    cutting: "cutting",
    waiting: "waiting for the sort",
    idle: "up to date",
    frozen: "frozen",
    stopped: "stopped",
  };
  const requests = new Map(made.views.map((view) => [view, 0]));
  let frames = 0;
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    cameras.update();
    made.frame();
    if (!handle.ready && made.ready()) {
      handle.ready = true;
      notice.hidden = handle.error === undefined;
      live.note("Every view has drawn its first cut");
    }

    // On WebGPU a background clears the whole canvas in each render, scissor or not
    renderer.getSize(size);
    renderer.setClearColor(background);
    renderer.autoClear = false;
    renderer.clear();
    renderer.setScissorTest(true);
    draw(cameras.over === "A" ? "B" : "A");
    draw(cameras.over === "A" ? "A" : "B");
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, size.x, size.y);
    renderer.autoClear = true;

    frames += 1;
    if (now - last > 500) {
      fps = (frames * 1000) / (now - last);
      frames = 0;
      last = now;
      for (const side of SIDES) {
        const view = made.views.find((each) => each.side === side);
        const other = side === "A" ? "B" : "A";
        put(captions[side].mode, `${cameras.controls[side].mode} mode`);
        if (view) {
          // Cut since the last look, whatever this frame did
          const cutting = view.requests > requests.get(view)!;
          requests.set(view, view.requests);
          put(
            captions[side].now,
            `its own cut, for a view ${view.height} px high: ${count(view.splats)} splats, ended by ${view.bound ? "the budget" : "min pixels"} · ${STATES[cutting ? "cutting" : view.state]}`,
          );
        } else {
          put(
            captions[side].now,
            `no cut of its own: it draws ${other}'s, made for ${other}'s view`,
          );
        }
      }
      const fly = cameras.controls[cameras.active].mode === "fly";
      put(
        hint,
        `Camera ${cameras.active}: drag to ${fly ? "look" : "orbit"} · right drag to pan · wheel to ${fly ? "go forward and back" : "zoom"} · W A S D Q E to move · Shift for fast · F for ${fly ? "orbit" : "fly"} mode`,
      );
    }
    live.frame();
  });

  // Resolves once every view of the scenario is at rest. A camera that circles
  // never is, so ?orbit=0 or a steered camera B comes first.
  handle.settled = async (timeoutMs = 120_000) => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      await made.settled(signal);
    } catch (error) {
      throw signal.aborted
        ? new Error(
            `not settled after ${timeoutMs} ms: ${JSON.stringify(stats())}`,
          )
        : error;
    }
  };
} catch (error) {
  fail(error);
}

Object.assign(handle, {
  renderer,
  scene,
  cameras,
  settings,
  parts,
  demo,
  stats,
  checkCuts: () =>
    checkCuts({
      get error() {
        return handle.error;
      },
      settled: (timeoutMs) => handle.settled(timeoutMs),
      stats,
    }),
});
