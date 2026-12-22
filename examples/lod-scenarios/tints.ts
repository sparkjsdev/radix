// Debug colors: modifiers of instances that can tint each splat by where it comes from (its pool page, or one color for a tree or a selector)
// or by its size, as the page's one tint uniform says
import {
  TSL,
  type SplatModifier,
  type SplatNode,
  type TslNode,
} from "@sparkjsdev/radix";

const {
  abs,
  clamp,
  float,
  fract,
  log2,
  max,
  mix,
  select,
  uint,
  uniform,
  vec3,
} = TSL;

export const TINTS = ["off", "pages", "size"] as const;
export type Tint = (typeof TINTS)[number];

// A tint's place in TINTS. One uniform for every modifier, so a new tint
// shows in the next frame: it compiles nothing and needs no new cut.
const tint = uniform(0);

export const setTint = (to: Tint) => (tint.value = TINTS.indexOf(to));

const hueColor = (hue: TslNode) =>
  clamp(
    abs(
      fract(vec3(hue, hue, hue).add(vec3(0, 2 / 3, 1 / 3)))
        .mul(6)
        .sub(3),
    ).sub(1),
    0,
    1,
  );

// A page's hue, by the golden ratio so neighbors differ
const pageColor = (splat: SplatNode) => {
  const page = float(uint(splat.get("index").shiftRight(uint(16))));
  return hueColor(fract(page.mul(0.61803398875)));
};

// A splat's longest scale in its tree's units: blue at 1/128 and below,
// through green, to red at 1/4 and above
const sizeColor = (splat: SplatNode) => {
  const scales = splat.get("scales");
  const size = max(max(scales.x, scales.y), scales.z);
  const coarse = clamp(log2(size).add(7).div(5), 0, 1);
  return hueColor(
    float(1)
      .sub(coarse)
      .mul(2 / 3),
  );
};

const made = new Map<string, SplatModifier[]>();

// The modifiers whose "pages" tint is the pool page or one color, made once for each
export function tintsOf(
  from: "page" | readonly [number, number, number],
): SplatModifier[] {
  const key = String(from);
  let modifiers = made.get(key);
  if (!modifiers) {
    modifiers = [
      (splat) => {
        const out = splat.toVar();
        const bySize = tint.equal(2);
        const color = select(
          bySize,
          sizeColor(splat),
          from === "page" ? pageColor(splat) : vec3(...from),
        );
        const amount = select(tint.equal(0), 0, select(bySize, 0.65, 0.4));
        out.get("rgb").assign(mix(splat.get("rgb"), color, amount) as never);
        return out;
      },
    ];
    made.set(key, modifiers);
  }
  return modifiers;
}
