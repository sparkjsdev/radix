// The flat layer: a heading, a sentence, a card of code, sliders, buttons, the
// depth ladder, the strip of gauges and the frames of the two views, laid out
// for a tall or a wide window as elements of the stage's pool and as shapes
// drawn every frame, with a hidden copy in the page for screen readers and
// keyboards
import {
  MONO,
  Rows,
  codeRows,
  rasterRows,
  textRows,
  type TextStyle,
} from "./glyphs.js";
import { INK, PART, hex, type Part } from "./ink.js";
import type { ElementSpec, MorphStyle } from "./morph.js";
import { Spring, reducedMotion } from "./spring.js";
import { INSET_FOOT, type Rect, type Stage, type ViewName } from "./stage.js";

// A small picture in a box of 14 units, drawn in a button before its text
export interface Icon {
  name: string;
  draw(g: CanvasRenderingContext2D, color: string): void;
}

export interface ChipSpec {
  id: string;
  label: string;
  // What a screen reader calls it, when the label is short or has none
  name?: string;
  // Whether it shows as on
  lit?: boolean;
  // Whether it does something each time, where the others switch between states
  action?: boolean;
  // The part of the add-on it belongs to, whose color it takes
  part?: Part;
  icon?: Icon;
  // Buttons next to each other with the same group are one choice, with the group as its label
  group?: string;
}

// A value to slide, 0 to 1, with the number it stands for beside it
export interface SliderSpec {
  id: string;
  label: string;
  // What a screen reader calls it
  name: string;
  value: number;
  part?: Part;
  // The number it shows, read every frame: digits and . , : / -
  text?: () => string;
  // Marks along its track, as for the levels of a tree
  ticks?: number;
}

// A number of the add-on's, read every frame, with a bar when it is a share of another
export interface GaugeSpec {
  id: string;
  label: string;
  // The label where there is little room, as in a tall window
  short?: string;
  part: Part;
  value: () => number;
  of?: () => number;
  // The number as it shows: digits and . , : / -
  text?: (value: number, of?: number) => string;
}

export interface Screen {
  // The lesson's place among count, and the part of the lesson among its parts
  index: number;
  count: number;
  part: number;
  parts: number;
  heading: string;
  // One sentence or two, with `code` in backticks
  caption: string;
  code?: string;
  // The line of the code that runs now, from 0, lit behind
  codeLit?: number;
  chips: ChipSpec[];
  // What else the reader can do, in small type by the way on
  hint?: string;
  // Whose world the views draw, in small type at the foot of the large view
  credit?: string;
  // A line under the buttons that says what just happened, or what a tapped tile is
  note?: { text: string; part?: Part };
  // The opening screen: a large name and no way back
  title?: boolean;
  // The label of the button that leads on
  next: string;
  sliders?: SliderSpec[];
  gauges?: GaugeSpec[];
  // The view drawn large (default the overview), and whether the other shows as an inset (default true)
  main?: ViewName;
  inset?: boolean;
  // False for a sheet without views, whose band takes their place
  views?: boolean;
  // The height of a band under the views for a diagram, in units, and the most of the room it may take, 0 to 1
  band?: number;
  bandShare?: number;
  // The code's font size, in units
  codeSize?: number;
  // More elements, placed by the lesson once the layout is known
  extras?: (layout: Layout, ui: Ui) => ElementSpec[];
}

export interface Layout {
  width: number;
  height: number;
  // Text beside the views, where a tall window has it above and below
  wide: boolean;
  // The large view, the inset and the band under them
  view?: Rect;
  inset?: Rect;
  band?: Rect;
  strip: Rect;
}

// Something to tap or drag, in units from the top left, with the elements that move with it
export interface Target {
  kind: "chip" | "rung" | "next" | "prev" | "sound" | "slider" | "swap";
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  keys: string[];
  // A slider's track: where it starts and how long it is
  track?: [number, number];
}

export interface Block {
  rows: Rows;
  width: number;
  height: number;
}

const CHIP_HEIGHT = 30;
const STRIP = 54;
const SLIDER_HEIGHT = 36;
// The least height of the views in a tall window, in units
const LEAST_VIEW = 190;
// The space around a button's label, and less of it, tried in turn when a row is too long
const CHIP_PADS = [24, 20, 16, 12];

const TEXT = hex(INK.text);
const DIM = hex(INK.dim);
const FAINT = hex(INK.faint);
const AMBER = hex(PART.tree);
const colorOf = (part?: Part) => (part ? PART[part] : INK.dim);

// Two arrows that pass each other
const SWAP: Icon = {
  name: "swap",
  draw(g, color) {
    g.strokeStyle = color;
    g.lineWidth = 1.4;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.beginPath();
    g.moveTo(2, 4.5);
    g.lineTo(11.5, 4.5);
    g.moveTo(8.8, 2);
    g.lineTo(11.5, 4.5);
    g.lineTo(8.8, 7);
    g.moveTo(12, 9.5);
    g.lineTo(2.5, 9.5);
    g.moveTo(5.2, 7);
    g.lineTo(2.5, 9.5);
    g.lineTo(5.2, 12);
    g.stroke();
  },
};

// A screen leaves as a cut does: its splats merge into few large ones
const MERGE: MorphStyle = {
  duration: 0.3,
  spread: 0.25,
  delay: "none",
  curl: 0.1,
  swell: 0.4,
  flash: 0.1,
};
// And the next one splits out of them
const SPLIT: MorphStyle = {
  duration: 0.5,
  spread: 0.4,
  delay: "random",
  curl: 0.25,
  swell: 0.5,
  flash: 0.15,
};

