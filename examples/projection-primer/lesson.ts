// What a lesson is, and what lessons share: the page's services, subjects kept between visits, and the camera's rest
import * as THREE from "three";
import type { Bursts, Sound } from "./fx.js";
import type { Rows } from "./glyphs.js";
import { LOOK_NAMES, lookOf } from "./looks.js";
import type { Element, ElementSpec, MorphStyle } from "./morph.js";
import { defineRemix, type Base, type Remix } from "./remixes.js";
import { reducedMotion } from "./spring.js";
import type { Stage } from "./stage.js";
import { galaxy, hsl, knot, rose } from "./subjects.js";
import type { ChipSpec, Screen, Ui } from "./ui.js";

export interface Context {
  stage: Stage;
  ui: Ui;
  bursts: Bursts;
  sound: Sound;
  // Seconds since the page started
  time: number;
  // Shows the lesson's screen again after its state changed
  refresh(): void;
  // Marks a lesson's point: a burst at a place of the screen, in the stage's units, and a sound
  aha(x?: number, y?: number): void;
  // Moves to another lesson
  go(index: number): void;
}

// A lesson's screen. Its heading, the label of the way on and whether it is laid out as the opening
// are the lesson's and the page's unless it names others.
export type LessonScreen = Pick<
  Screen,
  | "caption"
  | "code"
  | "chips"
  | "prompt"
  | "hint"
  | "extras"
  | "slider"
  | "codeSize"
  | "leastStage"
> & { heading?: string; next?: string; title?: boolean };

export interface Lesson {
  heading: string;
  hue: number;
  // Whether its subjects show looks, so the page offers to change them
  textured?: boolean;
  // Puts its subject on the stage and sets the projection. back is true when the reader came
  // from the lesson after, so a lesson of several steps opens on its last.
  enter(ctx: Context, back?: boolean): void;
  // Moves a step on or back within the lesson, for the page's way on and back. False when it has none left that way.
  step?(by: 1 | -1, ctx: Context): boolean;
  leave?(ctx: Context): void;
  screen(ctx: Context): LessonScreen;
  chip?(id: string, ctx: Context): void;
  frame?(dt: number, ctx: Context): void;
  // A tap on the stage, in its units. True when the lesson used it.
  tap?(x: number, y: number, ctx: Context): boolean;
  // A drag on the stage by (dx, dy). True when the lesson used it, else the camera turns.
  drag?(dx: number, dy: number, x: number, y: number, ctx: Context): boolean;
  // A chip dragged off its place to (x, y), and dropped there
  carry?(id: string, x: number, y: number, ctx: Context): void;
  drop?(id: string, x: number, y: number, ctx: Context): void;
  // The slider dragged to a value of 0 to 1
  slide?(id: string, value: number, ctx: Context): void;
  // A key. True when the lesson used it.
  key?(key: string, ctx: Context): boolean;
}

// A slider's value, 0 to 1, which moves by itself until someone drags it: back and forth,
// or resting full, then filling up from empty, over and over
export class Dial {
  value: number;
  auto = true;
  private clock = 0;
  private readonly period: number;
  private readonly fills: boolean;

  constructor(period: number, fills = false) {
    this.period = period;
    this.fills = fills;
    this.value = fills ? 1 : 0.5;
  }

  // Starts its own motion over, if it still moves by itself
  restart() {
    this.clock = 0;
  }

  step(dt: number) {
    if (!this.auto || reducedMotion) {
      return;
    }
    this.clock += dt;
    const phase = (this.clock / this.period) % 1;
    const filled = Math.max(0, Math.min(1, (phase - 0.2) / 0.6));
    this.value = this.fills
      ? phase < 0.2
        ? 1
        : filled * filled * (3 - 2 * filled)
      : 0.5 - 0.5 * Math.cos(phase * 2 * Math.PI);
  }

  set(value: number) {
    this.auto = false;
    this.value = Math.max(0, Math.min(1, value));
  }
}

const above = new THREE.Vector3();
const spot = new THREE.Vector3();

// Where a label goes on the screen for something at a point of the stage: a reach over it, or under it when negative
export function labelAt(stage: Stage, point: THREE.Vector3, reach: number) {
  above
    .setFromMatrixColumn(stage.camera.matrixWorld, 1)
    .multiplyScalar(reach)
    .add(point);
  stage.toScreen(above, spot);
  return { x: spot.x, y: spot.y - 14 * Math.sign(reach) };
}

// The looks of a lesson's subjects: each its own until a chip deals every one another, named beside it for a while
export class LookDeal {
  static readonly chip: ChipSpec = {
    id: "looks",
    label: "new materials",
    name: "Another material for every object",
    action: true,
  };
  names: string[];
  // Seconds since the last deal, while its labels show
  private shown?: number;

  constructor(own: string[]) {
    this.names = [...own];
  }

  // Another look for every subject, no two the same
  deal(ctx: Context) {
    const free = LOOK_NAMES.filter((name) => !this.names.includes(name));
    this.names = this.names.map(
      () => free.splice(Math.floor(Math.random() * free.length), 1)[0],
    );
    this.shown = 0;
    ctx.stage.look = undefined;
    ctx.sound.tap();
  }

  // The names as labels while they show, each where at() has its subject's on the screen
  labels(
    ui: Ui,
    at: (index: number) => { x: number; y: number },
    color: string,
  ): ElementSpec[] {
    if (this.shown === undefined) {
      return [];
    }
    return this.names.map((name, i) => {
      const { x, y } = at(i);
      return ui.place(`look:${i}`, ui.tile(name, color), x, y, {
        from: { scale: 0.3 },
      });
    });
  }

