// Lesson 4: words and varyings of a projection's own over raygs (input, project, headWords, eyeWords,
// varyings). project packs which way each splat faces, and the draw lights the splat from it.
import * as THREE from "three";
import { plainKnot } from "../lesson.js";
import { words } from "../projections.js";
import { fieldsLesson } from "./fields.js";

export const ownWords = fieldsLesson({
  heading: "Words of your own",
  hue: 200,
  method: "primer-words",
  subject: { key: "knot", rows: plainKnot },
  fields: {
    input: {
      caption:
        'This lesson lights each splat using its normal. The vertex and fragment stages can only read words, so `project` has to compute the normal and pass it on. `input` selects the form of splat that `project` receives: `"cov"` is a covariance matrix, and `"splat"` is scales and a quaternion. A normal needs the quaternion. Here the normal is shown as a color.',
      code: 'input: "splat",\nproject({ splat }) {\n  // splat.center, .scales, .quaternion, .rgb, .opacity\n  const normal = thinAxis(splat.scales, splat.quaternion);',
      slider: "normal shown",
      period: 5,
    },
    project: {
      caption:
        'This projection extends `raygs`, a built-in ray-based method that takes `"splat"` input. Its `project` calls the `raygs` version and appends one word: the normal, packed into 32 bits. The vertex stage unpacks it and the fragment stage uses it for lighting. `pack` is a helper of this page.',
      code: "project(ctx) {  // ... the normal, as before\n  const base = raygs.project(ctx);\n  return { ...base,\n    head: [...base.head, pack(normal)] }; }",
      slider: "light angle",
      period: 7,
    },
    headWords: {
      caption:
        "`headWords` is the number of words from `project` that all eyes share. `define` checks that the count matches. Here it is one more than `raygs` uses. How you use a word's 32 bits is up to you. The slider packs the normal into fewer bits, which shows as banding.",
      code: "headWords: raygs.headWords + 1,",
      slider: "bits used",
      period: 7,
    },
    eyeWords: {
      caption:
        "`eyeWords` is the number of words each eye gets for itself. Use them for values that depend on the eye's position. A specular highlight needs the direction from the splat to the eye, so this projection adds one word per eye.",
      code: "eyeWords: raygs.eyeWords + 1,\nproject(ctx) {  // ...\n  eyes: base.eyes.map((words, eye) =>\n    [...words, pack(toEye(ctx, eye))]) }; }",
      slider: "shine",
      period: 5,
    },
    varyings: {
      caption:
        "`varyings` declares the values the vertex stage passes to the fragment stage, by name and type. `placeCorner` sets them at each corner, and the GPU interpolates them for each pixel. Here the normal is tilted outward at each corner, so each splat is shaded like a dome.",
      code: 'varyings: { normal: "vec3" },\nvertex: { placeCorner(ctx) {  // ...\n  const word = ctx.head[raygs.headWords];\n  ctx.out.get("normal").assign(\n    unpack(word).add(tilt)); } }',
      slider: "tilt",
      period: 5,
    },
  },
  apply(shows, value) {
    words.facing.value = shows.input * value.input;
    words.lit.value = 1 - shows.input;
    // The light swings from the left to the right, in front of the subject
    const turn = (value.project - 0.5) * 2.6;
    (words.light.value                 )
      .set(Math.sin(turn) * 0.85, 0.4, Math.cos(turn) * 0.85 + 0.15)
      .normalize();
    // From 2 steps at the slider's left to all 16 bits at its right
    words.steps.value =
      shows.headWords > 0.5
        ? Math.round(2 ** (1 + 15 * value.headWords)) - 1
        : 65535;
    words.shine.value = shows.eyeWords * value.eyeWords * 0.9;
    words.tilt.value = shows.varyings * value.varyings * 1.2;
  },
});


//# sourceURL=examples/projection-primer/lessons/ownWords.ts