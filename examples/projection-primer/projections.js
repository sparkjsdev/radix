// The projections this page defines (docs/projection.md). The lessons teach the
// members used here, and the page's own text, chips and glow are drawn by the first two.
import * as THREE from "three";
                                                 
import {
  GpuEncoding,
  GpuSplatMath,
  SplatProjection,
  TSL,
                          
                      
                    
                        
                     
               
} from "@sparkjsdev/radix";

const {
  If,
  abs,
  clamp,
  cross,
  dot,
  exp,
  float,
  floatBitsToUint,
  floor,
  fract,
  fwidth,
  length,
  log,
  mat3,
  max,
  min,
  mix,
  normalize,
  pow,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  time,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
} = TSL;

const ewa = SplatProjection.get("ewa");
const raygs = SplatProjection.get("raygs");

function additive(material              ) {
  material.blendDst = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneFactor;
}

// A varying's place in the quad as texture coordinates, with v up
const quadUv = (v               ) =>
  v.uv.div(v.cutoff).mul(vec2(0.5, -0.5)).add(0.5);

// How wide half the quad is, in pixels
const halfQuadPixels = (m         ) => float(1).div(max(fwidth(m), 1e-5));

// ---- The page's text and chips ----

// A chip's fill: its color, how lit it is and how pressed, 0 to 1
                           
                                  
              
                  
 

const chipWord = uniform(0, "uint");
const bits = (value        , count        ) =>
  Math.round(Math.max(0, Math.min(1, value)) * (2 ** count - 1));
const packChip = ({ color, lit, pressed }          ) =>
  (bits(color[0], 6) |
    (bits(color[1], 6) << 6) |
    (bits(color[2], 6) << 12) |
    (bits(lit, 7) << 18) |
    (bits(pressed, 6) << 25) |
    (1 << 31)) >>>
  0;
const field = (word         , shift        , count        ) =>
  float(word.shiftRight(uint(shift)).bitAnd(uint(2 ** count - 1))).div(
    2 ** count - 1,
  );

// Text is one splat per raster pixel. The alpha part makes each a tent a pixel
// wide, as 1 - (1 - opacity)^tent, so overlapping splats blend "over" to exactly
// the bilinear raster. Each chip is an object whose projectionData is its look,
// which bind packs into a word for the color part.
SplatProjection.define("primer-ink", {
  extends: "ewa",
  headWords: ewa.headWords + 1,
  varyings: { chip: "uint" },
  bind: (data                      ) => {
    chipWord.value = data ? packChip(data) : 0;
  },
  project(ctx) {
    const base = ewa.project(ctx);
    return { ...base, head: [...base.head, chipWord] };
  },
  vertex: {
    quadSize: (ctx) => ({
      ...SplatProjection.fixedQuadSize(ctx),
      cutoffStdDev: float(2),
    }),
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      ctx.out.get("chip").assign(ctx.head[ewa.headWords]);
    },
  },
  fragment: {
    alpha: ({ varyings: v }) => {
      const tent = max(float(1).sub(abs(v.uv.x).mul(0.5)), 0).mul(
        max(float(1).sub(abs(v.uv.y).mul(0.5)), 0),
      );
      return float(1).sub(pow(float(1).sub(min(v.opacity, 1).mul(0.98)), tent));
    },
    color: ({ varyings: v, rgb, alpha }) => {
      const tint = vec3(
        field(v.chip, 0, 6),
        field(v.chip, 6, 6),
        field(v.chip, 12, 6),
      );
      // A level over 1 is light off the glass, white over the chip's color
      const fill = tint
        .mul(mix(0.26, 1, field(v.chip, 18, 7)))
        .add(field(v.chip, 25, 6).mul(0.3))
        .mul(min(rgb, 1))
        .add(max(rgb.sub(1), 0));
      return {
        rgb: select(v.chip.shiftRight(uint(31)).equal(uint(1)), fill, rgb),
        alpha,
      };
    },
  },
});

// ---- The glow behind the stage ----

export const glow = { level: uniform(0.1) };