// The splats of a layout merged by grid cell, as a tree's quick build merges nodes
function coarsen(specs: ElementSpec[], cell: number) {
  const cells = new Map<number, Float64Array>();
  for (const { rows, x = 0, y = 0, scale = 1 } of specs) {
    // A few of an element's splats stand for all of them
    const step = Math.max(1, Math.floor(rows.count / 4000));
    for (let k = 0; k < rows.count; k += step) {
      const color = rows.shape[k * 4 + 3];
      const alpha = (color >>> 24) / 255;
      const px = x + rows.pos[k * 4] * scale;
      const py = y + rows.pos[k * 4 + 1] * scale;
      const key =
        (Math.floor(px / cell) + 4096) * 8192 + Math.floor(py / cell) + 4096;
      let sum = cells.get(key);
      if (!sum) {
        sum = new Float64Array(7);
        cells.set(key, sum);
      }
      const weight = alpha * step;
      sum[0] += px * weight;
      sum[1] += py * weight;
      sum[2] += (color & 255) * weight;
      sum[3] += ((color >>> 8) & 255) * weight;
      sum[4] += ((color >>> 16) & 255) * weight;
      sum[5] += weight;
      sum[6] += step;
    }
  }
  const merged = new Rows(cells.size);
  for (const sum of cells.values()) {
    const weight = Math.max(sum[5], 1e-6);
    const size = cell * (0.16 + 0.3 * Math.min(1, sum[6] / 1500));
    merged.push(
      sum[0] / weight,
      sum[1] / weight,
      1,
      size,
      size,
      0,
      sum[2] / weight / 255,
      sum[3] / weight / 255,
      sum[4] / weight / 255,
      Math.min(0.5, 0.1 + sum[6] / 4000),
    );
  }
  return merged;
}

interface Placed<T> {
  spec: T;
  x: number;
  y: number;
  w: number;
}

export class Ui {
  layout: Layout = {
    width: 0,
    height: 0,
    wide: false,
    view: { x: 0, y: 0, w: 1, h: 1 },
    strip: { x: 0, y: 0, w: 1, h: 1 },
  };
  screen?: Screen;
  targets: Target[] = [];
  // Called by the hidden copy's buttons, and by its sliders with a value of 0 to 1
  onAction?: (target: Target) => void;
  onSlide?: (target: Target, value: number) => void;

  private readonly stage: Stage;
  private readonly blocks = new Map<string, Block>();
  private density = 0;
  private shrinks = 0;
  private thins = 0;
  // Targets a lesson made of its own elements, for the layout under way
  private added: Target[] = [];
  // The layout on the screen, and the one that waits for the merged splats of the last
  private shown: ElementSpec[] = [];
  private turn?: { specs: ElementSpec[]; at: number };
  private time = 0;
  private readonly fade = new Spring(1, 120, 22);
  // Where the gauges and sliders are, and what the sliders and bars show
  private gauges: Placed<GaugeSpec>[] = [];
  private sliders: Placed<SliderSpec>[] = [];
  private readonly values = new Map<string, number>();
  private readonly bars = new Map<string, Spring>();
  private readonly lit = new Map<string, boolean>();
  // The targets held down: a slider's value is left alone by a new layout while it is held
  private readonly pressed = new Set<string>();
  private ladder?: { x: number; y: number; length: number; upright: boolean };
  // The hidden copy's elements. They stay, so that a screen reader hears the sentence change and the focus keeps its place.
  private readonly copied: Record<
    "heading" | "caption" | "code" | "note" | "credit" | "controls",
    HTMLElement
  >;
  private controlsKey = "";
  private readonly ranges = new Map<string, HTMLInputElement>();

  constructor(stage: Stage, mirror: HTMLElement) {
    this.stage = stage;
    const make = (tag: string) => document.createElement(tag);
    this.copied = {
      heading: make("h1"),
      caption: make("p"),
      code: make("pre"),
      note: make("p"),
      credit: make("p"),
      controls: make("div"),
    };
    this.copied.caption.setAttribute("aria-live", "polite");
    this.copied.note.setAttribute("aria-live", "polite");
    mirror.replaceChildren(...Object.values(this.copied));
  }

  // The same text gives the same rows, so an element that keeps its text keeps its splats
  private block(key: string, make: () => Block) {
    let block = this.blocks.get(key);
    if (!block) {
      if (this.blocks.size > 500) {
        this.blocks.clear();
      }
      block = make();
      this.blocks.set(key, block);
    }
    return block;
  }

  text(text: string, style: TextStyle): Block {
    const density = this.stage.density;
    return this.block(`t|${text}|${JSON.stringify(style)}`, () =>
      textRows(text, style, { density, sigma: 0.5 }),
    );
  }

  code(code: string, size: number, maxWidth: number): Block {
    const density = this.stage.density;
    return this.block(`c|${code}|${size}|${Math.round(maxWidth)}`, () =>
      codeRows(code, size, maxWidth, { density, sigma: 0.5 }),
    );
  }

  // A flat card: a thin outline and a fill of an opacity
  card(
    width: number,
    height: number,
    color: string,
    fill = 0.1,
    radius = 6,
    z = -1,
  ): Block {
    return this.block(
      `b|${width}|${height}|${color}|${fill}|${radius}|${z}`,
      () => {
        const box = (g: CanvasRenderingContext2D) => {
          g.beginPath();
          g.roundRect(1, 1, width - 2, height - 2, radius);
        };
        const rows = rasterRows(
          width,
          height,
          (g) => {
            box(g);
            g.fillStyle = color;
            g.fill();
          },
          { density: 0.25, sigma: 0.5, z, opacity: fill },
        );
        rasterRows(
          width,
          height,
          (g) => {
            box(g);
            g.strokeStyle = color;
            g.lineWidth = 1;
            g.stroke();
          },
          {
            density: Math.min(2, this.stage.density),
            sigma: 0.5,
            z,
            opacity: 0.7,
          },
          rows,
        );
        return { rows, width, height };
      },
    );
  }

