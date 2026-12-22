// A primer on level of detail with the spark-lod add-on (docs/spark-lod.md) in
// a title, nine lessons and a recap, each in a few parts, on a page whose
// text, cards, instruments and worlds are all splats.
//   ?module=    the lesson to open on: 0 (the title), 1 to 9, or 10 (the recap) (default 0)
//   ?part=      the part of that lesson, from 1 (default 1)
//   ?world=     the world the title and lessons 5 and 9 draw: a Marble world by its number from 1 to 100 or the start
//               of its id (default one drawn by chance); or the large world of lesson 6 and the recap:
//               coit | hobbiton | cave | ruins | spaceship (default spaceship). Lessons 7 and 8 draw their own
//   ?net=       the network slider, in megabits a second: 1 | 4 | 16 | 64, or fast for no limit (default each lesson's own)
//   ?gpu=       webgpu | webgpu-gl (default WebGPU when available)
//   ?sound=0    no sound (default on, from the first tap)
//   ?motion=    reduced | full (default the system's setting)
//   ?tier=      phone | desktop (default by device)
//   ?ratio=     canvas pixels per CSS pixel (default the screen's, up to 2)
//   keys        left and right arrows for the part or lesson before and after, digits for a lesson;
//               in the camera's view, CameraControls' own: W A S D and the up and down arrows move, Q and E go down and up
//   radixLodPrimer  ready, error, go(n, part), stats(), checkLesson() (lessonCheck.ts), and the stage, ui and lessons
import * as THREE from "three";
import { plainLook, type Context } from "./lesson.js";
import { LESSON_MS, checkLesson } from "./lessonCheck.js";
import { LESSONS } from "./lessons.js";
import type { MorphStyle } from "./morph.js";
import { Net, SPEEDS } from "./net.js";
import { Sound, buzz } from "./sound.js";
import { Stage, type Handle, type ViewName } from "./stage.js";
import { Ui, type Screen, type Target } from "./ui.js";

const params = new URLSearchParams(location.search);
const notice = document.getElementById("notice")!;
const stage = await Stage.create(params).catch((error: unknown) => {
  notice.hidden = false;
  notice.textContent = `This page needs WebGPU or WebGL2, and neither is available in this browser. ${error instanceof Error ? error.message : ""}`;
  throw error;
});
const canvas = stage.renderer.domElement;
canvas.setAttribute("aria-hidden", "true");
document.body.prepend(canvas);

const sound = new Sound(params.get("sound") === "0");
const ui = new Ui(stage, document.getElementById("mirror")!);
const net = new Net();
// A speed the page was asked for stays, where each lesson otherwise sets its own
const askedNet = params.get("net");
if (askedNet) {
  const speed = askedNet === "fast" ? Infinity : Number(askedNet) || Infinity;
  // The slider's nearest stop
  net.speed = Number.isFinite(speed)
    ? SPEEDS.filter(Number.isFinite).reduce((best, each) =>
        Math.abs(Math.log2(each / speed)) < Math.abs(Math.log2(best / speed))
          ? each
          : best,
      )
    : Infinity;
  net.asked = true;
}

let index = -1;
let lesson = LESSONS[0];
// The view the reader made large, until the lesson changes
let swapped: ViewName | undefined;
// What went wrong, shown under the buttons
let problem = "";

const handle = {
  ready: false,
  error: undefined as string | undefined,
  // To a lesson, and a part of it from 1
  go: (to: number, part?: number) => go(to, false, part),
  stats,
  // Resolves to { ok, reason } once every part of the lesson has shown what it teaches (lessonCheck.ts)
  async checkLesson() {
    // One limit for all the parts
    const deadline = performance.now() + LESSON_MS;
    for (;;) {
      const result = await checkLesson(
        {
          get error() {
            return handle.error;
          },
          waiting: () => lesson.waiting(),
          heading: () => ui.screen?.heading ?? "",
          // A sheet without views draws no world
          splats: () =>
            ui.layout.view ? stage.world.collection.count : undefined,
        },
        deadline,
      );
      const { parts } = lesson;
      if (!result.ok) {
        return {
          ok: false,
          reason: `part ${(parts?.at ?? 0) + 1}: ${result.reason}`,
        };
      }
      if (!parts || parts.at >= parts.count - 1) {
        return result;
      }
      advance(1);
      await new Promise(requestAnimationFrame);
    }
  },
  stage,
  ui,
  lessons: LESSONS,
};

