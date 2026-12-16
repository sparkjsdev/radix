// Lesson 8: named outputs. Five objects over a floor, in a row from near to far, each
// sliding or turning, write view depth and velocity beside their color, and a line
// across the stage compares the color with one of the targets, or with a depth of
// field or three's motion blur made from them (post.ts).
import * as THREE from "three";
import {
  FLIGHT,
  LookDeal,
  labelAt,
  pick,
  subject,
  view,
               
              
} from "../lesson.js";
                                              
import { makePost,               } from "../post.js";
import { gbuffer,             } from "../projections.js";
import { Spring } from "../spring.js";
import { floor, hsl, knot, shell, sphere, torus } from "../subjects.js";
                                       

const HUE = 225;
// A splat's size is a little over its spacing, area over count to the half, so a surface has no gaps
const sizeOf = (area        , count        ) => 1.1 * Math.sqrt(area / count);
// The hoop leans toward the camera, so its hole shows
const LEAN = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(1, 0, 0),
  1.05,
);
const axis = (x        , y        , z        ) =>
  new THREE.Vector3(x, y, z).normalize();

// Each object is a SplatObject with a matrix that moves it and, as its projectionData, that
// matrix a fixed step ago. It slides along a path, turns about an axis through its middle
// at so many radians a second, or both. reach is how far over it the name of its look sits.
const THINGS = [
  {
    key: "orb-near",
    look: "planet",
    x: -0.8,
    y: -0.12,
    z: 1.25,
    reach: 0.5,
    count: 20000,
    axis: axis(0.25, 1, 0),
    rate: 0.9,
    make: (count        ) =>
      sphere(count, 0.36, (_u, v) => ({
        size: sizeOf(1.63, count),
        color: hsl(HUE + 95 + v * 40, 0.9, 0.5 + 0.12 * v),
        opacity: 1,
      })),
    path: (_t        , out               ) => out.set(0, 0, 0),
  },
  {
    key: "hoop-fine",
    look: "candy",
    x: 0.72,
    y: -0.05,
    z: 0.6,
    reach: 0.5,
    count: 18000,
    axis: axis(0, 0, 1),
    rate: 1.1,
    quat: LEAN,
    make: (count        ) =>
      torus(count, 0.3, 0.115, false, (u) => ({
        size: sizeOf(1.36, count),
        color: hsl(38 + Math.sin(u * Math.PI * 2) * 16, 0.95, 0.56),
        opacity: 1,
      })),
    path: (t        , out               ) =>
      out.set(Math.sin(t * 1.2) * 0.22, 0, 0),
  },
  {
    key: "shell-fine",
    look: "opal",
    x: -0.72,
    y: -0.02,
    z: -0.15,
    reach: 0.66,
    count: 20000,
    axis: axis(0, 1, 0),
    rate: 1.3,
    make: (count        ) =>
      shell(count, (u) => ({
        size: sizeOf(1.45, count) * (0.6 + 0.6 * u),
        color: hsl(HUE - 35 + u * 60, 0.85, 0.66 - 0.16 * u),
        opacity: 1,
      })),
    path: (t        , out               ) =>
      out.set((1 - Math.cos(t * 1.6)) * 0.14, Math.sin(t * 1.6) * 0.14, 0),
  },
  {
    key: "knot",
    look: "neon",
    x: 0.78,
    y: 0,
    z: -0.9,
    reach: 0.56,
    count: 18000,
    axis: axis(1, 1, 0),
    rate: 0.8,
    make: (count        ) =>
      knot(count, 0.4, 0.07, (u) => ({
        size: sizeOf(1.5, count),
        color: hsl(300 + Math.sin(u * Math.PI * 2) * 30, 0.9, 0.6),
        opacity: 1,
      })),
    path: (_t        , out               ) => out.set(0, 0, 0),
  },
  {
    key: "orb-far",
    look: "disco",
    x: -0.1,
    y: -0.18,
    z: -1.65,
    reach: 0.46,
    count: 12000,
    axis: axis(0, 1, 0),
    rate: 0,
    make: (count        ) =>
      sphere(
        count,
        0.32,
        (_u, v) => ({
          size: sizeOf(1.29, count),
          color: hsl(350 + v * 30, 0.9, 0.56),
          opacity: 1,
        }),
        17,
      ),
    path: (t        , out               ) =>
      out.set(Math.sin(t * 1.4) * 0.4, 0, 0),
  },
].map((thing) => {
  const matrix = new THREE.Matrix4();
  const motion         = { before: new THREE.Matrix4() };
  return {
    ...thing,
    matrix,
    motion,
    object: { projectionData: motion, matrixWorld: () => matrix }              ,
  };
});