  // A filled shape of one color, in few splats
  private fill(width: number, height: number, color: string, radius = 6) {
    return this.block(`f|${width}|${height}|${color}|${radius}`, () => ({
      width,
      height,
      rows: rasterRows(
        width,
        height,
        (g) => {
          g.fillStyle = color;
          g.beginPath();
          g.roundRect(1, 1, width - 2, height - 2, radius);
          g.fill();
        },
        { density: 1 / 3, sigma: 0.5, z: -0.8 },
      ),
    }));
  }

  // A small outlined label, with a picture before its text when it has one
  tile(text: string, color: string, size = 11, icon?: Icon): Block {
    return this.block(`l|${text}|${color}|${size}|${icon?.name ?? ""}`, () => {
      const density = this.stage.density;
      const label = textRows(
        text,
        { size, font: MONO, color },
        { density, sigma: 0.5 },
      );
      const lead = icon ? 18 : 0;
      const width = Math.ceil((label.width + 14 + lead) / 2) * 2;
      const height = Math.ceil(label.height / 2) * 2 + 8;
      const box = this.card(width, height, color, 0.14, 4, -0.5);
      const rows = new Rows(box.rows.count + label.rows.count + 64).add(
        box.rows,
      );
      if (icon) {
        rows.add(
          rasterRows(14, 14, (g) => icon.draw(g, color), {
            density,
            sigma: 0.5,
          }),
          14 - width / 2,
        );
      }
      return { rows: rows.add(label.rows, lead / 2), width, height };
    });
  }

  // An element at a place in units from the top left, on the text's raster
  place(
    key: string,
    block: Block,
    x: number,
    y: number,
    more: Partial<ElementSpec> = {},
  ): ElementSpec {
    const d = this.stage.density;
    return {
      key,
      rows: block.rows,
      x: Math.round(x * d) / d,
      y: -Math.round(y * d) / d,
      width: block.width,
      height: block.height,
      ...more,
    };
  }

  // Makes an element of a lesson's own something to tap, which its chip() then gets by id
  button(spec: ElementSpec, id: string, label: string) {
    this.added.push({
      kind: "chip",
      id,
      label,
      x: spec.x ?? 0,
      y: -(spec.y ?? 0),
      w: spec.width ?? 0,
      h: spec.height ?? 0,
      keys: [spec.key],
    });
    return spec;
  }

  // Moves a slider to a value of 0 to 1
  slide(id: string, value: number) {
    this.values.set(id, value);
    const range = this.ranges.get(id);
    const copy = String(Math.round(value * 100));
    if (range && range.value !== copy) {
      range.value = copy;
    }
  }

