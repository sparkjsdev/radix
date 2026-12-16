// Looks for the stage's subjects: materials made in the pool's generator from a
// splat's place on its object, its normal, the camera and a light, so they need no
// data and can move. Some also push each splat along its normal. A subject's own
// colors are the palette of most.
import { TSL,              } from "@sparkjsdev/radix";
                                                  

const {
  Fn,
  abs,
  atan,
  cos,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  mx_cell_noise_float,
  mx_fractal_noise_float,
  mx_fractal_noise_vec3,
  mx_noise_float,
  mx_worley_noise_vec2,
  min,
  normalize,
  pow,
  select,
  sin,
  smoothstep,
  sqrt,
  step,
  vec3,
  vec4,
} = TSL;

// Fractal noise of about -1 to 1, as a number and as a vector
const fbm = (p         , octaves = 3) =>
  mx_fractal_noise_float(p, octaves, 2, 0.5);
const flow = (p         , octaves = 3) =>
  mx_fractal_noise_vec3(p, octaves, 2, 0.5);
// The distances to the nearest and second nearest of a set of scattered points
const cells = (p         ) => sqrt(mx_worley_noise_vec2(p, 1));
const pale = (rgb         , amount        ) => mix(rgb, vec3(1), amount);
const deep = (rgb         , amount        ) => rgb.mul(amount);
const drift = (time         , x        , y        , z        ) =>
  vec3(time.mul(x), time.mul(y), time.mul(z));
// Every hue once as t goes from 0 to 1
const wheel = (t         ) =>
  cos(t.add(vec3(0, 0.33, 0.67)).mul(6.2832))
    .mul(0.5)
    .add(0.5);
const half = (wave         ) => wave.mul(0.5).add(0.5);

// A height at a place and a time, and how it changes along x, y and z there. The height is
// one function of the program, called four times, which compiles faster than four copies.
function field(
  name        ,
  height                                        ,
  p         ,
  time         ,
  reach = 0.012,
)                     {
  const at = Fn(([q, t]           ) => height(q, t)).setLayout({
    name: `height_${name}`,
    type: "float",
    inputs: [
      { name: "q", type: "vec3" },
      { name: "t", type: "float" },
    ],
  });
  const here = at(p, time).toVar();
  const ahead = (x        , y        , z        ) =>
    at(p.add(vec3(x, y, z)), time).sub(here);
  return [
    here,
    vec3(ahead(reach, 0, 0), ahead(0, reach, 0), ahead(0, 0, reach))
      .div(reach)
      .toVar(),
  ];
}

// A normal leaned down a slope, as a relief of that depth has it
const relief = (normal         , slope         , depth        ) =>
  normalize(normal.sub(slope.sub(normal.mul(dot(slope, normal))).mul(depth)));

                  
                                                 
                   
                                               
                 
                           
                                                    
               
                                     
                 
 

// A color under the light: shaded by how its normal faces it, with a highlight and a rim of sky
function lit(
  { local, eye, light, normal: flat }           ,
  color         ,
  { normal = flat, gloss = 40, shine = 0.5, rim = 0.3, glow }         = {},
) {
  const toEye = normalize(eye.sub(local)).toVar();
  const facing = dot(normal, toEye).toVar();
  // A splat seen from behind is lit as its other face
  const n = select(facing.lessThan(0), normal.negate(), normal).toVar();
  const shade = half(dot(n, light)).toVar();
  const highlight = pow(max(dot(n, normalize(light.add(toEye))), 0), gloss).mul(
    shine,
  );
  const sky = vec3(0.5, 0.7, 1)
    .mul(pow(float(1).sub(abs(facing)), 3))
    .mul(rim);
  const shown = color
    .mul(shade.mul(shade).mul(1.1).add(0.1))
    .add(highlight)
    .add(sky);
  return glow ? shown.add(glow) : shown;
}