const VIEWS   
                                
                
               
                  
    = [
  {
    id: "depth",
    label: "viewDepth",
    tile: "viewDepth",
    caption:
      "The right side shows the `viewDepth` texture: the distance from the camera to the splats in each pixel. Near is bright. Drag the line to compare.",
  },
  {
    id: "velocity",
    label: "velocity",
    tile: "velocity",
    caption:
      "The right side shows the `velocity` texture: how the splats in each pixel move on screen. Hue is direction and brightness is speed, so a spinning object shows every hue.",
  },
  {
    id: "focus",
    label: "depth of field",
    tile: "depth of field",
    caption:
      "A depth-of-field effect reads `viewDepth` and blurs pixels that are far from the focus distance. The focus sweeps from the nearest object to the farthest and back. Tap an object to focus on it.",
  },
  {
    id: "blur",
    label: "motion blur",
    tile: "motion blur",
    caption:
      "The three.js `motionBlur` effect reads `velocity` and blurs each pixel along its motion. The shutter time is long here, to make the blur easy to see.",
  },
];
const INTRO =
  "A fragment stage can return more than a color. `outputs` returns extra values by name. When three.js renders to several textures at once (a `pass()` with `setMRT`), each value goes to the texture with the same name. These splats write depth and motion for post effects to read. `weighted` multiplies each value by alpha, because splats blend.";
// The focus's sweep: how far before and behind the stage's middle it goes, and its radians a second
const SWEEP = { near: 1.6, far: 1.9, rate: 0.5 };
// The floor's height, under the lowest object
const FLOOR = -0.56;

let shown           = "none";
let post                                         ;
let clock = 0;
// The object in focus, or -1 while the focus sweeps through all of them by itself
let focused = -1;
// The line's place across the window, 0 to 1, or -1 until the lesson's screen is laid out
let divider = -1;
// The line starts across the nearest object, so one object shows both sides, and stays over the stage when the window changes
const lineAt = ({ width, stage }        ) => {
  divider =
    divider < 0
      ? (stage.x + stage.w * 0.22) / width
      : Math.max(
          (stage.x + 20) / width,
          Math.min((stage.x + stage.w - 20) / width, divider),
        );
  return divider;
};
const focus = new Spring(5, 50, 14);
const looks = new LookDeal(THINGS.map(({ look }) => look));
const rest = new THREE.Vector3();
const offset = new THREE.Vector3();
const turn = new THREE.Quaternion();
const turned = new THREE.Matrix4();
// The camera's matrix from the world last frame, that frame's length, and the matrix one step ago
const viewLast = new THREE.Matrix4();
const viewThen = new THREE.Matrix4();
let lastDt = 0;
let drawn = false;

// How far the motion has come at a time: it starts from rest, so the flight in lands where the objects are
const wound = (time        ) => (time < 1.5 ? time ** 3 / 6.75 : time - 1);

// An object's matrix at a time: turned about its middle, then moved along its path
function matrixAt(index        , time        , out               ) {
  const thing = THINGS[index];
  const t = Math.max(time, 0);
  thing.path(t, offset).multiplyScalar(Math.min(1, t / 1.5) ** 2);
  turned.makeRotationFromQuaternion(
    turn.setFromAxisAngle(thing.axis, thing.rate * wound(t)),
  );
  return out
    .makeTranslation(thing.x + offset.x, thing.y + offset.y, thing.z + offset.z)
    .multiply(turned)
    .multiply(turned.makeTranslation(-thing.x, -thing.y, -thing.z));
}

