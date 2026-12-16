// Lesson 6: a value per object (projectionData, bind, a word and a flat varying)
import * as THREE from "three";
import {
  FLIGHT,
  pick,
  subject,
  view,
               
              
} from "../lesson.js";
                                              
import { STAMPS,                        } from "../projections.js";
import { Spring } from "../spring.js";
import { hsl, shell, sphere, torus } from "../subjects.js";

const HUE = 150;
const CHOICES                                 = [
  { id: "star", label: "★" },
  { id: "heart", label: "♥" },
  { id: "moon", label: "☾" },
  { id: "bolt", label: "ϟ" },
];
// A stamp reaches about three sizes from its splat's middle, and the splats are about 0.08 apart
const SIZE = 0.021;
const RADIUS = 0.45;
// Splats of one color would merge, so each is a little lighter or darker than the next
const vary = () => 0.34 * (Math.random() - 0.5);

// Three objects in few large splats, each a SplatObject whose projectionData is its shape.
// reach is how far over the object its label sits, or under it when negative.
const THINGS = [
  {
    key: "orb",
    stamp: "star"         ,
    reach: 0.44,
    x: -0.62,
    y: 0.42,
    axis: new THREE.Vector3(0.3, 1, 0).normalize(),
    speed: 0.5,
    make: () =>
      sphere(300, 0.36, (_u, v) => ({
        size: SIZE,
        color: hsl(HUE - 30 + v * 70, 0.85, 0.5 + 0.2 * v + vary()),
        opacity: 1,
      })),
  },
  {
    key: "hoop",
    stamp: "heart"         ,
    reach: 0.42,
    x: 0.62,
    y: 0.42,
    axis: new THREE.Vector3(1, 0.4, 0).normalize(),
    speed: 0.7,
    make: () =>
      torus(
        260,
        0.3,
        0.115,
        false,
        (u) => ({
          size: SIZE,
          color: hsl(48 + Math.sin(u * Math.PI * 2) * 22, 0.95, 0.58 + vary()),
          opacity: 1,
        }),
        3,
        true,
      ),
  },
  {
    key: "shell",
    stamp: "moon"         ,
    reach: -0.66,
    x: 0,
    y: -0.46,
    axis: new THREE.Vector3(0, 1, 0),
    speed: -0.6,
    make: () =>
      shell(
        300,
        (u) => ({
          size: SIZE * (0.55 + 0.6 * u),
          color: hsl(200 + u * 70, 0.9, 0.66 - 0.1 * u + vary()),
          opacity: 1,
        }),
        9,
        true,
      ),
  },
].map((thing) => {
  const decal        = {
    from: STAMPS.indexOf(thing.stamp),
    to: STAMPS.indexOf(thing.stamp),
    mix: 1,
  };
  return {
    ...thing,
    decal,
    object: { projectionData: decal }              ,
    mix: new Spring(1, 120, 18),
  };
});

// The object the chips change
let selected = 0;
// A shape on its way from its chip to an object: where it started, and when it lands
let flying 
     
                   
                 
                                     
                     
                
                
     
             ;
const center = new THREE.Vector3();
const beside = new THREE.Vector3();

// Where an object's label goes: over the upper two on the screen, and under the lower one
function labelPlace({ stage }         , index        ) {
  const thing = THINGS[index];
  const el = stage.pool.element(thing.key);
  center.set(el?.x.value ?? thing.x, el?.y.value ?? thing.y, el?.z.value ?? 0);
  beside
    .setFromMatrixColumn(stage.camera.matrixWorld, 1)
    .multiplyScalar(thing.reach)
    .add(center);
  stage.toScreen(beside, beside);
  return { x: beside.x, y: beside.y - 14 * Math.sign(thing.reach) };
}

function thingAt(x        , y        , { stage }         ) {
  const el = pick(
    stage,
    THINGS.map((thing) => stage.pool.element(thing.key)),
    RADIUS,
    x,
    y,
  );
  return el ? THINGS.findIndex((thing) => thing.key === el.key) : -1;
}

function select(index        , ctx         ) {
  selected = index;
  const el = ctx.stage.pool.element(THINGS[index].key);
  if (el) {
    el.kick(1.4);
    ctx.stage.pool.ripple(el.x.value, el.y.value, el.z.value, 0.6);
  }
}

// Changes an object's projectionData, and so its shape
function give(index        , to       , ctx         ) {
  const thing = THINGS[index];
  thing.stamp = to;
  thing.decal.from = thing.decal.to;
  thing.decal.to = STAMPS.indexOf(to);
  thing.mix.set(0);
  thing.mix.target = 1;
  const el = ctx.stage.pool.element(thing.key);
  if (el) {
    const at = ctx.stage.toScreen(
      center.set(el.x.value, el.y.value, el.z.value),
    );
    ctx.stage.pool.ripple(el.x.value, el.y.value, el.z.value, 1);
    el.kick(1.6);
    ctx.aha(at.x, at.y);
  }
}

