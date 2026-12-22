// Shapes drawn anew every frame: lines, boxes, discs, rings and numbers in
// seven segments, each one splat of a table that is uploaded once a frame. The
// instruments, the diagrams' arrows and the camera's marks on the overview are made of them.
import type { WebGPURenderer } from "three/webgpu";
import {
  ArrayData,
  GpuArrayReader,
  GpuArrays,
  GpuSplats,
  TSL,
  defineBundle,
  type AnySplatObject,
  type SplatGenerator,
} from "@sparkjsdev/radix";
import { EDGE, SHAPE, type Rgb } from "./ink.js";

const { cos, float, select, sin, uint, uniform, vec3, vec4 } = TSL;

// A dot: x, y, z and its turn; half its width and height, its shape and opacity; its color
const DOTS = defineBundle({
  place: "float32x4",
  size: "float32x4",
  color: "float32x4",
});

// The segments of each digit: top, top right, bottom right, bottom, bottom left, top left, middle
const SEGMENTS: Record<string, string> = {
  "0": "abcdef",
  "1": "bc",
  "2": "abged",
  "3": "abgcd",
  "4": "fgbc",
  "5": "afgcd",
  "6": "afgecd",
  "7": "abc",
  "8": "abcdefg",
  "9": "abfgcd",
  "-": "g",
};
// The width of a character, as a share of a digit's height
const ADVANCE: Record<string, number> = {
  ".": 0.24,
  ",": 0.24,
  ":": 0.24,
  " ": 0.3,
  "/": 0.5,
};
const DIGIT = 0.62;

const reader = new GpuArrayReader(DOTS);
// The dots of the table being drawn: those past it are left from frames before
const used = uniform(0, "uint");

// One generator for every table of dots, so their program is built once
const generator: SplatGenerator<Dots> = {
  generateSplat: (index) => {
    const i = uint(index).toVar();
    const place = reader.fetch("place", i).toVar();
    const size = reader.fetch("size", i).toVar();
    const half = place.w.mul(0.5);
    return GpuSplats.Splat(
      vec3(place.xyz),
      vec3(size.xy.div(EDGE), 0),
      vec4(0, 0, sin(half), cos(half)),
      reader.fetch("color", i).xyz,
      select(i.lessThan(used), size.w, float(0)),
      uint(size.z),
    );
  },
  bind: (dots) => {
    reader.bind(dots.arrays, "dots");
    used.value = dots.count;
  },
};

export class Dots {
  readonly object: AnySplatObject;
  // Multiplies every opacity, for a layer that fades as a whole
  fade = 1;
  // Half the width of the thinnest line that still draws whole, in units
  hair = 0.5;
  readonly arrays: GpuArrays;
  // The dots of the frame so far
  count = 0;

  private readonly capacity: number;
  private readonly data: ArrayData<{ dots: typeof DOTS }>;

  constructor(renderer: WebGPURenderer, capacity = 8192) {
    this.capacity = Math.ceil(capacity / 4096) * 4096;
    this.data = new ArrayData({ capacity: this.capacity }).addBundle(
      "dots",
      DOTS,
    );
    this.arrays = new GpuArrays({
      renderer,
      bundles: { dots: DOTS },
      capacity: this.capacity,
    });
    this.object = { generator, data: this, count: this.capacity };
  }

  begin() {
    this.count = 0;
  }

  // Sends the frame's dots to the GPU
  end() {
    this.data.count = Math.max(this.count, 1);
    this.arrays.upload(this.data);
  }

  // Places are in units from the top left with y down, a turn is counter-clockwise in radians
  private put(
    x: number,
    y: number,
    z: number,
    turn: number,
    halfWidth: number,
    halfHeight: number,
    shape: number,
    color: Rgb,
    opacity: number,
  ) {
    if (this.count >= this.capacity || opacity * this.fade <= 0.003) {
      return;
    }
    const { place, size, color: rgb } = this.data.bundles.dots.channels;
    const o = this.count * 4;
    place.data[o] = x;
    place.data[o + 1] = -y;
    place.data[o + 2] = z;
    place.data[o + 3] = turn;
    size.data[o] = halfWidth;
    size.data[o + 1] = halfHeight;
    size.data[o + 2] = shape;
    size.data[o + 3] = Math.min(1, opacity * this.fade);
    rgb.data[o] = color[0];
    rgb.data[o + 1] = color[1];
    rgb.data[o + 2] = color[2];
    this.count += 1;
  }

  // A filled rectangle about a point
  box(
    x: number,
    y: number,
    halfWidth: number,
    halfHeight: number,
    color: Rgb,
    opacity = 1,
    turn = 0,
    z = 2,
  ) {
    this.put(
      x,
      y,
      z,
      turn,
      Math.max(halfWidth, this.hair),
      Math.max(halfHeight, this.hair),
      SHAPE.box,
      color,
      opacity,
    );
  }

  disc(x: number, y: number, radius: number, color: Rgb, opacity = 1, z = 2) {
    this.put(x, y, z, 0, radius, radius, SHAPE.disc, color, opacity);
  }