  // Shows a screen. A turn of the page merges the last one's splats first.
  show(screen: Screen, style: MorphStyle = {}, turn = false) {
    this.screen = screen;
    const { stage } = this;
    const { width: W, height: H, wide, low } = stage;
    // Text made for another window size has another raster
    if (this.density !== stage.density) {
      this.density = stage.density;
      this.blocks.clear();
    }
    const align = wide ? "left" : "center";
    const left = wide ? 58 : 0;
    const column = low
      ? Math.round(Math.min(520, W * 0.5))
      : wide
        ? Math.round(Math.max(360, Math.min(460, W * 0.36)))
        : W;
    const textWidth = wide ? column : Math.min(W - 28, 540);
    const mid = (w: number) => (wide ? left + w / 2 : W / 2);

    const specs: ElementSpec[] = [];
    const targets: Target[] = [];
    this.lit.clear();

    const chipLabel = (chip: Pick<ChipSpec, "label" | "icon">, color: string) =>
      this.block(`i|${chip.label}|${chip.icon?.name ?? ""}|${color}`, () => {
        const density = stage.density;
        const label = chip.label
          ? textRows(
              chip.label,
              { size: 13, weight: 620, color },
              { density, sigma: 0.5 },
            )
          : { rows: new Rows(1), width: 0, height: 14 };
        if (!chip.icon) {
          return label;
        }
        const lead = chip.label ? 19 : 14;
        const width = label.width + lead;
        const rows = rasterRows(14, 14, (g) => chip.icon!.draw(g, color), {
          density,
          sigma: 0.5,
        });
        const moved = new Rows(rows.count + label.rows.count).add(
          rows,
          7 - width / 2,
        );
        return {
          rows: moved.add(label.rows, lead / 2),
          width,
          height: label.height,
        };
      });
    const addChip = (
      kind: Target["kind"],
      chip: ChipSpec,
      x: number,
      y: number,
      pad: number,
      solid = false,
    ) => {
      const color = colorOf(chip.part);
      // A button that is on is filled, with its label in the paper's color
      const label = chipLabel(chip, solid || chip.lit ? INK.paper : INK.text);
      const width = Math.round(Math.max(40, label.width + pad) / 2) * 2;
      const keys = [
        `chip:${chip.id}:label`,
        `chip:${chip.id}:box`,
        `chip:${chip.id}:lit`,
      ];
      specs.push(
        this.place(keys[2], this.fill(width, CHIP_HEIGHT, color), x, y, {
          from: { scale: 0.6 },
        }),
        this.place(keys[1], this.card(width, CHIP_HEIGHT, color), x, y, {
          from: { scale: 0.6 },
        }),
        this.place(keys[0], label, x, y, { from: { scale: 0.6 } }),
      );
      this.lit.set(keys[2], solid || (chip.lit ?? false));
      targets.push({
        kind,
        id: chip.id,
        label: chip.name ?? chip.label,
        x,
        y,
        w: width,
        h: CHIP_HEIGHT,
        keys,
      });
    };
    const widthOf = (chip: ChipSpec, pad = CHIP_PADS[0]) =>
      Math.round(Math.max(40, chipLabel(chip, INK.text).width + pad) / 2) * 2;

    // The buttons of a choice stand close together, after the choice's name
    const { chips } = screen;
    const joined = (i: number) =>
      i > 0 &&
      chips[i].group !== undefined &&
      chips[i - 1].group === chips[i].group;
    const groupLabel = (name: string) =>
      this.text(name, {
        size: 10.5,
        font: MONO,
        color: INK.dim,
        align: "left",
      });
    const leadOf = (i: number) =>
      chips[i].group && !joined(i) ? groupLabel(chips[i].group!).width + 8 : 0;
    const gapOf = (i: number) => (joined(i) ? 2 : 8);

    // Buttons in rows no wider than the text, or than a tall window. A row that is a little
    // too long gets less space around its labels, where it then fits in one.
    const rowLimit = wide ? textWidth : W - 16;
    const rowOf = (pad: number) =>
      chips.reduce(
        (sum, chip, i) =>
          sum + (i > 0 ? gapOf(i) : 0) + leadOf(i) + widthOf(chip, pad),
        0,
      );
    const pad =
      CHIP_PADS.find((each) => rowOf(each) <= rowLimit) ?? CHIP_PADS[0];
    const rows: number[][] = [[]];
    let rowWidth = 0;
    chips.forEach((chip, i) => {
      const width = leadOf(i) + widthOf(chip, pad);
      // A choice stays in one row
      if (
        rows.at(-1)!.length > 0 &&
        !joined(i) &&
        rowWidth + 8 + width > rowLimit
      ) {
        rows.push([]);
        rowWidth = 0;
      }
      rowWidth += (rows.at(-1)!.length > 0 ? gapOf(i) : 0) + width;
      rows.at(-1)!.push(i);
    });
    const chipsHeight =
      chips.length > 0 ? rows.length * CHIP_HEIGHT + (rows.length - 1) * 8 : 0;
    const placeChips = (top: number) => {
      rows.forEach((row, r) => {
        const total = row.reduce(
          (sum, i, k) =>
            sum + (k > 0 ? gapOf(i) : 0) + leadOf(i) + widthOf(chips[i], pad),
          0,
        );
        let x = wide ? left : (W - total) / 2;
        const y = top + r * (CHIP_HEIGHT + 8) + CHIP_HEIGHT / 2;
        row.forEach((i, k) => {
          x += k > 0 ? gapOf(i) : 0;
          if (leadOf(i) > 0) {
            const label = groupLabel(chips[i].group!);
            specs.push(
              this.place(
                `group:${chips[i].group}`,
                label,
                x + label.width / 2,
                y,
              ),
            );
            x += label.width + 8;
          }
          const width = widthOf(chips[i], pad);
          addChip("chip", chips[i], x + width / 2, y, pad);
          x += width;
        });
      });
    };

    const lesson =
      screen.index === screen.count - 1
        ? "RECAP"
        : `LESSON ${screen.index} OF ${screen.count - 2}`;
    const tag = this.text(
      screen.title
        ? "RADIX  /  SPARK-LOD"
        : screen.index === 0
          ? "INTRODUCTION"
          : screen.parts > 1
            ? `${lesson}  /  PART ${screen.part + 1} OF ${screen.parts}`
            : lesson,
      { size: 10, font: MONO, color: INK.faint, align },
    );
    const heading = this.text(screen.heading, {
      size: screen.title ? Math.min(42, textWidth / 9) : wide ? 23 : 20,
      weight: 720,
      color: INK.text,
      align,
      maxWidth: textWidth,
    });
    const caption = this.text(screen.caption, {
      size: screen.title ? 16.5 : wide ? 14.5 : 14,
      lineHeight: screen.title ? 23.5 : wide ? 20.5 : 19,
      color: INK.text,
      accent: PART.tree,
      accentFont: MONO,
      maxWidth: textWidth,
      align,
    });
    const code = screen.code
      ? this.code(screen.code, screen.codeSize ?? 12, textWidth - 24)
      : undefined;
    const codeHeight = code ? code.height + 16 : 0;
    const note = screen.note
      ? this.text(screen.note.text, {
          size: 12.5,
          lineHeight: 17,
          color: colorOf(screen.note.part),
          accent: INK.text,
          accentFont: MONO,
          maxWidth: textWidth,
          align,
        })
      : undefined;
    const next: ChipSpec = { id: "nav:next", label: screen.next, part: "tree" };
    const back: ChipSpec = { id: "nav:prev", label: "‹", name: "Back" };
    const nextWidth = widthOf(next);
    const hint = screen.hint
      ? this.text(screen.hint, {
          size: 11.5,
          lineHeight: 15,
          color: INK.faint,
          align,
          maxWidth: wide || screen.title ? textWidth : W - nextWidth - 96,
        })
      : undefined;
    const placeCode = (x: number, top: number) => {
      if (!code) {
        return;
      }
      const width = Math.round((wide ? textWidth : code.width + 24) / 2) * 2;
      const card = this.card(width, codeHeight, INK.dim, 0.07);
      const middle = x + width / 2;
      specs.push(
        this.place("code:card", card, middle, top + codeHeight / 2),
        this.place("code", code, x + 12 + code.width / 2, top + codeHeight / 2),
      );
      if (screen.codeLit !== undefined) {
        const line = code.height / screen.code!.split("\n").length;
        specs.push(
          this.place(
            "code:lit",
            this.fill(width - 6, Math.round(line), PART.tree, 3),
            middle,
            top + 8 + (screen.codeLit + 0.5) * line,
          ),
        );
        this.lit.set("code:lit", true);
      }
    };

    const sliders = screen.sliders ?? [];
    const gauges = screen.gauges ?? [];
    this.sliders = [];
    this.gauges = [];
    for (const slider of sliders) {
      if (!this.values.has(slider.id) || !this.pressed.has(slider.id)) {
        this.values.set(slider.id, slider.value);
      }
    }
    const slidersHeight = sliders.length * SLIDER_HEIGHT;
    // A slider: its label, then its track over the width, which frame() draws with the value
    const placeSlider = (
      slider: SliderSpec,
      x: number,
      y: number,
      w: number,
    ) => {
      const label = this.text(slider.label, {
        size: 10.5,
        font: MONO,
        color: INK.dim,
        align: "left",
      });
      specs.push(
        this.place(`slider:${slider.id}`, label, x + label.width / 2, y + 9),
      );
      this.sliders.push({ spec: slider, x, y, w });
      targets.push({
        kind: "slider",
        id: slider.id,
        label: slider.name,
        x: x + w / 2,
        y: y + SLIDER_HEIGHT / 2,
        w,
        h: SLIDER_HEIGHT - 4,
        keys: [],
        track: [x + 7, w - 14],
      });
    };
    const placeGauge = (gauge: GaugeSpec, x: number, y: number, w: number) => {
      const label = this.text(
        w < 120 ? (gauge.short ?? gauge.label) : gauge.label,
        {
          size: w < 120 ? 9 : 10.5,
          font: MONO,
          color: INK.dim,
          align: "left",
        },
      );
      specs.push(
        this.place(`gauge:${gauge.id}`, label, x + label.width / 2, y + 8),
      );
      this.gauges.push({ spec: gauge, x, y, w });
    };

    // The sound's switch, at the top right
    const sound = this.text("♪", { size: 16, weight: 700, color: INK.dim });
    specs.push(this.place("sound", sound, W - 22, 20));
    targets.push({
      kind: "sound",
      id: "sound",
      label: "Sound on or off",
      x: W - 22,
      y: 20,
      w: 34,
      h: 34,
      keys: ["sound"],
    });

    let region: Rect;
    let strip: Rect;
    // How much smaller the unit must be for this screen to fit, 1 when it does
    let fits: number;
    if (wide) {
      strip = { x: 0, y: H - STRIP, w: W, h: STRIP };
      // One column, top down
      let y = low ? 12 : Math.round(Math.max(18, Math.min(52, H * 0.06)));
      specs.push(this.place("tag", tag, mid(tag.width), y + tag.height / 2));
      y += tag.height + 8;
      specs.push(
        this.place(
          "heading",
          heading,
          mid(heading.width),
          y + heading.height / 2,
        ),
      );
      y += heading.height + 8;
      specs.push(
        this.place(
          "caption",
          caption,
          mid(caption.width),
          y + caption.height / 2,
        ),
      );
      y += caption.height + 14;
      if (code) {
        placeCode(left, y);
        y += codeHeight + 12;
      }
      sliders.forEach((slider, i) =>
        placeSlider(slider, left, y + i * SLIDER_HEIGHT, textWidth),
      );
      y += slidersHeight + (slidersHeight > 0 ? 8 : 0);
      placeChips(y);
      y += chipsHeight;
      if (note) {
        y += chipsHeight > 0 ? 10 : 0;
        specs.push(
          this.place("note", note, mid(note.width), y + note.height / 2),
        );
        y += note.height;
      }
      y += chipsHeight > 0 || note ? 18 : 4;
      let x = left;
      if (!screen.title) {
        addChip("prev", back, x + 20, y + CHIP_HEIGHT / 2, CHIP_PADS[0]);
        x += 48;
      }
      addChip(
        "next",
        next,
        x + nextWidth / 2,
        y + CHIP_HEIGHT / 2,
        CHIP_PADS[0],
        true,
      );
      y += CHIP_HEIGHT + 10;
      if (hint) {
        specs.push(
          this.place("hint", hint, mid(hint.width), y + hint.height / 2),
        );
        y += hint.height;
      }
      fits = Math.min(1, (H - STRIP - 8) / y);
      const x0 = left + column + 30;
      region = { x: x0, y: 16, w: W - x0 - 16, h: H - STRIP - 26 };

      // The strip: gauges from the left, as wide as there is room
      const each =
        gauges.length > 0
          ? Math.min(188, Math.floor((W - left - 16) / gauges.length))
          : 0;
      gauges.forEach((gauge, i) =>
        placeGauge(gauge, left + i * each, strip.y + 10, each - 16),
      );
      this.ladder = {
        x: 26,
        y: 64,
        length: H - STRIP - 64 - 30,
        upright: true,
      };
    } else {
      // The name and the sentence at the top, the views between, and the code, sliders, buttons, gauges and the way on at the bottom
      let y = screen.title ? Math.round(H * 0.1) : 34;
      specs.push(this.place("heading", heading, W / 2, y + heading.height / 2));
      y += heading.height + (screen.title ? 10 : 4);
      specs.push(this.place("caption", caption, W / 2, y + caption.height / 2));
      y += caption.height;

      const navY = H - 24;
      // A hint of several lines goes over the way on and back, where one line fits between them
      const over = !screen.title && hint !== undefined && hint.height > 20;
      const lifted = over
        ? this.text(screen.hint!, {
            size: 11.5,
            lineHeight: 15,
            color: INK.faint,
            align,
            maxWidth: W - 28,
          })
        : undefined;
      if (!screen.title) {
        addChip("prev", back, 16 + 20, navY, CHIP_PADS[0]);
      }
      addChip(
        "next",
        next,
        screen.title ? W / 2 : W - 12 - nextWidth / 2,
        navY,
        CHIP_PADS[0],
        true,
      );
      if (lifted) {
        specs.push(
          this.place(
            "hint",
            lifted,
            W / 2,
            navY - CHIP_HEIGHT / 2 - 6 - lifted.height / 2,
          ),
        );
      } else if (hint) {
        specs.push(
          this.place(
            "hint",
            hint,
            screen.title ? W / 2 : (56 + W - 12 - nextWidth) / 2,
            screen.title ? navY - 34 : navY,
          ),
        );
      }
      let bottom =
        navY -
        CHIP_HEIGHT / 2 -
        (lifted ? lifted.height + 12 : screen.title && hint ? 34 : 6);
      const stripHeight = gauges.length > 0 ? 34 : 0;
      strip = { x: 0, y: bottom - stripHeight, w: W, h: stripHeight };
      const each = gauges.length > 0 ? (W - 16) / gauges.length : 0;
      gauges.forEach((gauge, i) =>
        placeGauge(gauge, 8 + i * each, strip.y + 4, each - 8),
      );
      bottom -= stripHeight + (stripHeight > 0 ? 4 : 0);
      if (sliders.length > 0) {
        bottom -= slidersHeight;
        const width = Math.min(W - 32, 420);
        sliders.forEach((slider, i) =>
          placeSlider(
            slider,
            (W - width) / 2,
            bottom + i * SLIDER_HEIGHT,
            width,
          ),
        );
        bottom -= 4;
      }
      if (chipsHeight > 0) {
        bottom -= chipsHeight;
        placeChips(bottom);
        bottom -= 8;
      }
      if (note) {
        bottom -= note.height;
        specs.push(this.place("note", note, W / 2, bottom + note.height / 2));
        bottom -= 6;
      }
      if (code) {
        bottom -= codeHeight;
        placeCode((W - (code.width + 24)) / 2, bottom);
        bottom -= 8;
      }
      region = { x: 8, y: y + 8, w: W - 16, h: Math.max(60, bottom - y - 8) };
      fits = Math.min(1, H / (H + LEAST_VIEW - (bottom - y - 8)));
      this.ladder = { x: 18, y: 18, length: W - 18 - 50, upright: false };
    }

    // A screen too tall for the window is laid out again in a smaller unit
    if (fits < 1 && this.shrinks < 4) {
      this.shrinks += 1;
      stage.shrink *= fits * 0.98;
      stage.resize();
      this.show(screen, style, turn);
      return;
    }
    this.shrinks = 0;

    // The views: the large one, a band for a diagram under it, and the inset in its corner.
    // A sheet without views gives the band all the room.
    const hasViews = screen.views !== false;
    const bandHeight = !hasViews
      ? region.h
      : screen.band
        ? Math.min(
            screen.band,
            region.h * (screen.bandShare ?? (wide ? 0.5 : 0.42)),
          )
        : 0;
    const view: Rect | undefined = hasViews
      ? {
          ...region,
          h: region.h - bandHeight - (bandHeight > 0 ? 10 : 0),
        }
      : undefined;
    const band: Rect | undefined =
      bandHeight > 0
        ? {
            x: region.x,
            y: region.y + region.h - bandHeight,
            w: region.w,
            h: bandHeight,
          }
        : undefined;
    let inset: Rect | undefined;
    const main = screen.main ?? "overview";
    const other = main === "overview" ? "camera" : "overview";
    if (view) {
      const names = {
        overview: "overview: the scene from above",
        camera: "the camera's view",
      };
      const viewTag = this.text(names[main], {
        size: 10,
        font: MONO,
        color: INK.faint,
        align: "left",
      });
      specs.push(
        this.place(
          "tag:view",
          viewTag,
          view.x + 6 + viewTag.width / 2,
          view.y + view.h - 9,
        ),
      );
      if (screen.credit) {
        const credit = this.text(screen.credit, {
          size: 10,
          font: MONO,
          color: INK.faint,
          align: "left",
        });
        // Across from the view's name, or over it where the view is narrow
        const beside = viewTag.width + credit.width + 30 <= view.w;
        specs.push(
          this.place(
            "tag:credit",
            credit,
            beside
              ? view.x + view.w - 6 - credit.width / 2
              : view.x + 6 + credit.width / 2,
            view.y + view.h - (beside ? 9 : 22),
          ),
        );
      }
    }
    if (view && screen.inset !== false) {
      const w = Math.round(
        Math.max(wide ? 150 : 110, Math.min(300, view.w * 0.36)),
      );
      const h = Math.round(Math.min(w * 0.72, view.h * 0.5));
      inset = { x: view.x + view.w - w - 8, y: view.y + 8, w, h };
      // Under the inset: its name, and the button that swaps the two views
      const name = this.text(other, {
        size: 10,
        font: MONO,
        color: INK.dim,
        align: "left",
      });
      const swap = this.tile("swap", INK.text, 10.5, SWAP);
      const y = inset.y + inset.h + INSET_FOOT / 2;
      const swapX = inset.x + inset.w - swap.width / 2 - 4;
      specs.push(
        this.place("tag:inset", name, inset.x + name.width / 2 + 6, y),
        this.place("swap", swap, swapX, y),
      );
      targets.push({
        kind: "swap",
        id: "swap",
        label: `Swap the two views: show the ${other} large`,
        x: swapX,
        y,
        w: swap.width,
        h: swap.height,
        keys: ["swap"],
      });
    }

    // The ladder's rungs, one for each lesson
    const { ladder } = this;
    for (let i = 0; i < screen.count; i += 1) {
      const along = (ladder.length * i) / (screen.count - 1);
      targets.push({
        kind: "rung",
        id: String(i),
        label: `Go to part ${i + 1} of ${screen.count}`,
        x: ladder.upright ? ladder.x : ladder.x + along,
        y: ladder.upright ? ladder.y + ladder.length - along : ladder.y,
        w: ladder.upright ? 30 : ladder.length / (screen.count - 1),
        h: ladder.upright ? ladder.length / (screen.count - 1) : 26,
        keys: [],
      });
    }
    if (ladder.upright) {
      const small = (text: string) =>
        this.text(text, { size: 9, font: MONO, color: INK.faint });
      const [low, high] = [small("1 splat"), small("worlds")];
      specs.push(
        this.place("ladder:low", low, 30, ladder.y + ladder.length + 16),
        this.place("ladder:high", high, 30, ladder.y - 16),
      );
    }

    this.layout = { width: W, height: H, wide, view, inset, band, strip };
    stage.main = main;
    stage.rect = view;
    stage.inset = inset;
    this.added = [];
    const extras = screen.extras?.(this.layout, this) ?? [];
    const all = [...specs, ...extras];

    // A screen of more splats than the pool holds would lose its last elements, so its text is rastered again more coarsely
    const total = all.reduce((sum, spec) => sum + spec.rows.count, 0);
    const room = stage.uiPool.capacity;
    if (total > room && this.thins < 4) {
      this.thins += 1;
      stage.thin *= Math.sqrt(room / total) * 0.97;
      this.show(screen, style, turn);
      return;
    }
    this.thins = 0;
    targets.push(...this.added);
    this.targets = targets;

    if (turn && !reducedMotion && this.shown.length > 0) {
      stage.uiPool.morphTo(
        [{ key: "merged", rows: coarsen(this.shown, 46) }],
        MERGE,
      );
      this.turn = { specs: all, at: this.time + 0.32 };
      this.fade.target = 0;
    } else if (this.turn) {
      this.turn.specs = all;
    } else {
      stage.uiPool.morphTo(all, style);
    }
    this.shown = all;
    this.copy(screen, this.targets);
  }

