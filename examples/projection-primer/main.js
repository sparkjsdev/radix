// A primer on writing splat projections (docs/projection.md) in a few short
// lessons, on a page whose text, chips and subjects are all splats.
//   ?module=    the lesson to open on: 0 (the title), 1 to 8, or 9 (the recap and the remixes) (default 0)
//   ?gpu=       webgpu | webgpu-gl (default WebGPU when available)
//   ?sound=0    no sound (default on, from the first tap)
//   ?motion=    reduced | full (default the system's setting)
//   ?tier=      phone | desktop (default by device)
//   ?ratio=     canvas pixels per CSS pixel, which then stay (default up to 2, then up to 3 while frames come easily)
//   ?look=      one look for every textured subject, a name of looks.ts (default each subject's own)
//   ?remix=     a remix to open on, by its name, or its number from 1 in this visit's order
//   ?base=      ewa | raygs | fixed, the projection the remixes extend (default ewa)
//   ?review=1   on the remixes, a button that swaps the base, and the remixes under a vote (remixes/fresh.ts)
//               before the kept ones, with chips to vote (default off)
//   ?splats=    splats of the largest subjects (default 120000, on phones 60000)
//   keys        arrows for the step or lesson before and after, digits for a lesson, [ and ] for one look on every subject;
//               on a remix, the comma and the period step, b steps through the bases, and up and down vote while a vote is on
//   radixProjectionPrimer  ready, go(n), stats(), looks and look(name), remix(n from 1 | name), base(name), and the stage, ui and lessons
import { Bursts, Sound, buzz } from "./fx.js";
                                           
import { LESSONS } from "./lessons.js";
import { setRemixBase, showRemix } from "./lessons/remix.js";
import { LOOK_NAMES } from "./looks.js";
                                             
import { Stage } from "./stage.js";
import { hsl } from "./subjects.js";
import { Ui,                          } from "./ui.js";

const params = new URLSearchParams(location.search);
const stage = await Stage.create(params).catch((error         ) => {
  const notice = document.getElementById("notice") ;
  notice.hidden = false;
  notice.textContent = `This page needs WebGPU or WebGL2, and neither is available in this browser. ${error instanceof Error ? error.message : ""}`;
  throw error;
});
const canvas = stage.renderer.domElement;
canvas.setAttribute("aria-hidden", "true");
document.body.prepend(canvas);

const bursts = new Bursts();
stage.uiExtras = [bursts.object];
const sound = new Sound(params.get("sound") === "0");
const ui = new Ui(stage, document.getElementById("mirror") );

let index = -1;
let lesson = LESSONS[0];

