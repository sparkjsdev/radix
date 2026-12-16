// The remixes kept from the votes
import {
  ADD,
  MID,
  OWN_HERE,
  QUAD,
  any,
  ball,
  bloom,
  curl,
  moved,
  put,
  ring,
  round,
  tangle,
  upright,
  urn,
  vary,
             
} from "../remixes.js";
import {
  brushed,
  bursts,
  cloud,
  heap,
  hsl,
  knot,
  pond,
  shell,
  sphere,
  spines,
  standing,
  strewn,
  torus,
  vase,
  wound,
} from "../subjects.js";

// A number of the splat's own, 0 to 1, from its color
const OWN = "const own = fract(dot(v.rgb, vec3(91, 57, 23)));";

// A varying that carries each splat's depth
const DEPTH = `  varyings: { depth: "float" },
  vertex: {
    placeCorner(ctx) {
      SplatProjection.get("ewa").vertex.placeCorner(ctx);
      ctx.out.get("depth")
        .assign(ctx.out.get("position").w);
    },
  },`;

// Balls in a cloud, each of a size from a least one up and a hue of a few
const balls =
  (
    count        ,
    least        ,
    more        ,
    hues          ,
    saturation        ,
    lightness        ,
  ) =>
  () =>
    cloud(count, 1, () => ({
      size: least + more * Math.random(),
      color: hsl(any(hues) + vary(12), saturation, lightness + vary(0.06)),
      opacity: 1,
    }));

export const KEPT          = [
  {
    name: "pearls",
    note: "Shades each quad as a sphere, from the sphere's height at each pixel.",
    subject: () =>
      round(
        shell(
          760,
          (u) => ({
            size: 0.0105 * (0.6 + 0.6 * u),
            color: hsl(335 + u * 50 + vary(30), 0.32, 0.8 + vary(0.12)),
            opacity: 1,
          }),
          9,
          true,
        ),
      ),
    scale: 1.8,
    hue: 330,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // The quad as a ball, lit by its height over the quad
    const p = v.uv.div(v.cutoff);
    const far = dot(p, p);
    const height = sqrt(max(float(1).sub(far), 0));
    const shade = height.mul(height).mul(0.85).add(0.15);
    const shine = pow(height, 16).mul(0.6);
    return SplatProjection.output(
      v.rgb.mul(shade).add(shine),
      smoothstep(1, 0.94, far).mul(v.opacity));
  },
}`,
  },
  {
    name: "bubbles",
    note: "A soap bubble: transparent in the middle and bright at the rim, with additive blending.",
    subject: () =>
      cloud(300, 1.05, () => ({
        size: 0.014 + 0.032 * Math.random() ** 2,
        color: hsl(Math.random() * 360, 0.75, 0.7),
        opacity: 0.9,
      })),
    hue: 200,
    view: { spin: 0.25 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A soap film: nearly clear inside, bright at the rim
    const r = length(v.uv.div(v.cutoff));
    const inside = smoothstep(1, 0.95, r);
    const rim = smoothstep(0.7, 0.93, r).mul(inside);
    return SplatProjection.output(v.rgb.add(0.2),
      rim.mul(0.8).add(inside.mul(0.06)).mul(v.opacity));
  },
${ADD}
}`,
  },
  {
    name: "pixels",
    note: "Each 8-pixel block reads the splat at the block's center, so a block has one color.",
    subject: ball((_u, v) => hsl(200 + v * 40, 0.8, 0.5)),
    look: "planet",
    hue: 250,
    source: `{
  extends: "ewa",
  fragment({ varyings: v }) {
    // Every pixel reads the splat at the middle of its
    // block of 8, found from how uv changes over the screen
    const block = screenDPR.mul(8);
    const at = screenCoordinate.xy;
    const middle = floor(at.div(block)).add(0.5).mul(block);
    const to = middle.sub(at);
    const uv = v.uv.add(dFdx(v.uv).mul(to.x))
      .add(dFdy(v.uv).mul(to.y));
    // Four levels a channel, as an old palette has
    const rgb = floor(v.rgb.mul(4)).add(0.5).div(4);
    return SplatProjection.output(rgb,
      v.opacity.mul(step(dot(uv, uv), 2)));
  },
}`,
  },
  {
    name: "stipple",
    note: "Dithering: a threshold that differs per pixel turns dark areas into dense ink dots.",
    subject: tangle(() => hsl(220, 0.15, 0.62)),
    look: "clay",
    backdrop: [45, 0.25, 0.93],
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // A threshold that differs at every pixel: the darker
      // the splat, the more of its pixels get ink
      const dpr = screenDPR.mul(1.5);
      const at = floor(screenCoordinate.xy.div(dpr));
      const grain = fract(
        fract(dot(at, vec2(0.06711, 0.00584))).mul(52.98));
      const light = dot(rgb, vec3(0.3, 0.6, 0.1));
      const dark = float(1).sub(light);
      const ink = step(grain, dark.mul(dark).mul(1.4));
      return { rgb: vec3(0.1, 0.08, 0.16),
        alpha: alpha.mul(ink) };
    },
  },
}`,
  },
  {
    name: "poster",
    note: "Quantizes the lighting to four flat levels between two ink colors.",
    subject: tangle(() => hsl(0, 0, 0.75)),
    look: "clay",
    backdrop: [46, 0.95, 0.6],
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Four flat levels of light between two inks, as a
      // print in few colors has
      const light = dot(rgb, vec3(0.3, 0.6, 0.1)).mul(1.3);
      const level = min(floor(light.mul(4)).div(3), 1);
      return { rgb: mix(vec3(0.2, 0.05, 0.35),
        vec3(1, 0.4, 0.35), level), alpha };
    },
  },
}`,
  },
  {
    name: "hologram",
    note: "One cool color in scan lines that move down the screen, with additive blending.",
    subject: tangle(() => hsl(200, 0.3, 0.7)),
    look: "clay",
    hue: 190,
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // One cool color, in lines that run over the screen
      const y = screenCoordinate.y.div(screenDPR);
      const line = sin(y.mul(1.4).add(time.mul(5)))
        .mul(0.5).add(0.5);
      const glow = dot(rgb, vec3(0.3, 0.6, 0.1)).add(0.25);
      return { rgb: vec3(0.25, 0.9, 1).mul(glow),
        alpha: alpha.mul(line).mul(0.1) };
    },
  },
${ADD}
}`,
  },
  {
    name: "fireflies",
    note: "Each splat blinks on its own clock, seeded by a number derived from its color.",
    subject: () =>
      cloud(1500, 1.1, () => ({
        size: 0.008 + 0.016 * Math.random() ** 3,
        color: hsl(56 + vary(50), 0.95, 0.55 + vary(0.2)),
        opacity: 1,
      })),
    hue: 130,
    view: { spin: 0.2 },
    source: `{
  extends: "ewa",
  fragment: {
    color({ varyings: v, rgb, alpha }) {
      // A number of the splat's own, from its color, sets
      // the clock it blinks on
      const own = fract(dot(v.rgb, vec3(91, 57, 23)));
      const beat = sin(time.mul(own.add(0.6).mul(2))
        .add(own.mul(50))).mul(0.5).add(0.5);
      return { rgb, alpha: alpha.mul(pow(beat, 5)) };
    },
  },
${ADD}
}`,
  },
  {
    name: "mosaic",
    note: "Draws each quad as a square tile that darkens toward its edge, with grout between tiles.",
    subject: () =>
      sphere(400, 0.85, () => ({
        size: 0.0255,
        color: hsl(
          Math.random() < 0.5 ? 195 + vary(50) : 25 + vary(40),
          0.85,
          0.5 + vary(0.25),
        ),
        opacity: 1,
      })),
    hue: 205,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A square tile to the quad's edge, inside its grout
    const p = abs(v.uv.div(v.cutoff));
    const edge = max(p.x, p.y);
    const tile = v.rgb.mul(float(1.25).sub(edge.mul(0.5)));
    const grout = smoothstep(0.8, 0.86, edge);
    return SplatProjection.output(
      mix(tile, vec3(0.05), grout), v.opacity);
  },
}`,
  },
  {
    name: "honeycomb",
    note: "A hexagon: the largest of three distances along slanted axes is below 1.",
    subject: () =>
      torus(
        560,
        0.64,
        0.28,
        false,
        () => ({
          size: 0.0215,
          color: hsl(40 + vary(14), 0.95, 0.52 + vary(0.16)),
          opacity: 1,
        }),
        3,
        true,
      ),
    hue: 35,
    view: { pitch: 0.55 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A hexagon: the largest of three slanted distances
    const p = abs(v.uv.div(v.cutoff));
    const hex = max(p.x.mul(0.866).add(p.y.mul(0.5)), p.y);
    const honey = v.rgb.mul(float(1.35).sub(hex.mul(0.8)));
    const wax = smoothstep(0.74, 0.8, hex);
    return SplatProjection.output(
      mix(honey, vec3(0.3, 0.13, 0.01), wax),
      step(hex, 0.92).mul(v.opacity));
  },
}`,
  },
  {
    name: "blossoms",
    note: "Five petals: the edge radius varies with the angle around the quad.",
    subject: () =>
      torus(
        330,
        0.72,
        0.2,
        true,
        () => ({
          size: 0.036,
          color: hsl(
            338 + vary(26),
            0.85,
            Math.random() < 0.25 ? 0.95 : 0.78 + vary(0.14),
          ),
          opacity: 1,
        }),
        3,
        true,
      ),
    hue: 120,
    view: { spin: 0.1, pitch: 0.1 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // Five petals: the edge moves in and out as the angle
    // goes around, and the middle is yellow
    const p = v.uv.div(v.cutoff);
    const r = length(p);
    const around = atan(p.y, p.x);
    const edge = cos(around.mul(5)).mul(0.27).add(0.7);
    const petal = v.rgb.mul(r.mul(0.5).add(0.6));
    const rgb = mix(vec3(1, 0.8, 0.25), petal,
      smoothstep(0.1, 0.2, r));
    return SplatProjection.output(rgb,
      smoothstep(edge, edge.sub(0.06), r).mul(v.opacity));
  },
}`,
  },
  {
    name: "glints",
    note: "Bright along the quad's two axes, so each splat is a blinking four-pointed star.",
    subject: () =>
      cloud(620, 1.05, () => ({
        size: 0.018 + 0.03 * Math.random() ** 3,
        color: hsl(205 + vary(70), 0.6, 0.78 + vary(0.2)),
        opacity: 1,
      })),
    hue: 235,
    view: { spin: 0.18 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // Bright along the quad's two axes, and blinking
    const p = abs(v.uv.div(v.cutoff));
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const ray = float(0.01).div(p.x.mul(p.y).add(0.01))
      .mul(float(1).sub(max(p.x, p.y)));
    const blink = sin(time.mul(3).add(own.mul(60)))
      .mul(0.4).add(0.6);
    return SplatProjection.output(v.rgb,
      ray.mul(blink).mul(v.opacity));
  },
${ADD}
}`,
  },
  {
    name: "raindrops",
    note: "A ring expands from each splat's center to its edge and fades, on repeat.",
    subject: () =>
      pond(300, 2.7, () => ({
        size: 0.045 + 0.05 * Math.random(),
        color: hsl(198 + vary(34), 0.75, 0.62 + vary(0.2)),
        opacity: 1,
      })),
    hue: 215,
    view: { spin: 0.06, pitch: 0.5, zoom: 1.1 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A ring runs from the middle to the edge and fades,
    // over and over, on a clock of the splat's own
    const r = length(v.uv.div(v.cutoff));
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const age = fract(time.mul(0.45).add(own));
    const ring = smoothstep(0.09, 0, abs(r.sub(age)));
    return SplatProjection.output(v.rgb,
      ring.mul(float(1).sub(age)).mul(v.opacity));
  },
${ADD}
}`,
  },
  {
    name: "bokeh",
    note: "An out-of-focus light: a flat disc with a slightly brighter rim, with additive blending.",
    subject: () =>
      cloud(150, 1.15, () => ({
        size: 0.03 + 0.05 * Math.random() ** 2,
        color: hsl(any([28, 42, 330, 190]) + vary(16), 0.9, 0.6),
        opacity: 1,
      })),
    hue: 265,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // An out-of-focus light: a flat disc, a little brighter
    // at its rim
    const r = length(v.uv.div(v.cutoff));
    const disc = smoothstep(1, 0.92, r)
      .mul(r.mul(r).mul(0.6).add(0.4));
    return SplatProjection.output(v.rgb,
      disc.mul(v.opacity).mul(0.25));
  },