  // The screen as headings, text and controls, off screen
  private copy(screen: Screen, targets: Target[]) {
    const { heading, caption, code, note, credit, controls } = this.copied;
    const texts: [HTMLElement, string][] = [
      [heading, screen.heading],
      [caption, screen.caption.replaceAll("`", "")],
      [code, screen.code ?? ""],
      [note, screen.note?.text.replaceAll("`", "") ?? ""],
      [credit, screen.views === false ? "" : (screen.credit ?? "")],
    ];
    for (const [element, text] of texts) {
      if (element.textContent !== text) {
        element.textContent = text;
      }
    }

    // The controls are made again only when they are others, so a button that only changed its state keeps the focus
    const shown = targets.filter((each) => each.kind !== "rung");
    const key = JSON.stringify(
      shown.map(({ kind, id, label }) => [kind, id, label]),
    );
    if (key !== this.controlsKey) {
      this.controlsKey = key;
      const focused = controls.contains(document.activeElement)
        ? (document.activeElement as HTMLElement).dataset.id
        : undefined;
      this.ranges.clear();
      controls.replaceChildren(
        ...shown.map((target) => {
          if (target.kind === "slider") {
            const range = Object.assign(document.createElement("input"), {
              type: "range",
              min: "0",
              max: "100",
            });
            range.setAttribute("aria-label", target.label);
            range.dataset.id = target.id;
            range.oninput = () =>
              this.onSlide?.(target, Number(range.value) / 100);
            this.ranges.set(target.id, range);
            return range;
          }
          const button = Object.assign(document.createElement("button"), {
            textContent: target.label,
          });
          button.dataset.id = target.id;
          button.onclick = () => this.onAction?.(target);
          // Keyboard focus shows on the canvas as a nudge of the button
          button.onfocus = () => this.nudge(target.id);
          return button;
        }),
      );
      (
        controls.children[
          shown.findIndex((target) => target.id === focused)
        ] as HTMLElement | undefined
      )?.focus();
    }

    // A button that switches says whether it is on, and one that acts each time does not
    for (const button of controls.querySelectorAll("button")) {
      const chip = screen.chips.find((each) => each.id === button.dataset.id);
      if (chip && !chip.action) {
        button.setAttribute("aria-pressed", String(chip.lit ?? false));
      } else {
        button.removeAttribute("aria-pressed");
      }
    }
    for (const [id, range] of this.ranges) {
      range.value = String(Math.round((this.values.get(id) ?? 0) * 100));
    }
  }

