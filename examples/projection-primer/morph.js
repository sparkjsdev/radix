// The splat pool. A layout is a list of elements, each a table of splats in its
// own frame. Every splat is a slot with a row in two tables, where it was and
// where it goes, and the generator moves it between them on its own clock, so a
// change of layout is a flight of the splats on screen. Elements that stay keep
// their slots, and each element's place, turn, opacity and glow come from a
// small table uploaded every frame, so springs cost no rows.
import * as THREE from "three";
                                                   
import {
  ArrayData,
  Encoding,
  GpuArrayReader,
  GpuArrays,
  GpuEncoding,
  GpuSplatMath,
  GpuSplats,
  SplatCollection,
  TSL,
  defineBundle,
  SplatGenerator,
                      
                             
                         
               
} from "@sparkjsdev/radix";
                                        
import { Spring, reducedMotion } from "./spring.js";

const {
  If,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  hash,
  length,
  max,
  mix,
  normalize,
  pow,
  select,
  sin,
  uint,
  uniform,
  unpackHalf2x16,
  vec3,
  vec4,
} = TSL;
const { quatMul, quatRotate } = GpuSplatMath;

// A slot: x, y, z and its element's id; halves [sx, sy], halves [sz, delay], a QuatOct32 code, rgba8
const SLOTS = defineBundle({ pos: "float32x4", shape: "uint32x4" });
// An element: its place and scale, its turn, and [opacity, glow, breath, look]
const ELEMENTS = defineBundle({
  place: "float32x4",
  turn: "float32x4",
  fx: "float32x4",
});
const MAX_ELEMENTS = 128;
const RIPPLES = 3;
// Toward the looks' light, in the head's frame: up and to the left of the camera
const LIGHT = new THREE.Vector3(-0.5, 0.62, 0.6).normalize();

// What a look gets of a splat, as nodes
                            
                                                        
                 
                  
                                                           
                
                     
                  
               
                                                       
                
                                            
                  
                                                                                         
                                                                         
                  
               
                 
 

// A way to draw the splats of an element that has it, in the generator: its color, how far
// it moves along its normal, in the element's units, and a factor of its size
                                          
                
                 
                 
  

// What some elements draw as, when they are a SplatObject of their own
                             
                           
                                    
                                      
 

                              
              
             
                                                                                         
                
             
             
             
                 
                           
                 
                  
                                     
                  
                                                                      
                      
                                                              
                                                                
                                                                                           
                    
 

                             
            
                    
                                                             
                  
                                                                                              
                                                   
                                    
                                                                                 
                
                
                                       
                 
                 
                                                                                 
                   
 

                              
                   
                                                                                  
                  
                                                                              
                                           
                                                                                                                                      
                                 
                                                                                          
                 
                  
 

const identities = new WeakMap              ();
let nextIdentity = 0;
function identityOf(rows      ) {
  let id = identities.get(rows);
  if (!id) {
    id = `#${(nextIdentity += 1)}`;
    identities.set(rows, id);
  }
  return id;
}

function makeUniforms(options             ) {
  return {
    start: uniform(0, "uint"),
    t: uniform(1),
    spread: uniform(0.3),
    curl: uniform(0.3),
    lift: uniform(0),
    swell: uniform(0),
    flash: uniform(0),
    fade: uniform(reducedMotion ? 1 : 0),
    time: uniform(0),
    lookTime: uniform(0),
    // x, y, z and the start time; then each one's strength
    ripples: Array.from({ length: RIPPLES }, () =>
      uniform(new THREE.Vector4(0, 0, 0, -100)),
    ),
    strengths: Array.from({ length: RIPPLES }, () => uniform(0)),
    ripple: uniform(new THREE.Vector4(...options.ripple)),
    // A point of the lens's axis, the axis, and [radius, its strength, the size gained at its middle, the stray there]
    lensAt: uniform(new THREE.Vector3()),
    lensAxis: uniform(new THREE.Vector3(0, 0, -1)),
    lens: uniform(
      new THREE.Vector4(options.lens[0], 0, options.lens[1], options.lens[2]),
    ),
  };
}

                                                   

const zAxis = new THREE.Vector3(0, 0, 1);
const turned = new THREE.Quaternion();

