// Feedback in sound, small and tied to what happens: taps, turns of the page,
// and a tick for each chunk that lands in a pool or leaves it
import { reducedMotion } from "./spring.js";

// Blips from oscillators and noise, silent until the first tap starts the audio context
export class Sound {
  muted: boolean;
  private context?: AudioContext;
  private master?: GainNode;
  private noise?: AudioBuffer;
  // When the last chunk landed, and how many landed in a row
  private landed = 0;
  private run = 0;

  constructor(muted: boolean) {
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
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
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

  private note(
    frequency: number,
    delay: number,
    length: number,
    gain = 0.16,
    type: OscillatorType = "sine",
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

  toggle(on: boolean) {
    this.note(on ? 587 : 659, 0, 0.09, 0.14, "triangle");
    this.note(on ? 880 : 494, 0.06, 0.14, 0.14, "triangle");
  }

  // A chunk landed in the pool: a tick, a little higher for each one in a row
  land() {
    const now = performance.now();
    this.run = now - this.landed < 400 ? Math.min(this.run + 1, 9) : 0;
    this.landed = now;
    this.note(880 * 2 ** (this.run / 12), 0, 0.05, 0.07, "sine", 1.02);
  }

  // A chunk left the pool: a lower one
  retire() {
    this.note(294, 0, 0.09, 0.06, "sine", 0.9);
  }

  // A call that did what it should, as a cut that landed while one is shown step by step
  done() {
    this.note(659, 0, 0.12, 0.09, "triangle");
    this.note(988, 0.07, 0.2, 0.09, "triangle");
  }

  // The n-th step of a pentatonic scale, for moving between lessons
  step(n: number) {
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