${ADD}
}`,
  },
  {
    name: "fog",
    note: "A varying carries each splat's depth, and far splats fade to the fog color.",
    subject: tangle((u) => hsl(20 + Math.sin(u * 6.283) * 20, 0.75, 0.55)),
    look: "clay",
    backdrop: [212, 0.3, 0.55],
    source: `{
  extends: "ewa",
  varyings: { depth: "float" },
  vertex: {
    placeCorner(ctx) {
      SplatProjection.get("ewa").vertex.placeCorner(ctx);
      ctx.out.get("depth")
        .assign(ctx.out.get("position").w);
    },
  },
  fragment: {
    color({ varyings: v, rgb, alpha }) {
      // Far splats fade into the color of the air
      const far = v.depth.sub(length(cameraPosition));
      return { rgb: mix(rgb, vec3(0.55, 0.64, 0.75),
        smoothstep(-0.7, 0.9, far)), alpha };
    },
  },
}`,
  },
  {
    name: "slice",
    note: "A varying carries each splat's depth. Splats nearer than a moving plane are not drawn.",
    subject: tangle((u) =>
      hsl(345 + 40 * Math.sin(u * 2 * Math.PI), 0.75, 0.55),
    ),
    look: "clay",
    hue: 20,
    source: `{
  extends: "ewa",
  varyings: { depth: "float" },
  vertex: {
    placeCorner(ctx) {
      SplatProjection.get("ewa").vertex.placeCorner(ctx);
      ctx.out.get("depth")
        .assign(ctx.out.get("position").w);
    },
  },
  fragment: {
    color({ varyings: v, rgb, alpha }) {
      // Nothing nearer than a plane that swings back and
      // forth is drawn, and the cut glows
      const swing = sin(time.mul(0.6)).mul(0.5).sub(0.2);
      const plane = length(cameraPosition).add(swing);
      const past = v.depth.sub(plane);
      const cut = smoothstep(0.05, 0, past);
      return { rgb: rgb.add(vec3(1, 0.55, 0.2).mul(cut)),
        alpha: alpha.mul(step(0, past)) };
    },
  },
}`,
  },
  {
    name: "brush",
    note: "Long splats along a swirl, each drawn as a brush stroke with bristle streaks.",
    subject: (detail) =>
      brushed(Math.round(2600 * detail), 0.86, (u, v) => {
        const wave = Math.sin(u * 2 * Math.PI * 3 + (1 - 2 * v) * 4);
        const night = hsl(218 + vary(50), 0.75, 0.34 + vary(0.3));
        const star = hsl(44 + vary(24), 0.95, 0.6 + vary(0.2));
        return {
          long: 0.06 / Math.sqrt(detail),
          short: 0.019 / Math.sqrt(detail),
          color: wave + vary(0.5) > 0.72 ? star : night,
        };
      }),
    hue: 225,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A stroke: streaks along its length, as bristles
    // leave, and soft at its ends and sides
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const bristle = sin(p.y.mul(9).add(own.mul(60)))
      .mul(0.2).add(0.85);
    const body = smoothstep(1, 0.5, abs(p.x))
      .mul(smoothstep(1, 0.8, abs(p.y)));
    return SplatProjection.output(v.rgb.mul(bristle),
      body.mul(v.opacity));
  },
}`,
  },
  {
    name: "yarn",
    note: "Long splats laid end to end around a ball, each shaded as a round, twisted thread.",
    subject: (detail) =>
      wound(Math.round(54 * detail), 84, 0.82, (circle) => ({
        long: 0.0165,
        short: 0.0085 / Math.sqrt(detail),
        color: hsl(352 + vary(10), 0.75, 0.42 + 0.1 * Math.sin(circle * 2.4)),
        opacity: 1,
      })),
    hue: 350,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A round thread: light in the middle of its width,
    // with fibers that slant across it
    const p = v.uv.div(v.cutoff);
    const round = sqrt(max(float(1).sub(p.y.mul(p.y)), 0));
    const twist = sin(p.x.mul(9).add(p.y.mul(5)))
      .mul(0.14).add(0.86);
    return SplatProjection.output(
      v.rgb.mul(round.mul(0.9).add(0.25)).mul(twist),
      step(abs(p.y), 1).mul(v.opacity));
  },
}`,
  },
  {
    name: "sequins",
    note: "Each splat's width oscillates like a spinning coin, and it flashes when it faces you.",
    subject: () =>
      sphere(900, 0.84, () => ({
        size: 0.0185,
        color: hsl(any([325, 290, 45]) + vary(20), 0.85, 0.55 + vary(0.2)),
        opacity: 1,
      })),
    hue: 300,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A coin seen from the side is narrow: its width swings
    // with time, and it flashes as it faces us
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const width = cos(time.mul(own.mul(3).add(1))
      .add(own.mul(40)));
    const r = length(vec2(p.x.div(width), p.y));
    const rgb = v.rgb.mul(abs(width).mul(0.8).add(0.3))
      .add(pow(abs(width), 40));
    return SplatProjection.output(rgb,
      smoothstep(1, 0.9, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "peacock",
    note: "The eye of a peacock feather: concentric rings of color, lit by the splat's brightness.",
    subject: () =>
      shell(
        560,
        (u) => ({
          size: 0.014 * (0.6 + 0.6 * u),
          color: hsl(150, 0.5, 0.5 + vary(0.3)),
          opacity: 1,
        }),
        9,
        true,
      ),
    scale: 1.8,
    hue: 165,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A peacock's eye: rings of color from the middle out
    const r = length(v.uv.div(v.cutoff));
    const ring = (rgb, from) =>
      vec3(...rgb).mul(step(from, r));
    const eye = vec3(0.04, 0.05, 0.35)
      .add(ring([-0.04, 0.7, 0.45], 0.24))
      .add(ring([0.75, -0.25, -0.7], 0.42))
      .add(ring([-0.65, 0.05, 0.05], 0.62));
    const lit = dot(v.rgb, vec3(0.3, 0.6, 0.1)).add(0.6);
    return SplatProjection.output(eye.mul(lit),
      smoothstep(1, 0.75, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "eyes",
    note: "An eye: white, an iris in the splat's color, a pupil and a highlight.",
    subject: () =>
      sphere(170, 0.84, () => ({
        size: 0.042,
        color: hsl(any([205, 95, 28, 265]) + vary(20), 0.8, 0.5 + vary(0.1)),
        opacity: 1,
      })),
    hue: 265,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // An eye: white, an iris in the splat's color, a pupil
    // and a glint
    const p = v.uv.div(v.cutoff);
    const r = length(p);
    const iris = mix(v.rgb.mul(r.mul(2).add(0.3)),
      vec3(0.95), step(0.52, r));
    const pupil = mix(vec3(0.02), iris, step(0.22, r));
    const spot = length(p.sub(vec2(0.13, 0.14)));
    const glint = step(spot, 0.07);
    return SplatProjection.output(pupil.add(glint),
      smoothstep(1, 0.95, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "lamps",
    note: "A grid of lamps: each screen cell shows a round dot in the color under it.",
    subject: ring((u) => hsl(u * 360, 0.9, 0.55)),
    look: "clay",
    hue: 280,
    view: { pitch: 0.6 },
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // A wall of lamps: each cell of the screen shows a
      // round dot of the color under it
      const at = screenCoordinate.xy.div(screenDPR.mul(7));
      const far = length(fract(at).sub(0.5));
      const lamp = smoothstep(0.45, 0.25, far);
      return { rgb: rgb.mul(1.3), alpha: alpha.mul(lamp) };
    },
  },
}`,
  },
  {
    name: "blueprint",
    note: "Draws each splat's outline at one standard deviation, with a cross at its center.",
    subject: () =>
      shell(
        150,
        (u) => ({
          size: 0.046 * (0.6 + 0.6 * u),
          color: hsl(0, 0, 1),
          opacity: 1,
        }),
        9,
        true,
      ),
    scale: 1.8,
    backdrop: [214, 0.72, 0.3],
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A drawing of the splat: its outline at one standard
    // deviation, and a cross at its center
    const d = length(v.uv);
    const thin = fwidth(d);
    const outline = smoothstep(thin.mul(1.5), 0,
      abs(d.sub(1)));
    const arms = min(abs(v.uv.x), abs(v.uv.y));
    const cross = step(arms, thin).mul(step(d, 0.3));
    return SplatProjection.output(vec3(0.85, 0.93, 1),
      max(outline, cross).mul(0.8));
  },
}`,
  },
  {
    name: "spines",
    note: "Long splats pointing out of a ball, each drawn as a spine that tapers at both ends.",
    subject: (detail) =>
      spines(Math.round(900 * detail), 0.2, 1, () => ({
        short: 0.0065,
        color: hsl(275 + vary(40), 0.7, 0.55 + vary(0.2)),
        opacity: 1,
      })),
    hue: 255,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A spine: widest in the middle of its length, round
    // across, and lighter toward its ends
    const p = v.uv.div(v.cutoff);
    const wide = float(1).sub(p.x.mul(p.x));
    const across = abs(p.y).div(max(wide, 0.001));
    const round = sqrt(
      max(float(1).sub(across.mul(across)), 0));
    const rgb = v.rgb.mul(round.mul(0.8).add(0.3))
      .add(abs(p.x).mul(0.3));
    return SplatProjection.output(rgb,
      step(across, 1).mul(v.opacity));
  },
}`,
  },
  {
    name: "aurora",
    note: "Each tall splat is a ray of light: bright at the base, fading to violet at the top, and shimmering.",
    subject: (detail) =>
      standing(
        Math.round(1700 * detail),
        (u, v) => {
          const half = 0.3 + 0.3 * v;
          return [
            (u - 0.5) * 2.5,
            -0.65 + 0.08 * Math.sin(u * 14) + half,
            0.3 * Math.sin(u * 9) + 0.12 * Math.sin(u * 23 + 1),
          ];
        },
        (u, v) => ({
          long: (0.3 + 0.3 * v) / Math.sqrt(8),
          short: 0.016 / Math.sqrt(detail),
          color: hsl(
            140 + 30 * Math.sin(u * 8) + vary(20),
            0.9,
            0.5 + vary(0.1),
          ),
        }),
      ),
    hue: 225,
    view: { spin: 0.06, pitch: 0.02 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A ray of light: bright at its foot, fading and
    // turning violet upward, and shimmering
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const up = p.x.mul(0.5).add(0.5);
    const shimmer = sin(time.mul(1.5).add(own.mul(40)))
      .mul(0.35).add(0.65);
    const ray = pow(up.oneMinus(), 1.5)
      .mul(smoothstep(0, 0.06, up))
      .mul(smoothstep(1, 0.2, abs(p.y)));
    return SplatProjection.output(
      mix(v.rgb, vec3(0.6, 0.2, 1), up),
      ray.mul(shimmer).mul(0.09));
  },
${ADD}
}`,
  },
  {
    name: "hearts",
    note: "Bends a circle's y by |x| to make a heart. The quad's axes are first rotated to the screen's, so every heart is upright.",
    subject: () =>
      cloud(130, 1.08, () => ({
        size: 0.03 + 0.028 * Math.random(),
        color: hsl(345 + vary(34), 0.85, 0.56 + vary(0.2)),
        opacity: 1,
      })),
    hue: 335,
    view: { spin: 0.2 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // The quad's place in the screen's axes, from how it
    // changes from pixel to pixel, so hearts are upright
    const p = v.uv.div(v.cutoff);
    const dx = dFdx(p);
    const q = vec2(dot(p, dx), dot(p, dFdy(p)))
      .div(length(dx)).mul(1.3);
    // A heart: a circle whose height bends with |x|
    const y = q.y.add(0.2).sub(sqrt(abs(q.x)).mul(0.8));
    const far = q.x.mul(q.x).add(y.mul(y));
    const rgb = v.rgb.mul(far.mul(-0.5).add(1.25));
    return SplatProjection.output(rgb,
      smoothstep(1, 0.92, far).mul(v.opacity));
  },
}`,
  },
  {
    name: "matrix",
    note: "Screen cells of random-bit glyphs that change over time, in columns that light up from the top down.",
    subject: tangle(() => hsl(120, 0.2, 0.7)),
    look: "clay",
    hue: 130,
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Cells of the screen, each a glyph of 3 by 5 bits
      // drawn by chance, anew a few times a second
      const at = screenCoordinate.xy.div(screenDPR.mul(10));
      const cell = floor(at);
      const bit = floor(fract(at).mul(vec2(4, 6)));
      const seed = cell.add(bit.mul(0.37))
        .add(floor(time.mul(3).add(cell.x)).mul(0.71));
      const on = step(0.45, fract(
        sin(dot(seed, vec2(12.99, 78.23))).mul(43758.5)))
        .mul(step(bit.x, 2)).mul(step(bit.y, 4));
      // Columns light from the top down, each on its clock
      const fall = fract(cell.y.mul(0.05)
        .sub(time.mul(0.5)).add(sin(cell.x.mul(91.7))));
      const light = dot(rgb, vec3(0.3, 0.6, 0.1)).add(0.3);
      return { rgb: mix(vec3(0.1, 1, 0.35), vec3(1),
        pow(fall, 16)).mul(light),
        alpha: alpha.mul(on).mul(pow(fall, 3)) };
    },
  },
}`,
  },
  {
    name: "gems",
    note: "Eight facets around a flat top, each with its own flickering light.",
    subject: () =>
      torus(
        150,
        0.66,
        0.26,
        false,
        () => ({
          size: 0.043,
          color: hsl(any([350, 140, 215, 275, 45]) + vary(12), 0.85, 0.5),
          opacity: 1,
        }),
        3,
        true,
      ),
    hue: 270,
    view: { pitch: 0.55 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // Eight facets around a flat table, each with a light
    // of its own that comes and goes
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const turn = atan(p.y, p.x).div(0.7854);
    const r = length(p)
      .mul(cos(fract(turn).sub(0.5).mul(0.7854)));
    const facet = mix(floor(turn), 9, step(r, 0.5));
    const light = sin(facet.mul(2.4).add(time.mul(2))
      .add(own.mul(40))).mul(0.5).add(0.5);
    const rgb = v.rgb.mul(light.mul(0.6).add(0.6))
      .add(pow(light, 8).mul(0.5));
    // A dark setting around the stone
    return SplatProjection.output(
      rgb.mul(smoothstep(0.92, 0.84, r)),
      step(r, 0.92).mul(v.opacity));
  },
}`,
  },
  {
    name: "sunset",
    note: "Horizontal gaps across the screen, wider where the splat is less green, like the lower half of a setting sun.",
    subject: ball((_u, v) => hsl(322 + 88 * v, 1, 0.52 + 0.08 * v)),
    hue: 285,
    view: { spin: 0.2, pitch: 0 },
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Level gaps that rise across the screen, wider
      // where the splat is less green: the sun's lower part
      const y = screenCoordinate.y.div(screenDPR.mul(16));
      const gap = float(0.5).sub(rgb.g).mul(1.2);
      const open = step(gap, fract(y.add(time.mul(0.4))));
      return { rgb, alpha: alpha.mul(open) };
    },
  },
}`,
  },
  {
    name: "lollipops",
    note: "Stripes that rotate with the radius form a spiral, which turns over time.",
    subject: () =>
      cloud(80, 0.98, () => ({
        size: 0.04 + 0.03 * Math.random(),
        color: hsl(any([350, 25, 200, 130, 285]) + vary(14), 0.85, 0.58),
        opacity: 1,
      })),
    backdrop: [335, 0.75, 0.87],
    view: { spin: 0.15 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A spiral: stripes that turn as they go outward
    const p = v.uv.div(v.cutoff);
    const r = length(p);
    const swirl = sin(atan(p.y, p.x).mul(3)
      .add(r.mul(8)).sub(time.mul(2)));
    const candy = mix(vec3(1), v.rgb,
      smoothstep(-0.2, 0.2, swirl));
    // Round: lighter in the middle than at the rim
    const dome = sqrt(max(r.mul(r).oneMinus(), 0));
    return SplatProjection.output(
      candy.mul(dome.mul(0.45).add(0.6)),
      smoothstep(1, 0.95, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "neon",
    note: "A neon tube: a white core, the splat's color around it, and a glow that fades to the quad's edge.",
    subject: () =>
      wound(7, 60, 0.95, (circle) => ({
        long: 0.0334,
        short: 0.016,
        thick: 0.016,
        color: hsl([330, 190, 50, 280, 150, 15, 215][circle % 7], 1, 0.55),
      })),
    hue: 275,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A tube of light: white at its core, its color
    // around it, and a glow out to the quad's edge
    const p = abs(v.uv.div(v.cutoff));
    const core = smoothstep(0.16, 0.07, p.y);
    const glow = pow(p.y.oneMinus(), 3).mul(0.7).add(core);
    // Splats overlap by half along the tube, so each
    // fades toward its ends and the sum is even
    return SplatProjection.output(
      mix(v.rgb, vec3(1), core),
      glow.mul(p.x.oneMinus()));
  },
${ADD}
}`,
  },
  {
    name: "stars",
    note: "Folds the angle around the quad into one of five points, each with straight edges.",
    subject: () =>
      sphere(150, 0.84, () => ({
        size: 0.047,
        color: hsl(46 + vary(14), 0.95, 0.58 + vary(0.14)),
        opacity: 1,
      })),
    hue: 232,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // The angle folds into one of five points, whose edge
    // is a straight line; a point's two sides differ in
    // light, as folded paper does
    const p = v.uv.div(v.cutoff);
    const side = mod(atan(p.y, p.x), 1.2566).sub(0.6283);
    const a = abs(side);
    const edge = length(p)
      .mul(cos(a).add(sin(a).mul(2.67)));
    const fold = step(0, side).mul(0.35).add(0.8);
    return SplatProjection.output(v.rgb.mul(fold),
      smoothstep(1, 0.94, edge).mul(v.opacity));
  },
}`,
  },
  {
    name: "chrome",
    note: "Maps brightness to a mirror's reflection: ground, a bright horizon, then sky.",
    subject: tangle(() => hsl(0, 0, 0.72)),
    look: "clay",
    hue: 215,
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Light as a place in the picture a mirror shows,
      // twice over: dark ground up to a bright horizon,
      // then deep sky up to white
      const light = dot(rgb, vec3(0.3, 0.6, 0.1));
      const at = fract(light.mul(2.2));
      const ground = mix(vec3(0.1, 0.08, 0.12),
        vec3(1, 0.8, 0.6), smoothstep(0, 0.5, at));
      const sky = mix(vec3(0.1, 0.25, 0.7), vec3(1),
        smoothstep(0.5, 1, at));
      return {
        rgb: mix(ground, sky, step(0.5, at)), alpha };
    },
  },
}`,
  },
  {
    name: "clouds",
    note: "Each soft splat is white on top and its own color underneath, from the pixel's height in the quad.",
    subject: () =>
      heap(220, (high) => ({
        size: 0.05 + 0.06 * Math.random() * (1 - high * 0.5),
        color: hsl(275 + vary(50), 0.45, 0.5 + vary(0.1)),
        opacity: 1,
      })),
    scale: 1.4,
    backdrop: [16, 0.85, 0.76],
    view: { spin: 0.08, pitch: 0.05 },
    source: `{
  extends: "ewa",
  fragment: {
    color({ varyings: v, alpha }) {
      // How far up the screen a pixel is in the splat, from
      // how uv changes from one pixel to the one above
      const dy = dFdy(v.uv);
      const up = dot(v.uv, dy).div(length(dy));
      // Lit from above: white on top, and the splat's own
      // color in the shade below
      const sun = smoothstep(-1.5, 1, up);
      // A firmer edge than a Gaussian's
      return { rgb: mix(v.rgb, vec3(1, 0.98, 0.95), sun),
        alpha: smoothstep(0.1, 0.5, alpha) };
    },
  },
}`,
  },
  {
    name: "fireworks",
    note: "Uses each splat's opacity as its distance from the burst's center. A burst expands, and each spark lights up as it passes, then fades.",
    subject: () =>
      bursts(
        [
          { at: [-0.35, 0.35, 0], radius: 0.8, color: hsl(45, 1, 0.6) },
          { at: [0.55, 0, 0.2], radius: 0.62, color: hsl(330, 1, 0.62) },
          { at: [-0.1, -0.45, -0.3], radius: 0.5, color: hsl(190, 1, 0.6) },
        ],
        110,
        16,
        0.009,
      ),
    hue: 240,
    view: { spin: 0.1 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // Opacity here says how far out the spark is.
    // A burst runs outward, on a clock set by its color,
    // and each spark lights as it passes, then fades
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const age = fract(time.mul(0.35).add(own)).mul(2);
    const since = age.sub(v.opacity);
    const lit = step(0, since).mul(exp(since.mul(-3)));
    const r = length(v.uv.div(v.cutoff));
    const rgb = mix(vec3(1), v.rgb,
      smoothstep(0, 0.2, since));
    return SplatProjection.output(rgb,
      smoothstep(1, 0, r).mul(lit));
  },
${ADD}
}`,
  },
  {
    name: "stitch",
    note: "Screen cells, each a cross-stitch of two diagonal threads in the color under it.",
    subject: bloom(345, 30000),
    backdrop: [40, 0.35, 0.9],
    view: { pitch: 0.45 },
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Cells of the screen, each a stitch: two slanted
      // threads that cross, lighter along their middles
      const at = fract(
        screenCoordinate.xy.div(screenDPR.mul(8))).sub(0.5);
      const thread = min(abs(at.x.add(at.y)),
        abs(at.x.sub(at.y)));
      const stitch = smoothstep(0.2, 0.14, thread);
      return { rgb: rgb.mul(thread.mul(-2.5).add(1.3)),
        alpha: alpha.mul(stitch) };
    },
  },
}`,
  },
  {
    name: "butterflies",
    note: "Two wings per side, a large one above a small one, that fold as the quad's x scale oscillates.",
    subject: () =>
      cloud(150, 1.1, () => ({
        size: 0.032 + 0.028 * Math.random(),
        color: hsl(any([28, 205, 50, 310]) + vary(16), 0.9, 0.55 + vary(0.1)),
        opacity: 1,
      })),
    backdrop: [200, 0.7, 0.8],
    view: { spin: 0.15 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // Wings fold: the quad's x shrinks and grows with time
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const fold = abs(cos(time.mul(4).add(own.mul(40))))
      .mul(0.7).add(0.3);
    const w = vec2(abs(p.x).div(fold), p.y);
    // Two lobes a side: a large wing above a small one
    const a = atan(w.y, w.x);
    const reach = sqrt(abs(sin(a.mul(2))))
      .mul(step(0, a).mul(0.4).add(0.55));
    const far = length(w).div(max(reach, 0.001));
    // Lighter toward the body, with a dark edge
    const rgb = mix(v.rgb.mul(far.mul(-0.5).add(1.4)),
      vec3(0.08, 0.05, 0.1), smoothstep(0.78, 0.9, far));
    return SplatProjection.output(rgb,
      step(far, 1).mul(v.opacity));
  },
}`,
  },
  {
    name: "downpour",
    note: "A drop with a tail runs down each long splat, on repeat.",
    subject: (detail) =>
      standing(
        Math.round(1100 * detail),
        (u, v) => {
          const [far, around] = [Math.sqrt(u) * 1.05, v * 2 * Math.PI];
          return [
            Math.cos(around) * far,
            Math.random() * 1.7 - 0.85,
            Math.sin(around) * far,
          ];
        },
        () => ({
          long: 0.05 + 0.05 * Math.random(),
          short: 0.004,
          color: hsl(205 + vary(40), 0.6, 0.72 + vary(0.2)),
        }),
      ),
    hue: 215,
    view: { spin: 0.1, pitch: 0.05 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A drop runs down the splat's length, over and over,
    // with a tail above it
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const fall = fract(time.mul(own.mul(0.4).add(0.4))
      .add(own.mul(9)));
    const above = p.x.sub(fall.mul(-3).add(1.5));
    const tail = smoothstep(1, 0, above)
      .mul(step(0, above));
    const thin = smoothstep(1, 0, abs(p.y));
    return SplatProjection.output(v.rgb.add(tail.mul(0.4)),
      tail.mul(tail).mul(thin).mul(v.opacity));
  },
${ADD}
}`,
  },
  {
    name: "watercolor",
    note: "A paint wash: pale inside, with a wavy darker rim where the pigment collects.",
    subject: () =>
      sphere(80, 0.84, () => ({
        size: 0.085,
        color: hsl(
          any([340, 20, 200, 265, 150]) + vary(24),
          0.7,
          0.5 + vary(0.16),
        ),
        opacity: 1,
      })),
    backdrop: [42, 0.45, 0.93],
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A wash of paint: pale inside, with a wavering rim
    // where the pigment pools as it dries
    const p = v.uv.div(v.cutoff);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    const a = atan(p.y, p.x);
    const r = length(p)
      .add(sin(a.mul(5).add(own.mul(40))).mul(0.07))
      .add(sin(a.mul(11).add(own.mul(90))).mul(0.03));
    const wash = smoothstep(0.9, 0.84, r);
    const pool = smoothstep(0.6, 0.86, r);
    return SplatProjection.output(
      v.rgb.mul(pool.mul(-0.3).add(1)),
      wash.mul(pool.mul(0.4).add(0.3)).mul(v.opacity));
  },
}`,
  },
  {
    name: "maze",
    note: "Screen tiles, each with two quarter circles in a random orientation, so the lines connect across tiles.",
    subject: ring(() => hsl(200, 0.2, 0.62)),
    look: "clay",
    backdrop: [48, 0.7, 0.9],
    view: { pitch: 0.6 },
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Tiles of the screen, each with two quarter circles
      // that join its sides, mirrored by chance: the lines
      // run on from tile to tile
      const at = screenCoordinate.xy.div(screenDPR.mul(12));
      const flip = step(0.5, fract(sin(dot(floor(at),
        vec2(12.99, 78.23))).mul(43758.5)));
      const f = fract(at);
      const g = vec2(mix(f.x, f.x.oneMinus(), flip), f.y);
      const arc = min(abs(length(g).sub(0.5)),
        abs(length(g.sub(1)).sub(0.5)));
      // The darker the splat, the wider its lines
      const dark = dot(rgb, vec3(0.3, 0.6, 0.1)).oneMinus();
      const ink = step(arc, dark.mul(0.24).add(0.02));
      return { rgb: vec3(0.05, 0.2, 0.3),
        alpha: alpha.mul(ink) };
    },
  },
}`,
  },
  {
    name: "saturns",
    note: "A sphere with a tilted ring. The far half of the ring is hidden behind the sphere.",
    subject: () =>
      cloud(60, 0.98, () => ({
        size: 0.055 + 0.04 * Math.random(),
        color: hsl(any([30, 45, 190, 280, 340]) + vary(16), 0.55, 0.64),
        opacity: 1,
      })),
    hue: 250,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A ball, lit by its height over the quad
    const p = v.uv.div(v.cutoff);
    const far = dot(p, p).div(0.2);
    const ball = v.rgb.mul(
      sqrt(max(far.oneMinus(), 0)).mul(0.9).add(0.15));
    // A level ring seen at a slant: a flat ellipse, whose
    // far half is behind the ball
    const ring = length(vec2(p.x, p.y.mul(3)));
    const band = step(0.62, ring).mul(step(ring, 0.98))
      .mul(max(step(1, far), step(p.y, 0)));
    const rgb = mix(ball, v.rgb.mul(0.5).add(0.45), band);
    return SplatProjection.output(rgb,
      max(step(far, 1), band).mul(v.opacity));
  },
}`,
  },
  {
    name: "weave",
    note: "A woven pattern: the thread runs across in every other screen cell and up and down in the rest.",
    subject: urn((u) => hsl(28 + 10 * Math.sin(u * 40), 0.6, 0.55)),
    look: "clay",
    hue: 30,
    source: `{
  extends: "ewa",
  fragment: {
    color({ rgb, alpha }) {
      // Threads over and under: in every other cell of the
      // screen the thread runs across, in the rest up and
      // down
      const at = screenCoordinate.xy.div(screenDPR.mul(6));
      const cell = floor(at);
      const over = fract(cell.x.add(cell.y).mul(0.5))
        .mul(2);
      const f = fract(at).sub(0.5);
      const across = mix(f.x, f.y, over);
      const along = mix(f.y, f.x, over);
      // Round across its width, and darker where it dips
      // under the next thread
      const round = sqrt(
        across.mul(across).mul(-3.4).add(1));
      const dip = along.mul(along).mul(-1.6).add(1.25);
      return { rgb: rgb.mul(round).mul(dip), alpha };
    },
  },
}`,
  },
  {
    name: "clocks",
    note: "A clock face with two hands that turn at a rate set per splat.",
    subject: () =>
      sphere(110, 0.84, () => ({
        size: 0.052,
        color: hsl(any([8, 40, 170, 215, 280]) + vary(10), 0.7, 0.55),
        opacity: 1,
      })),
    hue: 30,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const p = v.uv.div(v.cutoff);
    const r = length(p);
    const own = fract(dot(v.rgb, vec3(91, 57, 23)));
    // A hand: the part of a line from the middle outward
    const hand = (turn, long, wide) => {
      const along = vec2(sin(turn), cos(turn));
      const off = p.x.mul(along.y).sub(p.y.mul(along.x));
      const at = dot(p, along);
      return step(abs(off), wide)
        .mul(step(0, at)).mul(step(at, long));
    };
    const t = time.mul(own.add(0.4)).add(own.mul(50));
    const hands = max(hand(t, 0.66, 0.035),
      hand(t.div(12), 0.42, 0.06));
    // A pale face inside a rim of the splat's color
    const face = mix(vec3(0.97, 0.95, 0.9), v.rgb,
      step(0.82, r));
    return SplatProjection.output(
      mix(face, vec3(0.1), hands),
      smoothstep(1, 0.95, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "delft",
    note: "A white tile painted in blue: a flower with eight petals, a ring around it and a dot in each corner.",
    subject: () =>
      vase(230, () => ({
        size: 0.034,
        color: hsl(210, 0.2, 0.9 + vary(0.12)),
        opacity: 1,
      })),
    hue: 215,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A white tile painted in blue: a flower of eight
    // petals, a ring around it and a dot in each corner
    const p = v.uv.div(v.cutoff);
    const r = length(p);
    const petal = cos(atan(p.y, p.x).mul(8)).mul(0.12);
    const flower = smoothstep(0.33, 0.3, r.sub(petal));
    const ring = smoothstep(0.05, 0.03, abs(r.sub(0.62)));
    const corner = smoothstep(0.17, 0.14,
      length(abs(p).sub(0.84)));
    const blue = max(flower, max(ring, corner));
    const edge = max(abs(p.x), abs(p.y));
    const rgb = mix(v.rgb, vec3(0.06, 0.18, 0.62), blue);
    return SplatProjection.output(
      rgb.mul(edge.mul(-0.25).add(1.1)),
      step(edge, 0.94).mul(v.opacity));
  },
}`,
  },
  {
    name: "swell",
    note: "Each dot's size follows a wave that moves across the screen.",
    subject: () =>
      torus(
        1500,
        0.64,
        0.28,
        false,
        (u) => ({
          size: 0.0125,
          color: hsl(235 + 65 * Math.sin(u * 2 * Math.PI), 0.9, 0.62),
          opacity: 1,
        }),
        3,
        true,
      ),
    hue: 250,
    view: { pitch: 0.55 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // The dot's size follows a wave across the screen
    const r = length(v.uv.div(v.cutoff));
    const at = screenCoordinate.xy.div(screenDPR.mul(60));
    const wave = sin(at.x.add(at.y).mul(2)
      .sub(time.mul(2.5))).mul(0.38).add(0.6);
    return SplatProjection.output(v.rgb,
      smoothstep(wave, wave.sub(0.1), r).mul(v.opacity));
  },
}`,
  },
  {
    name: "jellyfish",
    note: "A bell that pulses, with swaying tentacles that fade out below it, with additive blending.",
    subject: () =>
      cloud(45, 1, () => ({
        size: 0.07 + 0.04 * Math.random(),
        color: hsl(any([190, 280, 320, 160]) + vary(20), 0.85, 0.6),
        opacity: 1,
      })),
    hue: 215,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("jellyfish")}
    ${OWN}
    const clock = time.mul(2).add(own.mul(40));
    // A bell that swells and shrinks, brighter at its rim
    const bell = length(vec2(
      q.x.mul(sin(clock).mul(0.1).add(1)),
      q.y.sub(0.25).mul(1.5)));
    const dome = smoothstep(0.6, 0.5, bell)
      .mul(step(0.2, q.y))
      .mul(smoothstep(0.1, 0.6, bell).mul(0.7).add(0.3));
    // Tentacles under it: lines that sway and fade
    const sway = sin(q.y.mul(6).add(clock)).mul(0.07);
    const strand = pow(abs(cos(q.x.add(sway).mul(13))), 12)
      .mul(step(abs(q.x), 0.45)).mul(step(q.y, 0.2))
      .mul(smoothstep(-0.95, 0.2, q.y));
    return SplatProjection.output(v.rgb.add(dome.mul(0.3)),
      dome.mul(0.8).add(strand.mul(0.5)));
  },
${ADD}
}`,
  },
  {
    name: "citrus",
    note: "A citrus slice: ten segments with pale walls, a pale core, pith and a rind.",
    subject: () =>
      sphere(110, 0.84, () => ({
        size: 0.055,
        color: hsl(any([28, 50, 82, 8, 350]) + vary(6), 0.95, 0.55),
        opacity: 1,
      })),
    hue: 150,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A slice of fruit: ten segments with pale walls
    // between them, a pale core, pith and a rind
    const p = v.uv.div(v.cutoff);
    const r = length(p);
    const around = atan(p.y, p.x).mul(1.5915);
    const wall = abs(fract(around).sub(0.5)).oneMinus()
      .sub(0.5).mul(r);
    const pale = max(step(wall, 0.04),
      max(step(r, 0.1), step(0.8, r)));
    // Juice: streaks from the middle outward
    const flesh = v.rgb
      .mul(sin(around.mul(44)).mul(0.1).add(1.05));
    const rgb = mix(flesh, vec3(1, 0.96, 0.82), pale);
    return SplatProjection.output(
      mix(rgb, v.rgb.mul(0.85), step(0.89, r)),
      smoothstep(1, 0.96, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "donuts",
    note: "A ring of dough under icing with a wavy edge, and sprinkles placed on a grid.",
    subject: () =>
      cloud(55, 1, () => ({
        size: 0.06 + 0.025 * Math.random(),
        color: hsl(
          any([335, 25, 300, 165, 45]) + vary(10),
          0.75,
          any([0.75, 0.35]),
        ),
        opacity: 1,
      })),
    backdrop: [185, 0.55, 0.84],
    view: { spin: 0.14 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const p = v.uv.div(v.cutoff);
    ${OWN}
    // A ring, round across its width
    const off = length(p).sub(0.64).div(0.36);
    const shade = sqrt(max(off.mul(off).oneMinus(), 0))
      .mul(0.45).add(0.65);
    // Icing in the splat's color, with a wavy edge
    const wave = sin(
      atan(p.y, p.x).mul(7).add(own.mul(40)));
    const iced = step(abs(off.add(wave.mul(0.07))), 0.6);
    // Sprinkles: a dash in some cells of a grid, each a
    // color of its own
    const chance = fract(sin(dot(floor(p.mul(6)),
      vec2(12.99, 78.23)).add(own)).mul(43758.5));
    const dash = fract(p.mul(6)).sub(0.5).mul(vec2(1, 2.8));
    const candy = cos(chance.mul(90).add(vec3(0, 2.1, 4.2)))
      .mul(0.5).add(0.5);
    const top = mix(v.rgb, candy,
      step(length(dash), 0.32).mul(step(0.45, chance)));
    const rgb = mix(vec3(0.85, 0.58, 0.3), top, iced);
    return SplatProjection.output(rgb.mul(shade),
      step(abs(off), 1).mul(v.opacity));
  },
}`,
  },
  {
    name: "tesla",
    note: "Each long splat is an electric arc that strays from its axis, least at the ends, and changes many times a second.",
    subject: () =>
      spines(70, 0.1, 0.95, () => ({
        short: 0.05,
        color: hsl(270 + vary(60), 0.9, 0.6 + vary(0.1)),
      })),
    hue: 265,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // An arc: a line that strays from the splat's long
    // axis, least at its ends, anew many times a second
    const p = v.uv.div(v.cutoff);
    ${OWN}
    const tick = floor(time.mul(12).add(own.mul(9)));
    const ends = p.x.mul(p.x).oneMinus();
    const stray = sin(p.x.mul(6).add(tick.mul(2.4)))
      .add(sin(p.x.mul(15).add(tick.mul(5.1))).mul(0.5))
      .mul(ends).mul(0.3);
    const far = abs(p.y.sub(stray));
    const core = smoothstep(0.1, 0.03, far);
    // Now and then an arc goes out
    const live = step(0.35, fract(
      sin(tick.add(own.mul(77))).mul(43758.5)));
    return SplatProjection.output(
      mix(v.rgb, vec3(1), core),
      core.add(exp(far.mul(-5)).mul(0.35)).mul(live)
        .mul(smoothstep(0, 0.3, ends)));
  },
${ADD}
}`,
  },
  {
    name: "balloons",
    note: "An egg shape lit from the upper left, with a knot below it and a swaying string.",
    subject: () =>
      cloud(70, 1, () => ({
        size: 0.05 + 0.03 * Math.random(),
        color: hsl(any([355, 30, 50, 140, 205, 280]) + vary(10), 0.9, 0.55),
        opacity: 1,
      })),
    backdrop: [275, 0.5, 0.86],
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("balloons")}
    ${OWN}
    // A balloon: an egg, lit from the upper left
    const egg = length(vec2(q.x, q.y.sub(0.25).mul(0.85)))
      .div(0.6);
    const shine = smoothstep(0.2, 0.05,
      length(q.sub(vec2(-0.22, 0.5))));
    const rgb = v.rgb.mul(egg.mul(egg).mul(-0.4).add(1.15))
      .add(shine.mul(0.5));
    // A knot under it, and a string that sways
    const knot = step(abs(q.x), q.y.add(0.42).mul(-0.7))
      .mul(step(-0.53, q.y));
    const sway = sin(q.y.mul(8).add(time.mul(2))
      .add(own.mul(40))).mul(0.04);
    const string = step(abs(q.x.sub(sway)), 0.018)
      .mul(step(q.y, -0.5));
    const body = max(step(egg, 1), knot);
    return SplatProjection.output(
      mix(vec3(0.95), rgb, body),
      max(body, string).mul(v.opacity));
  },
}`,
  },
  {
    name: "invaders",
    note: "A sprite of 8 by 7 cells, mirrored left to right, with random cells on. The bottom rows change so that it walks.",
    subject: () =>
      cloud(40, 1, () => ({
        size: 0.05 + 0.025 * Math.random(),
        color: hsl(any([120, 180, 300, 55, 15]) + vary(16), 1, 0.6),
        opacity: 1,
      })),
    hue: 250,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("sprites")}
    ${OWN}
    // A sprite of 8 by 7 cells, the same left and right
    const cell = floor(
      vec2(abs(q.x), q.y.add(0.78)).mul(4.5));
    // Its two lowest rows change twice a second: it walks
    const walk = floor(time.mul(2).add(own.mul(9)))
      .mul(step(cell.y, 1));
    // Each cell is on by a chance drawn from the splat's
    // own number
    const seed = cell.add(own.mul(100)).add(walk.mul(0.37));
    const on = step(0.48, fract(
      sin(dot(seed, vec2(12.99, 78.23))).mul(43758.5)));
    const inside = step(cell.x, 3).mul(step(cell.y, 6))
      .mul(step(0, cell.y));
    return SplatProjection.output(v.rgb,
      on.mul(inside).mul(v.opacity));
  },
}`,
  },
  {
    name: "dice",
    note: "A rounded square with the pips of a die face, 1 to 6, which changes over time.",
    subject: () =>
      cloud(50, 1, () => ({
        size: 0.05 + 0.02 * Math.random(),
        color: hsl(any([355, 210, 140, 280, 30]) + vary(10), 0.8, 0.5),
        opacity: 1,
      })),
    hue: 150,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const p = v.uv.div(v.cutoff).mul(1.15);
    ${OWN}
    // The face shown changes now and then: 1 to 6
    const roll = floor(time.mul(0.6).add(own.mul(7)));
    const n = floor(fract(sin(roll.add(own.mul(91)))
      .mul(43758.5)).mul(6)).add(1);
    const pip = (at) => step(length(at), 0.14);
    // The middle pip on odd faces, one diagonal from 2,
    // the other from 4, and the sides on 6
    const diagonal = mix(step(2, n), step(4, n),
      step(0, p.x.mul(p.y)));
    const side = vec2(abs(p.x).sub(0.45), p.y);
    const pips = max(pip(p).mul(mod(n, 2)), max(
      pip(abs(p).sub(0.45)).mul(diagonal),
      pip(side).mul(step(6, n))));
    // A square with round corners
    const body = length(max(abs(p).sub(0.6), 0));
    return SplatProjection.output(
      mix(v.rgb, vec3(1), pips),
      step(body, 0.25).mul(v.opacity));
  },
}`,
  },
  {
    name: "smiles",
    note: "A face with two eyes that blink, and a smile made from the lower part of a ring.",
    subject: () =>
      cloud(70, 1, () => ({
        size: 0.045 + 0.03 * Math.random(),
        color: hsl(48 + vary(14), 1, 0.55 + vary(0.06)),
        opacity: 1,
      })),
    hue: 265,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("faces")}
    ${OWN}
    const r = length(q);
    // Two eyes, which shut now and then
    const blink = step(0.94, fract(time.mul(0.4).add(own)))
      .mul(5).add(1);
    const eye = length(vec2(abs(q.x).sub(0.3),
      q.y.sub(0.2).mul(blink)));
    // A smile: the lower part of a ring
    const smile = step(abs(r.sub(0.52)), 0.055)
      .mul(step(q.y, -0.18));
    const ink = max(step(eye, 0.11), smile);
    const face = v.rgb.mul(r.mul(-0.35).add(1.15));
    return SplatProjection.output(
      mix(face, vec3(0.2, 0.1, 0), ink),
      smoothstep(1, 0.95, r).mul(v.opacity));
  },
}`,
  },
  {
    name: "atoms",
    note: "Three elliptical orbits, each rotated 60 degrees from the last, with an electron on each and a nucleus in the middle.",
    subject: () =>
      cloud(28, 1, () => ({
        size: 0.075 + 0.035 * Math.random(),
        color: hsl(any([190, 320, 50, 130]) + vary(20), 1, 0.6),
        opacity: 1,
      })),
    hue: 235,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const p = v.uv.div(v.cutoff);
    ${OWN}
    const t = time.mul(3).add(own.mul(40));
    // An orbit: a flat ellipse turned by an angle, and an
    // electron that runs around it
    const orbit = (turn, at) => {
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const o = vec2(p.x.mul(c).add(p.y.mul(s)),
        p.y.mul(c).sub(p.x.mul(s)).mul(2.8));
      const path = smoothstep(0.1, 0.03,
        abs(length(o).sub(0.88)));
      const electron = smoothstep(0.25, 0.08, length(
        o.sub(vec2(cos(at), sin(at)).mul(0.88))));
      return path.mul(0.35).add(electron);
    };
    const glow = orbit(0, t).add(orbit(1.047, t.add(2)))
      .add(orbit(2.094, t.add(4)))
      .add(smoothstep(0.2, 0.05, length(p)));
    return SplatProjection.output(
      v.rgb.add(glow.mul(0.3)), glow);
  },
