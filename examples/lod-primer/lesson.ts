// What a lesson is, and what lessons share: the page's services, a lesson's
// parts, a streamed world set up for the camera, and a value that moves by
// itself until it is set
import * as THREE from "three";
import { RadSource } from "@sparkjsdev/radix/addons/spark-lod";
import { STYLE } from "./discs.js";
import type { Net } from "./net.js";
import { Session, look, type SessionOptions } from "./session.js";
import type { Sound } from "./sound.js";
import { reducedMotion } from "./spring.js";
import type { Pose, Stage } from "./stage.js";
import type { Screen, Ui } from "./ui.js";
import type { World } from "./worlds.js";

export interface Context {
  stage: Stage;
  ui: Ui;
  sound: Sound;
  net: Net;
  params: URLSearchParams;
  // Seconds since the page started
  time: number;
  // Shows the lesson's screen again after its state changed
  refresh(): void;
  // Moves to another lesson
  go(index: number): void;
  // Reports an error the page cannot go on from, such as a file that does not load
  fail(error: unknown): void;
}

// A lesson's screen. Its heading, the label of the way on and whether it is laid out as the opening
// are the lesson's and the page's unless it names others.
export type LessonScreen = Pick<
  Screen,
  | "caption"
  | "code"
  | "codeLit"
  | "chips"
  | "hint"
  | "note"
  | "sliders"
  | "gauges"
  | "main"
  | "inset"
  | "views"
  | "band"
  | "bandShare"
  | "codeSize"
  | "extras"
> & { heading?: string; next?: string; title?: boolean };

export interface Lesson {
  heading: string;
  // Its parts, which the way on and back walks before it leaves the lesson
  parts?: Parts;
  // Puts its world on the stage. back is true when the reader came from the lesson after,
  // so a lesson of several parts opens on its last.
  enter(ctx: Context, back?: boolean): void;
  // Called after the way on or back moved to another of its parts
  turned?(ctx: Context): void;
  leave?(ctx: Context): void;
  // Loads what the lesson shows ahead of a visit, and keeps it for every visit after. The
  // page calls it once it is up, one lesson's after another's.
  preload?(ctx: Context): Promise<unknown>;
  screen(ctx: Context): LessonScreen;
  // Whose world the lesson's views draw now, for a world that is not made in the page
  credit?(): string | undefined;
  chip?(id: string, ctx: Context): void;
  // Runs every frame before the stage's own, so it may draw shapes with the stage's dots
  frame?(dt: number, ctx: Context): void;
  // A tap on a view or the band, in the stage's units. True when the lesson used it.
  tap?(x: number, y: number, ctx: Context): boolean;
  // A press on something of the lesson's own to drag, and each place it is dragged to. True when the lesson took it.
  grab?(x: number, y: number, ctx: Context): boolean;
  // A slider moved to a value of 0 to 1
  slide?(id: string, value: number, ctx: Context): void;
  // A handle of a foveation cone dragged to a full width in degrees
  cone?(id: "cone0" | "cone1", degrees: number, ctx: Context): void;
  // What the lesson still waits for before it shows what it teaches, or nothing once it does
  waiting(): string | undefined;
}

// The parts of a lesson: which one shows, and the way through them
export class Parts {
  readonly count: number;
  at = 0;

  constructor(count: number) {
    this.count = count;
  }

  // The first part, or the last for a reader who came back from the lesson after
  enter(back = false) {
    this.at = back ? this.count - 1 : 0;
  }

  // A step on or back. False at either end.
  step(by: 1 | -1) {
    const to = this.at + by;
    if (to < 0 || to >= this.count) {
      return false;
    }
    this.at = to;
    return true;
  }
}

// A value from 0 to 1 that moves by itself until someone sets it: back and forth
export class Dial {
  value: number;
  auto = true;
  private clock = 0;
  private readonly period: number;

  constructor(period: number, value = 0) {
    this.period = period;
    this.value = value;
  }

  // Starts its own motion over
  restart(value = 0) {
    this.clock = 0;
    this.value = value;
    this.auto = true;
  }

