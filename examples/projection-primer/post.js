// Lesson 8's passes: the stage drawn into color, view depth and velocity targets
// in one pass, then one of four views of them right of a line: a target as
// written, a depth of field, or three's motion blur
import * as THREE from "three";
import { motionBlur } from "three/examples/jsm/tsl/display/MotionBlur.js";
import { RenderPipeline } from "three/webgpu";
import { SplatRenderer, TSL,              } from "@sparkjsdev/radix";
import { gbuffer } from "./projections.js";
                                        

const {
  Fn,
  Loop,
  abs,
  atan,
  clamp,
  cos,
  dot,
  float,
  int,
  length,
  max,
  min,
  mix,
  mrt,
  output,
  pass,
  positionView,
  renderOutput,
  screenCoordinate,
  screenUV,
  select,
  sin,
  smoothstep,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
  velocity,
} = TSL;

// What shows right of the line
                                                                        

// Where the velocity is read around a pixel, as shares of the height, so that an object's motion reaches past its edge
const AROUND = [0.012, 0.026].flatMap((radius, ring) =>
  Array.from({ length: 8 }, (_, k) => {
    const angle = ((k + ring * 0.5) * Math.PI) / 4;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }),
);

// The depth of field's samples, evenly over a disc from its middle outward: x, y and the radius, 0 to 1
const disc = (taps        ) =>
  Array.from({ length: taps }, (_, i) => {
    const radius = Math.sqrt((i + 0.5) / taps);
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    return new THREE.Vector3(
      Math.cos(angle) * radius,
      Math.sin(angle) * radius,
      radius,
    );
  });

