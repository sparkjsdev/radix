// The 3D subjects, made here so the page loads nothing: a rose, a galaxy, linked
// rings, a few small objects and a floor. Each fits a ball of about 1.
import { Rows, quatCode } from "./glyphs.js";

                                           

export function hsl(h        , s        , l        )      {
  const k = (n        ) => (n + ((h % 360) + 360) / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n        ) =>
    l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

const mix = (a     , b     , t        )      => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

// A seeded generator, so a subject is the same on every visit
function random(seed        ) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// The QuatOct32 code of the shortest turn from +z to a unit normal
function facing(nx        , ny        , nz        ) {
  const w = 1 + nz;
  if (w < 1e-6) {
    return quatCode(1, 0, 0, 0);
  }
  const length = Math.hypot(-ny, nx, w);
  return quatCode(-ny / length, nx / length, 0, w / length);
}

                                    

// A thin disc at a point of a surface, facing its normal
function disc(
  rows      ,
  p     ,
  n     ,
  size        ,
  color     ,
  opacity        ,
) {
  rows.push(
    p[0],
    p[1],
    p[2],
    size,
    size,
    size * 0.15,
    color[0],
    color[1],
    color[2],
    opacity,
    facing(n[0], n[1], n[2]),
  );
}

// Discs over a parametric surface, their normals from its partial derivatives, on the side a sign picks
function surface(
  rows      ,
  count        ,
  rand              ,
  at                               ,
  look   
              
              
           
                                                     ,
  pick                         ,
  side = 1,
) {
  const h = 1e-3;
  for (let i = 0; i < count; i += 1) {
    const [u, v] = pick ? pick() : [rand(), rand()];
    const p = at(u, v);
    const pu = at(u + h, v);
    const pv = at(u, v + h);
    const a      = [pu[0] - p[0], pu[1] - p[1], pu[2] - p[2]];
    const b      = [pv[0] - p[0], pv[1] - p[1], pv[2] - p[2]];
    const n      = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const length = (Math.hypot(...n) || 1) * side;
    const { size, color, opacity = 0.9 } = look(u, v, p);
    disc(
      rows,
      p,
      [n[0] / length, n[1] / length, n[2] / length],
      size,
      color,
      opacity,
    );
  }
  return rows;
}

// Paul Nylander's rose: x runs from a petal's base to its edge, theta around the spiral of petals
function rosePoint(x        , theta        )      {
  const phi = (Math.PI / 2) * Math.exp(-theta / (8 * Math.PI));
  const wrap = (((3.6 * theta) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const edge = 1 - 0.5 * ((5 / 4) * (1 - wrap / Math.PI) ** 2 - 1 / 4) ** 2;
  const y = 1.95653 * x * x * (1.27689 * x * x - 1) ** 2 * Math.sin(phi);
  const r = edge * (x * Math.sin(phi) + y * Math.cos(phi));
  return [
    r * Math.sin(theta) * 1.25,
    edge * (x * Math.cos(phi) - y * Math.sin(phi)) * 1.25 - 0.4,
    r * Math.cos(theta) * 1.25,
  ];
}

// A rose in a hue. size scales its splats, so fewer of them still cover it.
export function rose(count        , hue        , size = 1) {
  const rand = random(7);
  const rows = new Rows(count);
  const deep = hsl(hue - 12, 0.9, 0.2);
  const body = hsl(hue, 0.92, 0.52);
  const tip = hsl(hue + 28, 1, 0.76);
  const petals = Math.floor(count * 0.9);
  const spacing = 2.6 / Math.sqrt(petals);
  // The outer petals, at small v, are the largest, so they get more and larger splats
  surface(
    rows,
    petals,
    rand,
    (u, v) => rosePoint(u, (-0.6 + v * 15.6) * Math.PI),
    (u, v) => {
      const shade = 0.5 + 0.5 * u;
      const color =
        u < 0.6 ? mix(deep, body, u / 0.6) : mix(body, tip, (u - 0.6) / 0.4);
      return {
        size: spacing * size * (0.5 + 0.8 * u) * (1.3 - 0.7 * v),
        color: mix(color, deep, v * 0.3).map((c) => c * shade)       ,
        opacity: 0.92,
      };
    },
    () => [Math.sqrt(rand()), rand() ** 1.7],
  );

  // The stem and two leaves
  const green = hsl(135, 0.6, 0.3);
  const light = hsl(105, 0.7, 0.5);
  const rest = count - petals;
  surface(
    rows,
    Math.floor(rest * 0.4),
    rand,
    (u, v) => {
      const y = -0.4 - u * 0.55;
      const bend = Math.sin(u * 2.2) * 0.08;
      return [
        Math.cos(v * 2 * Math.PI) * 0.03 + bend,
        y,
        Math.sin(v * 2 * Math.PI) * 0.03,
      ];
    },
    (u) => ({ size: 0.018 * size, color: mix(light, green, u) }),
  );
  for (const side of [-1, 1]) {
    surface(
      rows,
      Math.floor(rest * 0.3),
      rand,
      (u, v) => {
        const along = u * 0.42;
        const width = Math.sin(u * Math.PI) * 0.11 * (v - 0.5) * 2;
        return [
          side * (0.03 + along) + 0.06,
          -0.78 + along * 0.55 - width * width * 2 + (side > 0 ? 0 : 0.1),
          width,
        ];
      },
      (u, v) => ({
        size: 0.02 * size,
        color: mix(green, light, Math.abs(v - 0.5) * 2 * 0.7 + u * 0.3),
      }),
    );
  }
  return rows;
}

// A spiral galaxy of stars, each a point a pixel or two wide, a few of them larger and brighter
export function galaxy(count        , hue        ) {
  const rand = random(11);
  const rows = new Rows(count);
  const gauss = () =>
    Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  for (let i = 0; i < count; i += 1) {
    // A tenth in the bulge, a tenth scattered around the disc, and the rest along two arms
    const kind = rand();
    const [bulge, halo] = [kind < 0.08, kind > 0.82];
    const r = bulge
      ? Math.abs(gauss()) * 0.2
      : halo
        ? 0.15 + rand() * 1.2
        : 0.12 + rand() ** 0.85 * 1.05;
    const arm = Math.floor(rand() * 2) * Math.PI;
    const angle = halo
      ? rand() * 2 * Math.PI
      : arm + r * 5.4 + gauss() * (bulge ? 3 : 0.26 + 0.3 * (1 - r));
    const lift = gauss() * (bulge ? 0.1 : halo ? 0.22 : 0.03 + 0.02 * r);
    const warm = Math.exp(-r * 4);
    const bright = rand() ** 7;
    // Warm in the middle, then from blue to the lesson's hue along the arms
    const color = mix(
      hsl(hue - 45 + r * 110 + 40 * (rand() - 0.5), 0.9, 0.64 + 0.2 * bright),
      [1, 0.93, 0.82],
      Math.min(1, warm),
    );
    const size = 0.0012 + 0.001 * rand() + 0.004 * bright;
    rows.push(
      Math.cos(angle) * r,
      lift,
      Math.sin(angle) * r,
      size,
      size,
      size,
      color[0],
      color[1],
      color[2],
      0.55 + 0.45 * Math.max(bright, rand()),
    );
  }
  return rows;
}

// Places in the unit square that keep apart from each other, one after the other, where chance would leave clumps and gaps
function spread() {
  let i = 0;
  return ()                   => {
    i += 1;
    return [(i * 0.7548776662466927) % 1, (i * 0.5698402909980532) % 1];
  };
}

// A torus about the y axis, or about z when upright. Even spreads its splats apart, as few large ones need.
export function torus(
  count        ,
  major        ,
  minor        ,
  upright         ,
  look   
              
              
                                                     ,
  seed = 3,
  even = false,
) {
  const rand = random(seed);
  return surface(
    new Rows(count),
    count,
    rand,
    (u, v) => {
      const [a, b] = [u * 2 * Math.PI, v * 2 * Math.PI];
      const ring = major + minor * Math.cos(b);
      const p      = [
        ring * Math.cos(a),
        minor * Math.sin(b),
        ring * Math.sin(a),
      ];
      return upright ? [p[0], p[2], -p[1]] : p;
    },
    look,
    even ? spread() : undefined,
    -1,
  );
}

// A trefoil knot: a tube of a radius about a curve that winds twice around the z axis, in a ball of the given size
export function knot(
  count        ,
  size        ,
  tube        ,
  look   
              
              
                                                     ,
  seed = 13,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  const at = (t        )      => [
    ((2 + Math.cos(3 * t)) * Math.cos(2 * t) * size) / 3,
    ((2 + Math.cos(3 * t)) * Math.sin(2 * t) * size) / 3,
    (Math.sin(3 * t) * size) / 3,
  ];
  for (let i = 0; i < count; i += 1) {
    const [u, v] = [rand(), rand()];
    const t = u * 2 * Math.PI;
    const [c, ahead] = [at(t), at(t + 1e-3)];
    // The curve's direction, the level direction across it, and the third
    const along = Math.hypot(ahead[0] - c[0], ahead[1] - c[1], ahead[2] - c[2]);
    const d      = [
      (ahead[0] - c[0]) / along,
      (ahead[1] - c[1]) / along,
      (ahead[2] - c[2]) / along,
    ];
    const flat = Math.hypot(d[0], d[1]);
    const a      = [d[1] / flat, -d[0] / flat, 0];
    const b      = [
      a[1] * d[2] - a[2] * d[1],
      a[2] * d[0] - a[0] * d[2],
      a[0] * d[1] - a[1] * d[0],
    ];
    const [ca, sa] = [Math.cos(v * 2 * Math.PI), Math.sin(v * 2 * Math.PI)];
    const n      = [
      a[0] * ca + b[0] * sa,
      a[1] * ca + b[1] * sa,
      a[2] * ca + b[2] * sa,
    ];
    const { size: splat, color, opacity = 0.9 } = look(u, v);
    disc(
      rows,
      [c[0] + n[0] * tube, c[1] + n[1] * tube, c[2] + n[2] * tube],
      n,
      splat,
      color,
      opacity,
    );
  }
  return rows;
}

export function sphere(
  count        ,
  radius        ,
  look   
              
              
           
                                                     ,
  seed = 5,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const ring = Math.sqrt(1 - y * y);
    const angle = i * Math.PI * (3 - Math.sqrt(5)) + rand() * 0.1;
    const n      = [Math.cos(angle) * ring, y, Math.sin(angle) * ring];
    const p      = [n[0] * radius, n[1] * radius, n[2] * radius];
    const {
      size,
      color,
      opacity = 0.9,
    } = look(angle / (2 * Math.PI), (y + 1) / 2, p);
    disc(rows, p, n, size, color, opacity);
  }
  return rows;
}

// A spiral shell, widening from its tip
export function shell(
  count        ,
  look   
              
              
                                                     ,
  seed = 9,
  even = false,
) {
  const rand = random(seed);
  const next = spread();
  return surface(
    new Rows(count),
    count,
    rand,
    (u, v) => {
      const turn = u * 5 * Math.PI;
      const tube = 0.02 + 0.2 * u;
      const ring = 0.3 * u + tube * Math.cos(v * 2 * Math.PI);
      return [
        ring * Math.cos(turn),
        0.5 - 0.85 * u + tube * Math.sin(v * 2 * Math.PI),
        ring * Math.sin(turn),
      ];
    },
    look,
    () => {
      const [u, v] = even ? next() : [rand(), rand()];
      return [Math.sqrt(u), v];
    },
    -1,
  );
}

// A level floor of small discs in staggered rows, about the origin at a height
export function floor(
  width        ,
  depth        ,
  spacing        ,
  y        ,
  color     ,
  opacity = 0.7,
) {
  const rows = new Rows();
  const up = facing(0, 1, 0);
  for (let k = 0; k * spacing <= depth; k += 1) {
    for (
      let x = -width / 2 + (k % 2) * spacing * 0.5;
      x <= width / 2;
      x += spacing
    ) {
      rows.push(
        x,
        y,
        k * spacing - depth / 2,
        spacing * 0.22,
        spacing * 0.22,
        spacing * 0.03,
        color[0],
        color[1],
        color[2],
        opacity,
        up,
      );
    }
  }
  return rows;
}

// Balls scattered through the outer part of a ball of a radius, so its middle is no denser on screen
export function cloud(
  count        ,
  radius        ,
  look                                                                 ,
  seed = 23,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const [up, around, far] = [
      rand() * 2 - 1,
      rand() * 2 * Math.PI,
      Math.cbrt(0.2 + 0.8 * rand()),
    ];
    const flat = Math.sqrt(1 - up * up) * far * radius;
    const { size, color, opacity = 0.9 } = look(far);
    rows.push(
      Math.cos(around) * flat,
      up * far * radius,
      Math.sin(around) * flat,
      size,
      size,
      size,
      color[0],
      color[1],
      color[2],
      opacity,
    );
  }
  return rows;
}

// Flat discs lying on a level square about the origin, spread apart
export function pond(
  count        ,
  width        ,
  look                                                      ,
) {
  const rows = new Rows(count);
  const next = spread();
  for (let i = 0; i < count; i += 1) {
    const [u, v] = next();
    const { size, color, opacity = 0.9 } = look();
    disc(
      rows,
      [(u - 0.5) * width, 0, (v - 0.5) * width],
      [0, 1, 0],
      size,
      color,
      opacity,
    );
  }
  return rows;
}

const cross = (a     , b     )      => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a     )      => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