// The material callback: additive blending, which needs no order
SplatProjection.define("primer-glow", {
  extends: "ewa",
  fragment: {
    color: ({ rgb, alpha }) => ({ rgb, alpha: alpha.mul(glow.level) }),
  },
  material: additive,
});

// ---- Lesson 1: one splat's quad, outline and falloff ----

export const anatomy = {
  // How much the quad's outline, the ring and the falloff show
  quad: uniform(0),
  snap: uniform(1),
  ring: uniform(0),
  fill: uniform(1),
  // The ring's radius, in standard deviations
  ringAt: uniform(1),
  // The share of its size the quad keeps
  cut: uniform(1),
  // One corner, as signs, and how brightly it is marked
  corner: uniform(new THREE.Vector2(-1, -1)),
  cornerLit: uniform(0),
  // How much the quad shows its uv as red and green, and its alpha as white
  uv: uniform(0),
  alpha: uniform(0),
};

SplatProjection.define("primer-anatomy", {
  extends: "ewa",
  vertex: {
    quadSize(ctx) {
      const size = SplatProjection.fixedQuadSize(ctx);
      return { ...size, cutoffStdDev: size.cutoffStdDev.mul(anatomy.cut) };
    },
  },
  fragment({ varyings: v }) {
    const d2 = dot(v.uv, v.uv).toVar();
    const falloff = v.opacity.mul(exp(d2.mul(-0.5)));

    // The quad the vertex stage placed: its edge, and a dot on each corner. Small splats show none.
    const place = v.uv.div(v.cutoff.mul(anatomy.snap)).toVar();
    const q = abs(place).toVar();
    const m = max(q.x, q.y).toVar();
    const pixels = halfQuadPixels(m).toVar();
    const large = smoothstep(10, 40, pixels);
    const edge = float(1).sub(smoothstep(1, 2.2, abs(m.sub(0.97)).mul(pixels)));
    const corner = float(1).sub(
      smoothstep(4, 5.5, length(q.sub(0.97)).mul(pixels)),
    );
    const marked = float(1)
      .sub(
        smoothstep(
          8,
          10,
          length(place.sub(anatomy.corner.mul(0.97))).mul(pixels),
        ),
      )
      .mul(anatomy.cornerLit);
    const outline = max(max(edge.mul(0.7), corner).mul(anatomy.quad), marked)
      .mul(large)
      .mul(select(m.lessThan(1.02), 1, 0));

    // A ring at a distance from the center
    const r = d2.sqrt().toVar();
    const ring = float(1)
      .sub(
        smoothstep(
          0.8,
          1.8,
          abs(r.sub(anatomy.ringAt)).div(max(fwidth(r), 1e-5)),
        ),
      )
      .mul(anatomy.ring)
      .mul(large);

    const line = max(outline, ring.mul(0.8));
    const shown = mix(
      mix(v.rgb, vec3(1), anatomy.alpha),
      vec3(place.mul(0.5).add(0.5), 0.2),
      anatomy.uv.mul(large),
    );
    const alpha = mix(falloff.mul(anatomy.fill), 0.92, anatomy.uv.mul(large));
    return SplatProjection.output(mix(shown, vec3(1), line), max(alpha, line));
  },
});

// ---- Lessons 2 and 3: the parts of the fragment and vertex stages over ewa ----

export const parts = {
  // How much of each part shows, 0 to 1
  shape: uniform(0),
  alpha: uniform(0),
  color: uniform(0),
  thin: uniform(0),
  quad: uniform(0),
  wave: uniform(0),
  // distanceSquared: the radius of the ring it measures from, in standard deviations
  ring: uniform(0),
  // alpha: the disc's radius in standard deviations
  radius: uniform(1.26),
  tint: uniform(new THREE.Color(1, 1, 1)),
  // decode: the share of the splats drawn
  share: uniform(1),
  // quadSize: the share of its size the quad keeps
  size: uniform(1),
  // placeCorner: how far a corner is pushed, in the screen's shorter side
  push: uniform(0),
  // center: how far a quad moves from the view's middle, as a share of its splat's distance from it
  apart: uniform(0),
  spread: uniform(0),
};

