// A remix: a projection as the source the page shows, which is also the code it
// runs, and what that projection is drawn on. A source is the definition passed to
// SplatProjection.define, and may use anything of TSL, SplatProjection and THREE.
// All extend ewa without a project of their own, so they share its programs and a
// change of remix compiles only the draw; the page can swap ewa for another base.
// remixes/ holds the lists.
import * as THREE from "three";
import { SplatProjection, TSL } from "@sparkjsdev/radix";
import type { Rows } from "./glyphs.js";
import {
  knot,
  rose,
  shell,
  sphere,
  torus,
  vase,
  type Rgb,
} from "./subjects.js";

export interface Remix {
  name: string;
  // What it does, in a sentence
  note: string;
  source: string;
  // The splats it is drawn on, with detail 1 on a desktop and less on a phone
  subject: (detail: number) => Rows;
  scale?: number;
  // A look of looks.ts on the splats
  look?: string;
  view?: { spin?: number; pitch?: number; zoom?: number };
  // The stage's hue, and a background in place of its dark one: hue, saturation, lightness
  hue?: number;
  backdrop?: [number, number, number];
}

export const vary = (amount: number) => (Math.random() - 0.5) * amount;
// A splat's size that covers a surface of an area with a count of splats
export const cover = (area: number, count: number) =>
  1.1 * Math.sqrt(area / count);
export type Tone = (u: number, v: number) => Rgb;

// Surfaces of many small splats, which a look lights
export const ball = (tone: Tone) => (detail: number) => {
  const count = Math.round(30000 * detail);
  return sphere(count, 0.82, (u, v) => ({
    size: cover(8.45, count),
    color: tone(u, v),
    opacity: 1,
  }));
};
export const ring = (tone: Tone) => (detail: number) => {
  const count = Math.round(28000 * detail);
  return torus(count, 0.62, 0.27, false, (u, v) => ({
    size: cover(6.6, count),
    color: tone(u, v),
    opacity: 1,
  }));
};
export const curl = (tone: Tone) => (detail: number) => {
  const count = Math.round(26000 * detail);
  return shell(count, (u, v) => ({
    size: cover(1.45, count) * (0.6 + 0.6 * u),
    color: tone(u, v),
    opacity: 1,
  }));
};
export const tangle = (tone: Tone) => (detail: number) => {
  const count = Math.round(30000 * detail);
  return knot(count, 0.95, 0.17, (u, v) => ({
    size: cover(10.5, count),
    color: tone(u, v),
    opacity: 1,
  }));
};
export const urn = (tone: Tone) => (detail: number) => {
  const count = Math.round(30000 * detail);
  return vase(
    count,
    (u, v) => ({ size: cover(5.6, count), color: tone(u, v), opacity: 1 }),
    53,
    false,
  );
};
export const bloom =
  (hue: number, count: number, size = 1) =>
  (detail: number) =>
    rose(Math.round(count * detail), hue, size / Math.sqrt(detail));

// The same splats as balls: as thick as they are wide, so they are round from any side
export function round(rows: Rows) {
  for (let o = 0; o < rows.count * 4; o += 4) {
    rows.shape[o + 1] =
      ((rows.shape[o + 1] & 0xffff0000) | (rows.shape[o] & 0xffff)) >>> 0;
  }
  return rows;
}

// The first lines of a fragment stage whose shapes are upright: ewa's quad lies along the projected
// ellipse's axes, so its place is turned to the screen's
export const upright = (
  what: string,
) => `    // q is the quad's place along the screen's axes, so
    // ${what} are upright
    const p = v.uv.div(v.cutoff);
    const q = vec2(dot(p, dFdx(p)), dot(p, dFdy(p)))
      .div(length(dFdx(p)));`;

