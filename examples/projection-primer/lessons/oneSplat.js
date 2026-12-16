// Lesson 1: one splat through the three stages (project, vertex, fragment), then all
// of them. Each stage shows what it takes in a box over the picture and what it returns
// in a box under it, and the box a stage returns moves up to be what the next one takes.
// The values light up in turn while what they name changes on the stage, with a line
// that says what it is, and a tap holds one.
import * as THREE from "three";
import { cast, diagram, diagramObject } from "../diagram.js";
import { MONO, Rows } from "../glyphs.js";
import { ICONS } from "../icons.js";
import { theRose, view,                           } from "../lesson.js";
                                                           
import { anatomy } from "../projections.js";
import { Spring, reducedMotion } from "../spring.js";
import { ONE, hsl, oneQuat } from "../subjects.js";
                                                        

const HUE = 195;
const TILE = `hsl(${HUE + 20} 100% 82%)`;

// What a value changes on the stage while it is lit
           
          
             
          
         
          
          
             
        
            
              

// A value that goes from one stage to the next
                 
              
                
             
                
 

const SPLAT          = [
  { key: "S:center", label: "center", icon: ICONS.center, demos: ["move"] },
  { key: "S:scales", label: "scales", icon: ICONS.scales, demos: ["stretch"] },
  { key: "S:quat", label: "quaternion", icon: ICONS.turn, demos: ["turn"] },
  { key: "S:rgb", label: "rgb", icon: ICONS.rgb, demos: ["hue"] },
  { key: "S:opacity", label: "opacity", icon: ICONS.opacity, demos: ["fade"] },
];
// What ewa's project packs for an eye, a uint32 each
const WORDS          = [
  {
    key: "W:ndc",
    label: "screen xy",
    icon: ICONS.screen,
    demos: ["move", "corners"],
  },
  {
    key: "W:depth",
    label: "depth, angle",
    icon: ICONS.angle,
    demos: ["turn", "move", "corners"],
  },
  { key: "W:rgb", label: "rgb", icon: ICONS.rgb, demos: ["hue"] },
  {
    key: "W:opacity",
    label: "opacity, size",
    icon: ICONS.ellipse,
    demos: ["stretch", "fade"],
  },
];
const VARYINGS          = [
  {
    key: "V:position",
    label: "position",
    icon: ICONS.corner,
    demos: ["corners", "cutoff"],
  },
  { key: "V:uv", label: "uv", icon: ICONS.uv, demos: ["uv", "falloff"] },
  { key: "V:rgb", label: "rgb", icon: ICONS.rgb, demos: ["hue"] },
  { key: "V:opacity", label: "opacity", icon: ICONS.opacity, demos: ["fade"] },
  { key: "V:cutoff", label: "cutoff", icon: ICONS.cutoff, demos: ["cutoff"] },
];
const PIXEL          = [
  { key: "P:rgb", label: "rgb", icon: ICONS.rgb, demos: ["hue"] },
  {
    key: "P:alpha",
    label: "alpha",
    icon: ICONS.opacity,
    demos: ["falloff", "fade", "cutoff"],
  },
];
const DATA = [SPLAT, WORDS, VARYINGS, PIXEL].flat();

// A box of values: a word in capitals that says which way they go, and what they are
                 
                
                
               
 