export class Element {
           id        ;
           key        ;
  hash = "";
  rows       ;
  // Its first slot
  start = 0;
  x = new Spring();
  y = new Spring();
  z = new Spring();
  scale = new Spring(1);
  opacity = new Spring(1);
  glow = new Spring(0);
  // A turn about z over quat, in radians
  turn = new Spring(0, 200, 12);
  quat = new THREE.Quaternion();
  breath = 0;
  // A place in the pool's looks plus 1, or 0 for none
  look = 0;
  width = 0;
  height = 0;
  object             ;

  constructor(id        , key        ) {
    this.id = id;
    this.key = key;
  }

  step(dt        ) {
    this.x.step(dt);
    this.y.step(dt);
    this.z.step(dt);
    this.scale.step(dt);
    this.opacity.step(dt);
    this.glow.step(dt);
    this.turn.step(dt);
  }

  // Moves it and whatever is in step with it
  kick(scale        , turn = 0) {
    this.scale.velocity += scale;
    this.turn.velocity += turn;
  }
}

// Morton codes: nearby places get nearby keys
function spread2(v        ) {
  v &= 0x7fff;
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  return (v | (v << 1)) & 0x55555555;
}

function spread3(v        ) {
  v &= 0x3ff;
  v = (v | (v << 16)) & 0x030000ff;
  v = (v | (v << 8)) & 0x0300f00f;
  v = (v | (v << 4)) & 0x030c30c3;
  return (v | (v << 2)) & 0x09249249;
}

// The indices of count points (x, y, z each) along a space-filling curve over their own bounds
function spatialOrder(world              , count        , planar         ) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count * 3; i += 1) {
    lo[i % 3] = Math.min(lo[i % 3], world[i]);
    hi[i % 3] = Math.max(hi[i % 3], world[i]);
  }
  const top = planar ? 32767 : 1023;
  const scale = lo.map((min, k) => top / Math.max(hi[k] - min, 1e-9));
  const keys = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const x = (world[i * 3] - lo[0]) * scale[0];
    const y = (world[i * 3 + 1] - lo[1]) * scale[1];
    const z = (world[i * 3 + 2] - lo[2]) * scale[2];
    const code = planar
      ? (spread2(x) | (spread2(y) << 1)) >>> 0
      : (spread3(x) | (spread3(y) << 1) | (spread3(z) << 2)) >>> 0;
    keys[i] = code * 1048576 + i;
  }
  keys.sort();
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) {
    order[i] = keys[i] - Math.floor(keys[i] / 1048576) * 1048576;
  }
  return order;
}

const pixelKey = (x        , y        ) =>
  (Math.round(x * 8) + 2097152) * 4194304 + Math.round(y * 8) + 2097152;

                                                       

export class Pool {
           capacity        ;
           elements = new Map                 ();
  // What a renderer draws: the layout's objects, then extras
  collection = SplatCollection.EMPTY;
  // Objects drawn after the pool's own
          extras                   = [];
  // The splats of the shown layout
  count = 0;
  // How fast the looks' time runs, 0 to hold them still
  lookSpeed = 1;
  // The numbers of the looks the layout's program holds, by default all. A look takes
  // time to compile, so a pool with many holds the few a layout shows, and an element
  // with another look draws without it.
  held          ;

                   options             ;
                   u                                 ;
                   readers = {
    from: new GpuArrayReader(SLOTS),
    to: new GpuArrayReader(SLOTS),
    elements: new GpuArrayReader(ELEMENTS),
  };
  // A generator for each list of held looks, and the list the shown collection draws with
                   generators = new Map                       ();
          drawn = "";
                   tables                        ;
                   from          ;
                   to          ;
                   elementData = new ArrayData({
    count: MAX_ELEMENTS,
  }).addBundle("elements", ELEMENTS);
                   elementArrays           ;
                   freeIds = Array.from(
    { length: MAX_ELEMENTS - 1 },
    (_, i) => MAX_ELEMENTS - 1 - i,
  );
          shown            = [];
          leaving            = [];
          tail = 0;
          t = 1;
          duration = 0.45;
          pending                                              ;
          nextRipple = 0;

