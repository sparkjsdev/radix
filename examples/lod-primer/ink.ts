// The sheet's colors, and the projection that draws the flat layer: text and
// cards as one splat per raster pixel, and the instruments' boxes, discs and rings
import { SplatProjection, TSL } from "@sparkjsdev/radix";

const { abs, clamp, float, fwidth, length, max, min, pow, select, uint } = TSL;

export type Rgb = [number, number, number];

export const hex = (color: string): Rgb => [
  parseInt(color.slice(1, 3), 16) / 255,
  parseInt(color.slice(3, 5), 16) / 255,
  parseInt(color.slice(5, 7), 16) / 255,
];

// A drafting sheet: blue-grey paper, a fine grid, and line work in pale ink
export const INK = {
  paper: "#1a2530",
  grid: "#223242",
  gridBold: "#2b3f53",
  card: "#111a23",
  text: "#e6edf3",
  dim: "#a3b4c3",
  faint: "#6f8497",
};

// One color for each part of the add-on, the same in tiles, arrows, tints and gauges
export const PART = {
  tree: "#f2b33d",
  selector: "#b69cff",
  pager: "#3fd0c0",
  source: "#ff8a73",
  renderer: "#f4f7fa",
} as const;
export type Part = keyof typeof PART;

// A color for each level of a tree, from its leaves to its root, in hues far
// enough apart that two levels next to each other can be told apart
export const LEVEL_STOPS: Rgb[] = [
  hex("#8fd6ff"),
  hex("#5fe3b0"),
  hex("#c9e94f"),
  hex("#ffc247"),
  hex("#ff7a59"),
  hex("#e75aa8"),
];

// The ramp at a share of the way from the leaves (0) to the root (1)
export function levelColor(share: number): Rgb {
  const at = Math.max(0, Math.min(1, share)) * (LEVEL_STOPS.length - 1);
  const i = Math.min(LEVEL_STOPS.length - 2, Math.floor(at));
  const [a, b] = [LEVEL_STOPS[i], LEVEL_STOPS[i + 1]];
  const t = at - i;
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

// What a flat splat draws as, which its generator gives as the splat's index.
// A ring's index is RING plus 64 times the share of its radius that is hollow.
export const SHAPE = { raster: 0, box: 1, disc: 2, ring: 64 } as const;
// Where a box, a disc or a ring ends, in the splat's standard deviations
export const EDGE = 1.6;

const ewa = SplatProjection.get("ewa");

// 1 inside an edge and 0 outside, over the pixel the edge crosses
const inside = (distance: ReturnType<typeof float>) =>
  clamp(distance.div(max(fwidth(distance), 1e-5)).add(0.5), 0, 1);

// A raster's splat is a tent a pixel wide, as 1 - (1 - opacity)^tent, so
// overlapping splats blend "over" to the bilinear raster. The other shapes
// have hard edges, each softened over one pixel.
SplatProjection.define("lod-primer-ink", {
  extends: "ewa",
  headWords: ewa.headWords + 1,
  varyings: { shape: "uint" },
  project(ctx) {
    const base = ewa.project(ctx);
    return { ...base, head: [...base.head, ctx.splat.splat.get("index")] };
  },
  vertex: {
    quadSize: (ctx) => ({
      ...SplatProjection.fixedQuadSize(ctx),
      cutoffStdDev: float(2),
    }),
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      ctx.out.get("shape").assign(ctx.head[ewa.headWords]);
    },
  },
  fragment: {
    alpha: ({ varyings: v }) => {
      const reach = abs(v.uv).toVar();
      const opacity = min(v.opacity, 1).toVar();
      const tent = max(float(1).sub(reach.x.mul(0.5)), 0).mul(
        max(float(1).sub(reach.y.mul(0.5)), 0),
      );
      const raster = float(1).sub(pow(float(1).sub(opacity.mul(0.98)), tent));
      const box = inside(float(EDGE).sub(reach.x)).mul(
        inside(float(EDGE).sub(reach.y)),
      );
      const radius = length(v.uv).toVar();
      const disc = inside(float(EDGE).sub(radius)).toVar();
      const hollow = float(v.shape.sub(uint(SHAPE.ring)))
        .div(64)
        .mul(EDGE);
      const ring = disc.mul(inside(radius.sub(hollow)));
      const shaped = select(
        v.shape.equal(uint(SHAPE.box)),
        box,
        select(v.shape.equal(uint(SHAPE.disc)), disc, ring),
      );
      return select(
        v.shape.equal(uint(SHAPE.raster)),
        raster,
        opacity.mul(shaped),
      );
    },
  },
});