SplatProjection.define("primer-parts", {
  extends: "ewa",
  vertex: {
    // Only the splats whose own number, from their color, is under the share
    decode(ctx) {
      const look = ewa.vertex.decode(ctx);
      const own = fract(dot(look.rgb, vec3(91, 57, 23)));
      return {
        ...look,
        visible: look.visible.and(
          own.lessThan(mix(2, parts.share, parts.thin)),
        ),
      };
    },
    quadSize(ctx) {
      const size = SplatProjection.gaussianQuadSize(ctx);
      return {
        ...size,
        cutoffStdDev: size.cutoffStdDev.mul(mix(1, parts.size, parts.quad)),
      };
    },
    // Each corner is pushed sideways along a wave that runs up the screen, and each quad
    // moves whole, away from the view's middle, by where the center part says its splat is
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      const at = ctx.out.get("position");
      const size = ctx.view.renderSize;
      const push = sin(at.y.div(at.w).mul(14).add(time.mul(3)))
        .mul(parts.push)
        .mul(parts.wave)
        .mul(min(size.x, size.y))
        .mul(2)
        .div(size.x);
      const mid = ewa.vertex.center(ctx);
      const by = vec4(mid.xy.mul(parts.spread).mul(parts.apart), 0, 0);
      at.assign(
        vec4(at.x.add(push.mul(at.w)), at.yzw).add(ctx.view.projection.mul(by)),
      );
    },
  },
  fragment: {
    // From a ring about the center: ewa's distance while the ring's radius is 0, and narrower as it grows
    distanceSquared({ varyings: v }) {
      const ring = parts.ring.mul(parts.shape);
      const off = length(v.uv).sub(ring);
      return off.mul(off).mul(ring.mul(ring).mul(6).add(1));
    },
    // A Gaussian, or a hard disc; the quad's edge shows while its size is the slider's
    alpha({ varyings: v, distanceSquared, params }) {
      const d2 = distanceSquared .toVar();
      const soft = SplatProjection.fragmentAlpha(d2, v.opacity, params.falloff);
      const hard = select(
        d2.lessThan(parts.radius.mul(parts.radius)),
        v.opacity,
        0,
      );
      const m = max(abs(v.uv.x), abs(v.uv.y)).div(v.cutoff).toVar();
      const edge = smoothstep(
        2.5,
        1,
        float(1).sub(m).mul(halfQuadPixels(m)),
      ).mul(smoothstep(3, 8, halfQuadPixels(m)));
      return max(
        mix(soft, hard, parts.alpha),
        edge.mul(parts.quad).mul(0.55).mul(v.opacity),
      );
    },
    color: ({ rgb, alpha }) => ({
      rgb: mix(
        rgb,
        dot(rgb, vec3(0.3, 0.6, 0.1))
          .mul(1.5)
          .add(0.08)
          .mul(parts.tint),
        parts.color,
      ),
      alpha,
    }),
  },
});

// ---- Lesson 4: words and varyings of its own over raygs, which takes a splat's scales and quaternion ----

export const words = {
  // How much the splats show which way they face as a color, and how much they are lit from it
  facing: uniform(0),
  lit: uniform(0),
  // The steps each of the facing's two numbers is packed in
  steps: uniform(65535),
  // Toward the light, in the head's space
  light: uniform(new THREE.Vector3(0.4, 0.5, 0.75)),
  shine: uniform(0),
  // How far the facing tilts toward each corner of the quad
  tilt: uniform(0),
};

// A unit vector that points toward the viewer, from its x and y
const toward = (xy         ) =>
  vec3(xy, sqrt(max(float(1).sub(dot(xy, xy)), 0)));

