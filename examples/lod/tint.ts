// Debug colors: a modifier that tints each splat by the pool page it is drawn
// from or by its size, as one uniform says
import { TSL, type SplatNode, type TslNode } from "@sparkjsdev/radix";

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

// A tint's place in TINTS, as a uniform, so a tint shows
// in the next frame: it compiles nothing and needs no new cut.
const tint = uniform(0);
// World units per unit of the file, so sizes are colored as they are placed
const unit = uniform(1);

export function setTint(to: Tint, scale: number) {
  tint.value = TINTS.indexOf(to);
  unit.value = scale;
}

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

// A splat's longest scale in world units: blue at 1/128 and below, through
// green, to red at 1/4 and above
const sizeColor = (splat: SplatNode) => {
  const scales = splat.get("scales");
  const size = max(max(scales.x, scales.y), scales.z).mul(unit);
  const coarse = clamp(log2(size).add(7).div(5), 0, 1);
  return hueColor(
    float(1)
      .sub(coarse)
      .mul(2 / 3),
  );
};

export const tintModifier = (splat: SplatNode): SplatNode => {
  const out = splat.toVar();
  const bySize = tint.equal(2);
  const color = select(bySize, sizeColor(splat), pageColor(splat));
  const amount = select(tint.equal(0), 0, select(bySize, 0.65, 0.4));
  out.get("rgb").assign(mix(splat.get("rgb"), color, amount) as never);
  return out;
};