// A long flat splat at a point: its long axis runs along a direction, and it faces a normal
function stroke(
  rows      ,
  p     ,
  along     ,
  normal     ,
  long        ,
  short        ,
  color     ,
  opacity        ,
  thick = short * 0.15,
) {
  const x = unit(along);
  const y = unit(cross(normal, x));
  const z = cross(x, y);
  // The quaternion of the rotation whose columns are x, y and z
  const trace = x[0] + y[1] + z[2];
  let q                                  ;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4];
  } else if (x[0] > y[1] && x[0] > z[2]) {
    const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2;
    q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  } else if (y[1] > z[2]) {
    const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2;
    q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  } else {
    const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2;
    q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s];
  }
  rows.push(
    p[0],
    p[1],
    p[2],
    long,
    short,
    thick,
    color[0],
    color[1],
    color[2],
    opacity,
    quatCode(...q),
  );
}

// Strokes over a ball, each along a direction that turns with its place, as a painter's brush goes
export function brushed(
  count        ,
  radius        ,
  look   
              
              
                                                                    ,
  seed = 29,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const [u, v] = [rand(), rand()];
    const [around, up] = [u * 2 * Math.PI, 1 - 2 * v];
    const flat = Math.sqrt(1 - up * up);
    const n      = [Math.cos(around) * flat, up, Math.sin(around) * flat];
    const east = unit(cross([0, 1, 0], n));
    const north = cross(n, east);
    // The direction swirls: it turns as the place goes around and up
    const turn =
      0.5 + 1.1 * Math.sin(around * 3 + up * 4) + 0.3 * (rand() - 0.5);
    const along      = [
      east[0] * Math.cos(turn) + north[0] * Math.sin(turn),
      east[1] * Math.cos(turn) + north[1] * Math.sin(turn),
      east[2] * Math.cos(turn) + north[2] * Math.sin(turn),
    ];
    const { long, short, color, opacity = 0.95 } = look(u, v);
    stroke(
      rows,
      [n[0] * radius, n[1] * radius, n[2] * radius],
      along,
      n,
      long,
      short,
      color,
      opacity,
    );
  }
  return rows;
}