// One more head word, the way a flat splat faces, and one more word per eye, the way to that eye. Two
// varyings carry them to the fragment stage, which lights the splat.
SplatProjection.define("primer-words", {
  extends: "raygs",
  headWords: raygs.headWords + 1,
  eyeWords: raygs.eyeWords + 1,
  varyings: { facing: "vec3", toEye: "vec3" },
  project(ctx                         ) {
    const base = raygs.project(ctx);
    const scales = ctx.splat.splat.get("scales");
    // A flat splat faces along its thin axis, toward the head
    const thin = select(
      scales.x.lessThan(min(scales.y, scales.z)),
      vec3(1, 0, 0),
      select(scales.y.lessThan(scales.z), vec3(0, 1, 0), vec3(0, 0, 1)),
    );
    const facing = GpuSplatMath.quatRotate(
      normalize(ctx.splat.splat.get("quaternion")),
      thin,
    ).toVar();
    facing.assign(
      select(
        dot(facing, ctx.head.center).greaterThan(0),
        facing.negate(),
        facing,
      ),
    );
    const packed = floor(facing.xy.mul(0.5).add(0.5).mul(words.steps).add(0.5));
    const word = uint(packed.x).bitOr(uint(packed.y).shiftLeft(uint(16)));
    const eyes = base.eyes.map((list, v) => {
      const eye = SplatProjection.splatInView(
        ctx.splat,
        SplatProjection.eyeFrame(v),
        ctx.params,
      );
      return [
        ...list,
        GpuEncoding.encodeHalf2(normalize(eye.center.negate()).xy),
      ];
    });
    return { ...base, head: [...base.head, word], eyes };
  },
  vertex: {
    placeCorner(ctx                    ) {
      // The splat's center on the screen, then the corner, for the way from one to the other
      const center = ctx.view.projection
        .mul(vec4(raygs.vertex.center(ctx), 1))
        .toVar();
      const middle = center.xy.div(center.w).toVar();
      raygs.vertex.placeCorner(ctx);
      const at = ctx.out.get("position");
      const out = normalize(
        at.xy.div(at.w).sub(middle).mul(ctx.view.renderSize).add(1e-6),
      )
        .mul(length(ctx.corner))
        .mul(Math.SQRT1_2);

      const word = ctx.head[raygs.headWords];
      const xy = vec2(
        float(word.bitAnd(uint(0xffff))),
        float(word.shiftRight(uint(16))),
      )
        .div(words.steps)
        .mul(2)
        .sub(1);
      ctx.out
        .get("facing")
        .assign(toward(xy).add(vec3(out.mul(words.tilt), 0)));
      ctx.out
        .get("toEye")
        .assign(toward(GpuEncoding.decodeHalf2(ctx.eye[raygs.eyeWords])));
    },
  },
  fragment: {
    color({ varyings: v, rgb, alpha }              ) {
      const facing = normalize(v.facing).toVar();
      const half = normalize(words.light.add(v.toEye));
      // Half of the light wraps around, so a splat that faces away is dim, not black
      const wrapped = dot(facing, words.light).mul(0.5).add(0.5);
      const lit = rgb
        .mul(wrapped.mul(wrapped).mul(1.25).add(0.2))
        .add(pow(max(dot(facing, half), 0), 30).mul(words.shine));
      return {
        rgb: mix(
          mix(rgb, facing.mul(0.5).add(0.5), words.facing),
          lit,
          words.lit,
        ),
        alpha,
      };
    },
  },
});

// ---- Lesson 7: the order, and the blend ----

export const order = {
  reversed: uniform(0),
  // A splat is drawn when its sort distance is at least this, as the first of the order are
  cut: uniform(-1e6),
  // How far before the cut a splat still shows as just drawn, in sort distance
  glow: uniform(0.1),
  // How much of its light a splat adds, where the blend adds
  gain: uniform(1),
};

// Larger draws first, so 64 minus the distance draws the nearest first
const sortKey = (center         ) => {
  const distance = length(center);
  return select(
    order.reversed.greaterThan(0.5),
    float(64).sub(distance),
    distance,
  );
};
const sortDistance = ({ head }                              ) =>
  sortKey(head.center);