// A lost device draws nothing more, so the page starts again at its lesson, or says so if it had only just started
stage.renderer.onDeviceLost = () => {
  if (performance.now() < 15000) {
    notice.hidden = false;
    notice.textContent =
      "The graphics device was lost. Reload the page to continue.";
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set("module", String(Math.max(index, 0)));
  url.searchParams.set("part", String((lesson.parts?.at ?? 0) + 1));
  location.replace(url);
};

function fail(error: unknown) {
  console.error(error);
  problem = error instanceof Error ? error.message : String(error);
  handle.error = problem;
  if (index >= 0) {
    refresh();
  }
}

// The visits of lessons so far
let visit = 0;

const ctx: Context = {
  stage,
  ui,
  sound,
  net,
  params,
  time: 0,
  refresh,
  go: (to) => go(to),
  // A lesson's failures are its own: what it took this for reports while its
  // visit lasts, so a load that fails later says nothing on the lesson shown
  get fail() {
    const mine = visit;
    return (error: unknown) => {
      if (mine === visit) {
        fail(error);
      }
    };
  },
};

function screen(): Screen {
  const last = index === LESSONS.length - 1;
  const { parts } = lesson;
  const {
    heading = lesson.heading,
    next,
    title = index === 0,
    main = "overview",
    ...own
  } = lesson.screen(ctx);
  const end = !parts || parts.at === parts.count - 1;
  return {
    index,
    count: LESSONS.length,
    part: parts?.at ?? 0,
    parts: parts?.count ?? 1,
    title,
    heading,
    next: next ?? (title ? "Start ›" : last && end ? "Start over" : "Next ›"),
    main: own.inset === false ? main : (swapped ?? main),
    credit: lesson.credit?.(),
    ...own,
    note: problem
      ? { text: `Something failed: ${problem}`, part: "source" }
      : own.note,
  };
}

const QUICK: MorphStyle = {
  duration: 0.3,
  spread: 0.3,
  curl: 0.15,
  swell: 0.4,
  flash: 0.1,
};

function refresh() {
  ui.show(screen(), QUICK);
}

// To a lesson, on its first part, its last for a reader who came back, or the part named
function go(to: number, back = false, part?: number) {
  const next =
    ((Math.round(to) % LESSONS.length) + LESSONS.length) % LESSONS.length;
  if (next === index && part === undefined) {
    return;
  }
  visit += 1;
  if (index >= 0) {
    lesson.leave?.(ctx);
  }
  index = next;
  lesson = LESSONS[index];
  swapped = undefined;
  problem = "";
  handle.error = undefined;
  // A screen that made the unit smaller to fit does so for its lesson only
  stage.thin = 1;
  if (stage.shrink !== 1) {
    stage.shrink = 1;
    stage.resize();
  }
  stage.marks = undefined;
  stage.cutAbove = undefined;
  stage.viewer.walk = undefined;
  stage.orbit();
  stage.plan.follow = undefined;
  stage.plan.held = false;
  stage.plan.drift = 0;
  plainLook();
  lesson.parts?.enter(back);
  if (lesson.parts && part !== undefined) {
    lesson.parts.at = Math.max(0, Math.min(lesson.parts.count - 1, part - 1));
  }
  lesson.enter(ctx, back);
  ui.show(screen(), QUICK, true);
  sound.step(index);
}

// The way on and back: a lesson's next part while it has one, then the lesson after or before
function advance(by: 1 | -1) {
  if (index >= 0 && lesson.parts?.step(by)) {
    sound.tap();
    // A part may lay the views out anew
    swapped = undefined;
    lesson.turned?.(ctx);
    ui.show(screen(), QUICK, true);
  } else {
    go(index + by, by < 0);
  }
}

function activate(target: Target) {
  buzz();
  if (target.kind === "chip") {
    lesson.chip?.(target.id, ctx);
    const lit = lesson
      .screen(ctx)
      .chips.find((chip) => chip.id === target.id)?.lit;
    if (lit === undefined) {
      sound.tap();
    } else {
      sound.toggle(lit);
    }
    refresh();
  } else if (target.kind === "next") {
    advance(1);
  } else if (target.kind === "prev") {
    advance(-1);
  } else if (target.kind === "rung") {
    go(Number(target.id));
  } else if (target.kind === "swap") {
    swapped = stage.main === "overview" ? "camera" : "overview";
    sound.tap();
    refresh();
  } else if (target.kind === "sound") {
    sound.muted = !sound.muted;
    sound.unlock();
    sound.tap();
  }
}
ui.onAction = (target) => {
  sound.unlock();
  activate(target);
};
ui.onSlide = (target, value) => {
  ui.slide(target.id, value);
  lesson.slide?.(target.id, value, ctx);
};

// ---- Pointers: taps on targets, sliders, the camera's marks to drag on the overview, and the views.
// The camera's view belongs to the stage's CameraControls. The page's listeners run first, in the
// capture phase, and keep every other press from the controls. ----

interface Press {
  x0: number;
  y0: number;
  x: number;
  y: number;
  travel: number;
  target?: Target;
  handle?: Handle;
  // Something of the lesson's own
  own: boolean;
  view?: ViewName;
}

const presses = new Map<number, Press>();
let pinch = 0;
const ground = new THREE.Vector3();
// The two fingers' distance apart, never 0
const spanOf = () => {
  const [a, b] = [...presses.values()];
  return Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1);
};
// Two fingers on the overview zoom it, from where it is
const pinching = () =>
  presses.size === 2 &&
  [...presses.values()].every((press) => press.view === "overview");