export const LOOKS                                 = [
  {
    // The subject's own colors under the light, as matte clay
    name: "clay",
    look: (input) => ({
      rgb: lit(input, input.rgb, { gloss: 14, shine: 0.12, rim: 0.15 }),
    }),
  },
  {
    // Seas, land that rises from them and clouds that drift over both
    name: "planet",
    look: (input) => {
      const { local: p, time } = input;
      const [h, slope] = field(
        "planet",
        (q) => fbm(q.mul(3.4).add(7.3), 5),
        p,
        time,
      );
      const land = smoothstep(0, 0.04, h).toVar();
      const sea = mix(
        vec3(0.02, 0.06, 0.3),
        vec3(0.05, 0.5, 0.72),
        smoothstep(-0.4, 0, h),
      );
      const low = mix(
        vec3(0.82, 0.74, 0.46),
        vec3(0.14, 0.44, 0.1),
        smoothstep(0.02, 0.1, h),
      );
      const high = mix(
        vec3(0.42, 0.32, 0.22),
        vec3(1),
        smoothstep(0.38, 0.5, h),
      );
      const cloud = smoothstep(
        0.08,
        0.45,
        fbm(p.mul(2.6).add(drift(time, 0.12, 0.02, 0.06)), 4),
      )
        .mul(0.85)
        .toVar();
      const ground = mix(sea, mix(low, high, smoothstep(0.18, 0.36, h)), land);
      return {
        rgb: lit(input, mix(ground, vec3(1), cloud), {
          normal: relief(input.normal, slope.mul(land), 0.1),
          gloss: 50,
          shine: float(1).sub(land).mul(float(1).sub(cloud)),
          rim: 0.6,
        }),
        push: max(h, 0).mul(0.07),
      };
    },
  },
  {
    // A dark crust that drifts, with glowing cracks and plates that rise between them
    name: "lava",
    look: (input) => {
      const { local: p, time } = input;
      const [n, slope] = field(
        "lava",
        (q, t) =>
          abs(
            fbm(
              q
                .mul(2.8)
                .add(flow(q.mul(1.3).add(drift(t, 0, 0.08, 0)), 2).mul(0.5)),
              4,
            ),
          ),
        p,
        time,
      );
      const crack = float(1)
        .sub(smoothstep(0, 0.12, n))
        .toVar();
      const heat = sin(time.mul(2).add(n.mul(18)))
        .mul(0.25)
        .add(0.75);
      const fire = vec3(3, 0.85, 0.1)
        .mul(crack.mul(crack))
        .mul(heat)
        .add(vec3(0.9, 0.12, 0.02).mul(crack));
      return {
        rgb: lit(input, vec3(0.1, 0.07, 0.07).mul(n.mul(1.6).add(0.6)), {
          normal: relief(input.normal, slope, 0.12),
          gloss: 20,
          shine: 0.25,
          rim: 0.1,
          glow: fire,
        }),
        push: n.sub(0.12).mul(0.07),
      };
    },
  },
  {
    // Mother of pearl: a film whose hue follows the angle it is seen from
    name: "opal",
    look: (input) => {
      const { local: p, eye, rgb, time } = input;
      const bend = flow(
        p.mul(1.7).add(drift(time, 0.05, 0.08, 0.03)),
        3,
      ).toVar();
      const normal = normalize(input.normal.add(bend.mul(0.35))).toVar();
      const facing = abs(dot(normal, normalize(eye.sub(p))));
      const film = wheel(
        facing.mul(0.9).add(bend.x.mul(0.35)).add(p.y.mul(0.3)),
      );
      return {
        rgb: lit(input, mix(pale(rgb, 0.6), pale(film, 0.25), 0.5), {
          normal,
          gloss: 90,
          shine: 0.9,
          rim: 0.6,
        }),
      };
    },
  },
  {
    // Polished stone with dark veins
    name: "marble",
    look: (input) => {
      const { local: p, rgb } = input;
      const broad = pow(
        float(1).sub(abs(sin(p.y.mul(11).add(fbm(p.mul(2.6), 4).mul(6))))),
        5,
      );
      const fine = pow(
        float(1).sub(abs(sin(p.x.mul(23).add(fbm(p.mul(5).add(9)).mul(5))))),
        9,
      ).mul(0.5);
      const stone = mix(
        pale(rgb, 0.9),
        pale(rgb, 0.5),
        half(fbm(p.mul(1.5).add(3))),
      );
      return {
        rgb: lit(input, mix(stone, deep(rgb, 0.1), max(broad, fine)), {
          gloss: 120,
          shine: 0.9,
          rim: 0.35,
        }),
      };
    },
  },
  {
    // Ridges that wind like a brain coral's, slowly shifting
    name: "coral",
    look: (input) => {
      const { local: p, rgb, time } = input;
      const [h, slope] = field(
        "coral",
        (q, t) => {
          const w = q
            .add(flow(q.mul(1.2).add(drift(t, 0.03, 0.02, 0)), 2).mul(0.12))
            .mul(20)
            .toVar();
          return smoothstep(0, 0.9, abs(dot(sin(w), cos(w.yzx))));
        },
        p,
        time,
      );
      return {
        rgb: lit(input, mix(deep(rgb, 0.22), pale(rgb, 0.45), h), {
          normal: relief(input.normal, slope, 0.035),
          gloss: 30,
          shine: 0.35,
        }),
        push: h.mul(0.03),
      };
    },
  },
  {
    // Domed scales, each with a highlight
    name: "scales",
    look: (input) => {
      const { local: p, rgb } = input;
      const [h, slope] = field(
        "scales",
        (q) => float(1).sub(smoothstep(0.05, 0.62, cells(q.mul(9)).x)),
        p,
        input.time,
      );
      const tone = half(fbm(p.mul(1.6))).mul(0.7);
      return {
        rgb: lit(
          input,
          mix(deep(rgb, 0.2), mix(rgb, rgb.zxy, tone), h.mul(0.8).add(0.2)),
          {
            normal: relief(input.normal, slope, 0.05),
            gloss: 70,
            shine: 0.8,
            rim: 0.4,
          },
        ),
        push: h.mul(0.02),
      };
    },
  },
  {
    // Lines of light where the surface crosses a grid of planes, with a pulse that runs along them
    name: "neon",
    look: (input) => {
      const { local: p, rgb, time } = input;
      const f = abs(fract(p.mul(7)).sub(0.5));
      const edge = float(0.5)
        .sub(max(f.x, max(f.y, f.z)))
        .toVar();
      const line = float(1).sub(smoothstep(0.02, 0.07, edge));
      const halo = float(1)
        .sub(smoothstep(0.02, 0.3, edge))
        .mul(0.25);
      const run = half(sin(dot(p, vec3(5, 7, 3)).sub(time.mul(3))));
      const color = mix(rgb, rgb.yzx, half(sin(p.y.mul(4).add(time.mul(0.7)))));
      return {
        rgb: lit(input, deep(rgb, 0.06), {
          gloss: 80,
          shine: 0.6,
          glow: pale(color, 0.25)
            .mul(line.mul(run.mul(1.6).add(0.6)).add(halo))
            .mul(1.6),
        }),
      };
    },
  },
  {
    // Rings of light that run outward from a point and lift the surface as they pass
    name: "sonar",
    look: (input) => {
      const { local: p, rgb, time } = input;
      const d = length(p.sub(vec3(0.1, 0.3, 0.2))).toVar();
      const line = smoothstep(
        0.75,
        1,
        sin(d.mul(34).sub(time.mul(4.5))),
      ).toVar();
      const color = mix(
        pale(rgb, 0.2),
        wheel(d.mul(0.9).sub(time.mul(0.08))),
        0.5,
      );
      return {
        rgb: lit(input, deep(rgb, 0.12), {
          gloss: 60,
          shine: 0.5,
          glow: color.mul(line).mul(1.8),
        }),
        push: line.mul(0.018),
      };
    },
  },
  {
    // The whole surface swells and sinks, and light shows through its edges
    name: "jelly",
    look: (input) => {
      const { local: p, eye, rgb, time } = input;
      const [h, slope] = field(
        "jelly",
        (q, t) => mx_noise_float(q.mul(2.3).add(drift(t, 0.2, 0.45, 0))),
        p,
        time,
        0.03,
      );
      const normal = relief(input.normal, slope, 0.09).toVar();
      const through = pow(
        float(1).sub(abs(dot(normal, normalize(eye.sub(p))))),
        1.5,
      );
      return {
        rgb: lit(input, mix(deep(rgb, 0.5), rgb, half(h)), {
          normal,
          gloss: 140,
          shine: 1.2,
          rim: 0.2,
          glow: pale(rgb, 0.5).mul(through).mul(0.8),
        }),
        push: h.mul(0.075),
      };
    },
  },
  {
    // Small mirrors, each leaning its own way, that flash as the light finds them
    name: "disco",
    look: (input) => {
      const { local: p, rgb, time } = input;
      const tile = floor(p.mul(13)).toVar();
      const f = abs(fract(p.mul(13)).sub(0.5));
      const seam = smoothstep(0.42, 0.48, max(f.x, max(f.y, f.z))).toVar();
      const lean = vec3(
        mx_cell_noise_float(tile),
        mx_cell_noise_float(tile.add(17.3)),
        mx_cell_noise_float(tile.add(41.7)),
      )
        .sub(0.5)
        .toVar();
      const normal = normalize(
        input.normal
          .add(lean.mul(0.9))
          .add(sin(lean.mul(40).add(time.mul(0.8))).mul(0.15)),
      );
      const glass = mix(deep(rgb, 0.4), pale(rgb, 0.35), lean.x.add(0.5));
      return {
        rgb: lit(input, mix(glass, vec3(0.02), seam), {
          normal,
          gloss: 60,
          shine: float(1).sub(seam).mul(4),
          rim: 0.3,
        }),
      };
    },
  },
  {
    // Glowing gas that folds over itself, with stars that twinkle
    name: "nebula",
    look: ({ local: p, time, chance }) => {
      const q = p
        .add(flow(p.mul(1.4).add(drift(time, 0.04, 0.02, 0.03)), 3).mul(0.45))
        .toVar();
      const gas = half(fbm(q.mul(2.4), 4)).toVar();
      const dust = half(fbm(q.mul(1.3).add(5), 3));
      const color = mix(
        mix(
          vec3(0.05, 0.02, 0.16),
          vec3(0.85, 0.15, 0.6),
          smoothstep(0.3, 0.65, gas),
        ),
        vec3(0.2, 0.85, 1),
        smoothstep(0.45, 0.8, dust).mul(0.7),
      );
      const star = step(chance, 0.012)
        .mul(half(sin(time.mul(chance.mul(200).add(2)).add(chance.mul(900)))))
        .mul(1.6);
      return { rgb: color.mul(gas.mul(1.3).add(0.25)).add(star) };
    },
  },
  {
    // Varnished wood, its rings about the height
    name: "wood",
    look: (input) => {
      const { local: p } = input;
      const q = p.add(flow(p.mul(1.1), 2).mul(0.06)).toVar();
      const ring = fract(length(q.xz.add(0.13)).mul(30).add(q.y.mul(3)));
      const grain = fbm(vec3(q.x.mul(40), q.y.mul(3), q.z.mul(40)), 2)
        .mul(0.1)
        .add(1);
      return {
        rgb: lit(
          input,
          mix(
            vec3(0.78, 0.55, 0.3),
            vec3(0.36, 0.19, 0.08),
            pow(ring, 2.5),
          ).mul(grain),
          { gloss: 50, shine: 0.45, rim: 0.2 },
        ),
      };
    },
  },
  {
    // Glossy stripes that wind around the height, as on a barber's pole
    name: "candy",
    look: (input) => {
      const { local: p, rgb, time } = input;
      const s = sin(
        atan(p.z, p.x).mul(3).add(p.y.mul(13)).sub(time.mul(1.6)),
      ).toVar();
      const thin = smoothstep(0.12, 0.04, abs(s.add(0.55)));
      return {
        rgb: lit(
          input,
          mix(
            mix(pale(rgb, 0.92), rgb, smoothstep(-0.12, 0.12, s)),
            rgb.zxy,
            thin,
          ),
          { gloss: 110, shine: 1, rim: 0.4 },
        ),
      };
    },
  },
  {
    // A projected image: scan lines that climb, bright edges, and slices that jump aside
    name: "holo",
    look: ({ local: p, eye, normal, rgb, time }) => {
      const scan = half(sin(p.y.mul(70).sub(time.mul(7))));
      const slice = floor(p.y.mul(12).add(time.mul(0.7))).toVar();
      const jump = step(
        0.88,
        mx_cell_noise_float(vec3(slice, floor(time.mul(5)), 3)),
      ).toVar();
      const edge = pow(
        float(1).sub(abs(dot(normal, normalize(eye.sub(p))))),
        2,
      );
      return {
        rgb: mix(vec3(0.1, 0.9, 1), pale(rgb, 0.3), 0.3)
          .mul(scan.mul(0.5).add(0.15).add(edge.mul(1.4)))
          .add(jump.mul(0.4)),
        push: jump.mul(sin(slice.mul(12.9))).mul(0.05),
      };
    },
  },
];