  // What is under a point, with room for a thumb
  hit(x: number, y: number) {
    return this.targets.find(
      (target) =>
        Math.abs(x - target.x) <= target.w / 2 + 4 &&
        Math.abs(y - target.y) <= target.h / 2 + 5,
    );
  }

  press(target: Target, x: number, y: number) {
    this.pressed.add(target.id);
    for (const key of target.keys) {
      const el = this.stage.uiPool.element(key);
      if (el) {
        el.scale.target = 0.93;
      }
    }
    this.stage.uiPool.ripple(x, -y, 0, 0.35);
  }

  release(target: Target) {
    this.pressed.delete(target.id);
    for (const key of target.keys) {
      const el = this.stage.uiPool.element(key);
      if (el) {
        el.scale.target = 1;
        el.kick(1.6);
      }
    }
  }

  // A nudge that draws the eye to a button
  nudge(id: string) {
    for (const part of ["label", "box", "lit"]) {
      this.stage.uiPool.element(`chip:${id}:${part}`)?.kick(2.6);
    }
  }

  frame(dt: number, time: number, soundOn: boolean) {
    this.time = time;
    const { stage, screen } = this;
    const { uiPool, dots } = stage;
    // The next screen splits out of the merged splats of the last
    if (this.turn && time >= this.turn.at && !uiPool.busy) {
      uiPool.morphTo(this.turn.specs, SPLIT);
      this.turn = undefined;
      this.fade.target = 1;
    }
    this.fade.step(dt);
    dots.fade = Math.max(0, Math.min(1, this.fade.value));
    stage.over.fade = dots.fade;
    if (!screen) {
      return;
    }

    for (const [key, lit] of this.lit) {
      const el = uiPool.element(key);
      if (el) {
        el.opacity.target = key === "code:lit" ? 0.2 : lit ? 0.92 : 0;
      }
    }
    // The way in beats, to be found
    if (
      screen.title &&
      Math.floor(time / 2.4) !== Math.floor((time - dt) / 2.4)
    ) {
      this.nudge("nav:next");
    }
    const sound = uiPool.element("sound");
    if (sound) {
      sound.opacity.target = soundOn ? 0.9 : 0.3;
    }

    this.drawLadder(screen);
    this.drawStrip(dt);
    this.drawSliders();
  }

