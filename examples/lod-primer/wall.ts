// A pool drawn as a wall of pages: each slot a cell in the color of its
// chunk's state, and beside it the chunks that are on their way to a slot
import type { LodPagerEntry } from "@sparkjsdev/radix/addons/spark-lod";
import type { Dots } from "./dots.js";
import { INK, PART, hex, type Rgb } from "./ink.js";

const TEAL = hex(PART.pager);
const CORAL = hex(PART.source);
const FAINT = hex(INK.faint);
const DIM = hex(INK.dim);
const TEXT = hex(INK.text);
const PAPER = hex(INK.paper);
const RED: Rgb = [1, 0.36, 0.36];

// A state's color, and how solid it draws
export function stateLook(
  state: LodPagerEntry["state"] | "overdue",
  time: number,
): [Rgb, number] {
  switch (state) {
    case "resident":
      return [TEAL, 0.9];
    case "retiring":
      return [DIM, 0.55];
    case "overdue":
      return [RED, 0.8];
    case "staged":
      return [TEXT, 0.75];
    case "loading":
      return [CORAL, 0.55 + 0.35 * Math.sin(time * 9)];
    default:
      return [FAINT, 0.2];
  }
}

export interface WallLayout {
  x: number;
  y: number;
  // Slots in a row, the size of a cell and the gap between two
  columns: number;
  cell: number;
  gap: number;
}

// The middle of a slot's cell
export function cellAt({ x, y, columns, cell, gap }: WallLayout, slot: number) {
  return [
    x + (slot % columns) * (cell + gap) + cell / 2,
    y + Math.floor(slot / columns) * (cell + gap) + cell / 2,
  ] as const;
}

// The pool's slots, each with the number of the chunk in it where a cell has room,
// and a ring around the chunk that is marked
export function drawWall(
  dots: Dots,
  layout: WallLayout,
  pages: number,
  entries: LodPagerEntry[],
  time: number,
  marked?: (entry: LodPagerEntry) => boolean,
) {
  const { cell } = layout;
  const bySlot = new Map<number, LodPagerEntry>();
  for (const entry of entries) {
    if (entry.slot >= 0) {
      bySlot.set(entry.slot, entry);
    }
  }
  for (let slot = 0; slot < pages; slot += 1) {
    const [cx, cy] = cellAt(layout, slot);
    const entry = bySlot.get(slot);
    dots.frame(cx - cell / 2, cy - cell / 2, cell, cell, 1, FAINT, 0.8);
    if (!entry) {
      continue;
    }
    const [color, solid] = stateLook(
      entry.overdue ? "overdue" : entry.state,
      time,
    );
    dots.box(cx, cy, cell / 2 - 1.5, cell / 2 - 1.5, color, solid);
    if (cell >= 18) {
      dots.number(
        String(entry.chunk),
        cx + dots.numberWidth(String(entry.chunk), cell * 0.42) / 2,
        cy,
        cell * 0.42,
        PAPER,
        1,
        true,
        3,
      );
    }
    if (marked?.(entry)) {
      dots.frame(
        cx - cell / 2 - 2,
        cy - cell / 2 - 2,
        cell + 4,
        cell + 4,
        1.6,
        TEXT,
        1,
        3,
      );
    }
  }
}

// The chunks that hold no slot yet, as small squares in a row from a place: those loading pulse
export function drawQueue(
  dots: Dots,
  x: number,
  y: number,
  entries: LodPagerEntry[],
  time: number,
) {
  let at = x;
  for (const entry of entries) {
    if (entry.slot >= 0 || entry.state === "retiring") {
      continue;
    }
    const [color, solid] = stateLook(entry.state, time);
    dots.box(at + 4, y, 4, 4, color, Math.max(solid, 0.35));
    at += 12;
    if (at > x + 190) {
      break;
    }
  }
}