const startPinch = () => {
  if (pinching()) {
    pinch = spanOf() * stage.plan.span.target;
  }
};

// A pointer's place in the stage's units
const placeOf = (event: MouseEvent) => [
  event.clientX / stage.scale,
  event.clientY / stage.scale,
];

// A slider held at a place
function slideTo(target: Target, x: number) {
  const [from, length] = target.track ?? [target.x - target.w / 2, target.w];
  const value = Math.max(0, Math.min(1, (x - from) / length));
  ui.slide(target.id, value);
  lesson.slide?.(target.id, value, ctx);
}

// A handle of the overview's marks dragged to a place
function dragHandle({ id }: Handle, x: number, y: number) {
  const { viewer } = stage;
  const pose = viewer.pose;
  stage.toGround(x, y, pose.y, ground);
  if (id === "viewer") {
    viewer.steer({ x: ground.x, z: ground.z });
    return;
  }
  const [dx, dz] = [ground.x - pose.x, ground.z - pose.z];
  if (Math.hypot(dx, dz) < 1e-6) {
    return;
  }
  if (id === "heading") {
    viewer.steer({ yaw: Math.atan2(-dx, -dz) });
  } else {
    // The angle from where the camera faces, as a cone's full width
    const off = Math.atan2(-dx, -dz) - pose.yaw;
    const half = Math.abs(Math.atan2(Math.sin(off), Math.cos(off)));
    lesson.cone?.(id, Math.max(4, Math.min(360, (half * 360) / Math.PI)), ctx);
  }
}

canvas.addEventListener(
  "pointerdown",
  (event) => {
    sound.unlock();
    const [x, y] = placeOf(event);
    const first = presses.size === 0;
    const grabbed = first ? stage.handleAt(x, y) : undefined;
    const target = first && !grabbed ? ui.hit(x, y) : undefined;
    const own =
      first && !grabbed && !target && lesson.grab?.(x, y, ctx) === true;
    const view = target || grabbed || own ? undefined : stage.viewAt(x, y);
    if (view !== "camera") {
      event.stopImmediatePropagation();
      canvas.setPointerCapture(event.pointerId);
    }
    presses.set(event.pointerId, {
      x0: x,
      y0: y,
      x,
      y,
      travel: 0,
      target,
      handle: grabbed,
      own,
      view,
    });
    if (target) {
      ui.press(target, x, y);
      if (target.kind === "slider") {
        slideTo(target, x);
      }
    }
    // The overview keeps still under the camera's mark while it is dragged
    stage.plan.held = grabbed?.id === "viewer";
    startPinch();
  },
  { capture: true },
);

canvas.addEventListener(
  "pointermove",
  (event) => {
    const [x, y] = placeOf(event);
    const press = presses.get(event.pointerId);
    if (!press) {
      const target = ui.hit(x, y);
      canvas.style.cursor = stage.handleAt(x, y)
        ? "grab"
        : target
          ? target.kind === "slider"
            ? "ew-resize"
            : "pointer"
          : stage.viewAt(x, y)
            ? "move"
            : "default";
      return;
    }
    const [dx, dy] = [x - press.x, y - press.y];
    press.x = x;
    press.y = y;
    press.travel += Math.abs(dx) + Math.abs(dy);

    if (pinching()) {
      stage.plan.span.set(pinch / spanOf());
    } else if (press.handle) {
      dragHandle(press.handle, x, y);
    } else if (press.target) {
      if (press.target.kind === "slider") {
        slideTo(press.target, x);
      }
    } else if (press.own) {
      lesson.grab?.(x, y, ctx);
    } else if (press.view === "overview") {
      stage.plan.turn(-dx * 0.008, dy * 0.006);
    }
  },
  { capture: true },
);