  // The depth ladder: two rails, a rung for each lesson, and the lesson's own lit
  private drawLadder(screen: Screen) {
    const { ladder } = this;
    if (!ladder) {
      return;
    }
    const { dots } = this.stage;
    const { x, y, length, upright } = ladder;
    const gap = 7;
    const rail = (side: number) =>
      upright
        ? dots.line(x + side * gap, y, x + side * gap, y + length, 1, FAINT)
        : dots.line(x, y + side * gap, x + length, y + side * gap, 1, FAINT);
    rail(-1);
    rail(1);
    for (let i = 0; i < screen.count; i += 1) {
      const along = (length * i) / (screen.count - 1);
      const [cx, cy] = upright ? [x, y + length - along] : [x + along, y];
      const here = i === screen.index;
      const color = here ? AMBER : i < screen.index ? DIM : FAINT;
      const width = here ? 3 : 1.4;
      if (upright) {
        dots.line(cx - gap, cy, cx + gap, cy, width, color);
      } else {
        dots.line(cx, cy - gap, cx, cy + gap, width, color);
      }
      if (here) {
        const [nx, ny] = upright ? [cx + gap + 6, cy] : [cx + 5, cy + gap + 9];
        dots.number(String(i), nx, ny, 9, AMBER);
      }
    }
  }