  step(dt: number) {
    if (!this.auto || reducedMotion) {
      return;
    }
    this.clock += dt;
    // Rests at either end for a sixth of the period
    const phase = (this.clock / this.period) % 1;
    const there = Math.max(0, Math.min(1, ((phase * 2) % 1) / 0.67));
    const eased = there * there * (3 - 2 * there);
    this.value = phase < 0.5 ? eased : 1 - eased;
  }

  set(value: number) {
    this.auto = false;
    this.value = Math.max(0, Math.min(1, value));
  }
}

// A camera's walk that only looks around from where a world starts, since a walk through a scan would cross its walls
export const lookAround =
  (start: Pose, sweep = 1.2, seconds = 22) =>
  (time: number): Pose => ({
    ...start,
    yaw: start.yaw + sweep * Math.sin((time * 2 * Math.PI) / seconds),
    pitch:
      start.pitch + 0.08 * Math.sin((time * 2 * Math.PI) / (seconds * 0.6)),
  });

// A camera's walk through places in a loop, looking where it goes, a lap in so many seconds
export function tour(places: [number, number, number][], seconds: number) {
  const count = places.length;
  // A Catmull-Rom curve through the places
  const at = (lap: number) => {
    const along = (((lap % 1) + 1) % 1) * count;
    const i = Math.floor(along);
    const t = along - i;
    const [a, b, c, d] = [-1, 0, 1, 2].map(
      (step) => places[(i + step + count) % count],
    );
    return [0, 1, 2].map(
      (axis) =>
        0.5 *
        (2 * b[axis] +
          (c[axis] - a[axis]) * t +
          (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
          (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t),
    );
  };
  return (time: number): Pose => {
    const [x, y, z] = at(time / seconds);
    const [nx, , nz] = at(time / seconds + 0.02);
    return { x, y, z, yaw: Math.atan2(x - nx, z - nz), pitch: 0 };
  };
}

// Sets the overview to its defaults: what it tints by, and nothing cut away
export function plainLook() {
  look.tint.value = 1;
  look.by = "size";
  look.style = STYLE.disc;
  look.most.value = 1e9;
  look.reach.value = 1e9;
  look.plane.value.set(0, 1, 0, 1e9);
}

// Sets the camera and the overview for a world: where the camera starts, how much the overview shows and how it tints
export function stand(stage: Stage, world: World, span = world.span) {
  const { viewer, plan } = stage;
  viewer.place(world.start);
  viewer.walk = world.tour
    ? tour(world.tour, world.tour.length * 9)
    : lookAround(world.start);
  viewer.speed = Math.max(0.6, world.span * 0.12);
  plan.follow = viewer;
  plan.held = false;
  plan.drift = 0;
  plan.x.set(world.start.x);
  plan.y.set(world.start.y);
  plan.z.set(world.start.z);
  plan.span.set(span);
  plan.yaw.set(world.start.yaw + 0.5);
  plan.tilt.set(0.95);
  stage.marks = { reach: span * 0.55 };
  stage.cutAbove = world.cut;
  plainLook();
  // The tree's own units
  look.fine.value = Math.log2(world.sizes[0] / world.scale);
  look.coarse.value = Math.log2(world.sizes[1] / world.scale);
  look.most.value = (span * 0.3) / world.scale;
}

// A world's place: its file's rotation, size and position
export const placeOf = (world: World) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(...world.position),
    new THREE.Quaternion(...world.quaternion).normalize(),
    new THREE.Vector3().setScalar(world.scale),
  );

// A session that streams a world through the page's slowed network, with the world where its file says
export async function stream(
  ctx: Context,
  world: World,
  options: Omit<SessionOptions, "onError">,
) {
  const session = new Session(ctx.stage, ctx.sound, {
    ...options,
    onError: ctx.fail,
  });
  // No chunk cache: a chunk that comes back is fetched again through the slowed network, to be watched again
  const source = await RadSource.open(ctx.net.fetcher(world.url)).catch(
    (error: unknown) => {
      session.dispose();
      throw error;
    },
  );
  session.sources.push(source);
  session.add(session.selector.addTree(source), {
    matrixWorld: placeOf(world),
  });
  return { session, source };
}