${ADD}
}`,
  },
  {
    name: "ghosts",
    note: "A round head, straight sides, a wavy hem and two eyes.",
    subject: () =>
      cloud(60, 1, () => ({
        size: 0.05 + 0.035 * Math.random(),
        color: hsl(any([200, 280, 330, 150]) + vary(20), 0.5, 0.88),
        opacity: 1,
      })),
    hue: 275,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("ghosts")}
    ${OWN}
    // A round head, straight sides and a hem that waves
    const head = length(vec2(q.x, max(q.y.sub(0.2), 0)));
    const hem = sin(q.x.mul(15).add(time.mul(4))
      .add(own.mul(40))).mul(0.07).sub(0.75);
    const body = step(head, 0.6).mul(step(hem, q.y));
    // Two eyes
    const eye = step(length(vec2(abs(q.x).sub(0.22),
      q.y.sub(0.25).mul(0.7))), 0.1);
    return SplatProjection.output(
      mix(v.rgb.mul(head.mul(-0.3).add(1.1)),
        vec3(0.05, 0.02, 0.15), eye),
      body.mul(0.9).mul(v.opacity));
  },
}`,
  },
  {
    name: "flames",
    note: "A flame: narrow at the base and tip, leaning as it flickers, white in the middle, with additive blending.",
    subject: () =>
      cloud(120, 1.05, () => ({
        size: 0.03 + 0.03 * Math.random(),
        color: hsl(22 + vary(24), 1, 0.5),
        opacity: 1,
      })),
    hue: 15,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("flames")}
    ${OWN}
    const up = q.y.mul(0.5).add(0.5);
    // A flame: narrow at its foot and its tip. It leans
    // as it flickers, more toward the tip
    const lean = sin(time.mul(8).add(own.mul(50))
      .add(up.mul(5))).mul(0.14).mul(up);
    const wide = sqrt(up).mul(up.oneMinus()).mul(1.5);
    const heat = abs(q.x.sub(lean)).div(max(wide, 0.001))
      .oneMinus().max(0);
    // The splat's color at its edge, white in its heart
    return SplatProjection.output(
      mix(v.rgb, vec3(1, 0.95, 0.7), heat.mul(heat)),
      heat.mul(smoothstep(0, 0.05, up)));
  },