// Each stage: the box it takes over the picture and the one it returns under it, a line under the
// first that says when it runs, the demos its values go through, and a line for each demo
const STAGES   
             
                
                
                
               
                
                                       
                  
               
    = [
  {
    id: "splat",
    label: "a splat",
    gives: { data: SPLAT, badge: "A SPLAT", head: "is five values" },
    runs: "",
    cycle: ["move", "stretch", "turn", "hue", "fade"],
    notes: {
      move: "`center`: its position",
      stretch: "`scales`: its size along each of its three axes",
      turn: "`quaternion`: its orientation",
      hue: "`rgb`: its color",
      fade: "`opacity`: its opacity at the center",
    },
    caption:
      "A splat is a 3D Gaussian, described by five values. When a projection receives one, it is already in camera space and `rgb` is its final color, with spherical harmonics applied. A projection turns these values into pixels in three stages.",
    code: "GpuSplats.Splat(center, scales, quaternion,\n  rgb, opacity);",
  },
  {
    id: "project",
    label: "project",
    takes: { data: SPLAT, badge: "IN", head: "one splat" },
    gives: {
      data: WORDS,
      badge: "OUT",
      head: "four words per eye, 32 bits each",
    },
    runs: "`project` runs once per splat",
    cycle: ["move", "stretch", "turn", "hue", "fade", "eyes"],
    notes: {
      move: "Move the splat: its screen position and depth change.",
      stretch: "Stretch it: the ellipse changes size.",
      turn: "Rotate it: the ellipse rotates.",
      hue: "The color passes through unchanged.",
      fade: "The opacity is packed with the ellipse's size.",
      eyes: "In VR each eye sees its own ellipse and gets its own words. `head` words hold what both eyes share.",
    },
    caption:
      "`project` runs once per splat, before the sort and the draw, so its math is not repeated for every vertex. It computes the ellipse an eye sees and packs it into a few 32-bit integers, called words. The other two stages read only the words.",
    code: "project({ splat }) {  // ...\n  return { visible,\n    head: [],  // words that every eye shares\n    eyes: [[xy, depthAngle, rgb, opacitySize]] }; }",
  },
  {
    id: "vertex",
    label: "vertex",
    takes: {
      data: WORDS,
      badge: "IN",
      head: "the words for the eye being drawn",
    },
    gives: {
      data: VARYINGS,
      badge: "OUT",
      head: "one corner's position, and varyings for its pixels",
    },
    runs: "`vertex` runs once per corner of the quad",
    cycle: ["corners", "uv", "hue", "fade", "cutoff"],
    notes: {
      corners:
        "`position`: where this corner goes on screen. `vertex` runs for each of the four.",
      uv: "`uv`: the corner's position in the quad, in standard deviations from the center.",
      hue: "`rgb`: unpacked from its word.",
      fade: "`opacity`: unpacked from its word.",
      cutoff: "`cutoff`: how many standard deviations the quad covers.",
    },
    caption:
      "Each splat is drawn as a quad. `vertex` runs once per corner: it reads the words, positions the corner so the quad covers the ellipse, and sets varyings. The GPU interpolates varyings across the quad, so each pixel gets its own values.",
    code: "vertex: { decode, quadSize, placeCorner,  // lesson 3\n  center },",
  },
  {
    id: "fragment",
    label: "fragment",
    takes: {
      data: VARYINGS.slice(1),
      badge: "IN",
      head: "the varyings, interpolated for one pixel",
    },
    gives: {
      data: PIXEL,
      badge: "OUT",
      head: "the pixel, blended over what is behind it",
    },
    runs: "`fragment` runs once per pixel of the quad",
    cycle: ["falloff", "hue", "fade", "cutoff"],
    notes: {
      falloff:
        "`alpha` follows a Gaussian: it drops as `uv` moves away from the center.",
      hue: "`rgb`: the pixel's color.",
      fade: "`opacity` scales the alpha.",
      cutoff: "Beyond `cutoff`, nothing is drawn.",
    },
    caption:
      "`fragment` runs once per pixel of the quad. It reads the interpolated varyings and returns a color and an alpha. The alpha falls off away from the center, which makes the quad look like a soft blob.",
    code: "fragment: { distanceSquared, alpha, color },  // lesson 2",
  },
  {
    id: "all",
    label: "all",
    runs: "",
    cycle: [],
    notes: {},
    caption:
      "Run the three stages for every splat, farthest first, and you get a picture. This rose is COUNT splats. To use your own stages, register them under a name and set a renderer's `method` to that name.",
    code: 'SplatProjection.define("mine", {\n  project, vertex, fragment });\nsplatRenderer.method = "mine";',
  },
];
const ALL = STAGES.length - 1;
// Seconds a value stays lit before the next
const TURN = 3.4;
// Where the splat, the screen and the head are while the eyes show, along z
const RIG = { splat: -0.9, plane: 0, head: 1.25, apart: 0.42 };

