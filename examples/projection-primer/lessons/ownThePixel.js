// Lesson 5: a whole fragment stage, where every splat's footprint is a picture
import {
  FLIGHT,
  confetti,
  view,
               
              
} from "../lesson.js";
import { STAMPS, setLetter, stamp,            } from "../projections.js";
import { Spring } from "../spring.js";

const CHOICES                                 = [
  { id: "star", label: "★" },
  { id: "heart", label: "♥" },
  { id: "ring", label: "◯" },
];
const LETTERS = "RADIXSPLAT&?!@#";

let chosen        = "star";
let letter = "R";
let cycled = 0;
const blend = new Spring(1, 110, 18);

// Crosses from the stamp shown to another
export function showStamp(to       ) {
  stamp.from.value = stamp.to.value;
  stamp.to.value = STAMPS.indexOf(to);
  blend.set(0);
  blend.target = 1;
}

export function stepStamp(dt        ) {
  blend.step(dt);
  stamp.mix.value = Math.max(0, Math.min(1, blend.value));
}

function choose(to       , ctx         ) {
  chosen = to;
  showStamp(to);
  ctx.stage.pool.ripple(0, 0, 0, 0.9);
}

export const ownThePixel         = {
  heading: "A fragment stage of your own",
  hue: 38,
  enter({ stage }) {
    stage.splats.method = "primer-stamp";
    stamp.to.value = STAMPS.indexOf(chosen);
    stamp.from.value = STAMPS.indexOf("disc");
    blend.set(0);
    blend.target = 1;
    stage.pool.morphTo(
      [{ key: "confetti", rows: confetti(), breath: 0.004 }],
      FLIGHT,
    );
    view(stage, { spin: 0.18 });
  },
  screen: () => ({
    caption:
      "`fragment` can also be one function that replaces the whole stage, and so can `vertex`. Use parts for small changes, and a function when you need nothing from the base. Here the function samples a picture at the pixel's position in the quad, so each splat takes that shape. `SplatProjection.output` discards nearly transparent pixels and premultiplies the color.",
    code: "fragment: ({ varyings: v }) =>\n  SplatProjection.output(v.rgb,\n    v.opacity.mul(picture.sample(uvOf(v)).a))",
    chips: [
      ...CHOICES.map(({ id, label }) => ({
        id,
        label,
        name: id,
        lit: chosen === id,
      })),
      {
        id: "letter",
        label: letter,
        name: `the letter ${letter}`,
        lit: chosen === "letter",
      },
    ],
    prompt: "Pick a shape, or type a letter:",
    hint: "zoom in to see single splats",
  }),
  chip(id, ctx) {
    if (id === "letter" && chosen === "letter") {
      // The letter chip again gives another
      cycled = (cycled + 1) % LETTERS.length;
      letter = LETTERS[cycled];
      setLetter(letter);
    }
    choose(id         , ctx);
    ctx.aha();
  },
  key(key, ctx) {
    // Digits open a lesson
    if (key.length !== 1 || key === " " || /[0-9]/.test(key)) {
      return false;
    }
    letter = key;
    setLetter(letter);
    choose("letter", ctx);
    return true;
  },
  frame: stepStamp,
};


//# sourceURL=examples/projection-primer/lessons/ownThePixel.ts