  constructor(renderer                , options             ) {
    this.options = options;
    this.capacity = Math.ceil(options.capacity / 4096) * 4096;
    const table = ()            =>
      new GpuArrays({
        renderer,
        bundles: { slots: SLOTS },
        capacity: this.capacity,
      });
    this.tables = [table(), table()];
    this.from = new ArrayData({ capacity: this.capacity }).addBundle(
      "slots",
      SLOTS,
    );
    this.to = new ArrayData({ capacity: this.capacity }).addBundle(
      "slots",
      SLOTS,
    );
    this.elementArrays = new GpuArrays({
      renderer,
      bundles: { elements: ELEMENTS },
      capacity: MAX_ELEMENTS,
    });

    this.u = makeUniforms(options);
    this.held = (options.looks ?? []).map((_, k) => k + 1);

    // Element 0 is the identity
    const { place, turn, fx } = this.elementData.bundles.elements.channels;
    place.data[3] = 1;
    turn.data[3] = 1;
    fx.data[0] = 1;
  }

  // The generator whose program holds some of the pool's looks, made on first use
          generatorOf(held          ) {
    const key = held.join();
    const made = this.generators.get(key);
    if (made) {
      return made;
    }
    const {
      u,
      readers: { from, to, elements },
    } = this;
    const looks = held
      .map((id) => ({ id, look: (this.options.looks ?? [])[id - 1] }))
      .filter(({ look }) => look);
    const side = (
      reader                              ,
      i         ,
      chance         ,
      context                       ,
    ) => {
      const pos = reader.fetch("pos", i).toVar();
      const shape = reader.fetch("shape", i).toVar();
      const id = uint(pos.w).toVar();
      const place = elements.fetch("place", id).toVar();
      const turn = elements.fetch("turn", id).toVar();
      const fx = elements.fetch("fx", id).toVar();
      const depth = unpackHalf2x16(shape.y).toVar();
      const c = shape.w;
      const rgb = vec3(
        float(c.bitAnd(uint(255))),
        float(c.shiftRight(uint(8)).bitAnd(uint(255))),
        float(c.shiftRight(uint(16)).bitAnd(uint(255))),
      )
        .div(255)
        .toVar();
      const local = pos.xyz.toVar();
      const quat = GpuEncoding.decodeQuatOct32(shape.z).toVar();
      const scales = vec3(unpackHalf2x16(shape.x), depth.x).toVar();

      // The element's look, one branch of the list
      if (looks.length > 0) {
        const back = vec4(turn.xyz.negate(), turn.w).toVar();
        const normal = quatRotate(quat, vec3(0, 0, 1)).toVar();
        const eye = quatRotate(back, context.viewOrigin.sub(place.xyz))
          .div(max(place.w, 1e-6))
          .toVar();
        const light = quatRotate(
          back,
          normalize(context.headToObject.mul(vec4(LIGHT, 0)).xyz),
        ).toVar();
        looks.forEach(({ id, look }) => {
          If(fx.w.greaterThan(id - 0.5).and(fx.w.lessThan(id + 0.5)), () => {
            const out = look({
              local,
              quat,
              scales,
              rgb,
              chance,
              normal,
              eye,
              light,
              time: u.lookTime,
              center: place.xyz.add(quatRotate(turn, local.mul(place.w))),
              worldQuat: quatMul(turn, quat),
            });
            if (out.push) {
              local.addAssign(normal.mul(out.push));
            }
            if (out.grow) {
              scales.mulAssign(out.grow);
            }
            if (out.rgb) {
              rgb.assign(out.rgb);
            }
          });
        });
      }

      return {
        center: place.xyz.add(quatRotate(turn, local.mul(place.w))).toVar(),
        scales: scales.mul(place.w).toVar(),
        quat: quatMul(turn, quat).toVar(),
        rgb: rgb.mul(fx.y.add(1)).toVar(),
        opacity: float(c.shiftRight(uint(24)))
          .div(255)
          .mul(fx.x)
          .toVar(),
        delay: depth.y,
        breath: fx.z,
      };
    };

    const generator                = {
      generateSplat: (index, context = SplatGenerator.context) => {
        const i = uint(index).add(u.start).toVar();
        const chance = hash(i).toVar();
        const a = side(from, i, chance, context);
        const b = side(to, i, chance, context);

        // This splat's clock
        const local = clamp(
          u.t.sub(b.delay.mul(u.spread)).div(float(1).sub(u.spread)),
          0,
          1,
        ).toVar();
        const e = local
          .mul(local)
          .mul(float(3).sub(local.mul(2)))
          .toVar();
        const arc = e.mul(float(1).sub(e)).mul(4).toVar();

        // A quadratic Bezier whose midpoint leaves the line to one side and toward the viewer
        const step = b.center.sub(a.center).toVar();
        const reach = length(step).toVar();
        const sideways = normalize(
          cross(step, vec3(0, 0, 1)).add(vec3(1e-6, 0, 0)),
        );
        const middle = mix(a.center, b.center, 0.5)
          .add(sideways.mul(reach).mul(u.curl).mul(chance.sub(0.35)))
          .add(vec3(0, 0, reach.mul(u.lift)));
        const s = float(1).sub(e);
        const flown = a.center
          .mul(s.mul(s))
          .add(middle.mul(e.mul(s).mul(2)))
          .add(b.center.mul(e.mul(e)));

        // With reduced motion each splat fades out where it was and in where it goes
        const fades = u.fade.greaterThan(0.5);
        const before = e.lessThan(0.5);
        const center = select(
          fades,
          select(before, a.center, b.center),
          flown,
        ).toVar();
        const opacity = select(
          fades,
          select(
            before,
            a.opacity.mul(float(1).sub(e.mul(2))),
            b.opacity.mul(e.mul(2).sub(1)),
          ),
          mix(a.opacity, b.opacity, e),
        );
        const scales = select(
          fades,
          select(before, a.scales, b.scales),
          mix(a.scales, b.scales, e).mul(u.swell.mul(arc).add(1)),
        ).toVar();
        const nearest = select(
          dot(a.quat, b.quat).lessThan(0),
          a.quat.negate(),
          a.quat,
        );
        const quat = normalize(
          mix(nearest, b.quat, e).add(vec4(0, 0, 0, 1e-6)),
        );
        const rgb = mix(a.rgb, b.rgb, e).mul(u.flash.mul(arc).add(1)).toVar();

        // Ripples push splats outward as a ring passes, and light them
        const push = vec3(0).toVar();
        const lit = float(0).toVar();
        u.ripples.forEach((ripple, k) => {
          const away = center.sub(ripple.xyz).toVar();
          const distance = length(away).toVar();
          const age = u.time.sub(ripple.w).toVar();
          const x = distance.sub(age.mul(u.ripple.x)).div(u.ripple.y);
          const ring = exp(x.mul(x).negate())
            .mul(max(float(1).sub(age.mul(1.3)), 0))
            .mul(u.strengths[k])
            .toVar();
          push.addAssign(away.div(max(distance, 1e-4)).mul(ring));
          lit.addAssign(ring);
        });
        center.addAssign(push.mul(u.ripple.z));
        rgb.mulAssign(lit.mul(u.ripple.w).add(1));

        // The lens: at full strength a splat at distance d from its axis lands at
        // radius * (d / radius)^0.5, so the middle opens and the rim crowds, and near the
        // middle each splat circles a place of its own, so the splats show one by one
        const offAxis = center.sub(u.lensAt).toVar();
        offAxis.subAssign(u.lensAxis.mul(dot(offAxis, u.lensAxis)));
        const fromAxis = length(offAxis).toVar();
        const radius = u.lens.x;
        const within = clamp(fromAxis.div(max(radius, 1e-6)), 0, 1).toVar();
        const outward = offAxis.div(max(fromAxis, 1e-6)).toVar();
        const inner = float(1).sub(within).toVar();
        const around = chance.mul(44).add(u.time.mul(chance.mul(2).add(1.2)));
        const stray = outward
          .mul(cos(around))
          .add(cross(u.lensAxis, outward).mul(sin(around)))
          .mul(radius)
          .mul(u.lens.w)
          .mul(inner.mul(inner));
        center.addAssign(
          outward
            .mul(max(radius.mul(pow(within, 0.5)).sub(fromAxis), 0))
            .add(stray)
            .mul(u.lens.y),
        );
        scales.mulAssign(inner.mul(inner).mul(u.lens.z).mul(u.lens.y).add(1));

        const breath = mix(a.breath, b.breath, e);
        const phase = chance.mul(40);
        center.addAssign(
          vec3(
            sin(u.time.mul(1.1).add(phase)),
            sin(u.time.mul(1.3).add(phase.mul(1.7))),
            sin(u.time.mul(0.9).add(phase.mul(0.6))),
          ).mul(breath),
        );

        return GpuSplats.Splat(center, scales, quat, rgb, opacity, uint(index));
      },
      bind: ({ start }) => {
        from.bind(this.tables[0], "slots");
        to.bind(this.tables[1], "slots");
        elements.bind(this.elementArrays, "elements");
        u.start.value = start;
      },
    };
    this.generators.set(key, generator);
    return generator;
  }