  // A circle's outline, of a line width
  ring(
    x: number,
    y: number,
    radius: number,
    width: number,
    color: Rgb,
    opacity = 1,
    z = 2,
  ) {
    const hollow = Math.round(
      Math.max(0, Math.min(0.98, 1 - width / radius)) * 64,
    );
    this.put(x, y, z, 0, radius, radius, SHAPE.ring + hollow, color, opacity);
  }

  line(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    width: number,
    color: Rgb,
    opacity = 1,
    z = 2,
  ) {
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1e-3) {
      return;
    }
    this.put(
      (ax + bx) / 2,
      (ay + by) / 2,
      z,
      Math.atan2(ay - by, bx - ax),
      length / 2,
      Math.max(width / 2, this.hair),
      SHAPE.box,
      color,
      opacity,
    );
  }

  // A line in dashes of a length, with gaps as long
  dashes(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    width: number,
    dash: number,
    color: Rgb,
    opacity = 1,
    z = 2,
  ) {
    const length = Math.hypot(bx - ax, by - ay);
    const count = Math.max(1, Math.round(length / (2 * dash)));
    for (let i = 0; i < count; i += 1) {
      const [from, to] = [i / count, (i + 0.5) / count];
      this.line(
        ax + (bx - ax) * from,
        ay + (by - ay) * from,
        ax + (bx - ax) * to,
        ay + (by - ay) * to,
        width,
        color,
        opacity,
        z,
      );
    }
  }

  // A rectangle's outline, from its top left corner
  frame(
    x: number,
    y: number,
    w: number,
    h: number,
    width: number,
    color: Rgb,
    opacity = 1,
    z = 2,
  ) {
    this.line(x, y, x + w, y, width, color, opacity, z);
    this.line(x, y + h, x + w, y + h, width, color, opacity, z);
    this.line(x, y, x, y + h, width, color, opacity, z);
    this.line(x + w, y, x + w, y + h, width, color, opacity, z);
  }

  // An arrowhead at a point, pointing along a direction
  head(
    x: number,
    y: number,
    dx: number,
    dy: number,
    size: number,
    width: number,
    color: Rgb,
    opacity = 1,
    z = 2,
  ) {
    const length = Math.hypot(dx, dy) || 1;
    const [ux, uy] = [dx / length, dy / length];
    for (const side of [-1, 1]) {
      this.line(
        x,
        y,
        x - (ux * 0.9 - uy * 0.5 * side) * size,
        y - (uy * 0.9 + ux * 0.5 * side) * size,
        width,
        color,
        opacity,
        z,
      );
    }
  }

  // The width a number takes at a height
  numberWidth(text: string, height: number) {
    let width = 0;
    for (const char of text) {
      width += (ADVANCE[char] ?? DIGIT) * height;
    }
    return width;
  }

  // Digits and . , : / - in seven segments, by the middle of their left
  // edge, or of their right edge when the x is where they end
  number(
    text: string,
    x: number,
    y: number,
    height: number,
    color: Rgb,
    opacity = 1,
    end = false,
    z = 2,
  ) {
    const stroke = Math.max(height * 0.11, 2 * this.hair);
    const wide = height * 0.42;
    const tall = height / 2;
    let at = end ? x - this.numberWidth(text, height) : x;
    for (const char of text) {
      const segments = SEGMENTS[char];
      const cx = at + wide / 2 + stroke / 2;
      if (segments) {
        for (const segment of segments) {
          const flat = "adg".includes(segment);
          const sx =
            flat || "bc".includes(segment)
              ? flat
                ? cx
                : cx + wide / 2
              : cx - wide / 2;
          const sy = flat
            ? y + (segment === "a" ? -tall : segment === "d" ? tall : 0)
            : y + ("bf".includes(segment) ? -tall / 2 : tall / 2);
          this.put(
            sx,
            sy,
            z,
            0,
            flat ? wide / 2 : stroke / 2,
            flat ? stroke / 2 : tall / 2,
            SHAPE.box,
            color,
            opacity,
          );
        }
      } else if (char === "." || char === ",") {
        this.put(
          at + stroke,
          y + tall - stroke / 2 + (char === "," ? stroke * 0.7 : 0),
          z,
          0,
          stroke * 0.6,
          stroke * (char === "," ? 1.1 : 0.6),
          SHAPE.box,
          color,
          opacity,
        );
      } else if (char === ":") {
        for (const side of [-1, 1]) {
          this.put(
            at + stroke,
            y + side * tall * 0.45,
            z,
            0,
            stroke * 0.6,
            stroke * 0.6,
            SHAPE.box,
            color,
            opacity,
          );
        }
      } else if (char === "/") {
        this.line(
          at + stroke * 0.5,
          y + tall,
          at + height * 0.36,
          y - tall,
          stroke,
          color,
          opacity,
          z,
        );
      }
      at += (ADVANCE[char] ?? DIGIT) * height;
    }
  }
}