${ADD}
}`,
  },
  {
    name: "undersea",
    note: "Caustic lines drift across the screen. A varying carries each splat's depth, so far splats fade into deep water.",
    subject: curl((u) => hsl(20 + 30 * u, 0.6, 0.7)),
    scale: 1.8,
    look: "opal",
    hue: 200,
    source: `{
  extends: "ewa",
  varyings: { depth: "float" },
  vertex: {
    placeCorner(ctx) {
      SplatProjection.get("ewa").vertex.placeCorner(ctx);
      ctx.out.get("depth")
        .assign(ctx.out.get("position").w);
    },
  },
  fragment: {
    color({ varyings: v, rgb, alpha }) {
      // Light through waves: bright lines that drift over
      // the screen
      const at = screenCoordinate.xy.div(screenDPR.mul(45));
      const wave = sin(at.x
        .add(sin(at.y.add(time.mul(0.6))).mul(1.4)))
        .mul(sin(at.y.mul(1.3).sub(time.mul(0.4))
          .add(sin(at.x).mul(1.2))));
      const light = pow(abs(wave).oneMinus(), 8).mul(0.6);
      // Far splats fade into deep water
      const far = v.depth.sub(length(cameraPosition));
      return { rgb: mix(
        rgb.mul(vec3(0.55, 0.85, 1)).add(light),
        vec3(0.01, 0.12, 0.25), smoothstep(-0.7, 0.9, far)),
        alpha };
    },
  },
}`,
  },
  {
    name: "sweets",
    note: "A wrapped candy at its own angle: a round striped center with a pleated twist of wrapper on each side.",
    subject: balls(60, 0.05, 0.03, [340, 20, 280, 170, 100, 210], 0.9, 0.55),
    backdrop: [50, 0.8, 0.86],
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("sweets")}
    ${OWN}
    // A sweet lies at a tilt of its own
    const at = rotate(q, own.sub(0.5).mul(2));
    const r = length(at);
    // A round middle with stripes
    const stripe = step(0.5,
      fract(at.x.add(at.y).mul(2.5)));
    const ball = mix(v.rgb, vec3(1), stripe)
      .mul(r.mul(-0.6).add(1.2));
    // A twist of wrapper at each side, with pleats
    const out = max(abs(at.x).sub(0.38), 0.02);
    const twist = step(abs(at.y), out.mul(0.75))
      .mul(step(abs(at.x), 0.92));
    const pleat = sin(at.y.div(out).mul(9))
      .mul(0.15).add(0.85);
    return SplatProjection.output(
      mix(v.rgb.mul(pleat), ball, step(r, 0.42)),
      max(step(r, 0.42), twist).mul(v.opacity));
  },
}`,
  },
  {
    name: "eggs",
    note: "A fried egg: a white with a wobbly edge, and a round yolk off center with a highlight.",
    subject: balls(50, 0.06, 0.035, [42, 38, 46], 1, 0.55),
    hue: 200,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const p = v.uv.div(v.cutoff);
    ${OWN}
    // The white: a blob whose edge wobbles its own way
    const a = atan(p.y, p.x);
    const edge = sin(a.mul(3).add(own.mul(40))).mul(0.12)
      .add(sin(a.mul(5).add(own.mul(90))).mul(0.07))
      .add(0.75);
    const r = length(p);
    const white = vec3(0.98, 0.97, 0.93)
      .mul(smoothstep(edge, edge.sub(0.2), r)
        .mul(0.15).add(0.85));
    // A yolk off the middle: round, with a glint
    const at = p.sub(vec2(own.sub(0.5).mul(0.3), 0.05));
    const yolk = length(at);
    const glint = step(
      length(at.sub(vec2(-0.1, 0.12))), 0.06);
    const dome = v.rgb.mul(yolk.mul(-1.2).add(1.25))
      .add(glint);
    return SplatProjection.output(
      mix(white, dome, step(yolk, 0.33)),
      step(r, edge).mul(v.opacity));
  },
}`,
  },
  {
    name: "galaxies",
    note: "A small galaxy at its own tilt: two spiral arms that rotate around a bright core, with additive blending.",
    subject: balls(40, 0.09, 0.06, [200, 280, 330, 30], 0.8, 0.62),
    hue: 250,
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
${upright("the tilts")}
    ${OWN}
    // A disc seen at a tilt of its own
    const at = rotate(q, own.mul(3.14)).mul(vec2(1, 1.9));
    const r = length(at);
    // Two arms wind outward, and turn
    const arm = sin(atan(at.y, at.x).mul(2)
      .add(log(r.add(0.02)).mul(5))
      .sub(time.mul(1.5)).add(own.mul(40)));
    const stars = smoothstep(-0.2, 1, arm)
      .mul(exp(r.mul(-2.5))).mul(1.5);
    const core = exp(r.mul(-12));
    return SplatProjection.output(
      mix(v.rgb, vec3(1, 0.95, 0.8), core),
      stars.add(core.mul(1.5)).mul(smoothstep(1, 0.6, r)));
  },
${ADD}
}`,
  },
  {
    name: "hotdogs",
    note: "On a long splat: a bun with round ends, a sausage that sticks out, and a wavy line of mustard.",
    subject: () =>
      strewn(60, 1, () => ({
        long: 0.085,
        short: 0.03,
        color: hsl(8 + vary(12), 0.7, 0.42 + vary(0.06)),
      })),
    backdrop: [195, 0.5, 0.85],
    view: { spin: 0.12 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const p = v.uv.div(v.cutoff);
    // A bar with round ends: the quad is 2.8 times as
    // long as it is wide
    const bar = (reach, wide) => step(length(vec2(
      max(abs(p.x).sub(reach), 0).mul(2.8), p.y)), wide);
    // A bun, and a sausage that sticks out of it
    const bun = bar(0.55, 0.85);
    const sausage = bar(0.82, 0.42);
    // A wavy line of mustard
    const wave = sin(p.x.mul(16)).mul(0.17);
    const mustard = step(abs(p.y.sub(wave)), 0.09)
      .mul(step(abs(p.x), 0.85));
    const bread = vec3(0.9, 0.65, 0.35)
      .mul(abs(p.y).mul(-0.35).add(1.1));
    const meat = v.rgb.mul(abs(p.y).mul(-1.2).add(1.25));
    return SplatProjection.output(mix(mix(bread, meat,
      sausage), vec3(1, 0.85, 0.1), mustard),
      max(bun, sausage).mul(v.opacity));
  },
}`,
  },
  {
    name: "jelly",
    note: "The vertex stage moves every quad. Waves travel up the subject and push it sideways, more toward the top, while it swells and shrinks.",
    subject: urn(() => hsl(335, 0.75, 0.6)),
    look: "jelly",
    hue: 330,
    source: `{
  extends: "ewa",
  vertex: {
    placeCorner(ctx) {
${MID}
      // Waves run up the subject and push it sideways, more
      // the higher up, and it swells and sinks: jelly
      const high = mid.y.add(0.9);
      const sway = sin(time.mul(6).sub(high.mul(3)))
        .mul(high).mul(0.07);
      const swell = sin(time.mul(3)).mul(0.06);
      const by = vec3(sway.add(mid.x.mul(swell)),
        high.mul(swell).negate(), 0);
${moved("by")}
    },
  },
}`,
  },
  {
    name: "glitch",
    note: "Horizontal bands of the subject jump sideways at random, many times a second. A varying tints the bands that jumped.",
    subject: tangle(() => hsl(210, 0.2, 0.7)),
    look: "clay",
    hue: 200,
    source: `{
  extends: "ewa",
  varyings: { torn: "float" },
  vertex: {
    placeCorner(ctx) {
${MID}
      // Level bands: by chance, anew many times a second,
      // a band jumps sideways
      const seed = floor(mid.y.mul(8))
        .add(floor(time.mul(8)).mul(7.7));
      const luck = fract(sin(seed.mul(12.99)).mul(43758.5));
      const jump = step(0.82, luck).mul(luck.sub(0.91));
      ctx.out.get("torn").assign(jump);
      const by = vec3(jump.mul(4), 0, 0);
${moved("by")}
    },
  },
  fragment: {
    // A band that jumped is tinted
    color: ({ varyings: v, rgb, alpha }) => ({
      rgb: mix(rgb, vec3(0.1, 1, 0.9),
        step(0.001, abs(v.torn)).mul(0.7)), alpha }),
  },
}`,
  },
  {
    name: "lens",
    note: "A lens moves over the subject. Under it, splats move away from its center and grow, and those at its rim are lighter.",
    subject: ball((_u, v) => hsl(200 + v * 40, 0.8, 0.5)),
    look: "planet",
    hue: 215,
    source: `{
  extends: "ewa",
  varyings: { rim: "float" },
  vertex: {
    placeCorner(ctx) {
${MID}
      // A lens roams. Under it splats move away from its
      // middle and grow, most at the middle
      const lens = vec2(sin(time.mul(0.7)).mul(0.5),
        sin(time.mul(1.1)).mul(0.4));
      const off = mid.xy.sub(lens);
      const far = length(off).div(0.45);
      const big = smoothstep(1, 0.2, far).mul(0.9).add(1);
      const to = vec4(lens.add(off.mul(big)), mid.z, 1);
      const c = cameraProjectionMatrix.mul(vec4(mid, 1));
      at.assign(at.sub(c).mul(big)
        .add(cameraProjectionMatrix.mul(to)));
      ctx.out.get("rim").assign(far);
    },
  },
  fragment: {
    // Splats at the lens's rim are lighter
    color: ({ varyings: v, rgb, alpha }) => ({ rgb: rgb.add(
      smoothstep(0.08, 0, abs(v.rim.sub(1))).mul(0.5)),
      alpha }),
  },
}`,
  },
  {
    name: "warp",
    note: "Each star's quad is a streak that points away from the center of the view, longer toward the edges, with additive blending.",
    subject: (detail) =>
      cloud(Math.round(900 * detail), 1.15, () => ({
        size: 0.01,
        color: hsl(any([210, 45, 0]) + vary(30), 0.7, 0.75),
        opacity: 1,
      })),
    hue: 235,
    source: `{
  extends: "ewa",
  vertex: {
    quadSize: SplatProjection.fixedQuadSize,
    placeCorner(ctx) {
${QUAD}
      const mid = base.center(ctx);
      // A streak along the way out from the middle of the
      // view, longer farther out, that grows and shrinks
      const out = normalize(mid.xy);
      const long = pow(sin(time.mul(0.7)).mul(0.5).add(0.5),
        3).mul(length(mid.xy)).mul(0.35).add(0.012);
      const side = vec2(out.y.negate(), out.x);
      const by = vec3(out.mul(c.x.add(1).mul(long))
        .add(side.mul(c.y.mul(0.012))), 0);
${put("by")}
    },
  },
  fragment({ varyings: v }) {
    // Brightest at the star, the streak's inner end
    const p = v.uv.div(v.cutoff);
    const glow = p.y.mul(p.y).oneMinus()
      .mul(p.x.mul(-0.45).add(0.55)).mul(0.6);
    return SplatProjection.output(v.rgb, glow);
  },
${ADD}
}`,
  },
  {
    name: "voxels",
    note: "Snaps each splat to the center of its cell in a 3D grid in object space, and makes its quad a square that covers the cell.",
    subject: (detail) =>
      knot(Math.round(9000 * detail), 0.95, 0.17, (u) => ({
        size: 0.03,
        color: hsl(140 + 60 * Math.sin(u * 2 * Math.PI), 0.7, 0.5),
        opacity: 1,
      })),
    look: "clay",
    hue: 150,
    source: `{
  extends: "ewa",
  vertex: {
    quadSize: SplatProjection.fixedQuadSize,
    placeCorner(ctx) {
${QUAD}
      const mid = base.center(ctx);
      // The middle of the splat's cell, in a grid of cubes
      // in the subject's own space
      const world = cameraWorldMatrix.mul(vec4(mid, 1)).xyz;
      const cell = floor(world.mul(9)).add(0.5).div(9);
      const to = cameraViewMatrix.mul(vec4(cell, 1)).xyz;
      // A square there that covers the cell
      const by = to.sub(mid).add(vec3(c.mul(0.062), 0));
${put("by")}
    },
  },
  fragment({ varyings: v }) {
    // Darker at the square's edge
    const p = abs(v.uv.div(v.cutoff));
    const dim = step(max(p.x, p.y), 0.85).mul(0.4).add(0.6);
    return SplatProjection.output(
      v.rgb.mul(dim), v.opacity);
  },
}`,
  },
  {
    name: "fur",
    note: "Each splat's quad is a tuft of two hairs that points away from the subject's center and sways in a wind that crosses the screen.",
    subject: (detail) =>
      sphere(Math.round(6000 * detail), 0.62, () => ({
        size: 0.01,
        color: hsl(28 + vary(14), 0.75, 0.5 + vary(0.25)),
        opacity: 1,
      })),
    look: "clay",
    hue: 30,
    source: `{
  extends: "ewa",
  vertex: {
    quadSize: SplatProjection.fixedQuadSize,
    placeCorner(ctx) {
${QUAD}
      const mid = base.center(ctx);
      // A tuft that points away from the subject's middle
      // and up a little, and sways in a wind
      const way = normalize(mid.xy.add(vec2(0, 0.25)));
      const tip = c.y.add(1).mul(0.5);
      const wind = sin(time.mul(2.5).add(mid.x.mul(4)))
        .mul(tip).mul(tip).mul(0.09);
      const side = vec2(way.y.negate(), way.x);
      const by = vec3(way.mul(tip.mul(0.26))
        .add(side.mul(c.x.mul(0.045).add(wind))), 0);
${put("by")}
    },
  },
  fragment({ varyings: v }) {
    // Two hairs that narrow to their tips, darker at the
    // root
    const p = v.uv.div(v.cutoff);
    const tip = p.y.add(1).mul(0.5);
    const hair = step(abs(fract(p.x).sub(0.5)),
      tip.oneMinus().mul(0.32));
    return SplatProjection.output(
      v.rgb.mul(tip.mul(0.8).add(0.4)),
      hair.mul(v.opacity));
  },
}`,
  },
  {
    name: "anaglyph",
    note: "For red-cyan glasses: half the splats are drawn for the left eye and half for the right, offset by their depth.",
    subject: tangle(() => hsl(0, 0, 0.5 + vary(0.5))),
    hue: 250,
    source: `{
  extends: "ewa",
  varyings: { side: "float" },
  vertex: {
    placeCorner(ctx) {
${MID}
      ${OWN_HERE}
      // Half the splats are for the left eye and half for
      // the right: they part by their depth, as eyes see
      const side = step(0.5, own).mul(2).sub(1);
      const deep = mid.z.add(length(cameraPosition));
      ctx.out.get("side").assign(side);
      const by = vec3(side.mul(deep.sub(0.5)), 0, 0)
        .mul(0.07);
${moved("by")}
    },
  },
  fragment: {
    // Red for the left eye and cyan for the right
    color: ({ varyings: v, rgb, alpha }) => ({ rgb: mix(
      vec3(1, 0, 0), vec3(0, 1, 1), step(0, v.side))
      .mul(rgb.g.add(0.3)), alpha: alpha.mul(0.06) }),
  },
${ADD}
}`,
  },
  {
    name: "xray",
    note: "A lens moves over the subject, and a varying holds each pixel's distance from it. Under the lens, each splat is drawn as an outline.",
    subject: (detail) =>
      shell(
        Math.round(2600 * detail),
        (u) => ({
          size: (0.011 * (0.6 + 0.6 * u)) / Math.sqrt(detail),
          color: hsl(20 + 30 * u, 0.6, 0.6),
          opacity: 1,
        }),
        9,
        true,
      ),
    scale: 1.8,
    look: "clay",
    hue: 195,
    source: `{
  extends: "ewa",
  varyings: { far: "float" },
  vertex: {
    placeCorner(ctx) {
      SplatProjection.get("ewa").vertex.placeCorner(ctx);
      // How far the corner is, in view space, from the
      // middle of a lens that roams
      const seen = cameraProjectionMatrixInverse
        .mul(ctx.out.get("position"));
      const lens = vec2(sin(time.mul(0.7)).mul(0.55),
        sin(time.mul(1.1)).mul(0.45));
      ctx.out.get("far").assign(length(seen.xy.sub(lens)));
    },
  },
  fragment({ varyings: v }) {
    // Under the lens a splat is only its outline, at one
    // standard deviation
    const d = length(v.uv);
    const soft = exp(d.mul(d).mul(-0.5)).mul(v.opacity);
    const line = smoothstep(0.25, 0.1, abs(d.sub(1)));
    const under = step(v.far, 0.4);
    const rim = smoothstep(0.03, 0.01, abs(v.far.sub(0.4)));
    return SplatProjection.output(
      mix(v.rgb, vec3(0.6, 0.95, 1), max(under, rim)),
      max(mix(soft, line.mul(0.5), under), rim));
  },
}`,
  },
  {
    name: "spectrum",
    note: "A varying carries each splat's depth, and rainbow bands move through the subject from front to back.",
    subject: tangle(() => hsl(0, 0, 0.75)),
    look: "clay",
    hue: 280,
    source: `{
  extends: "ewa",
${DEPTH}
  fragment: {
    color({ varyings: v, rgb, alpha }) {
      // Bands of every color run through the subject from
      // front to back, lit as the splat is
      const far = v.depth.sub(length(cameraPosition));
      const band = cos(far.mul(7).sub(time.mul(2))
        .add(vec3(0, 2.1, 4.2))).mul(0.5).add(0.5);
      return { rgb: band.mul(rgb.g.add(0.3)), alpha };
    },
  },
}`,
  },
  {
    name: "moire",
    note: "Each disc is a set of rings drawn with an inverting blend, so a third pattern appears where two sets overlap.",
    subject: () =>
      cloud(5, 0.6, () => ({
        size: 0.24 + 0.08 * Math.random(),
        color: hsl(any([190, 320, 50]) + vary(20), 0.9, 0.6),
        opacity: 1,
      })),
    hue: 260,
    view: { spin: 0.25 },
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // Rings from the middle out, every other one clear
    const r = length(v.uv.div(v.cutoff));
    const ring = step(0.5, fract(r.mul(13)));
    return SplatProjection.output(v.rgb,
      ring.mul(step(r, 1)));
  },
  // A ring inverts what is behind it, so where two sets
  // of rings cross a third pattern shows
  material(m) {
    m.blendSrc = THREE.OneMinusDstColorFactor;
    m.blendDst = THREE.OneMinusSrcColorFactor;
  },
}`,
  },
  {
    name: "cells",
    note: "The blend keeps the brighter of the splat's dome and what is behind it, so overlapping domes meet in creases, like cells.",
    subject: () =>
      sphere(320, 0.84, () => ({
        size: 0.05,
        color: hsl(165 + vary(50), 0.8, 0.5 + vary(0.2)),
        opacity: 1,
      })),
    hue: 170,
    source: `{
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    // A dome: brightest at its middle
    const r = length(v.uv.div(v.cutoff));
    const dome = sqrt(max(r.mul(r).oneMinus(), 0));
    return SplatProjection.output(v.rgb.mul(dome),
      step(r, 1));
  },
  // The blend keeps the brighter of the dome and what is
  // behind it, so domes that overlap meet in creases
  material(m) {
    m.blendEquation = THREE.MaxEquation;
    m.blendSrc = m.blendDst = THREE.OneFactor;
    m.blendSrcAlpha = m.blendDstAlpha = THREE.OneFactor;
  },
}`,
  },
];


//# sourceURL=examples/projection-primer/remixes/kept.ts