  // Objects of the app's own to draw after the pool's, from the next render on
  setExtras(objects                  ) {
    this.extras = objects;
    this.collect();
  }

  // Whether splats are in flight
  get busy() {
    return this.t < 1;
  }

  element(key        ) {
    return this.elements.get(key);
  }

  // A ring through the splats from a point, in the pool's units
  ripple(x        , y        , z = 0, strength = 1) {
    const k = this.nextRipple;
    this.nextRipple = (k + 1) % RIPPLES;
    (this.u.ripples[k].value                 ).set(
      x,
      y,
      z,
      this.u.time.value          ,
    );
    this.u.strengths[k].value = reducedMotion ? strength * 0.25 : strength;
  }

  // A lens about a line through a point, of a strength from 0 for none to 1
  setLens(at               , axis               , strength        ) {
    (this.u.lensAt.value                 ).copy(at);
    (this.u.lensAxis.value                 ).copy(axis);
    (this.u.lens.value                 ).y = reducedMotion ? 0 : strength;
  }

  // Shows a layout. During a flight the latest request waits, and the flight hurries.
  morphTo(specs               , style             = {}) {
    if (this.busy) {
      this.pending = { specs, style };
      this.duration = Math.min(this.duration, 0.22);
      return;
    }
    this.begin(specs, style);
  }

