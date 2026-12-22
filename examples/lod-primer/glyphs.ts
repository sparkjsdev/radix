// Text and canvas drawings as rows of splats, one per raster pixel, after Spark's textSplats and imageSplats
import { Encoding } from "@sparkjsdev/radix";

const IDENTITY = Encoding.encodeQuatOct32({ x: 0, y: 0, z: 0, w: 1 });

// Half codes of the sizes and delays pushed so far: a table has few distinct ones
const halves = new Map<number, number>();
function half(value: number) {
  let code = halves.get(value);
  if (code === undefined) {
    code = Encoding.encodeHalf(value);
    if (halves.size < 65536) {
      halves.set(value, code);
    }
  }
  return code;
}

// Splats in an element's own frame, in the layout of morph.ts's slots
export class Rows {
  // x, y, z and the element's id
  pos: Float32Array;
  // Halves [sx, sy], halves [sz, delay], a QuatOct32 code, rgba8
  shape: Uint32Array;
  count = 0;

  constructor(capacity = 256) {
    this.pos = new Float32Array(capacity * 4);
    this.shape = new Uint32Array(capacity * 4);
  }

  reserve(count: number) {
    if (count * 4 <= this.pos.length) {
      return;
    }
    const capacity = Math.max(count, this.count * 2);
    const pos = new Float32Array(capacity * 4);
    const shape = new Uint32Array(capacity * 4);
    pos.set(this.pos.subarray(0, this.count * 4));
    shape.set(this.shape.subarray(0, this.count * 4));
    this.pos = pos;
    this.shape = shape;
  }

  // Colors are sRGB in 0..1, sizes standard deviations, quat a QuatOct32 code
  push(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    r: number,
    g: number,
    b: number,
    a: number,
    quat = IDENTITY,
  ) {
    this.reserve(this.count + 1);
    const o = this.count * 4;
    this.pos[o] = x;
    this.pos[o + 1] = y;
    this.pos[o + 2] = z;
    this.shape[o] = half(sx) | (half(sy) << 16);
    this.shape[o + 1] = half(sz);
    this.shape[o + 2] = quat;
    this.shape[o + 3] =
      (byte(r) | (byte(g) << 8) | (byte(b) << 16) | (byte(a) << 24)) >>> 0;
    this.count += 1;
  }

  // Another table's rows, moved by (dx, dy, dz)
  add(rows: Rows, dx = 0, dy = 0, dz = 0) {
    this.reserve(this.count + rows.count);
    const o = this.count * 4;
    this.pos.set(rows.pos.subarray(0, rows.count * 4), o);
    this.shape.set(rows.shape.subarray(0, rows.count * 4), o);
    for (let i = 0; i < rows.count; i += 1) {
      this.pos[o + i * 4] += dx;
      this.pos[o + i * 4 + 1] += dy;
      this.pos[o + i * 4 + 2] += dz;
    }
    this.count += rows.count;
    return this;
  }
}

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));

export const quatCode = (x: number, y: number, z: number, w: number) =>
  Encoding.encodeQuatOct32({ x, y, z, w });

export interface RasterOptions {
  // Raster pixels per unit
  density?: number;
  // A splat's standard deviation, in raster pixels
  sigma?: number;
  z?: number;
  // Multiplies the drawing's alpha
  opacity?: number;
}

let scratch: HTMLCanvasElement | undefined;

// A drawing of width x height units, centered on the origin with y up, as one splat per covered pixel
export function rasterRows(
  width: number,
  height: number,
  draw: (g: CanvasRenderingContext2D) => void,
  { density = 1, sigma = 0.6, z = 0, opacity = 1 }: RasterOptions = {},
  into = new Rows(),
) {
  const w = Math.max(1, Math.ceil(width * density));
  const h = Math.max(1, Math.ceil(height * density));
  const canvas = (scratch ??= document.createElement("canvas"));
  if (canvas.width < w || canvas.height < h) {
    canvas.width = Math.max(canvas.width, w);
    canvas.height = Math.max(canvas.height, h);
  }
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  g.setTransform(density, 0, 0, density, 0, 0);
  draw(g);

  const { data } = g.getImageData(0, 0, w, h);
  const size = sigma / density;
  for (let py = 0, o = 0; py < h; py += 1) {
    for (let px = 0; px < w; px += 1, o += 4) {
      const a = data[o + 3];
      if (a >= 8) {
        into.push(
          (px + 0.5) / density - width / 2,
          height / 2 - (py + 0.5) / density,
          z,
          size,
          size,
          0,
          data[o] / 255,
          data[o + 1] / 255,
          data[o + 2] / 255,
          (a / 255) * opacity,
        );
      }
    }
  }
  return into;
}

export const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const MONO =
  'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

export interface TextStyle {
  // The font size and line height, in units
  size: number;
  lineHeight?: number;
  weight?: number;
  font?: string;
  color?: string;
  // The color and font of `spans in backticks`
  accent?: string;
  accentFont?: string;
  // Lines wrap at this width
  maxWidth?: number;
  align?: "left" | "center";
}

interface Word {
  text: string;
  font: string;
  color: string;
  width: number;
  space: number;
}