// The first lines of a placeCorner that moves quads: the base's center part gives the quad's middle
// in view space, and the base places the corner. moved is the last lines, with the move as a vec3 in view space.
export const MID = `      // mid: the quad's middle in view space, x right, y up
      const base = SplatProjection.get("ewa").vertex;
      const mid = base.center(ctx).toVar();
      base.placeCorner(ctx);
      const at = ctx.out.get("position");`;
export const moved = (by: string) => `      at.assign(at.add(
        cameraProjectionMatrix.mul(vec4(${by}, 0))));`;

// The first lines of a placeCorner that makes its own quads around the middle the base places, and
// the last, with a corner's place from the middle as a vec3 in view space
export const QUAD = `      // The base places the quad's middle, this its corners
      const base = SplatProjection.get("ewa").vertex;
      base.placeCorner({ ...ctx, corner: vec2(0) });
      const at = ctx.out.get("position");
      const c = ctx.corner;`;
export const put = (
  by: string,
) => `      ctx.out.get("uv").assign(c.mul(ctx.cutoffStdDev));
      at.assign(at.add(
        cameraProjectionMatrix.mul(vec4(${by}, 0))));`;

// A number of the splat's own in a placeCorner that has the base, 0 to 1, from its color
export const OWN_HERE = `const own = fract(
        dot(base.decode(ctx).rgb, vec3(91, 57, 23)));`;

export const ADD = `  material(m) {
    m.blendDst = m.blendDstAlpha = THREE.OneFactor;
  },`;

export function any<T>(choices: readonly T[]) {
  return choices[Math.floor(Math.random() * choices.length)];
}

export function shuffled<T>(list: readonly T[]) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// The projections a remix can extend: ewa and raygs turn a splat's quad with the view,
// and fixed (projections.ts) keeps it on the splat's axes. Every source names ewa, and
// the page swaps in the one chosen here.
export const BASES = ["ewa", "raygs", "fixed"] as const;
export type Base = (typeof BASES)[number];
export const based: { base: Base } = { base: "ewa" };

// A remix's source over a base
export const sourceOver = (remix: Remix, base: Base) =>
  remix.source.split('"ewa"').join(`"${base}"`);

const SCOPE: Record<string, unknown> = { SplatProjection, THREE };
const defined = new Set<string>();

// A source as the definition it is
function evaluate(source: string) {
  // The names of TSL the source uses are its function's parameters
  const nodes = Object.keys(TSL).filter(
    (each) =>
      /^[A-Za-z_$][\w$]*$/.test(each) &&
      new RegExp(`\\b${each}\\b`).test(source),
  ) as (keyof typeof TSL)[];
  const make = new Function(
    ...Object.keys(SCOPE),
    ...nodes,
    `"use strict"; return (${source});`,
  );
  return make(
    ...Object.values(SCOPE),
    ...nodes.map((each) => TSL[each]),
  ) as Record<string, unknown>;
}

const fields = new Map<string, string>();

// The fields a remix's definition sets over its base, as text: a stage's parts by name, or the stage where it is a function
export function fieldsOf(remix: Remix) {
  let text = fields.get(remix.name);
  if (text === undefined) {
    const names = Object.entries(evaluate(remix.source)).flatMap(
      ([key, value]) =>
        key === "extends"
          ? []
          : (key === "vertex" || key === "fragment") &&
              typeof value === "object" &&
              value
            ? Object.keys(value)
            : [key],
    );
    const marked = names.map((name) => `\`${name}\``);
    text =
      marked.length > 1
        ? `${marked.slice(0, -1).join(", ")} and ${marked.at(-1)}`
        : (marked[0] ?? "nothing");
    fields.set(remix.name, text);
  }
  return text;
}

// Registers a remix's projection over a base, from its source, and returns the projection's name
export function defineRemix(remix: Remix, base: Base = "ewa") {
  const name = `remix-${remix.name}${base === "ewa" ? "" : `-${base}`}`;
  if (!defined.has(name)) {
    SplatProjection.define(name, evaluate(sourceOver(remix, base)));
    defined.add(name);
  }
  return name;
}