export function makePost(stage       ) {
  const scenePass = pass(stage.scene, stage.camera);
  // What meshes would write to each target, every one blending as its material does,
  // and the two weighted ones cleared to no coverage
  scenePass.setMRT(
    SplatRenderer.blendOutputs(
      mrt({
        output,
        viewDepth: vec4(positionView.z.negate(), 0, 0, 1),
        velocity: vec4(velocity, 0, 1),
      }),
    )
      .setClearColor("viewDepth", 0x000000, 0)
      .setClearColor("velocity", 0x000000, 0),
  );
  if (stage.tier.phone) {
    scenePass.setResolutionScale(0.75);
  }
  const color = scenePass.getTextureNode("output");
  const depth = scenePass.getTextureNode("viewDepth");
  const moved = scenePass.getTextureNode("velocity");

  const uniforms = {
    // The distance in focus, how far from it everything stays sharp, how much farther the blur
    // takes to grow to its widest, and that radius as a share of the height
    focus: uniform(5),
    sharp: uniform(0.4),
    band: uniform(1.1),
    bokeh: uniform(0.011),
    // The depths shown from white to black
    near: uniform(1),
    far: uniform(10),
    // The line's place across the canvas, 0 to 1
    divider: uniform(0.5),
    // The canvas's height over its width
    aspect: uniform(1),
    // Seconds the motion blur's shutter stays open, far longer than a frame so the blur shows
    shutter: uniform(0.4),
  };

  // Weighted sums over their coverage. Where nothing is drawn the depth is far and the step none.
  const viewZ = select(
    depth.a.greaterThan(1e-3),
    depth.r.div(max(depth.a, 1e-3)),
    float(100),
  ).negate();
  // An NDC step over the projection's fixed time step, as texture coordinates, whose v runs down, per second
  const speedOf = (sample         ) =>
    sample.xy
      .div(max(sample.a, 1e-3))
      .mul(vec2(0.5, -0.5))
      .mul(1 / gbuffer.step);
  const speed = speedOf(moved);

  // A pixel beside a moving object takes the fastest motion around it, so the object smears
  // past its edge. A pixel of an object keeps its own, so a still object stays sharp.
  const smear = Fn(() => {
    const fastest = vec2(0).toVar();
    for (const [x, y] of AROUND) {
      const sample = moved.sample(
        screenUV.add(vec2(uniforms.aspect.mul(x), y)),
      );
      const there = speedOf(sample).mul(min(sample.a, 1)).toVar();
      fastest.assign(
        select(
          dot(there, there).greaterThan(dot(fastest, fastest)),
          there,
          fastest,
        ),
      );
    }
    return mix(fastest, speed, clamp(moved.a.mul(2), 0, 1));
  })();

  // A depth of field in one pass, after Dennis Gustafsson's: a sample counts only where its own
  // blur reaches the pixel, so what is in focus does not leak into the blur around it, and
  // what is behind the pixel blurs over it no more than twice the pixel's own blur
  const taps = uniformArray(disc(stage.tier.phone ? 40 : 64));
  const blurAt = (distance         ) =>
    smoothstep(
      uniforms.sharp,
      uniforms.sharp.add(uniforms.band),
      abs(distance.sub(uniforms.focus)),
    );
  const distanceOf = (sample         ) =>
    select(
      sample.a.greaterThan(1e-3),
      sample.r.div(max(sample.a, 1e-3)),
      float(100),
    );
  const focused = Fn(() => {
    const here = distanceOf(depth).toVar();
    const blur = blurAt(here).toVar();
    const sum = color.rgb.toVar();
    const count = float(1).toVar();
    const reach = vec2(uniforms.aspect, 1).mul(uniforms.bokeh);
    // The disc turned by an angle of the pixel's own (interleaved gradient noise), so its few samples show as grain, not rings
    const angle = screenCoordinate.xy
      .dot(vec2(0.06711056, 0.00583715))
      .fract()
      .mul(52.9829189)
      .fract()
      .mul(Math.PI * 2);
    const [c, s] = [cos(angle).toVar(), sin(angle).toVar()];
    Loop(taps.array.length, ({ i }                ) => {
      const tap = taps.element(i);
      const at = screenUV.add(
        vec2(
          tap.x.mul(c).sub(tap.y.mul(s)),
          tap.x.mul(s).add(tap.y.mul(c)),
        ).mul(reach),
      );
      const there = distanceOf(depth.sample(at)).toVar();
      const spread = blurAt(there).toVar();
      spread.assign(
        select(there.greaterThan(here), min(spread, blur.mul(2)), spread),
      );
      const counts = smoothstep(tap.z.sub(0.08), tap.z.add(0.08), spread);
      sum.addAssign(mix(sum.div(count), color.sample(at).rgb, counts));
      count.addAssign(1);
    });
    return vec4(sum.div(count), 1);
  })();

  const pipeline = new RenderPipeline(stage.renderer);
  // The canvas takes sRGB as written, so the pipeline's own transform, to the renderer's linear output, is off
  pipeline.outputColorTransform = false;

  // What the pipeline shows, built again only for another view, since each build compiles
  let built                      ;
  function build(view          ) {
    if (view === built) {
      return;
    }
    built = view;
    let image          = color;
    if (view !== "none") {
      let shown         ;
      if (view === "depth") {
        const nearness = float(1).sub(
          clamp(
            viewZ
              .negate()
              .sub(uniforms.near)
              .div(uniforms.far.sub(uniforms.near)),
            0,
            1,
          ),
        );
        shown = vec4(vec3(0.75, 0.9, 1).mul(nearness.mul(nearness)), 1);
      } else if (view === "velocity") {
        // The direction as a hue, the speed as brightness
        const hue = cos(atan(speed.y, speed.x).add(vec3(0, 2.094, 4.189)))
          .mul(0.5)
          .add(0.5);
        shown = vec4(
          hue.mul(clamp(length(speed).mul(9), 0, 1)).mul(min(moved.a, 1)),
          1,
        );
      } else if (view === "focus") {
        shown = focused;
      } else {
        shown = motionBlur(color, smear.mul(uniforms.shutter), int(32));
      }
      const across = screenUV.x.sub(uniforms.divider);
      const line = smoothstep(0.003, 0.0012, abs(across));
      image = mix(select(across.greaterThan(0), shown, color), vec4(1), line);
    }
    pipeline.outputNode = renderOutput(
      image,
      THREE.NoToneMapping,
      THREE.SRGBColorSpace,
    );
    pipeline.needsUpdate = true;
  }

  return { uniforms, build, render: () => pipeline.render() };
}


//# sourceURL=examples/projection-primer/post.ts