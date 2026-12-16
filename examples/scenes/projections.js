// The scenes on projections an app defines (docs/projection.md): draw parts, a
// splat texture, and a G-buffer for post-processing
import * as THREE from "three";
import { RenderPipeline } from "three/webgpu";
import {
  GpuEncoding,
  GpuSplats,
  SplatCollection,
  SplatProjection,
  SplatRenderer,
  TSL,
                      
                        
                      
                     
               
} from "@sparkjsdev/radix";
import { place, ring,                              } from "./scenes.js";

const {
  Fn,
  Loop,
  abs,
  clamp,
  convertToTexture,
  cos,
  dot,
  float,
  hash,
  length,
  max,
  min,
  mix,
  mrt,
  output,
  pass,
  positionView,
  rtt,
  screenCoordinate,
  screenSize,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uint,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
  velocity,
} = TSL;

// A white star on clear
function starTexture(size = 128) {
  const g = Object.assign(document.createElement("canvas"), {
    width: size,
    height: size,
  }).getContext("2d") ;
  g.fillStyle = "white";
  g.setTransform(size / 2, 0, 0, size / 2, size / 2, size / 2);
  g.beginPath();
  for (let k = 0; k < 10; k += 1) {
    const r = k % 2 === 0 ? 0.95 : 0.4;
    g.lineTo(Math.sin((k * Math.PI) / 5) * r, -Math.cos((k * Math.PI) / 5) * r);
  }
  g.fill();
  const map = new THREE.DataTexture(
    new Uint8Array(g.getImageData(0, 0, size, size).data.buffer),
    size,
    size,
  );
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

// Large flat splats scattered on a shell, on which a splat's shape shows
function confetti(count        , matrixWorld               )                 {
  const generator                 = {
    generateSplat: (index) => {
      // hash takes whole numbers, so each value gets a seed of its own
      const random = (k        ) => hash(float(index).mul(8).add(k));
      const z = random(0).mul(2).sub(1);
      const angle = random(1).mul(Math.PI * 2);
      const r = sqrt(float(1).sub(z.mul(z)));
      const center = vec3(r.mul(cos(angle)), z.mul(0.7), r.mul(sin(angle))).mul(
        random(2).mul(0.8).add(1.6),
      );
      const rgb = vec3(random(3), random(4), random(5)).mul(0.6).add(0.4);
      return GpuSplats.Splat(
        center,
        vec3(0.04, 0.04, 0.04),
        vec4(0, 0, 0, 1),
        rgb,
        float(0.9),
        uint(index),
      );
    },
  };
  return { generator, count, matrixWorld };
}

// A varying's place in the quad as texture coordinates. With fixedQuadSize the cutoff is the bound.
const quadUv = (v               ) => v.uv.div(v.cutoff).mul(0.5).add(0.5);

function projection(ctx              )       {
  const star = texture(starTexture());
  const tint = uniform(new THREE.Color(1, 0.6, 0.3));

  // One part: every fragment's color. The projection programs are ewa's own.
  SplatProjection.define("tinted", {
    extends: "ewa",
    fragment: { color: ({ rgb, alpha }) => ({ rgb: rgb.mul(tint), alpha }) },
  });

  // A splat texture: ewa's placement on a quad that never shrinks, and a whole fragment stage
  SplatProjection.define("textured", {
    extends: "ewa",
    vertex: { quadSize: SplatProjection.fixedQuadSize },
    fragment({ varyings: v }) {
      const texel = star.sample(quadUv(v));
      return SplatProjection.output(
        v.rgb.mul(texel.rgb),
        v.opacity.mul(texel.a),
      );
    },
  });

  // The material callback: additive blending, which needs no order
  SplatProjection.define("glow", {
    extends: "ewa",
    fragment: { color: ({ rgb, alpha }) => ({ rgb: rgb.mul(0.12), alpha }) },
    material(material) {
      material.blendDst = THREE.OneFactor;
      material.blendDstAlpha = THREE.OneFactor;
    },
  });

  const splatRenderer = ctx.splatRenderer({
    collection: new SplatCollection([
      SplatCollection.arrays(ctx.splats, {
        matrixWorld: place(ctx, [0, 0, 0]).matrixWorld,
      }),
      confetti(300, new THREE.Matrix4()),
      ring(ctx),
    ]),
  });
  ctx.scene.add(splatRenderer);

  for (const method of ["ewa", "tinted", "textured", "glow"]) {
    ctx.button(
      method,
      () => (splatRenderer.method = method),
      () => splatRenderer.method === method,
    );
  }
  ctx.button(
    "depth sort",
    () => (splatRenderer.sortRadial = !splatRenderer.sortRadial),
    () => !splatRenderer.sortRadial,
  );

  const notes                         = {
    ewa: "the built-in method",
    tinted: "ewa with a color part, on ewa's programs",
    textured:
      "ewa with a fixed quad and a fragment stage that samples an image",
    glow: "ewa with a material callback: additive blending",
  };
  return {
    frame(seconds) {
      (tint.value               ).setHSL((seconds * 0.1) % 1, 0.8, 0.6);
    },
    status: () =>
      `method "${splatRenderer.method}": ${notes[splatRenderer.method]} | sorted ${splatRenderer.sortRadial ? "by distance" : "by depth"}`,
  };
}

// An object's matrix to head space this frame and last, as its projectionData
                  
                     
                        
                 
 

// A weighted target's value over its coverage, or a value for where nothing is drawn
const unweighted = (sample         , empty         ) =>
  select(sample.a.greaterThan(1e-3), sample.div(max(sample.a, 1e-3)), empty);

// The depth of field's samples, evenly over a disc from its middle outward: x, y and the radius, 0 to 1
const TAPS = 48;
const DISC = Array.from({ length: TAPS }, (_, i) => {
  const radius = Math.sqrt((i + 0.5) / TAPS);
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  return new THREE.Vector3(
    Math.cos(angle) * radius,
    Math.sin(angle) * radius,
    radius,
  );
});

                
                                                                                                                             
                 
                 
                
                                                       
                 
                                      
                  
 

// A depth of field in one pass, after Dennis Gustafsson's, over a pass's color and its weighted view
// depth. A sample counts only where its own blur reaches the pixel, so what is in focus does not
// leak into the blur around it as a rim, which three's dof shows. What is behind the pixel blurs
// over it no more than twice the pixel's own blur.
function depthOfField(
  color         ,
  depth         ,
  { focus, sharp, band, bokeh, aspect }      ,
)          {
  const taps = uniformArray(DISC);
  const distanceOf = (sample         ) => unweighted(sample, vec4(100)).r;
  const blurAt = (distance         ) =>
    smoothstep(sharp, sharp.add(band), abs(distance.sub(focus)));
  return Fn(() => {
    const here = distanceOf(depth).toVar();
    const blur = blurAt(here).toVar();
    const sum = color.rgb.toVar();
    const count = float(1).toVar();
    const reach = vec2(aspect, 1).mul(bokeh);
    // The disc turned by an angle of the pixel's own (interleaved gradient noise), so its few samples show as grain, not rings
    const angle = screenCoordinate.xy
      .dot(vec2(0.06711056, 0.00583715))
      .fract()
      .mul(52.9829189)
      .fract()
      .mul(Math.PI * 2);
    const [c, s] = [cos(angle).toVar(), sin(angle).toVar()];
    Loop(TAPS, ({ i }                ) => {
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
}

// The motion blur's longest path to either side of a pixel, as a share of the height
const REACH = 0.08;
// Rows of tiles over the image, and how many tiles a blur can come from
const TILES = 90;
const RANGE = Math.ceil(REACH * TILES);
const STEPS = 32;

// A path no longer than the blur's reach to either side
const blurOf = (path         ) =>
  path.mul(min(float(2 * REACH).div(max(length(path), 1e-6)), 1));

// For each of TILES rows of tiles, the blur of the fastest thing around it that reaches it: a blur
// half as long as the way there, with a tile to spare. pathOf turns a sample of the velocity
// target into the way it goes while the shutter is open, as a share of the height.
function longestBlurs(
  moved         ,
  pathOf                              ,
)          {
  const longest = rtt(
    Fn(() => {
      const best = vec2(0).toVar();
      Loop(
        2 * RANGE + 1,
        2 * RANGE + 1,
        ({ i, j }                            ) => {
          const tiles = vec2(float(i), float(j)).sub(RANGE).toVar();
          const there = pathOf(
            moved.sample(screenUV.add(tiles.div(screenSize))),
          ).toVar();
          const reaches = length(blurOf(there))
            .mul(0.5)
            .greaterThan(length(tiles).sub(1).div(TILES));
          best.assign(
            select(
              reaches.and(dot(there, there).greaterThan(dot(best, best))),
              there,
              best,
            ),
          );
        },
      );
      return vec4(blurOf(best), 0, 1);
    })(),
    TILES,
    TILES,
  );
  // A blend of two tiles' paths would be a path of neither
  longest.value.minFilter = longest.value.magFilter = THREE.NearestFilter;
  return longest;
}

// A motion blur in one pass over a pass's color, weighted velocity and weighted view depth, after
// McGuire's and Guertin's reconstruction filters. A pixel is blurred along the longest blur that
// reaches it (longestBlurs), so a moving object smears past its edge, and where it moves itself,
// with every other sample along its own blur. Along a line a sample counts only where it moves
// far enough to pass over the pixel, or where it lies behind a pixel that moves off it. three's
// motionBlur counts every sample alike, so what is still smears with what moves.
function motionSmear(
  color         ,
  moved         ,
  depth         ,
  pathOf                              ,
  longest         ,
  aspect         ,
)          {
  const distanceOf = (sample         ) => unweighted(sample, vec4(100)).r;
  // 1 where a is at b's distance or nearer, falling to 0 as it gets farther
  const inFront = (a         , b         ) =>
    clamp(b.sub(a).div(0.3).add(1), 0, 1);
  // 1 where a path is long enough to pass over a place this far along the line
  const passes = (path         , far         ) =>
    smoothstep(far.mul(0.6), far.mul(0.9).add(1e-5), path);
  return Fn(() => {
    // Two numbers of the pixel's own (interleaved gradient noise), so tiles and few samples show as grain, not edges and bands
    const noise = screenCoordinate.xy
      .dot(vec2(0.06711056, 0.00583715))
      .fract()
      .mul(52.9829189)
      .fract()
      .toVar();
    const shift = vec2(noise, noise.mul(7.31).fract()).sub(0.5).div(TILES);
    const toUv = vec2(aspect, 1);

    const own = blurOf(pathOf(moved)).toVar();
    const ownPath = length(own).toVar();
    const around = longest.sample(screenUV.add(shift.mul(toUv))).xy.toVar();
    // A pixel that hardly moves has no line of its own
    const mine = select(ownPath.greaterThan(0.5 / TILES), own, around).toVar();

    const here = distanceOf(depth).toVar();
    const sum = vec3(0).toVar();
    Loop(STEPS, ({ i }                ) => {
      const t = float(i).add(noise).div(STEPS).sub(0.5).toVar();
      const along = select(i.bitAnd(1).equal(1), mine, around).toVar();
      const at = screenUV.add(along.mul(t).mul(toUv));
      const far = abs(t).mul(2).mul(length(along));
      const there = distanceOf(depth.sample(at));
      const over = inFront(there, here).mul(
        passes(length(blurOf(pathOf(moved.sample(at)))), far),
      );
      const behind = inFront(here, there).mul(passes(ownPath, far));
      sum.addAssign(mix(color.rgb, color.sample(at).rgb, max(over, behind)));
    });
    return vec4(sum.div(STEPS), 1);
  })();
}

function gbuffer(ctx              )       {
  const { renderer, scene, camera } = ctx;
  const ewa = SplatProjection.get("ewa");
  // Last frame's clip position of this frame's head-space point, for the object being dispatched
  const previousClipFromHead = uniform(new THREE.Matrix4());
  const previousProjection = camera.projectionMatrix.clone();

  // Color, and view depth and velocity blended as the color is. The velocity is
  // each splat's NDC step since the last frame, as three's velocity is for meshes.
  SplatProjection.define("gbuffer", {
    extends: "ewa",
    headWords: ewa.headWords + 1,
    varyings: { viewDepth: "float", motion: "vec2" },
    bind(data                    , context                  ) {
      const before = data?.drawn ? data.before : context.objectToHead;
      (previousClipFromHead.value                 )
        .copy(previousProjection)
        .multiply(before)
        .multiply(context.headToObject);
      data?.now.copy(context.objectToHead);
    },
    project(splat) {
      const base = ewa.project(splat);
      const before = previousClipFromHead
        .mul(vec4(splat.head.center, 1))
        .toVar();
      const moved = select(
        before.w.greaterThan(0),
        splat.head.ndc.sub(before.xy.div(before.w)),
        vec2(0),
      );
      return { ...base, head: [...base.head, GpuEncoding.encodeHalf2(moved)] };
    },
    vertex: {
      placeCorner(corner) {
        ewa.vertex.placeCorner(corner);
        corner.out.get("viewDepth").assign(corner.out.get("position").w);
        corner.out
          .get("motion")
          .assign(GpuEncoding.decodeHalf2(corner.head[ewa.headWords]));
      },
    },
    fragment: {
      outputs: ({ varyings: v, alpha }) => ({
        viewDepth: SplatProjection.weighted(v.viewDepth, alpha),
        velocity: SplatProjection.weighted(v.motion, alpha),
      }),
    },
  });

  // The scan at rest, two smaller copies that move, and an opaque mesh
  const motions           = [];
  const copy = (position                          , scale        ) => {
    const placed = place(ctx, position);
    placed.object.scale.setScalar(scale);
    const projectionData         = {
      now: new THREE.Matrix4(),
      before: new THREE.Matrix4(),
      drawn: false,
    };
    motions.push(projectionData);
    return {
      ...placed,
      splats: SplatCollection.arrays(ctx.splats, {
        matrixWorld: placed.matrixWorld,
        projectionData,
      }),
    };
  };
  const still = copy([0, 0, 0], 1);
  const orbiting = copy([1.6, 0, 0], 0.45);
  const bobbing = copy([-1.5, 0, -0.6], 0.45);
  const splatRenderer = ctx.splatRenderer({
    method: "gbuffer",
    collection: new SplatCollection([
      still.splats,
      orbiting.splats,
      bobbing.splats,
    ]),
  });
  const knot = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.22, 0.07, 96, 12),
    new THREE.MeshStandardMaterial({ color: 0xff8844, roughness: 0.4 }),
  );
  scene.add(
    splatRenderer,
    knot,
    new THREE.HemisphereLight(0xffffff, 0x334455, 3),
  );

  // The pass's targets: what meshes write to each, every one blending as its
  // material does, and the two weighted ones cleared to no coverage
  const scenePass = pass(scene, camera);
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
  const color = scenePass.getTextureNode("output");
  const depth = scenePass.getTextureNode("viewDepth");
  const moved = scenePass.getTextureNode("velocity");

  // Weighted sums over their coverage. Where nothing is drawn the depth is far and the step none.
  const viewZ = unweighted(depth, vec4(100)).r.negate();
  // The seconds between the last two frames, which the steps in the velocity target took
  const frameTime = uniform(1 / 60);
  // Seconds the motion blur's shutter stays open, many frames long so the blur shows
  const shutter = uniform(0.12);
  const lens       = {
    focus: uniform(3),
    sharp: uniform(0.5),
    band: uniform(0.8),
    bokeh: uniform(0.014),
    aspect: uniform(1),
  };
  // An NDC step since the last frame as a share of the height, with y down as in texture coordinates, per second
  const speedOf = (sample         ) =>
    unweighted(sample, vec4(0))
      .xy.mul(vec2(0.5, -0.5))
      .div(vec2(lens.aspect, 1))
      .div(frameTime);
  const pathOf = (sample         ) => speedOf(sample).mul(shutter);
  const longest = longestBlurs(moved, pathOf);

  const state = {
    dof: true,
    blur: true,
    show: "image",
    camera: true,
    objects: true,
  };
  const pipeline = new RenderPipeline(renderer);
  // The splats draw into the pass's linear target, so the pipeline encodes sRGB
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const shown = ()          => {
    // Near is bright, and a step is a hue about gray where anything is drawn
    if (state.show === "depth") {
      return vec4(vec3(float(1).sub(viewZ.negate().div(6))), 1);
    }
    if (state.show === "velocity") {
      return vec4(
        vec3(speedOf(moved).mul(0.5).add(0.5), 0.5).mul(min(moved.a, 1)),
        1,
      );
    }
    // The blur first: its smear lies over places at other depths, which the depth of field then softens, where
    // a depth of field first would leave its soft edges around an object that the blur takes for still
    const smeared = state.blur
      ? motionSmear(color, moved, depth, pathOf, longest, lens.aspect)
      : color;
    return state.dof
      ? depthOfField(
          state.blur ? convertToTexture(smeared) : smeared,
          depth,
          lens,
        )
      : smeared;
  };
  const set = (change            ) => () => {
    change();
    pipeline.outputNode = shown();
    pipeline.needsUpdate = true;
  };
  set(() => undefined)();

  ctx.button(
    "depth of field",
    set(() => (state.dof = !state.dof)),
    () => state.dof,
  );
  ctx.button(
    "motion blur",
    set(() => (state.blur = !state.blur)),
    () => state.blur,
  );
  for (const show of ["image", "depth", "velocity"]) {
    ctx.button(
      show,
      set(() => (state.show = show)),
      () => state.show === show,
    );
  }
  ctx.button(
    "move the camera",
    () => (state.camera = !state.camera),
    () => state.camera,
  );
  ctx.button(
    "move the objects",
    () => (state.objects = !state.objects),
    () => state.objects,
  );
  // Any press takes the camera over
  renderer.domElement.addEventListener(
    "pointerdown",
    () => (state.camera = false),
  );

  const up = new THREE.Vector3(0, 1, 0);
  const turn = new THREE.Quaternion();
  let last                    ;
  let clock = 0;
  return {
    frame(seconds) {
      const dt = Math.min(seconds - (last ?? seconds), 0.1);
      last = seconds;
      if (state.objects) {
        clock += dt;
      }
      orbiting.object.position.set(
        Math.cos(clock * 1.7) * 1.6,
        0.2,
        Math.sin(clock * 1.7) * 1.6,
      );
      orbiting.object.rotation.y = clock * 2.4;
      bobbing.object.position.y = Math.sin(clock * 4) * 0.5;
      knot.position.set(
        Math.sin(clock * 2.2) * 1.1,
        0.9 + Math.sin(clock * 3.1) * 0.25,
        0.9,
      );
      knot.rotation.set(clock * 1.3, clock * 2.1, 0);

      // The controls keep whatever pose the camera has, so this turns it about their target
      if (state.camera) {
        const target = ctx.controls.getTarget();
        turn.setFromAxisAngle(up, dt * 0.5);
        camera.position.sub(target).applyQuaternion(turn).add(target);
        camera.quaternion.premultiply(turn);
      }
      lens.focus.value = camera.position.distanceTo(ctx.controls.getTarget());
      lens.aspect.value = 1 / camera.aspect;
      // Square tiles
      const columns = Math.round(TILES * camera.aspect);
      if (longest.renderTarget.width !== columns) {
        longest.setSize(columns, TILES);
      }
      // A frame without time has no steps either
      frameTime.value = Math.max(dt, 1 / 240);
    },
    render() {
      pipeline.render();
      // This frame's matrices are the next frame's last
      for (const each of motions) {
        each.before.copy(each.now);
        each.drawn = true;
      }
      previousProjection.copy(camera.projectionMatrix);
    },
    status: () =>
      `splats and a mesh write color, view depth and velocity in one pass; a depth of field and a motion blur read them | showing ${state.show}`,
  };
}

export const PROJECTION_SCENES                                              = {
  projection,
  gbuffer,
};


//# sourceURL=examples/scenes/projections.ts