// One more head word: 0 for a splat past the cut, else how newly drawn it is, with a 1 beside it
const orderDef = {
  extends: "ewa",
  sortDistance,
  headWords: ewa.headWords + 1,
  varyings: { fresh: "float" },
  project(ctx                       ) {
    const base = ewa.project(ctx);
    const before = sortKey(ctx.head.center).sub(order.cut).toVar();
    const fresh = clamp(float(1).sub(before.div(order.glow)), 0, 1);
    const drawn = before.greaterThanEqual(0);
    return {
      ...base,
      head: [
        ...base.head,
        select(drawn, GpuEncoding.encodeHalf2(vec2(fresh, 1)), uint(0)),
      ],
      visible: base.visible.and(drawn),
    };
  },
  vertex: {
    decode(ctx                                     ) {
      const look = ewa.vertex.decode(ctx);
      return {
        ...look,
        visible: look.visible.and(ctx.head[ewa.headWords].notEqual(uint(0))),
      };
    },
    placeCorner(ctx                    ) {
      ewa.vertex.placeCorner(ctx);
      ctx.out
        .get("fresh")
        .assign(GpuEncoding.decodeHalf2(ctx.head[ewa.headWords]).x);
    },
  },
  fragment: {
    color: ({ varyings: v, rgb, alpha }              ) => ({
      rgb: mix(rgb, vec3(1), v.fresh.mul(0.8)),
      alpha: alpha.mul(order.gain),
    }),
  },
}         ;

SplatProjection.define("primer-order", orderDef);
// With the blend the material callback sets
SplatProjection.define("primer-order-add", { ...orderDef, material: additive });

// ---- Lessons 5 and 6: stamps ----

export const STAMPS = [
  "disc",
  "star",
  "heart",
  "ring",
  "letter",
  "moon",
  "bolt",
  "gem",
  "clover",
]         ;
                                            
const STAMP_SIZE = 96;

const shapes         
                           
                                       
  = {
  disc(g) {
    g.beginPath();
    g.arc(0, 0, 0.8, 0, Math.PI * 2);
    g.fill();
  },
  star(g) {
    g.beginPath();
    for (let k = 0; k < 10; k += 1) {
      const r = k % 2 === 0 ? 0.95 : 0.42;
      g.lineTo(
        Math.sin((k * Math.PI) / 5) * r,
        -Math.cos((k * Math.PI) / 5) * r,
      );
    }
    g.fill();
  },
  heart(g) {
    g.beginPath();
    g.moveTo(0, 0.85);
    g.bezierCurveTo(-1.35, -0.1, -0.6, -1.1, 0, -0.38);
    g.bezierCurveTo(0.6, -1.1, 1.35, -0.1, 0, 0.85);
    g.fill();
  },
  ring(g) {
    g.lineWidth = 0.3;
    g.beginPath();
    g.arc(0, 0, 0.72, 0, Math.PI * 2);
    g.stroke();
  },
  moon(g) {
    g.beginPath();
    g.arc(0, 0, 0.9, 0, Math.PI * 2);
    g.fill();
    g.globalCompositeOperation = "destination-out";
    g.beginPath();
    g.arc(0.38, -0.2, 0.74, 0, Math.PI * 2);
    g.fill();
    g.globalCompositeOperation = "source-over";
  },
  bolt(g) {
    g.beginPath();
    for (const [x, y] of [
      [0.2, -0.95],
      [-0.55, 0.12],
      [-0.05, 0.12],
      [-0.25, 0.95],
      [0.6, -0.2],
      [0.08, -0.2],
    ]) {
      g.lineTo(x, y);
    }
    g.fill();
  },
  gem(g) {
    g.beginPath();
    for (const [x, y] of [
      [0, -0.92],
      [0.72, 0],
      [0, 0.92],
      [-0.72, 0],
    ]) {
      g.lineTo(x, y);
    }
    g.fill();
  },
  clover(g) {
    for (let k = 0; k < 4; k += 1) {
      g.beginPath();
      g.arc(
        Math.cos((k * Math.PI) / 2) * 0.42,
        Math.sin((k * Math.PI) / 2) * 0.42,
        0.42,
        0,
        Math.PI * 2,
      );
      g.fill();
    }
  },
};

