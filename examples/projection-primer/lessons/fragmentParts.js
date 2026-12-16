// Lesson 2: extends, and the parts of the fragment stage one at a time over ewa (distanceSquared,
// alpha, color), each with a value on a slider
import * as THREE from "three";
import { parts } from "../projections.js";
import { hsl } from "../subjects.js";
import { fieldsLesson } from "./fields.js";

export const fragmentParts = fieldsLesson({
  heading: "Parts of the fragment stage",
  hue: 320,
  method: "primer-parts",
  fields: {
    extends: {
      caption:
        "You rarely write all three stages. `extends` names a projection to start from, and you replace only the pieces you want. `ewa` is classic 3DGS splatting and the default in Radix. This rose extends `ewa` and changes nothing yet. We start with the fragment stage, which is the easiest to change. In `ewa` it is three functions that run in order: `distanceSquared`, `alpha`, `color`.",
      code: 'SplatProjection.define("mine", {\n  extends: "ewa",\n});',
    },
    distanceSquared: {
      caption:
        "`distanceSquared` returns the squared distance from the pixel to the splat. `ewa` uses the squared length of `uv`, which is in standard deviations. Here the distance is measured from a ring, so each splat draws as a ring. The code is TSL, the three.js shading language, where math is written as method calls. `ring` is a uniform of this page.",
      code: "fragment: { distanceSquared: ({ varyings: v }) =>\n  // ewa's: dot(v.uv, v.uv)\n  length(v.uv).sub(ring).pow(2) }",
      slider: "ring radius",
      period: 6,
    },
    alpha: {
      caption:
        "`alpha` turns that distance into opacity. `ewa` uses a Gaussian falloff. Here a pixel is fully opaque inside a radius and empty outside it, so each splat draws as a hard disc.",
      code: "fragment: { alpha: ({ distanceSquared: d,\n  varyings: v }) =>\n  // ewa's: v.opacity.mul(exp(d.mul(-0.5)))\n  select(d.lessThan(radius.mul(radius)), v.opacity, 0) }",
      slider: "disc radius",
      period: 4.5,
    },
    color: {
      caption:
        "`color` runs last. It receives the pixel's color and alpha and returns the final ones. Here it keeps each splat's brightness and replaces its hue. `luma` and `tint` are helpers of this page.",
      code: "fragment: { color: ({ rgb, alpha }) =>\n  ({ rgb: luma(rgb).mul(tint), alpha }) }",
      slider: "hue",
      period: 7,
    },
  },
  apply(shows, value) {
    parts.shape.value = shows.distanceSquared;
    parts.alpha.value = shows.alpha;
    parts.color.value = shows.color;
    parts.ring.value = 1.8 * value.distanceSquared;
    parts.radius.value = 0.35 + 1.75 * value.alpha;
    (parts.tint.value               )
      .setRGB(...hsl(value.color * 360, 0.95, 0.62))
      .multiplyScalar(1.5);
  },
});


//# sourceURL=examples/projection-primer/lessons/fragmentParts.ts