function lift(event: PointerEvent) {
  const press = presses.get(event.pointerId);
  presses.delete(event.pointerId);
  if (!press) {
    return;
  }
  startPinch();
  stage.plan.held = false;
  // A touch's pointerdown does not let a browser start sound, and its pointerup does
  sound.unlock();
  const [x, y] = placeOf(event);
  const done = event.type === "pointerup";
  if (press.target) {
    ui.release(press.target);
    const under = ui.hit(x, y);
    if (
      done &&
      press.target.kind !== "slider" &&
      under?.kind === press.target.kind &&
      under.id === press.target.id
    ) {
      activate(press.target);
    }
  } else if (done && !press.handle && !press.own && press.travel < 8) {
    lesson.tap?.(x, y, ctx);
  } else if (
    done &&
    !press.handle &&
    !press.own &&
    !press.view &&
    Math.abs(x - press.x0) > 70 &&
    Math.abs(x - press.x0) > 2 * Math.abs(y - press.y0)
  ) {
    // A swipe across the text turns the page
    advance(x < press.x0 ? 1 : -1);
  }
}
canvas.addEventListener("pointerup", lift, { capture: true });
canvas.addEventListener("pointercancel", lift, { capture: true });

canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const [x, y] = placeOf(event);
    const view = stage.viewAt(x, y);
    if (view === "camera") {
      return;
    }
    event.stopImmediatePropagation();
    if (view === "overview") {
      stage.plan.span.target *= Math.exp(event.deltaY * 0.0016);
    }
  },
  { passive: false, capture: true },
);

// The page's keys, ahead of the controls': the arrows to the sides turn the pages
addEventListener(
  "keydown",
  (event) => {
    // The hidden copy's sliders take their own keys
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      document.activeElement instanceof HTMLInputElement
    ) {
      return;
    }
    sound.unlock();
    const onButton = document.activeElement instanceof HTMLButtonElement;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (
      key === "ArrowRight" ||
      ((key === " " || key === "Enter") && !onButton)
    ) {
      advance(1);
    } else if (key === "ArrowLeft") {
      advance(-1);
    } else if (/^[0-9]$/.test(key) && Number(key) < LESSONS.length) {
      go(Number(key));
    } else {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  },
  { capture: true },
);

let resized = 0;
addEventListener("resize", () => {
  clearTimeout(resized);
  resized = setTimeout(() => {
    stage.shrink = 1;
    stage.thin = 1;
    stage.resize();
    if (index >= 0) {
      ui.show(screen(), QUICK);
    }
  }, 60);
});

// ---- The loop ----

let last = performance.now();
let frames = 0;
let since = last;
let frameMs = 0;
// The longest frame since stats() was last called
let worstMs = 0;

function stats() {
  const worst = worstMs;
  worstMs = 0;
  return {
    backend: stage.webgpu ? "webgpu" : "webgl2",
    module: index,
    part: (lesson.parts?.at ?? 0) + 1,
    frameMs: Number(frameMs.toFixed(2)),
    worstMs: Number(worst.toFixed(1)),
    splats: stage.world.collection.count,
    uiSplats: stage.uiPool.count,
    pixelRatio: stage.pixelRatio,
  };
}

stage.renderer.setAnimationLoop((now: number) => {
  // The first frame's time can be before the page's own first reading of the clock
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.05));
  worstMs = Math.max(worstMs, now - last);
  last = now;
  ctx.time += dt;
  stage.begin();
  lesson.frame?.(dt, ctx);
  ui.frame(dt, ctx.time, !sound.muted);
  stage.frame(dt, ctx.time);
  stage.render();

  frames += 1;
  if (now - since > 500) {
    frameMs = (now - since) / frames;
    frames = 0;
    since = now;
  }
  handle.ready = true;
});

go(
  Number(params.get("module") ?? 0) || 0,
  false,
  Number(params.get("part")) || undefined,
);
// What lessons can load ahead is loaded while the first screen shows. A lesson
// whose load failed loads again, and says why it fails, when it is visited.
void (async () => {
  for (const each of LESSONS) {
    await each.preload?.(ctx).catch(() => {});
  }
})();
Object.assign(window, { radixLodPrimer: handle });