function stampCanvas(draw                                       ) {
  const g = Object.assign(document.createElement("canvas"), {
    width: STAMP_SIZE,
    height: STAMP_SIZE,
  }).getContext("2d", { willReadFrequently: true }) ;
  g.fillStyle = g.strokeStyle = "white";
  g.setTransform(
    STAMP_SIZE / 2,
    0,
    0,
    STAMP_SIZE / 2,
    STAMP_SIZE / 2,
    STAMP_SIZE / 2,
  );
  draw(g);
  return g.getImageData(0, 0, STAMP_SIZE, STAMP_SIZE).data;
}

const stampData = new Uint8Array(STAMP_SIZE * STAMP_SIZE * 4 * STAMPS.length);
const stampMap = new THREE.DataArrayTexture(
  stampData,
  STAMP_SIZE,
  STAMP_SIZE,
  STAMPS.length,
);
stampMap.minFilter = THREE.LinearFilter;
stampMap.magFilter = THREE.LinearFilter;

// The letter stamp, any character
export function setLetter(letter        ) {
  stampData.set(
    stampCanvas((g) => {
      g.font = '800 1.7px system-ui, "Segoe UI", Roboto, sans-serif';
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(letter, 0, 0.08);
    }),
    STAMPS.indexOf("letter") * STAMP_SIZE * STAMP_SIZE * 4,
  );
  stampMap.needsUpdate = true;
}

for (const [name, draw] of Object.entries(shapes)) {
  stampData.set(
    stampCanvas(draw),
    STAMPS.indexOf(name         ) * STAMP_SIZE * STAMP_SIZE * 4,
  );
}
setLetter("R");

const stamps = texture(stampMap);
const stampAt = (v               , layer         ) =>
  stamps.sample(quadUv(v)).depth(layer).a;

// The stamp every splat shows, crossing from one to the next
export const stamp = {
  from: uniform(0, "uint"),
  to: uniform(0, "uint"),
  mix: uniform(1),
};

// A whole fragment stage: the splat's footprint is a picture
SplatProjection.define("primer-stamp", {
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const shape = mix(stampAt(v, stamp.from), stampAt(v, stamp.to), stamp.mix);
    return SplatProjection.output(v.rgb, v.opacity.mul(shape));
  },
});

// What each object of lesson 6 shows: bind packs it into a word, and a flat varying carries it to the fragment stage
                        
               
             
                                       
              
 

const decalWord = uniform(0, "uint");

SplatProjection.define("primer-decals", {
  extends: "ewa",
  headWords: ewa.headWords + 1,
  varyings: { decal: "uint" },
  bind: (data                   ) => {
    decalWord.value = data
      ? (data.from | (data.to << 8) | (bits(data.mix, 8) << 16)) >>> 0
      : 0;
  },
  project(ctx) {
    const base = ewa.project(ctx);
    return { ...base, head: [...base.head, decalWord] };
  },
  vertex: {
    quadSize: SplatProjection.fixedQuadSize,
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      ctx.out.get("decal").assign(ctx.head[ewa.headWords]);
    },
  },
  fragment({ varyings: v }) {
    const shape = mix(
      stampAt(v, v.decal.bitAnd(uint(255))),
      stampAt(v, v.decal.shiftRight(uint(8)).bitAnd(uint(255))),
      field(v.decal, 16, 8),
    );
    return SplatProjection.output(v.rgb, v.opacity.mul(shape));
  },
});

// ---- Lesson 8: view depth and velocity beside the color ----

// An object's projectionData: its matrix to head space one step of time ago. The step is
// the same every frame, so a splat's velocity does not follow the frame time.
                         
                        
 

// The step, in seconds, and the camera's projection then
export const gbuffer = {
  step: 1 / 60,
  previousProjection: new THREE.Matrix4(),
};
const previousClipFromHead = uniform(new THREE.Matrix4());

