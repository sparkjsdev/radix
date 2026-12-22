// The canvas and what draws on it: the sheet and its grid, the world twice
// (through the camera that cuts are made for, and from above, as the
// overview), and over them the flat layer of text, cards and instruments
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
  CameraControls,
  SplatCollection,
  SplatRenderer,
  TSL,
  createRenderer,
  getGpuCaps,
} from "@sparkjsdev/radix";
import type { LodFoveation } from "@sparkjsdev/radix/addons/spark-lod";
import "./discs.js";
import { Dots } from "./dots.js";
import { INK, PART, hex } from "./ink.js";
import { Pool } from "./morph.js";
import { Spring, reducedMotion } from "./spring.js";

const { uniform } = TSL;

export interface Tier {
  phone: boolean;
  // Canvas pixels per CSS pixel
  pixelRatio: number;
}

function deviceTier(params: URLSearchParams): Tier {
  const agent = navigator.userAgent;
  const touch =
    /iPhone|iPad|iPod|Android/.test(agent) ||
    (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  const asked = Math.max(0, Math.min(4, Number(params.get("ratio")) || 0));
  return {
    phone: params.get("tier") ? params.get("tier") === "phone" : touch,
    pixelRatio: asked || Math.min(devicePixelRatio || 1, 2),
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Where a camera stands and looks: a yaw of 0 faces -z, and a positive pitch looks up
export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

export type ViewName = "overview" | "camera";

// The view the world's generators draw for: 1 while the overview is drawn, so
// they can tint and cut away there what the camera sees as it is
export const drawing = { overview: uniform(0) };

// Fast enough to follow a hand, and without overshoot
const quick = (value = 0) => new Spring(value, 260, 32);
const point = new THREE.Vector3();
const ahead = new THREE.Vector3();
const euler = new THREE.Euler(0, 0, 0, "YXZ");

// The short way around from one angle to another
const turnTo = (from: number, to: number) =>
  from +
  ((((to - from) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) -
  Math.PI;

// The camera in the world, which the cuts are made for
export class Viewer {
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.02, 2000);
  // A path it takes until someone steers it: its pose so many seconds after it was placed
  walk?: (time: number) => Pose;
  // Whether someone has steered it since it was placed, which ends its walk
  steered = false;
  // When its walk began, in seconds
  private since?: number;
  // World units a second the keys move it
  speed = 1.5;

  get pose(): Pose {
    const { position, quaternion } = this.camera;
    euler.setFromQuaternion(quaternion, "YXZ");
    return {
      x: position.x,
      y: position.y,
      z: position.z,
      yaw: euler.y,
      pitch: euler.x,
    };
  }

  // Puts it somewhere at once, at the start of its walk
  place(pose: Pose) {
    this.set(pose);
    this.steered = false;
    this.since = undefined;
  }

  // Someone moved it to a place of the ground, or turned it to a heading
  steer(to: Partial<Pose>) {
    this.set({ ...this.pose, ...to });
    this.steered = true;
  }

  private set({ x, y, z, yaw, pitch }: Pose) {
    this.camera.position.set(x, y, z);
    this.camera.rotation.set(pitch, yaw, 0, "YXZ");
    this.camera.updateMatrixWorld();
  }

  frame(dt: number, time: number) {
    if (this.walk && !this.steered && !reducedMotion) {
      // Toward the walk's pose, so that a walk begins where the camera stands
      this.since ??= time;
      const to = this.walk(time - this.since);
      const from = this.pose;
      const share = 1 - Math.exp(-dt * 4);
      this.set({
        x: from.x + (to.x - from.x) * share,
        y: from.y + (to.y - from.y) * share,
        z: from.z + (to.z - from.z) * share,
        yaw: from.yaw + (turnTo(from.yaw, to.yaw) - from.yaw) * share,
        pitch: from.pitch + (to.pitch - from.pitch) * share,
      });
    }
    this.camera.updateMatrixWorld();
  }
}

// The overview's camera: the world from above, in parallel projection
export class Plan {
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 8000);
  // The point in its middle
  readonly x = quick();
  readonly y = quick();
  readonly z = quick();
  // The side it is seen from, and how far above the horizon, in radians
  readonly yaw = quick(0.6);
  readonly tilt = quick(1);
  // Half the height of the world it shows, in world units
  readonly span = quick(8);
  // The camera it keeps in its middle, except while its mark is dragged
  follow?: Viewer;
  held = false;
  // Radians a second it turns by itself until someone turns it
  drift = 0;
  private readonly aside = quick();

  // Someone turned it, by angles
  turn(yaw: number, tilt: number) {
    this.yaw.set(this.yaw.target + yaw);
    this.tilt.set(Math.max(0.3, Math.min(1.5, this.tilt.target + tilt)));
    this.drift = 0;
  }

  // aside is how far its middle moves to the left of the view, as a share of half the view's width
  frame(dt: number, aspect: number, aside = 0) {
    if (this.follow && !this.held) {
      const { x, y, z } = this.follow.pose;
      this.x.target = x;
      this.y.target = y;
      this.z.target = z;
    }
    if (this.drift !== 0 && !reducedMotion) {
      this.yaw.set(this.yaw.target + this.drift * dt);
    }
    this.tilt.target = Math.max(0.3, Math.min(1.5, this.tilt.target));
    this.span.target = Math.max(0.02, this.span.target);
    for (const spring of [
      this.x,
      this.y,
      this.z,
      this.yaw,
      this.tilt,
      this.span,
    ]) {
      spring.step(dt);
    }
    const [yaw, tilt] = [this.yaw.value, this.tilt.value];
    const { camera } = this;
    const half = Math.max(this.span.value, 0.01);
    this.aside.target = aside;
    this.aside.step(dt);
    const shift = this.aside.value * half * aspect;
    point.set(
      this.x.value + Math.cos(yaw) * shift,
      this.y.value,
      this.z.value - Math.sin(yaw) * shift,
    );
    camera.position
      .set(
        Math.sin(yaw) * Math.cos(tilt),
        Math.sin(tilt),
        Math.cos(yaw) * Math.cos(tilt),
      )
      .multiplyScalar(3000)
      .add(point);
    camera.lookAt(point);
    camera.top = half;
    camera.bottom = -half;
    camera.left = -half * aspect;
    camera.right = half * aspect;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}

// What the overview shows of the camera: its place and field of view, and the cones of a foveation
export interface Marks {
  // How far its field of view is drawn, in world units
  reach: number;
  cones?: LodFoveation;
  // Whether the cones are only shown, where they are otherwise handles to drag
  fixed?: boolean;
}

// Something of the marks to drag, at a place of the screen
export interface Handle {
  id: "viewer" | "heading" | "cone0" | "cone1";
  x: number;
  y: number;
}

// The height of the inset's foot, in units
export const INSET_FOOT = 28;

const PAPER = hex(INK.paper);
const GRID = hex(INK.grid);
const GRID_BOLD = hex(INK.gridBold);
const CARD = hex(INK.card);
const WHITE = hex(PART.renderer);
const VIOLET = hex(PART.selector);
const FAINT = hex(INK.faint);

export class Stage {
  readonly renderer: WebGPURenderer;
  readonly webgpu: boolean;
  readonly tier: Tier;
  // The flat layer's unit in CSS pixels, above 1 on large screens so their text is larger.
  // Sizes and places of the flat layer, pointers included, are in these units.
  scale = 1;
  // The window in units
  width = innerWidth;
  height = innerHeight;
  // Whether text goes beside the views, where a tall window has it above and below
  wide = false;
  // A wide window too low for the text and the controls in one column, as a phone held sideways
  low = false;
  readonly pixelRatio: number;
  // Below 1 once a screen did not fit the window, until the lesson or the window changes
  shrink = 1;
  // A share of the text's raster density, under 1 for a screen whose text would not fit the flat pool otherwise
  thin = 1;

  // The world: lessons give it a collection
  readonly worldScene = new THREE.Scene();
  readonly world: SplatRenderer;
  readonly viewer = new Viewer();
  readonly plan = new Plan();
  // Radix's own controls, on the camera
  readonly controls: CameraControls;
  // The view drawn large, where the other one is the inset
  main: ViewName = "overview";
  // Where the large view and the inset show, in units from the top left. No large view on a sheet without views.
  rect?: Rect = { x: 0, y: 0, w: innerWidth, h: innerHeight };
  inset?: Rect;
  // What the overview shows of the camera, if anything, and what of it can be dragged
  marks?: Marks;
  handles: Handle[] = [];
  // How far above the camera the overview cuts the world away, so a room shows its floor
  cutAbove?: number;

  // Text and cards, in units from the top left corner with y up, so the window is y from -height to 0
  readonly uiCamera = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 1000);
  readonly ui: SplatRenderer;
  readonly uiPool: Pool;
  // Shapes drawn every frame: under the views, over the large view, and over the inset
  readonly under: Dots;
  readonly dots: Dots;
  readonly over: Dots;

  private readonly uiScene = new THREE.Scene();
  private readonly underScene = new THREE.Scene();
  private readonly overScene = new THREE.Scene();
  private readonly clearColor = new THREE.Color().setRGB(
    ...PAPER,
    THREE.LinearSRGBColorSpace,
  );
  private gridFor = "";

  private constructor(renderer: WebGPURenderer, tier: Tier) {
    this.renderer = renderer;
    this.tier = tier;
    this.pixelRatio = tier.pixelRatio;
    this.webgpu = getGpuCaps(renderer).backend === "webgpu";

    this.world = new SplatRenderer({ renderer, method: "lod-primer-world" });
    this.worldScene.add(this.world);
    // The page's own keys turn its pages, so the controls keep to fly mode
    this.controls = new CameraControls({
      canvas: renderer.domElement,
      object: this.viewer.camera,
      settings: { mode: "fly", modeKey: "" },
    });

    const flat = () =>
      new SplatRenderer({
        renderer,
        method: "lod-primer-ink",
        sortRadial: false,
        objectParams: { blurAmount: 0, preBlurAmount: 0, maxPixelRadius: 4096 },
      });
    this.uiPool = new Pool(renderer, {
      capacity: 240_000,
      planar: true,
      ripple: [1100, 46, 4, 0.5],
      scatter: 40,
    });
    this.dots = new Dots(renderer, 16384);
    this.uiPool.setExtras([this.dots.object]);
    this.ui = flat();
    this.uiScene.add(this.ui);
    this.uiCamera.position.z = 100;

    this.under = new Dots(renderer, 4096);
    this.over = new Dots(renderer, 4096);
    for (const [scene, dots] of [
      [this.underScene, this.under],
      [this.overScene, this.over],
    ] as const) {
      const layer = flat();
      layer.collection = new SplatCollection([dots.object]);
      scene.add(layer);
    }

    renderer.setPixelRatio(tier.pixelRatio);
    this.resize();
  }

  static async create(params: URLSearchParams) {
    const gpu = params.get("gpu");
    const renderer = await createRenderer({
      backend: gpu === "webgpu" || gpu === "webgpu-gl" ? gpu : "auto",
    });
    return new Stage(renderer, deviceTier(params));
  }

  // The camera's controls turn it about a point of the world, for a subject to look at from
  // all sides, or without a point about the camera itself, to move through a world
  orbit(target?: THREE.Vector3) {
    this.controls.settings.mode = target ? "orbit" : "fly";
    if (target) {
      this.controls.lookAt(target);
    }
  }

  // Raster pixels per unit of text: one per canvas pixel, up to a count the pool holds
  get density() {
    return Math.max(1, Math.min(3, this.pixelRatio * this.scale)) * this.thin;
  }

  resize() {
    // The unit makes every window at least 1000 x 560 units when wide, 860 x 440 when low and 380 x 680
    // when tall, which the layouts fit, so small windows get small text and no text is cut off
    this.wide = innerWidth > innerHeight * 1.15;
    this.low = this.wide && innerHeight < 500;
    const fit = this.low
      ? Math.min(innerWidth / 860, innerHeight / 440)
      : this.wide
        ? Math.min(innerWidth / 1000, innerHeight / 560)
        : Math.min(innerWidth / 380, innerHeight / 680);
    this.scale =
      Math.max(0.4, Math.min(this.wide ? 1.6 : 1.3, fit)) * this.shrink;
    this.width = innerWidth / this.scale;
    this.height = innerHeight / this.scale;
    this.renderer.setSize(innerWidth, innerHeight);
    this.uiCamera.right = this.width;
    this.uiCamera.bottom = -this.height;
    this.uiCamera.updateProjectionMatrix();
    // A line a canvas pixel wide is the thinnest that draws whole
    const hair = 0.5 / (this.scale * this.pixelRatio);
    this.under.hair = hair;
    this.dots.hair = hair;
    this.over.hair = hair;
  }

  // Where a view shows, if it does
  rectOf(view: ViewName) {
    return view === this.main ? this.rect : this.inset;
  }

  // The view under a place of the screen
  viewAt(x: number, y: number): ViewName | undefined {
    const within = (rect?: Rect) =>
      rect !== undefined &&
      x >= rect.x &&
      x <= rect.x + rect.w &&
      y >= rect.y &&
      y <= rect.y + rect.h;
    const other = this.main === "overview" ? "camera" : "overview";
    return within(this.inset)
      ? other
      : within(this.rect)
        ? this.main
        : undefined;
  }

  private cameraOf(view: ViewName) {
    return view === "overview" ? this.plan.camera : this.viewer.camera;
  }

  // Where a point of the world shows in a view, in units from the top left, with z 1 when it is in front of the camera
  toScreen(view: ViewName, at: THREE.Vector3, out = new THREE.Vector3()) {
    const rect = this.rectOf(view) ?? { x: 0, y: 0, w: 1, h: 1 };
    out.copy(at).project(this.cameraOf(view));
    return out.set(
      rect.x + (out.x + 1) * 0.5 * rect.w,
      rect.y + (1 - out.y) * 0.5 * rect.h,
      out.z < 1 ? 1 : 0,
    );
  }

  // The point of a level plane of the world under a place of the overview
  toGround(x: number, y: number, height: number, out = new THREE.Vector3()) {
    const rect = this.rectOf("overview") ?? { x: 0, y: 0, w: 1, h: 1 };
    const { camera } = this.plan;
    out
      .set(((x - rect.x) / rect.w) * 2 - 1, 1 - ((y - rect.y) / rect.h) * 2, -1)
      .unproject(camera);
    camera.getWorldDirection(ahead);
    return out.addScaledVector(ahead, (height - out.y) / ahead.y);
  }

  // The handle under a place of the screen
  handleAt(x: number, y: number) {
    let best: Handle | undefined;
    let nearest = 18;
    for (const handle of this.handles) {
      const distance = Math.hypot(x - handle.x, y - handle.y);
      if (distance < nearest) {
        nearest = distance;
        best = handle;
      }
    }
    return best;
  }

  // The part of a line inside a rectangle
  private static clip(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    { x, y, w, h }: Rect,
  ): [number, number, number, number] | undefined {
    let [from, to] = [0, 1];
    const [dx, dy] = [bx - ax, by - ay];
    for (const [step, room] of [
      [-dx, ax - x],
      [dx, x + w - ax],
      [-dy, ay - y],
      [dy, y + h - ay],
    ]) {
      if (step === 0) {
        if (room < 0) {
          return undefined;
        }
      } else if (step < 0) {
        from = Math.max(from, room / step);
      } else {
        to = Math.min(to, room / step);
      }
    }
    return from < to
      ? [ax + dx * from, ay + dy * from, ax + dx * to, ay + dy * to]
      : undefined;
  }

  // The camera on the overview: where it stands, what it sees, and a foveation's cones
  private drawMarks(time: number) {
    this.handles = [];
    const rect = this.rectOf("overview");
    const { marks } = this;
    if (!rect || !marks) {
      return;
    }
    const dots = this.main === "overview" ? this.dots : this.over;
    const { x, y, z, yaw } = this.viewer.pose;
    const inside = (at: THREE.Vector3) =>
      at.x >= rect.x &&
      at.x <= rect.x + rect.w &&
      at.y >= rect.y &&
      at.y <= rect.y + rect.h;
    const here = this.toScreen("overview", point.set(x, y, z)).clone();
    // A point at an angle from where it faces and a distance, at its own height
    const toward = (angle: number, distance: number) =>
      this.toScreen(
        "overview",
        point.set(
          x - Math.sin(yaw + angle) * distance,
          y,
          z - Math.cos(yaw + angle) * distance,
        ),
      ).clone();
    const ray = (
      to: THREE.Vector3,
      width: number,
      color: typeof WHITE,
      opacity: number,
      dash = 0,
    ) => {
      const part = Stage.clip(here.x, here.y, to.x, to.y, rect);
      if (!part) {
        return;
      }
      if (dash > 0) {
        dots.dashes(...part, width, dash, color, opacity, 3);
      } else {
        dots.line(...part, width, color, opacity, 3);
      }
    };

    const { camera } = this.viewer;
    const field =
      Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) * 2;
    const small = this.main !== "overview";
    for (const side of [-1, 1]) {
      ray(toward((side * field) / 2, marks.reach), 1.4, WHITE, 0.85);
    }
    const tip = toward(0, marks.reach * 0.5);
    ray(tip, 1, WHITE, 0.5, 3);
    if (marks.cones) {
      const cones = [marks.cones.coneFov0, marks.cones.coneFov];
      cones.forEach((degrees, i) => {
        const half = (Math.min(degrees, 359) * Math.PI) / 360;
        for (const side of [-1, 1]) {
          const end = toward(side * half, marks.reach * (i === 0 ? 0.8 : 0.95));
          ray(end, 1.4, VIOLET, i === 0 ? 0.95 : 0.7, i === 0 ? 0 : 4);
          if (side === 1 && inside(end) && !small && !marks.fixed) {
            dots.disc(end.x, end.y, 6, VIOLET, 1, 3);
            dots.ring(end.x, end.y, 9.5, 1.4, VIOLET, 0.8, 3);
            this.handles.push({
              id: i === 0 ? "cone0" : "cone1",
              x: end.x,
              y: end.y,
            });
          }
        }
      });
    }
    if (inside(here)) {
      const pulse = reducedMotion ? 0 : 0.5 + 0.5 * Math.sin(time * 2.4);
      dots.ring(
        here.x,
        here.y,
        10 + 3 * pulse,
        1.4,
        WHITE,
        0.6 - 0.3 * pulse,
        3,
      );
      dots.disc(here.x, here.y, small ? 3 : 6, WHITE, 1, 3);
      if (!small) {
        this.handles.push({ id: "viewer", x: here.x, y: here.y });
      }
    }
    if (inside(tip) && !small) {
      dots.disc(tip.x, tip.y, 4.5, WHITE, 0.95, 3);
      this.handles.push({ id: "heading", x: tip.x, y: tip.y });
    }
  }

  // The sheet's grid, drawn again only when the window changed
  private drawGrid() {
    const key = `${this.width}|${this.height}|${this.scale}`;
    if (key === this.gridFor) {
      return;
    }
    this.gridFor = key;
    const { under } = this;
    under.begin();
    const step = 20;
    for (let i = 0; i * step <= this.width; i += 1) {
      const bold = i % 5 === 0;
      under.line(
        i * step,
        0,
        i * step,
        this.height,
        1 / this.scale,
        bold ? GRID_BOLD : GRID,
        1,
        -40,
      );
    }
    for (let i = 0; i * step <= this.height; i += 1) {
      const bold = i % 5 === 0;
      under.line(
        0,
        i * step,
        this.width,
        i * step,
        1 / this.scale,
        bold ? GRID_BOLD : GRID,
        1,
        -40,
      );
    }
    under.end();
  }

  // Starts the frame's shapes. Lessons and the page then draw theirs, and frame() ends them.
  begin() {
    this.dots.begin();
    this.over.begin();
  }

  frame(dt: number, time: number) {
    const overview = this.rectOf("overview") ?? { w: 1, h: 1 };
    const camera = this.rectOf("camera") ?? { w: 1, h: 1 };
    const { viewer, controls } = this;
    viewer.camera.aspect = camera.w / Math.max(camera.h, 1);
    viewer.camera.updateProjectionMatrix();
    viewer.frame(dt, time);
    // The keys' and the pointer's speeds follow the size of the world
    Object.assign(controls.settings, {
      moveSpeed: viewer.speed,
      pointerPanSpeed: viewer.speed * 0.0013,
      zoomSpeed: viewer.speed * 0.001,
    });
    if (controls.update()) {
      viewer.steered = true;
      viewer.camera.updateMatrixWorld();
    }
    // An inset that covers much of a low overview has the overview's middle beside it
    const { rect, inset } = this;
    const crowded =
      this.main === "overview" &&
      rect !== undefined &&
      inset !== undefined &&
      inset.h + INSET_FOOT > rect.h * 0.45;
    this.plan.frame(
      dt,
      overview.w / Math.max(overview.h, 1),
      crowded ? inset.w / rect.w : 0,
    );

    this.drawGrid();
    // The inset is a card, with a foot for its name and its button: the sheet does not show through it
    if (this.inset) {
      const { x, y, w, h } = this.inset;
      const foot = INSET_FOOT;
      this.dots.box(
        x + w / 2,
        y + (h + foot) / 2,
        w / 2 + 1,
        (h + foot) / 2 + 1,
        CARD,
        1,
        0,
        -6,
      );
      this.over.frame(x, y, w, h, 1.2, FAINT, 0.9);
    }
    this.drawMarks(time);
    this.dots.end();
    this.over.end();

    this.uiPool.update(dt, time);
    if (this.ui.collection !== this.uiPool.collection) {
      this.ui.collection = this.uiPool.collection;
    }
    // The worker sort cannot see splats move inside a generator
    if (this.ui.sortMode === "cpu") {
      this.ui.requestSort();
    }
  }

  // The camera view's height on the canvas in pixels, which a cut measures its sizes against
  get cameraPixels() {
    const rect = this.rectOf("camera");
    return Math.max(
      1,
      Math.round((rect?.h ?? 1) * this.scale * this.pixelRatio),
    );
  }

  private draw(view: ViewName) {
    const rect = this.rectOf(view);
    if (!rect) {
      return;
    }
    const { renderer, scale } = this;
    const [x, y] = [Math.round(rect.x * scale), Math.round(rect.y * scale)];
    const [w, h] = [
      Math.max(1, Math.round(rect.w * scale)),
      Math.max(1, Math.round(rect.h * scale)),
    ];
    renderer.setViewport(x, y, w, h);
    renderer.setScissor(x, y, w, h);
    renderer.setScissorTest(true);
    drawing.overview.value = view === "overview" ? 1 : 0;
    renderer.render(this.worldScene, this.cameraOf(view));
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, innerWidth, innerHeight);
  }

  render() {
    const { renderer } = this;
    // On WebGPU a clear takes the whole canvas, scissor or not, so the frame is cleared once
    renderer.setClearColor(this.clearColor);
    renderer.autoClear = false;
    renderer.clear();
    renderer.render(this.underScene, this.uiCamera);
    this.draw(this.main);
    renderer.render(this.uiScene, this.uiCamera);
    if (this.inset) {
      this.draw(this.main === "overview" ? "camera" : "overview");
      renderer.render(this.overScene, this.uiCamera);
    }
    renderer.autoClear = true;
  }
}