// A lost device draws nothing more, so the page starts again at its lesson, or says so if it had only just started
stage.renderer.onDeviceLost = () => {
  if (performance.now() < 15000) {
    const notice = document.getElementById("notice") ;
    notice.hidden = false;
    notice.textContent =
      "The graphics device was lost. Reload the page to continue.";
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set("module", String(Math.max(index, 0)));
  location.replace(url);
};
const ctx          = { stage, ui, bursts, sound, time: 0, refresh, aha, go };

function screen()         {
  const last = index === LESSONS.length - 1;
  const {
    heading = lesson.heading,
    next,
    title = index === 0,
    ...own
  } = lesson.screen(ctx);
  return {
    index,
    count: LESSONS.length,
    hue: lesson.hue,
    title,
    heading: index === 0 || last ? heading : `${index}. ${heading}`,
    next: next ?? (title ? "Start ›" : last ? "Start over" : "Next ›"),
    ...own,
  };
}

const QUICK             = {
  duration: 0.32,
  spread: 0.3,
  curl: 0.3,
  swell: 0.9,
  flash: 0.2,
};
const TURN             = {
  duration: 0.5,
  spread: 0.45,
  delay: "x",
  curl: 0.7,
  swell: 1.3,
  flash: 0.3,
};

function refresh() {
  ui.show(screen(), QUICK);
}

function go(to        , back = false) {
  const next =
    ((Math.round(to) % LESSONS.length) + LESSONS.length) % LESSONS.length;
  if (next === index) {
    return;
  }
  if (index >= 0) {
    lesson.leave?.(ctx);
  }
  index = next;
  lesson = LESSONS[index];
  stage.setHue(lesson.hue);
  // A screen that made the unit smaller to fit does so for its lesson only
  stage.thin = 1;
  if (stage.shrink !== 1) {
    stage.shrink = 1;
    stage.resize();
  }
  stage.textured = lesson.textured ?? false;
  lesson.enter(ctx, back);
  ui.show(screen(), TURN);
  sound.step(index);
}

// The way on and back: a lesson's next step while it has one, then the lesson after or before
function advance(by        ) {
  if (index >= 0 && lesson.step?.(by, ctx)) {
    sound.tap();
    refresh();
  } else {
    go(index + by, by < 0);
  }
}

// One look on every subject, to compare looks: each subject's own, then every look by name
const lookNames = LOOK_NAMES;

function setLook(name         ) {
  stage.look =
    name !== undefined && lookNames.includes(name) ? name : undefined;
  if (index >= 0) {
    refresh();
  }
  return stage.look ?? "own";
}

function nextLook(by        ) {
  const choices = [undefined, ...lookNames];
  setLook(
    choices[
      (choices.indexOf(stage.look) + by + choices.length) % choices.length
    ],
  );
}

function aha(
  x = stage.rect.x + stage.rect.w / 2,
  y = stage.rect.y + stage.rect.h / 2,
) {
  bursts.fire(x, -y, hsl(lesson.hue + 30, 1, 0.72));
  stage.uiPool.ripple(x, -y, 0, 0.5);
  sound.aha();
  buzz(14);
}

function activate(target        ) {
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
  } else if (target.kind === "dot") {
    go(Number(target.id));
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
ui.onSlide = (target, value) => lesson.slide?.(target.id, value, ctx);

// A slider's value under a place across the window
function slideTo(target        , x        ) {
  const rail = ui.layout.slider;
  if (rail) {
    lesson.slide?.(
      target.id,
      Math.max(0, Math.min(1, (x - rail.x) / rail.w)),
      ctx,
    );
  }
}

// ---- Pointers: taps on targets, drags that turn the stage, pinches that zoom ----

                 
             
             
            
            
                 
                  
                   
 

const presses = new Map               ();
let pinch = 0;
const inStage = (x        , y        ) =>
  x >= stage.rect.x &&
  x <= stage.rect.x + stage.rect.w &&
  y >= stage.rect.y &&
  y <= stage.rect.y + stage.rect.h;
// The two fingers' distance apart, never 0
const spanOf = () => {
  const [a, b] = [...presses.values()];
  return Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1);
};
// Whenever two fingers are left down, the zoom goes on from where it is
const startPinch = () => {
  if (presses.size === 2) {
    pinch = spanOf() / stage.zoom.target;
  }
};
const setZoom = (zoom        ) => {
  stage.zoom.target = Math.max(0.6, Math.min(7, zoom));
};

// A pointer's place in the stage's units
const placeOf = (event              ) => [
  event.clientX / stage.scale,
  event.clientY / stage.scale,
];

canvas.addEventListener("pointerdown", (event) => {
  sound.unlock();
  canvas.setPointerCapture(event.pointerId);
  const [x, y] = placeOf(event);
  const target = presses.size === 0 ? ui.hit(x, y) : undefined;
  stage.pointAt(x, y, true, target !== undefined);
  presses.set(event.pointerId, {
    x0: x,
    y0: y,
    x,
    y,
    travel: 0,
    target,
    carried: false,
  });
  if (target) {
    ui.press(target, x, y);
    if (target.kind === "slider") {
      slideTo(target, x);
    }
  }
  startPinch();
});

canvas.addEventListener("pointermove", (event) => {
  const [x, y] = placeOf(event);
  if (event.pointerType === "mouse") {
    stage.setLean((x / stage.width) * 2 - 1, (y / stage.height) * 2 - 1);
  }
  const press = presses.get(event.pointerId);
  if (presses.size < 2) {
    stage.pointAt(
      x,
      y,
      false,
      (press ? press.target : ui.hit(x, y)) !== undefined,
    );
  }
  if (!press) {
    canvas.style.cursor = ui.hit(x, y)
      ? "pointer"
      : inStage(x, y)
        ? "grab"
        : "default";
    return;
  }
  const [dx, dy] = [x - press.x, y - press.y];
  press.x = x;
  press.y = y;
  press.travel += Math.abs(dx) + Math.abs(dy);

  if (presses.size === 2) {
    setZoom(spanOf() / pinch);
  } else if (press.target) {
    if (press.target.kind === "slider") {
      slideTo(press.target, x);
    } else if (
      press.target.kind === "chip" &&
      lesson.carry &&
      (press.carried || Math.hypot(x - press.x0, y - press.y0) > 14)
    ) {
      press.carried = true;
      lesson.carry(press.target.id, x, y, ctx);
    }
  } else if (!lesson.drag?.(dx, dy, x, y, ctx)) {
    stage.yaw.target -= dx * 0.009;
    stage.pitch.target = Math.max(
      -1.2,
      Math.min(1.2, stage.pitch.target + dy * 0.007),
    );
    stage.hold = 2.5;
  }
});

function lift(event              ) {
  const press = presses.get(event.pointerId);
  presses.delete(event.pointerId);
  if (!press) {
    return;
  }
  startPinch();
  // A touch's pointerdown does not let a browser start sound, and its pointerup does
  sound.unlock();
  const [x, y] = placeOf(event);
  // A mouse stays over the page, and a finger is gone
  if (event.pointerType === "mouse") {
    stage.pointAt(x, y, false, ui.hit(x, y) !== undefined);
  } else if (presses.size === 0) {
    stage.pointerGone();
  }
  const done = event.type === "pointerup";
  if (press.target) {
    ui.release(press.target);
    const under = ui.hit(x, y);
    if (press.carried) {
      lesson.drop?.(press.target.id, x, y, ctx);
    } else if (
      done &&
      press.target.kind !== "slider" &&
      under?.kind === press.target.kind &&
      under.id === press.target.id
    ) {
      activate(press.target);
    }
  } else if (done && press.travel < 8) {
    if (!lesson.tap?.(x, y, ctx)) {
      stage.uiPool.ripple(x, -y, 0, 0.3);
      const at = stage.toWorld(x, y);
      stage.pool.ripple(at.x, at.y, at.z, 0.7);
    }
  } else if (
    done &&
    !inStage(press.x0, press.y0) &&
    Math.abs(x - press.x0) > 70 &&
    Math.abs(x - press.x0) > 2 * Math.abs(y - press.y0)
  ) {
    // A swipe across the text turns the page
    advance(x < press.x0 ? 1 : -1);
  }
}
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);
canvas.addEventListener(
  "pointerleave",
  () => presses.size === 0 && stage.pointerGone(),
);

canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    setZoom(stage.zoom.target * Math.exp(-event.deltaY * 0.0016));
  },
  { passive: false },
);

addEventListener("keydown", (event) => {
  // The hidden copy's slider takes its own keys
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
  if (
    event.key === "ArrowRight" ||
    event.key === "PageDown" ||
    ((event.key === " " || event.key === "Enter") && !onButton)
  ) {
    advance(1);
  } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
    advance(-1);
  } else if (lesson.textured && (event.key === "]" || event.key === "[")) {
    nextLook(event.key === "]" ? 1 : -1);
  } else if (lesson.key?.(event.key, ctx)) {
    refresh();
  } else if (/^[0-9]$/.test(event.key) && Number(event.key) < LESSONS.length) {
    go(Number(event.key));
  } else {
    return;
  }
  event.preventDefault();
});

// A phone's tilt leans the camera as the mouse does
addEventListener("deviceorientation", (event) => {
  if (stage.tier.phone && event.gamma !== null && event.beta !== null) {
    stage.setLean(
      Math.max(-1, Math.min(1, event.gamma / 25)),
      Math.max(-1, Math.min(1, (event.beta - 45) / 25)),
    );
  }
});

stage.onRatio = () => {
  stage.thin = 1;
  if (index >= 0) {
    ui.show(screen(), QUICK);
  }
};

let resized = 0;
addEventListener("resize", () => {
  clearTimeout(resized);
  resized = setTimeout(() => {
    stage.shrink = 1;
    stage.thin = 1;
    stage.resize();
    ui.show(screen(), QUICK);
  }, 60);
});

// ---- The loop ----

let last = performance.now();
let nextWave = 4;
let frames = 0;
let since = last;
let frameMs = 0;
// The longest frame since stats() was last called
let worstMs = 0;
// Opens the remixes on one, by its number from 1 in this visit's order or its name
function remixAt(which                 ) {
  go(LESSONS.length - 1);
  const name = showRemix(which, ctx);
  refresh();
  return name;
}
const handle = {
  ready: false,
  go,
  stats,
  stage,
  ui,
  lessons: LESSONS,
  looks: lookNames,
  look: setLook,
  remix: remixAt,
  base: (name        ) => setRemixBase(name, ctx),
};

function stats() {
  const worst = worstMs;
  worstMs = 0;
  return {
    backend: stage.webgpu ? "webgpu" : "webgl2",
    module: index,
    frameMs: Number(frameMs.toFixed(2)),
    worstMs: Number(worst.toFixed(1)),
    splats: stage.pool.count,
    uiSplats: stage.uiPool.count,
    method: stage.splats.method,
    pixelRatio: stage.pixelRatio,
  };
}

stage.renderer.setAnimationLoop((now        ) => {
  // The first frame's time can be before the page's own first reading of the clock
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.05));
  worstMs = Math.max(worstMs, now - last);
  last = now;
  ctx.time += dt;
  lesson.frame?.(dt, ctx);
  ui.frame(dt, ctx.time, !sound.muted);
  // Now and then a faint wave crosses the text, so it is never quite still
  if (ctx.time > nextWave) {
    nextWave = ctx.time + 5 + Math.random() * 4;
    stage.uiPool.ripple(
      Math.random() * stage.width,
      -Math.random() * stage.height,
      0,
      0.28,
    );
  }
  bursts.frame(ctx.time);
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

setLook(params.get("look") ?? undefined);
setRemixBase(params.get("base") ?? "ewa", ctx);
go(Number(params.get("module") ?? 0) || 0);
const asked = params.get("remix");
if (asked) {
  remixAt(/^\d+$/.test(asked) ? Number(asked) : asked);
}
Object.assign(window, { radixProjectionPrimer: handle });


//# sourceURL=examples/projection-primer/main.ts