SplatProjection.define("primer-gbuffer", {
  extends: "ewa",
  // Lesson 7's, so the worker sort's keys take no other program than that lesson's
  sortDistance,
  headWords: ewa.headWords + 1,
  varyings: { viewDepth: "float", motion: "vec2" },
  bind(data                    , context                  ) {
    (previousClipFromHead.value                 )
      .copy(gbuffer.previousProjection)
      .multiply(data?.before ?? context.objectToHead)
      .multiply(context.headToObject);
  },
  project(ctx) {
    const base = ewa.project(ctx);
    const before = previousClipFromHead.mul(vec4(ctx.head.center, 1)).toVar();
    const moved = select(
      before.w.greaterThan(0),
      ctx.head.ndc.sub(before.xy.div(before.w)),
      vec2(0),
    );
    return {
      ...base,
      head: [...base.head, GpuEncoding.encodeHalf2(clamp(moved, -1, 1))],
    };
  },
  vertex: {
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      ctx.out.get("viewDepth").assign(ctx.out.get("position").w);
      ctx.out
        .get("motion")
        .assign(GpuEncoding.decodeHalf2(ctx.head[ewa.headWords]));
    },
  },
  fragment: {
    outputs: ({ varyings: v, alpha }) => ({
      viewDepth: SplatProjection.weighted(v.viewDepth, alpha),
      velocity: SplatProjection.weighted(v.motion, alpha),
    }),
  },
});

// ---- The remixes' third base ----

// raygs with a quad on axes that belong to the splat, so what a fragment stage
// draws from uv keeps its place as the view turns: a flat splat's own x and y, a
// long splat's long axis and the direction across it that faces the eye, and the
// eye's right and up for a ball. The huge c2 makes raygs's distance uv's length.
// A base's words may be expressions, so the eye words are copied to vars before
// they are assigned. Its name is short since the remixes' sources show it.
// Flat splats are taken to be thin along z, as every subject's here are.
SplatProjection.define("fixed", {
  extends: "raygs",
  project(ctx                         ) {
    const base = raygs.project(ctx);
    const scales = ctx.splat.splat.get("scales");
    const long = max(scales.x, max(scales.y, scales.z)).toVar();
    const short = min(scales.x, min(scales.y, scales.z)).toVar();
    const middle = scales.x
      .add(scales.y)
      .add(scales.z)
      .sub(long)
      .sub(short)
      .toVar();

    const eyes = base.eyes.map((list) => list.map((word) => word.toVar()));
    for (let v = 0; v < ctx.eyes; v += 1) {
      const words = eyes[v];
      If(words[1].notEqual(uint(0)), () => {
        const eye = SplatProjection.splatInView(
          ctx.splat,
          SplatProjection.eyeFrame(v),
          ctx.params,
        );
        const quat = SplatProjection.frameQuat(
          eye.frame,
          ctx.splat.splat.get("quaternion"),
        ).toVar();
        const lengths = scales.xy.toVar();

        If(short.greaterThan(long.mul(0.8)), () => {
          quat.assign(vec4(0, 0, 0, 1));
          lengths.assign(vec2(long));
        }).ElseIf(short.greaterThan(middle.mul(0.5)), () => {
          const own = select(
            scales.x.greaterThanEqual(long),
            vec3(1, 0, 0),
            select(
              scales.y.greaterThanEqual(long),
              vec3(0, 1, 0),
              vec3(0, 0, 1),
            ),
          );
          const along = GpuSplatMath.quatRotate(quat, own).toVar();
          const toEye = select(
            eye.frame.isOrtho,
            vec3(0, 0, 1),
            normalize(eye.center.negate()),
          );
          const across = normalize(cross(toEye, along)).toVar();
          quat.assign(
            GpuSplatMath.basisToQuat(mat3(along, across, cross(along, across))),
          );
          lengths.assign(vec2(long, middle));
        });

        words[0].assign(GpuEncoding.encodeQuatOct32(quat));
        words[1].assign(floatBitsToUint(float(1e18)));
        words[2].assign(GpuEncoding.encodeHalf2(log(lengths)));
      });
    }
    return { ...base, eyes };
  },
});


//# sourceURL=examples/projection-primer/projections.ts