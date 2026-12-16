// The canvas and what draws on it: a perspective stage whose projection is the
// lesson's, a glow behind it, and a flat layer of text and chips over it, each a
// SplatRenderer over a pool of morphing splats.
import * as THREE from "three";
                                                   
import {
  GpuSplats,
  SplatCollection,
  SplatRenderer,
  TSL,
  createRenderer,
  getGpuCaps,
                      
                      
} from "@sparkjsdev/radix";
import { glassLight, glassLook } from "./glass.js";
import { STAGE_LOOKS, heldLooks, lookOf } from "./looks.js";
import { Pool } from "./morph.js";
import { glow } from "./projections.js";
import { Spring, reducedMotion } from "./spring.js";
import { hsl } from "./subjects.js";

const { cos, float, hash, sin, uint, uniform, vec3, vec4 } = TSL;

                       
                 
                                                                                           
                     
                    
                                                                
                      
                                           
                 
 

function deviceTier(params                 )       {
  const agent = navigator.userAgent;
  const touch =
    /iPhone|iPad|iPod|Android/.test(agent) ||
    (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  const phone = params.get("tier") ? params.get("tier") === "phone" : touch;
  // ?ratio= fixes the ratio. Otherwise the page starts at up to 2 and tries more, up to the screen's or 3.
  const asked = Math.max(0, Math.min(4, Number(params.get("ratio")) || 0));
  const pixelRatio = asked || Math.min(devicePixelRatio || 1, 2);
  return {
    phone,
    pixelRatio,
    mostRatio: asked || Math.min(devicePixelRatio || 1, 3),
    fixedRatio: asked > 0,
    splats: Number(params.get("splats")) || (phone ? 60_000 : 120_000),
  };
}

                       
            
            
            
            
 

const FOV = 32;
// How far the lens under the pointer opens at most, where 1 parts the splats as far as its radius
const LENS = 0.4;
// The radius the camera fits into the stage's rectangle
const FIT = 1.4;
const BLOBS = 10;

export class Stage {
           renderer                ;
           webgpu         ;
           tier      ;
  // The flat layer's unit in CSS pixels, above 1 on large screens so their text is larger.
  // Sizes and places of the flat layer, pointers included, are in these units.
  scale = 1;
  // The window in units
  width = innerWidth;
  height = innerHeight;
  // Whether text goes beside the stage, where a tall window has it above and below
  wide = false;
  // A wide window too low for the text, the controls and the way on in one column, as a phone held sideways
  low = false;
  // Canvas pixels per CSS pixel
  pixelRatio        ;
  // Called after the pixel ratio changed, when text needs its raster made again
  onRatio             ;
  // Below 1 once a screen did not fit the window, until the lesson or the window changes
  shrink = 1;
  // A share of the text's raster density, under 1 for a screen whose text would not fit the flat pool otherwise
  thin = 1;

           scene = new THREE.Scene();
           camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 100);
           splats               ;
           pool      ;

  // Text and chips, in units from the top left corner with y up, so the window is y from -height to 0
           uiScene = new THREE.Scene();
           uiCamera = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 1000);
           ui               ;
           uiPool      ;

  // Where the subject shows, in units from the top left
  rect       = { x: 0, y: 0, w: innerWidth, h: innerHeight };
  // The camera about the origin: its turn, and how close it is
           yaw = new Spring(0, 60, 14);
           pitch = new Spring(0.15, 60, 14);
           zoom = new Spring(1, 90, 18);
  // Radians a second the subject turns while nobody drags
  spin = 0.12;
  // Seconds the spin still waits after a drag
  hold = 0;
  // Whether the lesson's subjects show looks
  textured = false;
  // A look every textured subject takes in place of its own, by name, for comparing looks
  look         ;
  // The stage's background as a hue, 0 to 360, a saturation and a lightness, in place of
  // the lesson's dark one, as where a picture needs paper. It hides the glow.
  backdrop                           ;
  // Draws the stage instead of a plain render, as a lesson's post-processing does,
  // into a target that stores linear color
  post             ;

                   hue = new Spring(265, 30, 11);
                   background = new THREE.Color();
          pageColor = "";
                   backNow = new THREE.Color(0.02, 0.02, 0.04);
                   backTo = new THREE.Color();
                   glowColor = uniform(new THREE.Color());
                   glowTime = uniform(0);
                   aura               ;
                   behind = new THREE.Matrix4();
                   lean = {
    x: new Spring(0, 40, 12),
    y: new Spring(0, 40, 12),
  };
  // The lens under the pointer: its place in units, its strength, and the pointer's recent
  // motion, 0 to 1, which the strength follows and which fades as soon as the pointer rests
                   lens = {
    x: new Spring(0, 340, 26),
    y: new Spring(0, 340, 26),
    strength: new Spring(0, 160, 20),
    motion: 0,
    gentle: false,
    on: false,
  };
                   lensAt = new THREE.Vector3();
  // Frame times since the pixel ratio last changed, whether that change was a step up, and whether it has gone down, after which it stays
                   pace = {
    times: []            ,
    wait: 90,
    raised: false,
    settled: false,
  };
                   lightRest = new THREE.Vector3();
                   lensAxis = new THREE.Vector3(0, 0, -1);
                   rectNow = {
    x: new Spring(0, 120, 22),
    y: new Spring(0, 120, 22),
    size: new Spring(1, 120, 22),
  };
          placed = false;

          constructor(renderer                , tier      ) {
    this.renderer = renderer;
    this.tier = tier;
    this.pixelRatio = tier.pixelRatio;
    this.webgpu = getGpuCaps(renderer).backend === "webgpu";

    this.pool = new Pool(renderer, {
      capacity: tier.splats + 8192,
      planar: false,
      ripple: [3.2, 0.16, 0.05, 0.9],
      lens: [0.32, 0, 0.05],
      scatter: 0.7,
      looks: STAGE_LOOKS,
    });
    this.splats = new SplatRenderer({
      renderer,
      objectParams: { maxPixelRadius: 4096 },
    });
    this.scene.add(this.splats);

    this.uiPool = new Pool(renderer, {
      capacity: 240_000,
      planar: true,
      ripple: [1100, 46, 5, 0.8],
      lens: [54, 0.5, 0.09],
      scatter: 60,
      looks: [glassLook],
    });
    this.ui = new SplatRenderer({
      renderer,
      method: "primer-ink",
      sortRadial: false,
      objectParams: { blurAmount: 0, preBlurAmount: 0, maxPixelRadius: 4096 },
    });
    this.uiScene.add(this.ui);
    this.uiCamera.position.z = 100;

    // Large soft splats that drift behind the subject, in the lesson's hue
    const blobs                 = {
      generateSplat: (index) => {
        const i = float(uint(index));
        const random = (k        ) => hash(i.mul(8).add(k));
        const angle = random(0)
          .mul(Math.PI * 2)
          .add(this.glowTime.mul(random(1).sub(0.5)).mul(0.5));
        const reach = random(2).mul(1.6).add(0.5);
        const center = vec3(
          cos(angle).mul(reach).mul(1.5),
          sin(angle.mul(1.3)).mul(reach),
          random(3).mul(-2).sub(1.6),
        );
        const warm = vec3(random(4), random(5), random(6))
          .sub(0.5)
          .mul(0.5)
          .add(1);
        return GpuSplats.Splat(
          center,
          vec3(random(7).mul(0.6).add(0.7)),
          vec4(0, 0, 0, 1),
          this.glowColor.mul(warm),
          float(0.5),
          uint(index),
        );
      },
    };
    // Its frame is the camera's, moved to the origin, so the glow stays behind whatever the view
    this.aura = new SplatRenderer({
      renderer,
      method: "primer-glow",
      objectParams: { maxPixelRadius: 4096, clipXY: 3 },
      collection: new SplatCollection([
        {
          generator: blobs,
          count: tier.phone ? 6 : BLOBS,
          matrixWorld: this.behind,
        },
      ]),
    });
    this.aura.renderOrder = -1;
    this.scene.add(this.aura);
    this.scene.background = this.background;

    renderer.setPixelRatio(tier.pixelRatio);
    this.resize();
  }

  static async create(params                 ) {
    const gpu = params.get("gpu");
    const renderer = await createRenderer({
      backend: gpu === "webgpu" || gpu === "webgpu-gl" ? gpu : "auto",
    });
    return new Stage(renderer, deviceTier(params));
  }

  // The number of the look a subject shows: the one chosen for all, where the lesson's program holds every look, or its own
  lookId(own        ) {
    return lookOf((this.textured ? this.look : undefined) ?? own);
  }

  // The lesson's hue, 0 to 360, for the background and the glow
  setHue(hue        ) {
    // The short way around
    this.hue.target =
      this.hue.value + ((((hue - this.hue.value) % 360) + 540) % 360) - 180;
  }

  // The pointer's place, -1 to 1, which the camera leans toward
  setLean(x        , y        ) {
    this.lean.x.target = reducedMotion ? 0 : x;
    this.lean.y.target = reducedMotion ? 0 : y;
  }

  // The pointer is at a place of the window, in units. Splats part around it while it
  // moves, a tap counting as a move, and only a little over something to tap, which has to stay readable.
  pointAt(x        , y        , tapped = false, gentle = false) {
    if (!this.lens.on) {
      this.lens.x.set(x);
      this.lens.y.set(y);
    }
    const moved = Math.hypot(x - this.lens.x.target, y - this.lens.y.target);
    this.lens.motion = Math.min(
      1,
      this.lens.motion + moved / 50 + (tapped ? 0.7 : 0),
    );
    this.lens.on = true;
    this.lens.gentle = gentle;
    this.lens.x.target = x;
    this.lens.y.target = y;
  }

  // The pointer left, or a finger lifted
  pointerGone() {
    this.lens.on = false;
    this.lens.motion = 0;
  }

  // Extra objects the flat layer draws after its own
  set uiExtras(objects                  ) {
    this.uiPool.setExtras(objects);
  }

  // Raster pixels per unit of text: one per canvas pixel, up to a count the pool holds
  get density() {
    return Math.max(1, Math.min(3, this.pixelRatio * this.scale)) * this.thin;
  }

  resize() {
    // The unit makes every window at least 1000 x 540 units when wide, 860 x 440 when low and 380 x 660
    // when tall, which the layouts fit, so small windows get small text and no text is cut off
    this.wide = innerWidth > innerHeight * 1.15;
    this.low = this.wide && innerHeight < 500;
    const fit = this.low
      ? Math.min(innerWidth / 860, innerHeight / 440)
      : this.wide
        ? Math.min(innerWidth / 1000, innerHeight / 540)
        : Math.min(innerWidth / 380, innerHeight / 660);
    // A large tall window, as a tablet held upright, keeps its text smaller, so the stage has room
    this.scale =
      Math.max(0.4, Math.min(this.wide ? 1.6 : 1.3, fit)) * this.shrink;
    this.width = innerWidth / this.scale;
    this.height = innerHeight / this.scale;
    this.renderer.setSize(innerWidth, innerHeight);
    this.uiCamera.right = this.width;
    this.uiCamera.bottom = -this.height;
    this.uiCamera.updateProjectionMatrix();
  }

  // Where a point of the stage shows, in units from the top left, and whether it is in front of the camera
  toScreen(point               , out = new THREE.Vector3()) {
    out.copy(point).project(this.camera);
    const front = out.z < 1;
    out.set(
      (out.x + 1) * 0.5 * this.width,
      (1 - out.y) * 0.5 * this.height,
      front ? 1 : 0,
    );
    return out;
  }

  // Tries the most pixel ratio once frames arrive as fast as the screen shows them, and goes
  // half a step back for good if they then do not, or whenever fewer than about 45 arrive a second
          tune(dt        ) {
    const { pace } = this;
    if (
      this.tier.fixedRatio ||
      (pace.wait -= 1) > 0 ||
      dt <= 0 ||
      this.tier.mostRatio <= 1.5
    ) {
      return;
    }
    // A frame as long as the page allows is a pause, as after the tab was hidden
    if (dt >= 0.049) {
      pace.times.length = 0;
      return;
    }
    pace.times.push(dt);
    if (pace.times.length < 90) {
      return;
    }
    // The screen's period: a short frame, though not the shortest, which may have caught up after a long one
    const period = [...pace.times].sort((a, b) => a - b)[
      Math.floor(pace.times.length / 10)
    ];
    const mean =
      pace.times.reduce((sum, time) => sum + time, 0) / pace.times.length;
    pace.times.length = 0;
    let ratio = this.pixelRatio;
    if (pace.raised && mean > period * 1.3) {
      ratio -= 0.5;
      pace.settled = true;
    } else if (mean > Math.max(period * 1.5, 1 / 45) && ratio > 1.5) {
      ratio = Math.max(1.5, ratio - 0.5);
      pace.settled = true;
    } else if (
      mean < period * 1.12 &&
      !pace.settled &&
      ratio < this.tier.mostRatio
    ) {
      // All the way at once, so the text is made again only once
      ratio = this.tier.mostRatio;
    }
    pace.raised = ratio > this.pixelRatio;
    if (ratio !== this.pixelRatio) {
      this.pixelRatio = ratio;
      this.renderer.setPixelRatio(ratio);
      this.resize();
      this.onRatio?.();
      // The new raster's flight and any programs it compiles do not count
      pace.wait = 120;
    }
  }

  // The point under a place of the screen, on the plane through the origin that faces the camera
  toWorld(x        , y        , out = new THREE.Vector3()) {
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const ray = out
      .set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2, 0.5)
      .unproject(this.camera)
      .sub(this.camera.position);
    const along = -this.camera.position.dot(forward) / ray.dot(forward);
    return out.multiplyScalar(along).add(this.camera.position);
  }

  // The camera's distance from the origin
  get distance() {
    return this.camera.position.length();
  }

  frame(dt        , time        ) {
    this.tune(dt);
    for (const spring of [
      this.yaw,
      this.pitch,
      this.zoom,
      this.hue,
      this.lean.x,
      this.lean.y,
      this.rectNow.x,
      this.rectNow.y,
      this.rectNow.size,
    ]) {
      spring.step(dt);
    }
    this.hold = Math.max(0, this.hold - dt);
    if (this.hold === 0 && !reducedMotion) {
      this.yaw.target += this.spin * dt;
    }

    // The origin shows at the middle of the stage's rectangle, a ball of FIT filling it
    const { x, y, w, h } = this.rect;
    this.rectNow.x.target = x + w / 2;
    this.rectNow.y.target = y + h / 2;
    this.rectNow.size.target = Math.min(w, h) / 2;
    if (!this.placed) {
      this.placed = true;
      this.rectNow.x.set(this.rectNow.x.target);
      this.rectNow.y.set(this.rectNow.y.target);
      this.rectNow.size.set(this.rectNow.size.target);
    }
    const focal = this.height / 2 / Math.tan((FOV * Math.PI) / 360);
    const distance =
      (FIT * focal) / Math.max(this.rectNow.size.value, 1) / this.zoom.value;
    const yaw = this.yaw.value + this.lean.x.value * 0.07;
    const pitch = Math.max(
      -1.4,
      Math.min(1.4, this.pitch.value - this.lean.y.value * 0.05),
    );
    this.camera.position
      .set(
        Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        Math.cos(yaw) * Math.cos(pitch),
      )
      .multiplyScalar(distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.aspect = this.width / this.height;
    this.camera.setViewOffset(
      this.width,
      this.height,
      this.width / 2 - this.rectNow.x.value,
      this.height / 2 - this.rectNow.y.value,
      this.width,
      this.height,
    );
    this.camera.updateMatrixWorld();
    this.behind
      .makeTranslation(0, 0, -distance)
      .premultiply(this.camera.matrixWorld);

    const hue = this.hue.value;
    // The canvas shows colors as they are, and a post-processing target decodes them
    this.backNow.lerp(
      this.backTo.setRGB(...hsl(...(this.backdrop ?? [hue, 0.45, 0.035]))),
      1 - 0.5 ** (dt / 0.12),
    );
    this.background.setRGB(
      this.backNow.r,
      this.backNow.g,
      this.backNow.b,
      this.post ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace,
    );
    // The page takes the same color, for the strips beside the canvas where a phone held sideways keeps clear of its notch
    const page = `#${this.backNow.getHexString(THREE.LinearSRGBColorSpace)}`;
    if (page !== this.pageColor) {
      this.pageColor = page;
      document.documentElement.style.backgroundColor = page;
      document.body.style.backgroundColor = page;
    }
    (this.glowColor.value               ).setRGB(...hsl(hue, 0.8, 0.42));
    glow.level.value +=
      ((this.backdrop ? 0 : 0.1) - (glow.level.value          )) *
      Math.min(1, dt * 8);
    this.glowTime.value = reducedMotion ? 0 : time;

    // The pointer's motion fades by half every 0.2 s, so splats settle back once it rests, held down or not
    this.lens.motion *= 0.5 ** (dt / 0.2);
    this.lens.strength.target =
      this.lens.motion * LENS * (this.lens.gentle ? 0.3 : 1);
    for (const spring of [this.lens.x, this.lens.y, this.lens.strength]) {
      spring.step(dt);
    }
    const open = Math.max(0, Math.min(1.2, this.lens.strength.value));
    // The chips' glass is lit from the pointer, or from the upper left where there is none
    const light = glassLight.value                 ;
    if (this.lens.on) {
      light.set(this.lens.x.value, -this.lens.y.value, 110);
    } else {
      light.lerp(
        this.lightRest.set(this.width * 0.2, 80, 110),
        Math.min(1, dt * 3),
      );
    }
    this.uiPool.setLens(
      this.lensAt.set(this.lens.x.value, -this.lens.y.value, 0),
      this.lensAxis.set(0, 0, -1),
      open,
    );
    // On the stage the lens is about the ray under the pointer
    this.toWorld(this.lens.x.value, this.lens.y.value, this.lensAt);
    this.pool.setLens(
      this.camera.position,
      this.lensAxis.copy(this.lensAt).sub(this.camera.position).normalize(),
      open,
    );

    this.pool.held = heldLooks(this.textured);
    this.pool.update(dt, time);
    this.uiPool.update(dt, time);
    if (this.splats.collection !== this.pool.collection) {
      this.splats.collection = this.pool.collection;
    }
    if (this.ui.collection !== this.uiPool.collection) {
      this.ui.collection = this.uiPool.collection;
    }
    // The worker sort cannot see splats move inside a generator
    if (this.splats.sortMode === "cpu") {
      this.splats.requestSort();
      this.ui.requestSort();
    }
  }

  render() {
    const renderer = this.renderer;
    if (this.post) {
      this.post();
    } else {
      renderer.render(this.scene, this.camera);
    }
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.uiScene, this.uiCamera);
    renderer.autoClear = true;
  }
}


//# sourceURL=examples/projection-primer/stage.ts