let step = 0;
let clock = 0;
// The demo that plays: the stage's in turn, or the one a tap holds
let turnAt = 0;
let held                  ;
let playing                  ;
const level = Object.fromEntries(
  (
    [
      "move",
      "stretch",
      "turn",
      "hue",
      "fade",
      "eyes",
      "corners",
      "uv",
      "cutoff",
      "falloff",
    ]          
  ).map((demo) => [demo, new Spring(0, 60, 16)]),
)                        ;
// What each stage shows of the picture, eased
const shown = {
  splat: new Spring(0, 70, 17),
  wire: new Spring(0, 70, 17),
  rig: new Spring(0, 70, 17),
  size: new Spring(1, 70, 17),
  quad: new Spring(0, 140, 20),
  snap: new Spring(1, 170, 11),
  ring: new Spring(0, 140, 20),
  fill: new Spring(1, 90, 18),
};
// Radians the splat has turned about a leaning axis, and about the view's
let tumbled = 0;
let rolled = 0;
const base = new THREE.Quaternion(
  ...(Object.values(oneQuat())                                    ),
);
const turn = new THREE.Quaternion();
const tumble = new THREE.Quaternion();
const LEANING = new THREE.Vector3(0.3, 1, 0.2).normalize();
const FORWARD = new THREE.Vector3(0, 0, 1);
const point = new THREE.Vector3();

// One hidden splat at the origin, which the splats before fly into, and those after out of
const seed = new Rows(1);
seed.push(0, 0, 0, 0.3, 0.2, 0.2, ...hsl(HUE + 10, 0.95, 0.62), 0);

const GATHER             = {
  duration: 0.7,
  spread: 0.5,
  delay: "radial",
  curl: 0.5,
  lift: 0.1,
  flash: 0.6,
};
const BLOOM             = {
  duration: 1.1,
  spread: 0.55,
  delay: "radial",
  curl: 0.9,
  lift: 0.3,
  swell: 0.4,
  flash: 0.5,
};

// The demo a tap on a label holds: the first of its own that the stage shows
const demoOf = (datum       ) =>
  datum.demos.find((demo) => STAGES[step].cycle.includes(demo));

function show({ stage }         , from        ) {
  const flat = step === 2 || step === 3;
  if (step === ALL) {
    stage.pool.morphTo(
      [{ key: "rose", rows: theRose(stage), breath: 0.002 }],
      BLOOM,
    );
    view(stage);
  } else {
    stage.pool.morphTo([{ key: "seed", rows: seed }], GATHER);
    if (step === 0) {
      view(stage, { spin: 0.3, pitch: 0.25 });
    } else {
      // The eyes show from the side and above, and the quad from the front, as the eye sees it
      view(stage, {
        spin: 0,
        pitch: flat ? 0 : 0.34,
        zoom: flat ? 1 : 0.95,
        front: true,
      });
      stage.yaw.target += flat ? 0 : -0.95;
    }
  }
  if (flat && from < 2) {
    shown.snap.set(0.25);
  }
  shown.splat.target = step === ALL ? 0 : 1;
  shown.wire.target = step <= 1 ? 1 : 0;
  shown.rig.target = step === 1 ? 1 : 0;
  // Smaller between the eyes and the screen, and where its whole quad has to show
  shown.size.target = step === 0 || step === ALL ? 1 : 0.6;
  shown.quad.target = step === 2 ? 1 : step === 3 ? 0.4 : 0;
  shown.ring.target = step === 3 ? 0.7 : 0;
  shown.fill.target = step === 2 ? 0.3 : 1;
  shown.snap.target = 1;
  held = undefined;
  playing = STAGES[step].cycle[0];
  turnAt = clock;
}

const GAP = 6;
const widthOf = (tiles         ) =>
  tiles.reduce((sum, tile) => sum + tile.width, 0) + (tiles.length - 1) * GAP;