  // The strip's gauges, from the add-on's numbers of this frame
  private drawStrip(dt: number) {
    const { dots, scale } = this.stage;
    const { strip } = this.layout;
    if (strip.h > 0 && this.gauges.length > 0) {
      dots.line(8, strip.y, strip.w - 8, strip.y, 1 / scale, FAINT, 0.7);
    }
    for (const { spec, x, y, w } of this.gauges) {
      const color = hex(PART[spec.part]);
      const value = spec.value();
      const of = spec.of?.();
      const text =
        spec.text?.(value, of) ??
        (of !== undefined && Number.isFinite(of)
          ? `${Math.round(value)}/${Math.round(of)}`
          : String(Math.round(value)));
      const size = w < 120 ? 8 : 10;
      dots.number(text, x + w, y + (w < 120 ? 20 : 8), size, TEXT, 1, true);
      const barY = y + (w < 120 ? 28 : 26);
      if (of !== undefined && Number.isFinite(of) && of > 0) {
        let bar = this.bars.get(spec.id);
        if (!bar) {
          bar = new Spring(0, 90, 19);
          this.bars.set(spec.id, bar);
        }
        bar.target = Math.max(0, Math.min(1, value / of));
        bar.step(dt);
        const full = Math.max(0, Math.min(1, bar.value)) * w;
        dots.box(x + w / 2, barY, w / 2, 2, FAINT, 0.45);
        if (full > 0.5) {
          dots.box(x + full / 2, barY, full / 2, 2, color);
        }
      } else {
        dots.box(x + w / 2, barY, w / 2, 0.5, color, 0.6);
      }
    }
  }

  // The sliders: a track with its filled part, its marks, its handle and its number
  private drawSliders() {
    const { dots } = this.stage;
    for (const { spec, x, y, w } of this.sliders) {
      const color = hex(colorOf(spec.part));
      const value = Math.max(0, Math.min(1, this.values.get(spec.id) ?? 0));
      const held = this.pressed.has(spec.id);
      const [from, length, at] = [x + 7, w - 14, y + 25];
      const handle = from + length * value;
      dots.box(from + length / 2, at, length / 2, 1.5, FAINT, 0.55);
      if (value > 0) {
        dots.box((from + handle) / 2, at, (handle - from) / 2, 1.5, color);
      }
      for (let i = 0; i < (spec.ticks ?? 0); i += 1) {
        const tick = from + (length * i) / Math.max(1, spec.ticks! - 1);
        dots.box(tick, at, 0.6, 4, tick <= handle ? color : FAINT, 0.9);
      }
      dots.disc(handle, at, held ? 8.5 : 7, color);
      dots.disc(handle, at, held ? 4 : 3, hex(INK.paper));
      if (spec.text) {
        dots.number(spec.text(), x + w, y + 9, 10.5, TEXT, 1, true);
      }
    }
  }
}
