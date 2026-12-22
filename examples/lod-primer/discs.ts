// The projection of the worlds: Gaussians for the camera, and on the overview
// each splat as a flat disc with a rim, or as a ring, so that single splats
// can be told apart, and one of them picked out
import { SplatProjection, TSL } from "@sparkjsdev/radix";

const {
  clamp,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  select,
  smoothstep,
  uint,
  vec3,
} = TSL;

// How a splat of the world draws, which its generator gives as the splat's index: a ring's
// line is thin, or bold, and a picked splat is a disc inside a bold white line
export const STYLE = {
  gaussian: 0,
  disc: 1,
  ring: 2,
  bold: 3,
  picked: 4,
} as const;

// Where a disc ends, in the splat's standard deviations
const EDGE = 1.2;

const ewa = SplatProjection.get("ewa");

// The distance from the center in standard deviations, and one pixel in the same unit
const reach = (uv: Parameters<typeof length>[0]) => {
  const d = length(uv).toVar();
  return { d, pixel: max(fwidth(d), 1e-5).toVar() };
};

// How much of a pixel is on a line of some pixels' width along the inside of a disc's edge
const onLine = (
  { d, pixel }: ReturnType<typeof reach>,
  width: Parameters<typeof float>[0],
) =>
  clamp(
    d
      .sub(float(EDGE).sub(pixel.mul(width)))
      .div(pixel)
      .add(0.5),
    0,
    1,
  );

SplatProjection.define("lod-primer-world", {
  extends: "ewa",
  headWords: ewa.headWords + 1,
  varyings: { style: "uint" },
  project(ctx) {
    const base = ewa.project(ctx);
    return { ...base, head: [...base.head, ctx.splat.splat.get("index")] };
  },
  vertex: {
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      ctx.out.get("style").assign(ctx.head[ewa.headWords]);
    },
  },
  fragment: {
    alpha: ({ varyings: v, params }) => {
      const at = reach(v.uv);
      const { d, pixel } = at;
      const inside = clamp(float(EDGE).sub(d).div(pixel).add(0.5), 0, 1);
      // A splat that is nearly clear stays nearly clear as a disc
      const disc = inside.mul(min(min(v.opacity, 1).mul(3), 0.95));
      const bold = v.style.greaterThanEqual(uint(STYLE.bold));
      const ring = inside.mul(onLine(at, select(bold, 5, 2.2))).mul(0.95);
      const gaussian = select(
        d.greaterThan(v.cutoff),
        0,
        SplatProjection.fragmentAlpha(d.mul(d), v.opacity, params.falloff),
      );
      return select(
        v.style.equal(uint(STYLE.gaussian)),
        gaussian,
        select(
          v.style.equal(uint(STYLE.disc)),
          disc,
          select(v.style.equal(uint(STYLE.picked)), max(disc, ring), ring),
        ),
      );
    },
    // A disc's rim is dark, where the disc is large enough on screen to show one, and a picked one's is white
    color: ({ varyings: v, rgb, alpha }) => {
      const at = reach(v.uv);
      const rim = onLine(at, 1.6).mul(
        smoothstep(3, 7, float(EDGE).div(at.pixel)),
      );
      return {
        rgb: select(
          v.style.equal(uint(STYLE.disc)),
          mix(rgb, rgb.mul(0.3), rim),
          select(
            v.style.equal(uint(STYLE.picked)),
            mix(rgb, vec3(1), onLine(at, 5)),
            rgb,
          ),
        ),
        alpha,
      };
    },
  },
});