// A group's tiles in rows: one row in the largest type that fits a width, or two rows where even small type does not
function tilesOf(ui    , group         , width        ) {
  for (const size of [13, 12, 11]) {
    const tiles = group.map((datum) =>
      ui.tile(datum.label, TILE, size, datum.icon),
    );
    if (widthOf(tiles) <= width) {
      return [tiles];
    }
  }
  const tiles = group.map((datum) =>
    ui.tile(datum.label, TILE, 11, datum.icon),
  );
  const first = Math.ceil(group.length / 2);
  return [tiles.slice(0, first), tiles.slice(first)];
}

// A box's height: a line that says what is in it, over rows of values
const boxHeight = (rows        ) => 31 + rows * 27;

// A group's box with its top at a height: the box, its two words and its values, each something to tap
function box(
  ui    ,
  { x, w }                 ,
  group       ,
  rows           ,
  top        ,
  key        ,
) {
  const badge = ui.text(group.badge, { size: 10.5, weight: 800, color: TILE });
  const head = ui.text(group.head, { size: 11.5, color: "#d6d2ee" });
  const width =
    Math.ceil(
      (Math.max(...rows.map(widthOf), badge.width + 7 + head.width) + 24) / 2,
    ) * 2;
  const height = boxHeight(rows.length);
  const left = x + (w - width) / 2;
  const specs                = [
    ui.place(
      `flow:box:${group.data[0].key[0]}`,
      ui.panel(width, height, TILE),
      x + w / 2,
      top + height / 2,
    ),
    ui.place(`flow:badge:${key}`, badge, left + 12 + badge.width / 2, top + 14),
    ui.place(
      `flow:head:${key}`,
      head,
      left + 12 + badge.width + 7 + head.width / 2,
      top + 14,
    ),
  ];
  let i = 0;
  rows.forEach((row, r) => {
    let at = x + (w - widthOf(row)) / 2;
    for (const tile of row) {
      const datum = group.data[i];
      specs.push(
        ui.button(
          ui.place(datum.key, tile, at + tile.width / 2, top + 39 + r * 27, {
            from: { scale: 0.3 },
          }),
          datum.key,
          `${datum.label}: hold what it changes`,
        ),
      );
      at += tile.width + GAP;
      i += 1;
    }
  });
  return specs;
}

// The stage's flow, top down: the box it takes, when it runs, the picture, what the lit value is, and the box it returns
function flow(ui    , { stage }        )                {
  const { takes, gives, runs, notes } = STAGES[step];
  if (!gives) {
    return [];
  }
  const { x, y, w, h } = stage;
  const height = Math.min(h, 560);
  const top = y + (h - height) / 2;
  const [over, under] = [
    takes ? tilesOf(ui, takes.data, w - 32) : [],
    tilesOf(ui, gives.data, w - 32),
  ];
  const bottom = top + height - boxHeight(under.length);
  const line = (key        , text        , at        , size = 12) =>
    ui.place(
      key,
      ui.text(text, {
        size,
        lineHeight: size * 1.35,
        color: "#d6d2ee",
        accent: TILE,
        accentFont: MONO,
        maxWidth: w - 24,
      }),
      x + w / 2,
      at,
    );
  // Where nothing moves by itself, the line says how to see a value
  const note = playing ? notes[playing] : "Tap a value to see what it is.";
  return [
    ...(takes
      ? [
          ...box(ui, stage, takes, over, top, "in"),
          line("flow:runs", `▼  ${runs}`, top + boxHeight(over.length) + 17),
        ]
      : []),
    ...(note
      ? [line("flow:note", note, bottom - (takes ? 46 : 28), 12.5)]
      : []),
    ...(takes ? [line("flow:down", "▼", bottom - 13)] : []),
    ...box(ui, stage, gives, under, bottom, takes ? "out" : "in"),
  ];
}

const TAGS = [
  { key: "tag:head", text: "head" },
  { key: "tag:eye0", text: "eyes[0]" },
  { key: "tag:eye1", text: "eyes[1]" },
  { key: "tag:screen", text: "screen" },
];