  update(dt        , time        ) {
    if (this.t < 1) {
      this.t = Math.min(1, this.t + dt / this.duration);
      if (this.t >= 1) {
        this.settle();
      }
    }
    if (this.held.join() !== this.drawn) {
      this.collect();
    }
    this.u.t.value = this.t;
    this.u.time.value = time;
    (this.u.lookTime.value          ) +=
      dt * this.lookSpeed * (reducedMotion ? 0.3 : 1);

    const { place, turn, fx } = this.elementData.bundles.elements.channels;
    for (const el of this.elements.values()) {
      this.write(el, dt, place.data, turn.data, fx.data);
    }
    for (const el of this.leaving) {
      this.write(el, dt, place.data, turn.data, fx.data);
    }
    this.elementArrays.upload(this.elementData);
  }

          write(
    el         ,
    dt        ,
    place              ,
    turn              ,
    fx              ,
  ) {
    el.step(dt);
    const o = el.id * 4;
    place[o] = el.x.value;
    place[o + 1] = el.y.value;
    place[o + 2] = el.z.value;
    place[o + 3] = Math.max(el.scale.value, 0);
    turned.setFromAxisAngle(zAxis, el.turn.value).premultiply(el.quat);
    turn[o] = turned.x;
    turn[o + 1] = turned.y;
    turn[o + 2] = turned.z;
    turn[o + 3] = turned.w;
    fx[o] = Math.max(el.opacity.value, 0);
    fx[o + 1] = el.glow.value;
    fx[o + 2] = reducedMotion ? 0 : el.breath;
    fx[o + 3] = el.look;
  }

