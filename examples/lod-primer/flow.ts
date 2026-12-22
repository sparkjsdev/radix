// A diagram stepped through: each step marks one arrow and shows, on a card
// under the diagram, the call that crosses it, what it does in a sentence or
// two, and the data that goes over, with the numbers of what is on screen
import { Diagram } from "./diagram.js";
import type { Dots } from "./dots.js";
import { MONO } from "./glyphs.js";
import { INK, PART, type Part } from "./ink.js";
import type { ElementSpec } from "./morph.js";
import type { Rect } from "./stage.js";
import type { ChipSpec, Icon, Ui } from "./ui.js";

export interface FlowStep {
  // The arrow of the diagram this step is on, by its id
  arrow: string;
  // From where to where, as the card's first line
  title: string;
  // The call, or the name of what is sent
  call: string;
  // What happens, with `code` in backticks
  words: string;
  // What crosses, read when the step is shown, so its numbers are those on screen
  data?: () => string;
  // The line of the screen's code that this step is on
  line?: number;
}

const icon = (
  name: string,
  draw: (g: CanvasRenderingContext2D) => void,
): Icon => ({
  name,
  draw(g, color) {
    g.fillStyle = color;
    g.beginPath();
    draw(g);
    g.fill();
  },
});
const PLAY = icon("play", (g) => {
  g.moveTo(3.5, 2);
  g.lineTo(12, 7);
  g.lineTo(3.5, 12);
});
const PAUSE = icon("pause", (g) => {
  g.rect(3, 2, 3, 10);
  g.rect(8.5, 2, 3, 10);
});

export class Flow {
  readonly diagram: Diagram;
  readonly steps: FlowStep[];
  at = 0;
  playing = false;
  // Called when the step changed by itself, for the screen to be shown again
  onStep?: () => void;
  // Seconds a step shows while the flow plays
  pace = 4.5;
  private since = 0;
  private sent = -1;
  private time = 0;
  private readonly part: Part;

  constructor(diagram: Diagram, steps: FlowStep[], part: Part = "selector") {
    this.diagram = diagram;
    this.steps = steps;
    this.part = part;
  }

  get step() {
    return this.steps[this.at];
  }

  // To the first step
  restart() {
    this.to(0);
    this.playing = false;
  }

  to(step: number) {
    const count = this.steps.length;
    this.at = ((step % count) + count) % count;
    this.since = this.time;
    this.sent = -1;
  }

  // The buttons: a step back, a step on, and play
  chips(): ChipSpec[] {
    return [
      {
        id: "flow:back",
        label: "‹ step",
        name: "The step before",
        action: true,
        part: this.part,
      },
      {
        id: "flow:on",
        label: "step ›",
        name: "The next step",
        action: true,
        part: this.part,
      },
      {
        id: "flow:play",
        label: this.playing ? "pause" : "play",
        name: "Go through the steps one after another",
        icon: this.playing ? PAUSE : PLAY,
        action: true,
        part: this.part,
      },
    ];
  }

  // A button of the flow, or a tile of its diagram. True when it was one of them.
  chip(id: string) {
    if (id === "flow:back") {
      this.playing = false;
      this.to(this.at - 1);
    } else if (id === "flow:on") {
      this.playing = false;
      this.to(this.at + 1);
    } else if (id === "flow:play") {
      this.playing = !this.playing;
      this.since = this.time;
    } else {
      // A tile goes to the first step that reaches it
      const tile = this.diagram.tiles.find((each) => `tile:${each.id}` === id);
      const found = tile
        ? this.steps.findIndex(
            ({ arrow }) =>
              this.diagram.arrows.find((each) => each.id === arrow)?.to ===
              tile.id,
          )
        : -1;
      if (found < 0) {
        return false;
      }
      this.playing = false;
      this.to(found);
    }
    return true;
  }

  // The diagram's tiles and the card of the step, which is as tall as its text
  // where the band has the room, and takes room from the diagram where it has not
  specs(ui: Ui, band: Rect, size = 11): ElementSpec[] {
    const { step } = this;
    const color = PART[this.part];
    const narrow = band.w < 440;
    const inner = band.w - 28;
    const title = ui.text(
      `STEP ${this.at + 1} OF ${this.steps.length}  /  ${step.title}`,
      { size: 10, font: MONO, color, align: "left", maxWidth: inner },
    );
    const call = ui.text(step.call, {
      size: narrow ? 11.5 : 12.5,
      font: MONO,
      color: INK.text,
      align: "left",
      maxWidth: inner,
    });
    const words = ui.text(step.words, {
      size: narrow ? 12 : 13,
      lineHeight: narrow ? 16.5 : 18,
      color: INK.text,
      accent: PART.tree,
      accentFont: MONO,
      align: "left",
      maxWidth: inner,
    });
    const data = step.data
      ? ui.text(step.data(), {
          size: narrow ? 10 : 11,
          lineHeight: narrow ? 14 : 15.5,
          font: MONO,
          color: INK.dim,
          align: "left",
          maxWidth: inner,
        })
      : undefined;
    const blocks = [
      ["flow:title", title],
      ["flow:call", call],
      ["flow:words", words],
      ["flow:data", data],
    ] as const;
    const text = blocks.reduce(
      (sum, [, block]) => sum + (block ? block.height + 7 : 0),
      18,
    );
    const diagram = Math.round(
      Math.max(76, Math.min(170, band.h * 0.44, band.h - text - 8)),
    );
    const card = {
      x: band.x,
      y: band.y + diagram + 8,
      w: band.w,
      h: Math.max(text, band.h - diagram - 8),
    };
    const specs = this.diagram.specs(ui, { ...band, h: diagram }, size);
    const box = ui.card(
      Math.round(card.w / 2) * 2,
      Math.round(card.h / 2) * 2,
      color,
      0.06,
    );
    specs.push(
      ui.place("flow:card", box, card.x + card.w / 2, card.y + card.h / 2),
    );
    let y = card.y + 12;
    for (const [key, block] of blocks) {
      if (block) {
        specs.push(
          ui.place(
            key,
            block,
            card.x + 14 + block.width / 2,
            y + block.height / 2,
          ),
        );
        y += block.height + 7;
      }
    }
    return specs;
  }

  // Draws the diagram with the step's arrow marked, and sends a packet along it now and then
  frame(dots: Dots, time: number) {
    this.time = time;
    if (this.playing && time - this.since > this.pace) {
      this.to(this.at + 1);
      this.onStep?.();
    }
    const { diagram, step } = this;
    diagram.marked = step.arrow;
    const beat = Math.floor((time - this.since) / 1.5);
    if (beat !== this.sent) {
      this.sent = beat;
      diagram.send(step.arrow, 0.7);
    }
    diagram.draw(dots, time);
  }
}