export const oneSplatLesson         = {
  heading: "One splat, three stages",
  hue: HUE,
  enter(ctx, back) {
    step = back ? ALL : 0;
    for (const spring of Object.values(shown)) {
      spring.set(
        spring === shown.size || spring === shown.snap || spring === shown.fill
          ? 1
          : 0,
      );
    }
    // At rest this projection draws as ewa does, so the rose at the end needs no other
    ctx.stage.splats.method = "primer-anatomy";
    ctx.stage.pool.setExtras([diagramObject]);
    show(ctx, -1);
  },
  leave({ stage }) {
    stage.pool.setExtras([]);
  },
  screen: ({ stage }) => ({
    caption: STAGES[step].caption.replace(
      "COUNT",
      theRose(stage).count.toLocaleString("en-US"),
    ),
    code: STAGES[step].code,
    chips: STAGES.map(({ id, label }, i) => ({
      id,
      label,
      name: i === ALL ? "all the splats" : label,
      lit: step === i,
    })),
    prompt: `Step ${step + 1} of ${STAGES.length}. Tap one, or press Next:`,
    hint:
      step === ALL
        ? "drag to rotate, scroll or pinch to zoom"
        : "values light up as they change. Tap one to hold it.",
    // Room for the two boxes and the picture between them
    leastStage: step === ALL ? undefined : 330,
    extras: (layout, ui) => [
      ...flow(ui, layout),
      // Names by the eyes and the screen, which follow them
      ...(step === 1
        ? TAGS.map(({ key, text }) =>
            ui.place(
              key,
              ui.text(text, { size: 10.5, font: MONO, color: "#e6e2ff" }),
              layout.stage.x + layout.stage.w / 2,
              layout.stage.y + layout.stage.h / 2,
              { from: { scale: 0.3 } },
            ),
          )
        : []),
    ],
  }),
  // A stage's chip shows the stage, and a value holds what it changes, or lets go of it
  chip(id, ctx) {
    const datum = DATA.find(({ key }) => key === id);
    if (datum) {
      const demo = demoOf(datum);
      held = held === demo ? undefined : demo;
      playing = held ?? playing;
      turnAt = clock;
      return;
    }
    const from = step;
    step = STAGES.findIndex((stage) => stage.id === id);
    show(ctx, from);
    if (step === ALL) {
      ctx.aha();
    } else {
      ctx.sound.step(step + 2);
    }
  },
  step(by, ctx) {
    const to = STAGES[step + by];
    if (to) {
      this.chip?.(to.id, ctx);
    }
    return to !== undefined;
  },
  // The camera stays in front while the quad shows
  drag: () => step === 2 || step === 3,
  frame(dt, { stage, refresh }) {
    clock += dt;
    const { cycle } = STAGES[step];
    const before = playing;
    playing =
      cycle.length === 0 || reducedMotion
        ? held
        : (held ?? cycle[Math.floor((clock - turnAt) / TURN) % cycle.length]);
    for (const [demo, spring] of Object.entries(level)) {
      spring.target = demo === playing ? 1 : 0;
      spring.step(dt);
    }
    for (const spring of Object.values(shown)) {
      spring.step(dt);
    }

    // The line under the picture says what the lit value is
    if (playing !== before) {
      refresh();
    }

    // The values that change are lit
    for (const datum of DATA) {
      const label = stage.uiPool.element(datum.key);
      if (label) {
        const lit = playing !== undefined && datum.demos.includes(playing);
        label.opacity.target = lit ? 1 : 0.7;
        label.glow.target = lit ? 0.9 : 0;
        if (lit && playing !== before) {
          label.kick(1.8);
        }
      }
    }

    // The splat: where it is, its size, its turn, its color and its opacity
    const swing = (rate        , phase = 0) => Math.sin(clock * rate + phase);
    const back = shown.rig.value;
    (diagram.center.value                 ).set(
      level.move.value * 0.26 * swing(1.9),
      level.move.value * 0.18 * swing(2.6, 1),
      RIG.splat * back + level.move.value * 0.3 * swing(1.3, 2),
    );
    const stretch = level.stretch.value;
    (diagram.scales.value                 )
      .set(
        ONE.scales[0] * (1 + stretch * 0.45 * swing(2.4)),
        ONE.scales[1] * (1 + stretch * 0.6 * swing(2.4, 2.1)),
        ONE.scales[2] * (1 + stretch * 0.6 * swing(2.4, 4.2)),
      )
      .multiplyScalar(shown.size.value);
    // Before the eyes it tumbles, and before a screen it turns in the screen's plane, which is the angle a word holds
    tumbled += dt * level.turn.value * (step === 0 ? 1.5 : 0);
    rolled += dt * level.turn.value * (step === 0 ? 0 : 1.3);
    turn
      .setFromAxisAngle(FORWARD, rolled)
      .multiply(base)
      .premultiply(tumble.setFromAxisAngle(LEANING, tumbled));
    (diagram.quat.value                 ).set(turn.x, turn.y, turn.z, turn.w);
    (diagram.rgb.value               ).setRGB(
      ...hsl(HUE + 10 + level.hue.value * 150 * swing(1.4), 0.95, 0.62),
    );
    diagram.opacity.value =
      0.95 *
      shown.splat.value *
      (1 - level.fade.value * 0.85 * (0.5 - 0.5 * Math.cos(clock * 3)));
    diagram.wire.value = shown.wire.value * shown.splat.value;

    // The eyes, apart while their label is lit, the screen, and what each eye sees on it
    diagram.rig.value = Math.max(0, shown.rig.value);
    diagram.second.value = Math.max(0, Math.min(1, level.eyes.value));
    diagram.plane.value = RIG.plane;
    (diagram.head.value                 ).set(0, 0, RIG.head);
    diagram.eyes.forEach((eye, k) => {
      (eye.value                 ).set(
        (k - 0.5) * RIG.apart * level.eyes.value,
        0,
        RIG.head,
      );
      cast(k);
    });
    const tag = (
      key        ,
      at               ,
      dx        ,
      dy        ,
      opacity = 1,
    ) => {
      const el = stage.uiPool.element(key);
      if (el) {
        stage.toScreen(at, point);
        el.x.target = point.x + dx;
        el.y.target = -(point.y + dy);
        el.opacity.target = opacity * shown.rig.value;
      }
    };
    const split = diagram.second.value          ;
    tag("tag:head", diagram.head.value                 , 0, 16);
    tag("tag:eye0", diagram.eyes[0].value                 , -14, -14, split);
    tag("tag:eye1", diagram.eyes[1].value                 , 14, -14, split);
    const half = diagram.half.value                 ;
    tag("tag:screen", point.set(-half.x, half.y, RIG.plane), 8, -10);

    // The quad: its outline, one corner after the other, its uv, its size, and a ring that runs outward
    const lit = Math.floor(clock / 0.5) % 4;
    (anatomy.corner.value                 ).set(
      lit === 1 || lit === 2 ? 1 : -1,
      lit >= 2 ? 1 : -1,
    );
    anatomy.cornerLit.value = Math.max(0, level.corners.value);
    anatomy.uv.value = Math.max(0, Math.min(1, level.uv.value));
    anatomy.cut.value =
      1 - level.cutoff.value * 0.55 * (0.5 - 0.5 * Math.cos(clock * 2.4));
    const falloff = Math.max(0, Math.min(1, level.falloff.value));
    anatomy.alpha.value = falloff;
    anatomy.ringAt.value = 1 + falloff * (((clock * 0.55) % 1) * 2.7 - 1);
    anatomy.quad.value = shown.quad.value;
    anatomy.snap.value = Math.max(shown.snap.value, 0.05);
    anatomy.ring.value = Math.max(shown.ring.value, falloff);
    anatomy.fill.value = shown.fill.value;
  },
};


//# sourceURL=examples/projection-primer/lessons/oneSplat.ts