          begin(specs               , style            ) {
    const { planar } = this.options;
    const scatter = style.scatter ?? this.options.scatter;
    const fromPos = this.from.bundles.slots.channels.pos.data;
    const fromShape = this.from.bundles.slots.channels.shape.data;
    const toPos = this.to.bundles.slots.channels.pos.data;
    const toShape = this.to.bundles.slots.channels.shape.data;

    // The new layout's elements, and the rows of those that change or leave
    const next            = [];
    const changed = new Set         ();
    const successors = new Map               ();
    const old                                = [];
    for (const spec of specs) {
      const hash = spec.hash ?? identityOf(spec.rows);
      let el = this.elements.get(spec.key);
      if (!el) {
        const id = this.freeIds.pop();
        // Two elements of one id would share a place
        if (id === undefined) {
          throw new Error(
            `Pool: more than ${MAX_ELEMENTS - 1} elements at once`,
          );
        }
        el = new Element(id, spec.key);
        this.elements.set(spec.key, el);
        changed.add(el);
        el.x.set(spec.from?.x ?? spec.x ?? 0);
        el.y.set(spec.from?.y ?? spec.y ?? 0);
        el.z.set(spec.from?.z ?? spec.z ?? 0);
        el.scale.set(spec.from?.scale ?? spec.scale ?? 1);
      } else if (
        el.hash !== hash &&
        spec.inOrder &&
        el.rows.count === spec.rows.count
      ) {
        successors.set(el, el.rows);
      } else if (el.hash !== hash) {
        changed.add(el);
        old.push({ el, rows: el.rows });
      }
      el.hash = hash;
      el.rows = spec.rows;
      el.x.target = spec.x ?? 0;
      el.y.target = spec.y ?? 0;
      el.z.target = spec.z ?? 0;
      el.scale.target = spec.scale ?? 1;
      el.width = spec.width ?? 0;
      el.height = spec.height ?? 0;
      el.breath = spec.breath ?? 0;
      el.object = spec.object;
      next.push(el);
    }
    const kept = new Set(next);
    this.leaving = this.shown.filter((el) => !kept.has(el));
    for (const el of this.leaving) {
      old.push({ el, rows: el.rows });
      this.elements.delete(el.key);
    }

    // Free rows, each with where it is now
    const freeCount = old.reduce((sum, { rows }) => sum + rows.count, 0);
    const freePos = new Float32Array(freeCount * 4);
    const freeShape = new Uint32Array(freeCount * 4);
    const freeWorld = new Float32Array(freeCount * 3);
    let f = 0;
    for (const { el, rows } of old) {
      freePos.set(rows.pos.subarray(0, rows.count * 4), f * 4);
      freeShape.set(rows.shape.subarray(0, rows.count * 4), f * 4);
      for (let k = 0; k < rows.count; k += 1, f += 1) {
        freePos[f * 4 + 3] = el.id;
        freeWorld[f * 3] = el.x.value + rows.pos[k * 4] * el.scale.value;
        freeWorld[f * 3 + 1] =
          el.y.value + rows.pos[k * 4 + 1] * el.scale.value;
        freeWorld[f * 3 + 2] =
          el.z.value + rows.pos[k * 4 + 2] * el.scale.value;
      }
    }

    // The to table, with the slots that need a partner and where each will be
    let n = 0;
    let wanted = 0;
    for (const el of next) {
      wanted += changed.has(el) ? el.rows.count : 0;
    }
    const wantSlot = new Uint32Array(wanted);
    const wantWorld = new Float32Array(wanted * 3);
    let w = 0;
    for (const el of next) {
      const count = Math.min(el.rows.count, this.capacity - n);
      el.start = n;
      toPos.set(el.rows.pos.subarray(0, count * 4), n * 4);
      toShape.set(el.rows.shape.subarray(0, count * 4), n * 4);
      for (let k = 0; k < count; k += 1) {
        toPos[(n + k) * 4 + 3] = el.id;
      }
      if (changed.has(el)) {
        for (let k = 0; k < count; k += 1, w += 1) {
          wantSlot[w] = n + k;
          wantWorld[w * 3] = el.x.target + el.rows.pos[k * 4] * el.scale.target;
          wantWorld[w * 3 + 1] =
            el.y.target + el.rows.pos[k * 4 + 1] * el.scale.target;
          wantWorld[w * 3 + 2] =
            el.z.target + el.rows.pos[k * 4 + 2] * el.scale.target;
        }
      } else {
        const before = successors.get(el) ?? el.rows;
        fromPos.set(before.pos.subarray(0, count * 4), n * 4);
        fromShape.set(before.shape.subarray(0, count * 4), n * 4);
        for (let k = 0; k < count; k += 1) {
          fromPos[(n + k) * 4 + 3] = el.id;
        }
      }
      n += count;
    }
    wanted = w;
    const layoutCount = n;
    if (next.some((el) => el.start + el.rows.count > layoutCount)) {
      console.warn(
        `Pool: a layout of ${next.reduce((sum, el) => sum + el.rows.count, 0)} splats is cut to the pool's ${this.capacity}`,
      );
    }

    // A splat's delay, from where it lands
    const origin = style.origin ?? [0, 0, 0];
    const kind = style.delay ?? "random";
    let [lo, hi] = [Infinity, -Infinity];
    const measure = (x        , y        , z        ) =>
      kind === "x"
        ? x
        : kind === "y"
          ? y
          : kind === "radial"
            ? Math.hypot(x - origin[0], y - origin[1], z - origin[2])
            : 0;
    for (let i = 0; i < wanted; i += 1) {
      const m = measure(
        wantWorld[i * 3],
        wantWorld[i * 3 + 1],
        wantWorld[i * 3 + 2],
      );
      lo = Math.min(lo, m);
      hi = Math.max(hi, m);
    }
    const delayOf = (x        , y        , z        ) => {
      const d =
        kind === "random"
          ? Math.random()
          : kind === "none"
            ? 0
            : (measure(x, y, z) - lo) / Math.max(hi - lo, 1e-9);
      return Encoding.encodeHalf(
        Math.round(Math.max(0, Math.min(1, d)) * 32) / 32,
      );
    };
    const setDelay = (slot        , code        ) => {
      toShape[slot * 4 + 1] =
        ((toShape[slot * 4 + 1] & 0xffff) | (code << 16)) >>> 0;
    };
    const hide = (shape             , slot        ) => {
      shape[slot * 4 + 3] &= 0x00ffffff;
    };
    const jitter = (pos              , slot        , reach        ) => {
      const r = reach * (0.3 + Math.random());
      const a = Math.random() * Math.PI * 2;
      const up = planar ? 0 : Math.random() * 2 - 1;
      const flat = Math.sqrt(1 - up * up);
      pos[slot * 4] += Math.cos(a) * flat * r;
      pos[slot * 4 + 1] += Math.sin(a) * flat * r;
      pos[slot * 4 + 2] += up * r;
    };

    for (const el of successors.keys()) {
      for (
        let k = 0;
        k < Math.min(el.rows.count, layoutCount - el.start);
        k += 1
      ) {
        setDelay(
          el.start + k,
          delayOf(
            el.x.target + el.rows.pos[k * 4] * el.scale.target,
            el.y.target + el.rows.pos[k * 4 + 1] * el.scale.target,
            el.z.target + el.rows.pos[k * 4 + 2] * el.scale.target,
          ),
        );
      }
    }

    // Splats on the same pixel before and after stay
    const freeUsed = new Uint8Array(freeCount);
    const wantUsed = new Uint8Array(wanted);
    if (planar && freeCount > 0 && wanted > 0) {
      const at = new Map                ();
      for (let i = 0; i < freeCount; i += 1) {
        at.set(pixelKey(freeWorld[i * 3], freeWorld[i * 3 + 1]), i);
      }
      for (let i = 0; i < wanted; i += 1) {
        const key = pixelKey(wantWorld[i * 3], wantWorld[i * 3 + 1]);
        const found = at.get(key);
        if (found !== undefined) {
          at.delete(key);
          freeUsed[found] = 1;
          wantUsed[i] = 1;
          const slot = wantSlot[i];
          fromPos.set(freePos.subarray(found * 4, found * 4 + 4), slot * 4);
          fromShape.set(freeShape.subarray(found * 4, found * 4 + 4), slot * 4);
          setDelay(slot, 0);
        }
      }
    }

    // The rest pair along a space-filling curve over each side's own bounds,
    // every one with the partner at the same fraction of the other side
    const compact = (world              , used            , count        ) => {
      const index = new Uint32Array(count);
      let m = 0;
      for (let i = 0; i < count; i += 1) {
        if (!used[i]) {
          index[m] = i;
          world.copyWithin(m * 3, i * 3, i * 3 + 3);
          m += 1;
        }
      }
      return index.subarray(0, m);
    };
    const freeLeft = compact(freeWorld, freeUsed, freeCount);
    const wantLeft = compact(wantWorld, wantUsed, wanted);
    const freeOrder = spatialOrder(freeWorld, freeLeft.length, planar);
    const wantOrder = spatialOrder(wantWorld, wantLeft.length, planar);
    const pairs = Math.max(freeLeft.length, wantLeft.length);
    let [lastFree, lastWant] = [-1, -1];
    for (let k = 0; k < pairs; k += 1) {
      const fk =
        freeLeft.length > 0
          ? freeOrder[Math.floor((k * freeLeft.length) / pairs)]
          : -1;
      const wk =
        wantLeft.length > 0
          ? wantOrder[Math.floor((k * wantLeft.length) / pairs)]
          : -1;
      const free = fk < 0 ? -1 : freeLeft[fk];
      const want = wk < 0 ? -1 : wantLeft[wk];

      // The first splat to reach a slot takes it, and the others land on it and vanish
      let slot        ;
      if (want >= 0 && wk !== lastWant) {
        slot = wantSlot[want];
      } else if (n < this.capacity) {
        slot = n;
        n += 1;
        if (want >= 0) {
          // It keeps its own size and color on the way, so a crowd landing on one splat stays a crowd
          toPos.copyWithin(
            slot * 4,
            wantSlot[want] * 4,
            wantSlot[want] * 4 + 4,
          );
          toShape.set(freeShape.subarray(free * 4, free * 4 + 4), slot * 4);
        } else {
          toPos.set(freePos.subarray(free * 4, free * 4 + 4), slot * 4);
          toShape.set(freeShape.subarray(free * 4, free * 4 + 4), slot * 4);
          jitter(toPos, slot, scatter);
        }
        hide(toShape, slot);
      } else {
        continue;
      }

      if (free >= 0) {
        fromPos.set(freePos.subarray(free * 4, free * 4 + 4), slot * 4);
        // A row shared by several slots shows in the first, and the others leave it at the size they will have
        if (fk === lastFree) {
          fromShape.set(toShape.subarray(slot * 4, slot * 4 + 4), slot * 4);
          hide(fromShape, slot);
        } else {
          fromShape.set(freeShape.subarray(free * 4, free * 4 + 4), slot * 4);
        }
      } else {
        fromPos.set(toPos.subarray(slot * 4, slot * 4 + 4), slot * 4);
        fromShape.set(toShape.subarray(slot * 4, slot * 4 + 4), slot * 4);
        jitter(fromPos, slot, scatter);
        hide(fromShape, slot);
      }
      const o = (wk >= 0 ? wk : fk) * 3;
      const world = wk >= 0 ? wantWorld : freeWorld;
      setDelay(slot, delayOf(world[o], world[o + 1], world[o + 2]));
      lastFree = fk;
      lastWant = wk;
    }

    this.shown = next;
    this.count = layoutCount;
    this.tail = n - layoutCount;
    this.from.count = n;
    this.to.count = n;
    if (n > 0) {
      this.tables[0].upload(this.from);
      this.tables[1].upload(this.to);
    }
    this.collect();

    const moving = old.length > 0 || wanted > 0 || successors.size > 0;
    this.duration = (style.duration ?? 0.45) * (reducedMotion ? 0.6 : 1);
    this.t = moving ? 0 : 1;
    this.u.spread.value = style.spread ?? 0.35;
    this.u.curl.value = style.curl ?? 0.35;
    this.u.lift.value = planar ? 0 : (style.lift ?? 0.15);
    this.u.swell.value = style.swell ?? 0;
    this.u.flash.value = style.flash ?? 0;
    if (!moving) {
      this.settle();
    }
  }