export const dataPerObject         = {
  heading: "Data per object",
  hue: HUE,
  enter({ stage }) {
    stage.splats.method = "primer-decals";
    stage.pool.morphTo(
      THINGS.map((thing) => ({
        key: thing.key,
        rows: subject(thing.key, thing.make),
        x: thing.x,
        y: thing.y,
        object: thing.object,
        breath: 0.003,
      })),
      FLIGHT,
    );
    view(stage, { spin: 0, pitch: 0.1 });
    stage.yaw.target =
      Math.round(stage.yaw.target / (2 * Math.PI)) * 2 * Math.PI;
  },
  leave() {
    flying = undefined;
  },
  screen: (ctx) => ({
    caption:
      "Each object in a collection can carry `projectionData`, which can be any value. All objects are drawn in one call, so the draw cannot use a different uniform for each object. Radix calls `bind` with an object's data before projecting it, and `project` packs the value into a word. Here the data is the name of a shape.",
    code: `const object = { generator, count,\n  projectionData: { stamp: "${THINGS[selected].stamp}" } };\nbind: (data) => { stamp.value = STAMPS[data.stamp]; },\nproject(ctx) {  // ...\n  return { ...base, head: [...base.head, stamp] }; }`,
    // Room for a label over or under each object
    leastStage: 320,
    chips: CHOICES.map(({ id, label }) => ({
      id,
      label,
      name: id,
      lit: THINGS[selected].stamp === id,
    })),
    prompt: "Tap an object, then pick its shape:",
    hint: "or drag a shape onto an object",
    // Each object's projectionData under it, the chosen object's lit, and a shape in flight
    extras: (_layout, ui) => [
      ...THINGS.map((thing, i) => {
        const { x, y } = labelPlace(ctx, i);
        return ui.place(
          `data:${i}`,
          ui.tile(
            `{ stamp: "${thing.stamp}" }`,
            i === selected ? `hsl(${HUE} 100% 80%)` : "#8d8aa6",
          ),
          x,
          y,
          { from: { scale: 0.3 } },
        );
      }),
      ...(flying
        ? [
            ui.place(
              "tile",
              ui.tile(flying.stamp, `hsl(${HUE} 100% 80%)`),
              flying.x,
              flying.y,
              { from: { x: flying.from.x, y: -flying.from.y, scale: 0.6 } },
            ),
          ]
        : []),
    ],
  }),
  // A chip sends its shape to the chosen object
  chip(id, ctx) {
    const chip = ctx.ui.targets.find((target) => target.id === id);
    const { x, y } = labelPlace(ctx, selected);
    const at = ctx.stage.toScreen(
      center.set(THINGS[selected].x, THINGS[selected].y, 0),
    );
    flying = {
      stamp: id         ,
      to: selected,
      from: { x: chip?.x ?? x, y: chip?.y ?? y },
      lands: ctx.time + 0.28,
      x: at.x,
      y: at.y,
    };
  },
  tap(x, y, ctx) {
    const index = thingAt(x, y, ctx);
    if (index < 0) {
      return false;
    }
    select(index, ctx);
    ctx.sound.tap();
    ctx.refresh();
    return true;
  },
  // A chip dragged onto an object gives it the shape
  carry(id, x, y, ctx) {
    const chip = ctx.ui.targets.find((target) => target.id === id);
    const fresh = !flying;
    flying = {
      stamp: id         ,
      to: selected,
      from: flying?.from ?? { x: chip?.x ?? x, y: chip?.y ?? y },
      x,
      y,
    };
    if (fresh) {
      ctx.refresh();
    }
    const el = ctx.stage.uiPool.element("tile");
    if (el) {
      el.x.target = x;
      el.y.target = -y;
    }
  },
  drop(id, x, y, ctx) {
    const index = thingAt(x, y, ctx);
    flying = undefined;
    if (index >= 0) {
      select(index, ctx);
      give(index, id         , ctx);
    }
    ctx.refresh();
  },
  frame(dt, ctx) {
    THINGS.forEach((thing, i) => {
      thing.mix.step(dt);
      thing.decal.mix = Math.max(0, Math.min(1, thing.mix.value));
      ctx.stage.pool
        .element(thing.key)
        ?.quat.setFromAxisAngle(thing.axis, ctx.time * thing.speed);
      // The labels stay under their objects as the camera turns
      const label = ctx.stage.uiPool.element(`data:${i}`);
      if (label) {
        const { x, y } = labelPlace(ctx, i);
        label.x.target = x;
        label.y.target = -y;
      }
    });
    if (flying?.lands !== undefined && ctx.time >= flying.lands) {
      const { to, stamp } = flying;
      flying = undefined;
      give(to, stamp, ctx);
      ctx.refresh();
    }
  },
};


//# sourceURL=examples/projection-primer/lessons/dataPerObject.ts