// A ball of yarn: strokes end to end along circles around the ball, each circle about an axis of its own
export function wound(
  circles        ,
  per        ,
  radius        ,
  look                       
                 
                  
                   
               
                     
   ,
  seed = 31,
) {
  const rand = random(seed);
  const rows = new Rows(circles * per);
  for (let c = 0; c < circles; c += 1) {
    const [up, around] = [rand() * 2 - 1, rand() * 2 * Math.PI];
    const flat = Math.sqrt(1 - up * up);
    const axis      = [Math.cos(around) * flat, up, Math.sin(around) * flat];
    const a = unit(
      cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]),
    );
    const b = cross(axis, a);
    // Later circles lie over earlier ones
    const r = radius * (0.9 + (0.1 * c) / circles);
    const { long, short, thick, color, opacity = 1 } = look(c);
    for (let k = 0; k < per; k += 1) {
      const t = ((k + rand() * 0.3) / per) * 2 * Math.PI;
      const n      = [
        a[0] * Math.cos(t) + b[0] * Math.sin(t),
        a[1] * Math.cos(t) + b[1] * Math.sin(t),
        a[2] * Math.cos(t) + b[2] * Math.sin(t),
      ];
      stroke(
        rows,
        [n[0] * r, n[1] * r, n[2] * r],
        cross(axis, n),
        n,
        long,
        short,
        color,
        opacity,
        thick,
      );
    }
  }
  return rows;
}