// Where an object is now, in the stage's space
function placeOf(index        , out               ) {
  const thing = THINGS[index];
  return out.set(thing.x, thing.y, thing.z).applyMatrix4(thing.matrix);
}

const labelOf = ({ stage }         , index        ) =>
  labelAt(stage, placeOf(index, rest), THINGS[index].reach);

export const moreThanColor         = {
  heading: "More outputs than color",
  hue: HUE,
  textured: true,
  enter({ stage }, back) {
    shown = back ? "blur" : "none";
    post ??= makePost(stage);
    post.build(shown);
    const passes = post;
    clock = 0;
    focused = -1;
    drawn = false;
    // Placed once the lesson's screen is laid out
    divider = -1;
    THINGS.forEach((thing) => thing.matrix.identity());
    stage.splats.method = "primer-gbuffer";
    stage.post = () => {
      // Each object's matrix to the head one step ago: where its motion had it then, seen from
      // where the camera was then, which is a share of its move since the last frame
      const view = stage.camera.matrixWorldInverse;
      viewThen.copy(view);
      if (drawn && lastDt > 1e-4) {
        const back = gbuffer.step / lastDt;
        viewThen.elements.forEach(
          (now, k, elements) =>
            (elements[k] = now + (viewLast.elements[k] - now) * back),
        );
      }
      THINGS.forEach((thing, i) =>
        thing.motion.before.multiplyMatrices(
          viewThen,
          matrixAt(i, clock - gbuffer.step, thing.motion.before),
        ),
      );
      gbuffer.previousProjection.copy(stage.camera.projectionMatrix);
      passes.uniforms.aspect.value = stage.height / stage.width;
      passes.render();
      viewLast.copy(view);
      drawn = true;
    };
    const detail = stage.tier.phone ? 0.5 : 1;
    stage.pool.morphTo(
      [
        // A floor shows how far each object is, and where the focal plane crosses it
        {
          key: "floor",
          rows: subject("floor", () =>
            floor(
              2.7,
              4.2,
              0.075 / Math.sqrt(detail),
              FLOOR,
              hsl(HUE, 0.5, 0.72),
            ),
          ),
        },
        ...THINGS.map(({ key, x, y, z, count, make, object }) => ({
          key,
          rows: subject(key, () => make(Math.round(count * detail))),
          x,
          y,
          z,
          object,
        })),
      ],
      FLIGHT,
    );
    // The camera stays put, in front of the row and above it, so only the objects move
    view(stage, { spin: 0, pitch: 0.42, zoom: 0.85, front: true });
    focus.set(stage.distance);
  },
  // The objects' motion moves into their elements, so the next lesson's flight starts where they are
  leave({ stage }) {
    stage.post = undefined;
    stage.pool.lookSpeed = 1;
    THINGS.forEach((thing, i) => {
      const el = stage.pool.element(thing.key);
      if (el) {
        placeOf(i, rest);
        el.x.set(rest.x);
        el.y.set(rest.y);
        el.z.set(rest.z);
        el.quat.premultiply(turn.setFromRotationMatrix(thing.matrix));
      }
    });
  },
  screen: (ctx) => {
    const now = VIEWS.find(({ id }) => id === shown);
    return {
      caption: now?.caption ?? INTRO,
      code: "const { weighted } = SplatProjection;\nfragment: { outputs: ({ varyings: v, alpha }) =>\n  ({ viewDepth: weighted(v.viewDepth, alpha),\n     velocity: weighted(v.motion, alpha) }) }",
      chips: [
        ...VIEWS.map(({ id, label }) => ({ id, label, lit: shown === id })),
        LookDeal.chip,
      ],
      prompt: "Two textures and two effects. Tap one, or press Next:",
      hint: now
        ? shown === "focus"
          ? "drag the line, or tap an object to focus on it"
          : "drag the line to compare"
        : undefined,
      // What is on each side of the line, and the looks' names for a while
      extras: (layout, ui) => {
        const names = looks.labels(
          ui,
          (i) => labelOf(ctx, i),
          `hsl(${HUE} 100% 86%)`,
        );
        if (!now) {
          return names;
        }
        const y = layout.stage.y + 14;
        const [left, right] = [
          ui.tile("color", "#ffffff"),
          ui.tile(now.tile, `hsl(${HUE} 100% 82%)`),
        ];
        const x = lineAt(layout) * layout.width;
        return [
          ui.place("side:left", left, x - left.width / 2 - 8, y),
          ui.place("side:right", right, x + right.width / 2 + 8, y),
          ...names,
        ];
      },
    };
  },
  // One view at a time, and the lit chip again turns it off
  chip(id, ctx) {
    if (id === "looks") {
      looks.deal(ctx);
      return;
    }
    shown = shown === id ? "none" : (id            );
    post?.build(shown);
    if (shown !== "none") {
      ctx.aha();
    }
  },
  step(by, ctx) {
    const order             = ["none", ...VIEWS.map(({ id }) => id)];
    const to = order[order.indexOf(shown) + by];
    if (to) {
      this.chip?.(to === "none" ? shown : to, ctx);
    }
    return to !== undefined;
  },
  tap(x, y, ctx) {
    const elements = THINGS.map((thing) => ctx.stage.pool.element(thing.key));
    const el = pick(ctx.stage, elements, 0.45, x, y, (each, out) =>
      placeOf(elements.indexOf(each), out),
    );
    if (!el) {
      // A tap beside the objects lets the focus sweep again
      const held = focused >= 0;
      focused = -1;
      return held;
    }
    focused = elements.indexOf(el);
    if (shown !== "focus") {
      shown = "focus";
      post?.build(shown);
      ctx.refresh();
    }
    const at = ctx.stage.toScreen(placeOf(focused, rest));
    ctx.aha(at.x, at.y);
    return true;
  },
  drag(dx, _dy, _x, _y, { stage, ui }) {
    if (shown === "none") {
      return false;
    }
    const { x, w } = ui.layout.stage;
    divider = Math.max(
      (x + 20) / stage.width,
      Math.min((x + w - 20) / stage.width, divider + dx / stage.width),
    );
    return true;
  },
  frame(dt, ctx) {
    const { stage, ui } = ctx;
    clock += dt;
    lastDt = dt;
    THINGS.forEach((thing, i) => {
      matrixAt(i, clock, thing.matrix);
      const el = stage.pool.element(thing.key);
      if (el) {
        el.look = stage.lookId(looks.names[i]);
        el.quat.copy(thing.quat ?? turn.identity());
      }
    });
    looks.frame(dt, ctx, (i) => labelOf(ctx, i));
    // A look that moves its splats would move them without a velocity, so looks hold still where velocity shows
    stage.pool.lookSpeed = shown === "blur" || shown === "velocity" ? 0 : 1;

    // Until an object is tapped, the focus sweeps from before the nearest object to behind the farthest, and back
    const swept =
      stage.distance +
      (SWEEP.far - SWEEP.near) / 2 -
      (Math.cos(clock * SWEEP.rate) * (SWEEP.far + SWEEP.near)) / 2;
    focus.target =
      focused >= 0
        ? -placeOf(focused, rest).applyMatrix4(stage.camera.matrixWorldInverse)
            .z
        : swept;
    focus.step(dt);
    lineAt(ui.layout);
    if (post) {
      post.uniforms.focus.value = focus.value;
      post.uniforms.near.value = stage.distance - 1.8;
      post.uniforms.far.value = stage.distance + 2.4;
      post.uniforms.divider.value = divider;
    }
    const [left, right] = [
      stage.uiPool.element("side:left"),
      stage.uiPool.element("side:right"),
    ];
    if (left && right) {
      const x = divider * ui.layout.width;
      left.x.target = x - left.width / 2 - 8;
      right.x.target = x + right.width / 2 + 8;
    }
  },
};


//# sourceURL=examples/projection-primer/lessons/moreThanColor.ts