  // The flight is over: splats that vanished and elements that left give up their slots
          settle() {
    for (const el of this.leaving) {
      this.freeIds.push(el.id);
    }
    this.leaving = [];
    if (this.tail > 0) {
      this.tail = 0;
      this.collect();
    }
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      this.begin(pending.specs, pending.style);
    }
  }

  // One SplatObject per run of elements that share an object, the vanishing splats with the last
          collect() {
    const generator = this.generatorOf(this.held);
    this.drawn = this.held.join();
    const objects                   = [];
    let run                                                                   ;
    const close = () => {
      if (run && run.count > 0) {
        const { object, start, count } = run;
        objects.push({
          generator,
          data: { start },
          count,
          matrixWorld: object?.matrixWorld,
          projectionData: object?.projectionData,
          params: object?.params,
        });
      }
    };
    for (const el of this.shown) {
      if (!run || run.object !== el.object) {
        close();
        run = { object: el.object, start: el.start, count: 0 };
      }
      run.count += Math.min(el.rows.count, this.count - el.start);
    }
    if (this.tail > 0) {
      if (run && !run.object) {
        run.count += this.tail;
      } else {
        close();
        run = { start: this.count, count: this.tail };
      }
    }
    close();
    this.collection = new SplatCollection([...objects, ...this.extras]);
  }
}


//# sourceURL=examples/projection-primer/morph.ts