// Spines that stand out from a ball, each a stroke along its way out
export function spines(
  count        ,
  inner        ,
  outer        ,
  look                                                       ,
  seed = 37,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const up = 1 - (2 * (i + 0.5)) / count;
    const around = i * Math.PI * (3 - Math.sqrt(5));
    const flat = Math.sqrt(1 - up * up);
    const n      = [Math.cos(around) * flat, up, Math.sin(around) * flat];
    const reach = inner + (outer - inner) * (0.6 + 0.4 * rand());
    const middle = (inner + reach) / 2;
    const { short, color, opacity = 1 } = look();
    // A spine has no face, so it lies in any plane through its length
    stroke(
      rows,
      [n[0] * middle, n[1] * middle, n[2] * middle],
      n,
      unit(cross(n, [n[1], n[2], -n[0]])),
      (reach - inner) / 2 / Math.sqrt(8),
      short,
      color,
      opacity,
    );
  }
  return rows;
}

// Round strokes strewn through the outer part of a ball of a radius, each along a direction of its own
export function strewn(
  count        ,
  radius        ,
  look                                                                     ,
  seed = 59,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const [up, around, far] = [
      rand() * 2 - 1,
      rand() * 2 * Math.PI,
      Math.cbrt(0.2 + 0.8 * rand()),
    ];
    const flat = Math.sqrt(1 - up * up) * far * radius;
    const [tilt, turn] = [rand() * 2 - 1, rand() * 2 * Math.PI];
    const level = Math.sqrt(1 - tilt * tilt);
    const along      = [Math.cos(turn) * level, tilt, Math.sin(turn) * level];
    const { long, short, color, opacity = 1 } = look();
    stroke(
      rows,
      [Math.cos(around) * flat, up * far * radius, Math.sin(around) * flat],
      along,
      unit(cross(along, [along[1], along[2], -along[0]])),
      long,
      short,
      color,
      opacity,
      short,
    );
  }
  return rows;
}