// The title's stars: each a mirror facing its own way, which flashes and swells as the
// galaxy turns it toward the light, over a slow twinkle
const glimmer       = ({ local, eye, light, rgb, chance, time }) => {
  const up = fract(chance.mul(91.7)).mul(2).sub(1).toVar();
  const around = chance.mul(107);
  const facet = vec3(cos(around), sin(around), 0)
    .mul(sqrt(float(1).sub(up.mul(up))))
    .add(vec3(0, 0, up));
  const flash = pow(
    abs(dot(facet, normalize(normalize(eye.sub(local)).add(light)))),
    90,
  ).toVar();
  const twinkle = half(
    sin(time.mul(chance.mul(3).add(1.5)).add(chance.mul(50))),
  );
  return {
    rgb: rgb.mul(twinkle.mul(0.35).add(0.65).add(flash.mul(3))),
    grow: flash.add(1),
  };
};

// A look as one function of the program, which both ends of a splat's flight call
function shared(name        , look      )       {
  const run = Fn(
    ([local, normal, eye, light, rgb, time, chance]           ) => {
      const out = look({
        local,
        normal,
        eye,
        light,
        rgb,
        time,
        chance,
      }             );
      // No brighter than the canvas shows, so a blur of the picture spreads no light that was never seen
      return vec4(min(out.rgb ?? rgb, 1), out.push ?? 0);
    },
  ).setLayout({
    name: `look_${name}`,
    type: "vec4",
    inputs: ["local", "normal", "eye", "light", "rgb"]
      .map((each) => ({ name: each, type: "vec3" }))
      .concat(
        ["time", "chance"].map((each) => ({ name: each, type: "float" })),
      ),
  });
  return ({ local, normal, eye, light, rgb, time, chance }) => {
    const out = run(local, normal, eye, light, rgb, time, chance).toVar();
    return { rgb: out.xyz, push: out.w };
  };
}

const ALL = [...LOOKS, { name: "glimmer", look: glimmer }];
// The pool's list of looks
export const STAGE_LOOKS = [
  ...LOOKS.map(({ name, look }) => shared(name, look)),
  glimmer,
];

// A look's number for an element, 0 for none or an unknown name
export const lookOf = (name                    ) =>
  ALL.findIndex((each) => each.name === name) + 1;

export const LOOK_NAMES = LOOKS.map(({ name }) => name);

// The numbers of the looks a program of the stage holds, since each takes time to compile: the
// stars' and the plain light the title's remixes take, or every look in a lesson whose subjects
// change theirs, so a change compiles nothing
const PLAIN = [lookOf("clay"), lookOf("glimmer")];
const EVERY = ALL.map((_, k) => k + 1);
export const heldLooks = (textured         ) => (textured ? EVERY : PLAIN);


//# sourceURL=examples/projection-primer/looks.ts