// Lesson 3: the parts of the vertex stage one at a time over ewa (decode, quadSize, placeCorner,
// and center, which placeCorner calls), each with a value on a slider
import { parts } from "../projections.js";
import { fieldsLesson } from "./fields.js";

export const vertexParts = fieldsLesson({
  heading: "Parts of the vertex stage",
  hue: 285,
  method: "primer-parts",
  fields: {
    decode: {
      caption:
        "The vertex stage runs three parts in order: `decode`, `quadSize`, `placeCorner`. A fourth, `center`, is theirs to call. `decode` unpacks the words into a color and an opacity, and decides whether the splat is drawn. Here it calls the `ewa` version, then hides a random share of the splats.",
      code: 'const ewa = SplatProjection.get("ewa");\nvertex: { decode(ctx) {\n  const d = ewa.vertex.decode(ctx);\n  return { ...d, visible: d.visible\n    .and(random(d.rgb).lessThan(share)) }; } }',
      slider: "splats drawn",
      period: 6,
    },
    quadSize: {
      caption:
        "`quadSize` sets how far the quad extends from the splat's center, in standard deviations. A Gaussian has no edge, so the quad has to cut it off somewhere. With a small quad, the cut is visible.",
      code: "vertex: { quadSize: (ctx) => ({\n  ...SplatProjection.gaussianQuadSize(ctx),\n  cutoffStdDev: size }) }",
      slider: "quad size",
      period: 4,
    },
    placeCorner: {
      caption:
        "`placeCorner` positions one corner of the quad on screen and sets the varyings. Here it calls the `ewa` version, then shifts the corner sideways along a wave.",
      code: 'vertex: { placeCorner(ctx) {\n  ewa.vertex.placeCorner(ctx);\n  const at = ctx.out.get("position");\n  at.x.addAssign(wave(at).mul(push)); } }',
      slider: "push",
      period: 6,
    },
    center: {
      caption:
        "`center` returns the splat's center in view space. The stage never runs it: it is there for `placeCorner`, to move a quad by where its splat is or to build a quad of its own. Here each quad moves away from the middle of the view and keeps its size, so the rose comes apart.",
      code: 'vertex: { placeCorner(ctx) {\n  ewa.vertex.placeCorner(ctx);\n  const mid = ewa.vertex.center(ctx);\n  const by = vec4(mid.xy.mul(spread), 0, 0);\n  const at = ctx.out.get("position");\n  at.addAssign(ctx.view.projection.mul(by)); } }',
      slider: "spread",
      period: 5,
      zoom: 0.72,
    },
  },
  apply(shows, value) {
    parts.thin.value = shows.decode;
    parts.quad.value = shows.quadSize;
    parts.wave.value = shows.placeCorner;
    parts.share.value = 0.04 + 0.96 * value.decode;
    parts.size.value = 0.15 + 0.85 * value.quadSize;
    parts.push.value = 0.05 * value.placeCorner;
    parts.apart.value = shows.center;
    parts.spread.value = 0.4 * value.center;
  },
});


//# sourceURL=examples/projection-primer/lessons/vertexParts.ts