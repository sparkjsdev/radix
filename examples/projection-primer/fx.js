// Feedback for taps and for each lesson's point: bursts of splats, short synthesized sounds and vibration
import * as THREE from "three";
import {
  GpuSplats,
  TSL,
                      
                      
               
} from "@sparkjsdev/radix";
import { reducedMotion } from "./spring.js";

const {
  clamp,
  cos,
  exp,
  float,
  hash,
  select,
  sin,
  sqrt,
  uint,
  uniform,
  vec3,
  vec4,
} = TSL;

const BURSTS = 4;
const PER_BURST = 96;

// Sparks thrown from a point of the flat layer, a few bursts at a time
export class Bursts {
           object                ;
  // x, y, the start time and the strength
                   origins = Array.from({ length: BURSTS }, () =>
    uniform(new THREE.Vector4(0, 0, -100, 0)),
  );
                   colors = Array.from({ length: BURSTS }, () =>
    uniform(new THREE.Color(1, 1, 1)),
  );
                   time = uniform(0);
          next = 0;

  constructor() {
    const pick = (nodes           , k         ) =>
      nodes
        .slice(1)
        .reduce(
          (chosen, node, i) => select(k.equal(uint(i + 1)), node, chosen),
          nodes[0],
        );
    const generator                 = {
      generateSplat: (index) => {
        const i = uint(index);
        const burst = i.div(uint(PER_BURST)).toVar();
        const origin = pick(this.origins, burst).toVar();
        const color = pick(this.colors, burst);
        const random = (k        ) => hash(i.mul(uint(4)).add(uint(k)));

        // Thrown outward, slowing, then falling
        const age = this.time.sub(origin.z).toVar();
        const angle = random(0).mul(Math.PI * 2);
        const speed = random(1).add(0.3).mul(300).mul(origin.w);
        const travel = float(1)
          .sub(exp(age.mul(-5)))
          .div(5)
          .mul(speed);
        const life = random(2).mul(0.4).add(0.45);
        const fade = clamp(float(1).sub(age.div(life)), 0, 1).toVar();
        const center = vec3(
          origin.x.add(cos(angle).mul(travel)),
          origin.y.add(sin(angle).mul(travel)).sub(age.mul(age).mul(160)),
          3,
        );
        const size = random(1).mul(2.2).add(1.2).mul(sqrt(fade));
        return GpuSplats.Splat(
          center,
          vec3(size, size, 0),
          vec4(0, 0, 0, 1),
          color.mul(random(3).mul(0.7).add(0.8)),
          select(age.greaterThanEqual(0), fade, 0),
          i,
        );
      },
    };
    this.object = { generator, count: BURSTS * PER_BURST };
  }

  // A burst at a point of the flat layer, in a color of 0 to 1
  fire(x        , y        , color                          , strength = 1) {
    if (reducedMotion) {
      return;
    }
    (this.origins[this.next].value                 ).set(
      x,
      y,
      this.time.value          ,
      strength,
    );
    (this.colors[this.next].value               ).setRGB(...color);
    this.next = (this.next + 1) % BURSTS;
  }

  frame(time        ) {
    this.time.value = time;
  }
}

// Blips from oscillators and noise, silent until the first tap starts the audio context
export class Sound {
  muted         ;
          context               ;
          master           ;
          noise              ;

  constructor(muted         ) {
    this.muted = muted;
  }

  // Call from a tap or a key press, which browsers require before any sound
  unlock() {
    if (this.context || this.muted) {
      void this.context?.resume();
      return;
    }
    const Context =
      window.AudioContext ??
      (window                                                           )
        .webkitAudioContext;
    if (!Context) {
      return;
    }
    this.context = new Context();
    this.master = this.context.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.context.destination);
    this.noise = this.context.createBuffer(
      1,
      this.context.sampleRate * 0.5,
      this.context.sampleRate,
    );
    const samples = this.noise.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.random() * 2 - 1;
    }
  }

          note(
    frequency        ,
    delay        ,
    length        ,
    gain = 0.16,
    type                 = "sine",
    slide = 1,
  ) {
    if (!this.context || !this.master || this.muted) {
      return;
    }
    const at = this.context.currentTime + delay;
    const oscillator = this.context.createOscillator();
    const envelope = this.context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, at);
    oscillator.frequency.exponentialRampToValueAtTime(
      frequency * slide,
      at + length,
    );
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(gain, at + 0.008);
    envelope.gain.exponentialRampToValueAtTime(0.0005, at + length);
    oscillator.connect(envelope).connect(this.master);
    oscillator.start(at);
    oscillator.stop(at + length + 0.02);
  }

  tap() {
    this.note(740, 0, 0.07, 0.12, "sine", 1.25);
  }

  toggle(on         ) {
    this.note(on ? 587 : 659, 0, 0.09, 0.14, "triangle");
    this.note(on ? 880 : 494, 0.06, 0.14, 0.14, "triangle");
  }

  // A rising run for the point of a lesson
  aha() {
    [523, 659, 784, 1047, 1319].forEach((frequency, i) =>
      this.note(frequency, i * 0.055, 0.32, 0.1, "triangle"),
    );
  }

  // The n-th step of a pentatonic scale, for moving between lessons
  step(n        ) {
    const scale = [392, 440, 523, 587, 659, 784, 880, 1047];
    this.note(
      scale[Math.max(0, Math.min(scale.length - 1, n))],
      0,
      0.22,
      0.12,
      "sine",
    );
    this.whoosh();
  }

  // Filtered noise sweeping up, for a flight of splats
  whoosh() {
    if (!this.context || !this.master || !this.noise || this.muted) {
      return;
    }
    const at = this.context.currentTime;
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    const filter = this.context.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(350, at);
    filter.frequency.exponentialRampToValueAtTime(2600, at + 0.3);
    const envelope = this.context.createGain();
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(0.07, at + 0.08);
    envelope.gain.exponentialRampToValueAtTime(0.0005, at + 0.42);
    source.connect(filter).connect(envelope).connect(this.master);
    source.start(at);
    source.stop(at + 0.45);
  }
}

// A short vibration where the device has one (Android; iOS has none for pages)
export function buzz(ms = 8) {
  if (!reducedMotion) {
    navigator.vibrate?.(ms);
  }
}


//# sourceURL=examples/projection-primer/fx.ts