  // Keeps the labels by their subjects, inside the stage, and takes them away after a while
  frame(
    dt: number,
    { stage, refresh }: Context,
    at: (index: number) => { x: number; y: number },
  ) {
    if (this.shown === undefined) {
      return;
    }
    this.shown += dt;
    const fading = this.shown > 2.4;
    const { x: left, w } = stage.rect;
    this.names.forEach((_, i) => {
      const label = stage.uiPool.element(`look:${i}`);
      if (label) {
        const { x, y } = at(i);
        label.x.target = Math.max(
          left + label.width / 2,
          Math.min(left + w - label.width / 2, x),
        );
        label.y.target = -y;
        label.opacity.target = fading ? 0 : 1;
      }
    });
    if (this.shown > 3) {
      this.shown = undefined;
      refresh();
    }
  }
}

// Subjects are made on first use and kept, so a lesson finds the same rows again and its splats stay
const made = new Map<string, Rows>();
export function subject(key: string, make: () => Rows) {
  let rows = made.get(key);
  if (!rows) {
    rows = make();
    made.set(key, rows);
  }
  return rows;
}

// A change of subject
export const FLIGHT: MorphStyle = {
  duration: 0.75,
  spread: 0.45,
  delay: "radial",
  curl: 0.5,
  lift: 0.25,
  swell: 0.3,
  flash: 0.35,
};

export const theRose = (stage: Stage) =>
  subject("rose", () => rose(Math.round(stage.tier.splats * 0.9), 335));
// The rose in splats large enough to tell apart up close, for the lessons on a definition's fields
export const coarseRose = (stage: Stage) =>
  subject("rose-coarse", () => rose(stage.tier.phone ? 16000 : 30000, 335));
// A knot of one smooth surface in one color, on which light from a splat's facing shows
export const plainKnot = (stage: Stage) =>
  subject("knot-plain", () => {
    const count = stage.tier.phone ? 16000 : 30000;
    const tone = hsl(18, 0.85, 0.6);
    return knot(count, 0.95, 0.17, () => ({
      size: 1.1 * Math.sqrt(10.5 / count),
      color: tone,
      opacity: 1,
    }));
  });
// The rose in few large splats, on which a splat's shape shows
export const confetti = () => subject("confetti", () => rose(2000, 28, 0.8));

// Where the camera rests in a lesson. A front view turns it the short way back to where it started.
export function view(
  stage: Stage,
  { spin = 0.14, pitch = 0.16, zoom = 1, front = false } = {},
) {
  stage.spin = spin;
  stage.pitch.target = pitch;
  stage.zoom.target = zoom;
  if (front) {
    stage.yaw.target =
      Math.round(stage.yaw.value / (2 * Math.PI)) * 2 * Math.PI;
  }
}

// Puts a remix on the stage as the element "remix": its projection over a base, its splats, its view, hue
// and backdrop. Returns the error when its source fails.
export function stageRemix(
  stage: Stage,
  remix: Remix,
  base: Base,
  style = FLIGHT,
) {
  let failed = "";
  try {
    stage.splats.method = defineRemix(remix, base);
  } catch (error) {
    failed = String(error);
    console.error(`remix ${remix.name}:`, error);
  }
  const detail = stage.tier.phone ? 0.5 : 1;
  stage.pool.morphTo(
    [
      {
        key: "remix",
        rows: subject(`remix:${remix.name}`, () => remix.subject(detail)),
        scale: remix.scale,
        breath: 0.003,
      },
    ],
    style,
  );
  view(stage, { spin: 0.2, pitch: 0.2, ...remix.view });
  stage.setHue(remix.hue ?? 285);
  stage.backdrop = remix.backdrop;
  return failed;
}

// Puts the galaxy on the stage as the element "galaxy", drawn by ewa
export function stageGalaxy(stage: Stage, hue: number, style = FLIGHT) {
  stage.splats.method = "ewa";
  stage.pool.morphTo(
    [
      {
        key: "galaxy",
        rows: subject("galaxy", () =>
          galaxy(Math.round(stage.tier.splats * 0.4), 265),
        ),
        breath: 0.003,
      },
    ],
    style,
  );
  view(stage, { spin: 0.2, pitch: 0.5 });
  stage.setHue(hue);
  stage.backdrop = undefined;
}

// Gives the galaxy on the stage its look, every frame, since a flight drops it
export function lightGalaxy(stage: Stage) {
  const stars = stage.pool.element("galaxy");
  if (stars) {
    stars.look = lookOf("glimmer");
  }
}

// Gives the remix on the stage its look, every frame, since a flight drops it
export function lightRemix(stage: Stage, remix: Remix) {
  const el = stage.pool.element("remix");
  if (el) {
    el.look = remix.look ? stage.lookId(remix.look) : 0;
  }
}

const center = new THREE.Vector3();
const rim = new THREE.Vector3();
const at = new THREE.Vector3();
const edge = new THREE.Vector3();

// The element under a place of the screen, each taken as a ball of a radius about its place
export function pick(
  stage: Stage,
  elements: (Element | undefined)[],
  radius: number,
  x: number,
  y: number,
  placeOf?: (el: Element, out: THREE.Vector3) => THREE.Vector3,
) {
  let best: Element | undefined;
  let nearest = Infinity;
  for (const el of elements) {
    if (!el) {
      continue;
    }
    center.set(el.x.value, el.y.value, el.z.value);
    placeOf?.(el, center);
    rim
      .setFromMatrixColumn(stage.camera.matrixWorld, 0)
      .multiplyScalar(radius)
      .add(center);
    stage.toScreen(center, at);
    stage.toScreen(rim, edge);
    const reach = Math.hypot(edge.x - at.x, edge.y - at.y) + 10;
    const distance = Math.hypot(x - at.x, y - at.y);
    if (distance < reach && distance < nearest) {
      nearest = distance;
      best = el;
    }
  }
  return best;
}