// Strokes that stand upright, round across, each at a place
export function standing(
  count        ,
  place                               ,
  look   
              
              
                                                                    ,
  seed = 41,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const [u, v] = [rand(), rand()];
    const { long, short, color, opacity = 1 } = look(u, v);
    stroke(
      rows,
      place(u, v),
      [0, 1, 0],
      [0, 0, 1],
      long,
      short,
      color,
      opacity,
      short,
    );
  }
  return rows;
}

// Bursts of sparks: small balls along rays from each burst's center, which droop as they go out.
// A spark's opacity is how far out it is, from 0.15 to 1, for a projection to read
export function bursts(
  each                                           ,
  rays        ,
  per        ,
  size        ,
) {
  const rows = new Rows(each.length * rays * per);
  for (const { at, radius, color } of each) {
    for (let i = 0; i < rays; i += 1) {
      const up = 1 - (2 * (i + 0.5)) / rays;
      const around = i * Math.PI * (3 - Math.sqrt(5));
      const flat = Math.sqrt(1 - up * up);
      for (let k = 1; k <= per; k += 1) {
        const far = k / per;
        const out = radius * far;
        rows.push(
          at[0] + Math.cos(around) * flat * out,
          at[1] + up * out - 0.3 * radius * far * far,
          at[2] + Math.sin(around) * flat * out,
          size,
          size,
          size,
          color[0],
          color[1],
          color[2],
          0.15 + 0.85 * far,
        );
      }
    }
  }
  return rows;
}

// A bank of cloud: balls in a wide low heap over a level base, high is 0 at the base and 1 at the top
export function heap(
  count        ,
  look                                                                  ,
  seed = 47,
) {
  const rand = random(seed);
  const rows = new Rows(count);
  for (let i = 0; i < count; i += 1) {
    const x = (rand() + rand() - 1) * 1.15;
    const high = rand() ** 1.5;
    // Tallest in the middle, with a few towers
    const top =
      (1 - (x / 1.2) ** 2) *
      (0.45 + 0.25 * Math.sin(x * 5 + 1) + 0.15 * Math.sin(x * 11));
    const { size, color, opacity = 0.9 } = look(high);
    rows.push(
      x,
      -0.3 + high * top,
      (rand() - 0.5) * 0.6 * (1 - high * 0.5),
      size,
      size,
      size,
      color[0],
      color[1],
      color[2],
      opacity,
    );
  }
  return rows;
}

// A vase: a surface turned about the y axis, with a lip, a neck, a belly and a narrow foot
export function vase(
  count        ,
  look   
              
              
                                                     ,
  seed = 53,
  even = true,
) {
  const rand = random(seed);
  return surface(
    new Rows(count),
    count,
    rand,
    (u, v) => {
      const radius =
        0.2 +
        0.36 * Math.sin(Math.PI * v ** 0.8) ** 1.3 +
        0.12 * Math.exp(-((v / 0.05) ** 2)) -
        0.07 * Math.exp(-(((v - 0.14) / 0.08) ** 2));
      return [
        radius * Math.cos(u * 2 * Math.PI),
        0.9 - 1.8 * v,
        radius * Math.sin(u * 2 * Math.PI),
      ];
    },
    look,
    even ? spread() : undefined,
  );
}

// The first lesson's splat: its scales and its turn, a tilt about z then about y
export const ONE = { scales: [0.5, 0.25, 0.19]       , tilt: 0.45, yaw: 0.5 };

export function oneQuat() {
  const [cz, sz, cy, sy] = [
    Math.cos(ONE.tilt / 2),
    Math.sin(ONE.tilt / 2),
    Math.cos(ONE.yaw / 2),
    Math.sin(ONE.yaw / 2),
  ];
  // q = qy * qz
  return { x: sy * sz, y: sy * cz, z: cy * sz, w: cy * cz };
}


//# sourceURL=examples/projection-primer/subjects.ts