// Text as splats, wrapped at maxWidth, with `spans in backticks` in the accent color and font
export function textRows(
  text: string,
  style: TextStyle,
  raster: RasterOptions = {},
) {
  const {
    size,
    lineHeight = size * 1.3,
    weight = 500,
    font = SANS,
    color = "#e6edf3",
    accent = color,
    accentFont = font,
    maxWidth = Infinity,
    align = "center",
  } = style;
  const plain = `${weight} ${size}px ${font}`;
  const marked = `${accentFont === font ? weight : 500} ${accentFont === font ? size : size * 0.92}px ${accentFont}`;
  const measure = (scratch ??= document.createElement("canvas")).getContext(
    "2d",
    { willReadFrequently: true },
  )!;
  measure.setTransform(1, 0, 0, 1, 0, 0);

  measure.font = plain;
  const space = measure.measureText(" ").width;

  // Words keep their span's font, and a line break in the text ends a line
  const lines: Word[][] = [[]];
  let width = 0;
  text.split("\n").forEach((paragraph, p) => {
    if (p > 0) {
      lines.push([]);
      width = 0;
    }
    // Whether no space has come since the last word, as where a span starts mid-word
    let glued = false;
    paragraph.split("`").forEach((span, s) => {
      const spanFont = s % 2 === 1 ? marked : plain;
      measure.font = spanFont;
      for (const [i, piece] of span.split(" ").entries()) {
        glued &&= i === 0;
        if (piece === "") {
          continue;
        }
        const word: Word = {
          text: piece,
          font: spanFont,
          color: s % 2 === 1 ? accent : color,
          width: measure.measureText(piece).width,
          space,
        };
        const line = lines.at(-1)!;
        const joins = glued && line.length > 0;
        const gap = line.length === 0 || joins ? 0 : line.at(-1)!.space;
        if (line.length > 0 && !joins && width + gap + word.width > maxWidth) {
          lines.push([word]);
          width = word.width;
        } else {
          if (joins) {
            line.at(-1)!.space = 0;
          }
          line.push(word);
          width += gap + word.width;
        }
        glued = true;
      }
    });
  });

  const widths = lines.map((line) =>
    line.reduce(
      (sum, word, i) =>
        sum + word.width + (i < line.length - 1 ? word.space : 0),
      0,
    ),
  );
  const blockWidth = Math.ceil(Math.max(1, ...widths)) + 2;
  const blockHeight = Math.ceil(lines.length * lineHeight);
  const rows = rasterRows(
    blockWidth,
    blockHeight,
    (g) => {
      g.textBaseline = "middle";
      lines.forEach((line, l) => {
        let x = align === "center" ? (blockWidth - widths[l]) / 2 : 1;
        for (const word of line) {
          g.font = word.font;
          g.fillStyle = word.color;
          g.fillText(word.text, x, (l + 0.5) * lineHeight);
          x += word.width + word.space;
        }
      });
    },
    raster,
  );
  return { rows, width: blockWidth, height: blockHeight, lines: lines.length };
}

// Ink on the sheet: pale for code, and the parts' colors for what stands out
const CODE_COLORS = {
  string: "#9fe0c8",
  comment: "#7d92a6",
  number: "#f2b33d",
  key: "#9cc7ee",
  member: "#f4d58a",
  word: "#c9b6ff",
  plain: "#e6edf3",
  mark: "#9fb1c1",
};
const CODE_WORDS = new Set([
  "const",
  "new",
  "return",
  "true",
  "false",
  "extends",
  "import",
  "from",
  "await",
  "if",
]);
const CODE_TOKEN =
  /("(?:[^"\\]|\\.)*")|(\/\/.*$)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(?=\s*:)|(\.[A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)|(\s+)|(.)/g;

// Lines of code as splats, colored by token, shrunk to fit maxWidth
export function codeRows(
  code: string,
  size: number,
  maxWidth: number,
  raster: RasterOptions = {},
) {
  const lines = code.split("\n");
  const measure = (scratch ??= document.createElement("canvas")).getContext(
    "2d",
    { willReadFrequently: true },
  )!;
  measure.setTransform(1, 0, 0, 1, 0, 0);
  measure.font = `500 ${size}px ${MONO}`;
  const longest = Math.max(
    ...lines.map((line) => measure.measureText(line).width),
  );
  const fitted = Math.max(
    7,
    Math.min(size, (size * maxWidth) / Math.max(longest, 1)),
  );
  const font = `500 ${fitted}px ${MONO}`;
  measure.font = font;
  const lineHeight = Math.round(fitted * 1.42);
  const width =
    Math.ceil(
      Math.max(...lines.map((line) => measure.measureText(line).width)),
    ) + 2;
  const height = lines.length * lineHeight;
  const rows = rasterRows(
    width,
    height,
    (g) => {
      g.font = font;
      g.textBaseline = "middle";
      lines.forEach((line, l) => {
        for (const token of line.matchAll(CODE_TOKEN)) {
          const [text, string, comment, number, key, member, word] = token;
          g.fillStyle = string
            ? CODE_COLORS.string
            : comment
              ? CODE_COLORS.comment
              : number
                ? CODE_COLORS.number
                : key
                  ? CODE_COLORS.key
                  : member
                    ? CODE_COLORS.member
                    : word
                      ? CODE_WORDS.has(word)
                        ? CODE_COLORS.word
                        : CODE_COLORS.plain
                      : CODE_COLORS.mark;
          // Each token starts where the line up to it ends, so kerning never drifts
          g.fillText(
            text,
            1 + g.measureText(line.slice(0, token.index)).width,
            (l + 0.5) * lineHeight,
          );
        }
      });
    },
    raster,
  );
  return { rows, width, height, lines: lines.length };
}
