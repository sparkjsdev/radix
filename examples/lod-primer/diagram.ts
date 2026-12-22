// Diagrams as splats: a class or a piece of data is a tile, a call is an
// arrow, and what flows along a call is a packet that travels its arrow when
// the real call happens. A tap on a tile says what it is.
import type { Dots } from "./dots.js";
import { MONO } from "./glyphs.js";
import { INK, PART, hex, type Part } from "./ink.js";
import type { ElementSpec } from "./morph.js";
import type { Rect } from "./stage.js";
import type { Ui } from "./ui.js";

export interface TileSpec {
  id: string;
  label: string;
  part?: Part;
  // Its middle, as shares of the diagram's rectangle
  x: number;
  y: number;
  // Its middle in a narrow rectangle, as a tall window's, where the tiles need more rows
  narrow?: [number, number];
  // One sentence on what it is, shown when it is tapped
  about: string;
}

export interface ArrowSpec {
  id: string;
  from: string;
  to: string;
  part?: Part;
  // What flows along it, in small type at its middle
  label?: string;
  // How far it runs beside the straight line between its tiles, in units, so two arrows between the same tiles show apart
  aside?: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const colorOf = (part?: Part) => hex(part ? PART[part] : INK.dim);

export class Diagram {
  readonly tiles: TileSpec[];
  readonly arrows: ArrowSpec[];
  private readonly boxes = new Map<string, Box>();
  private readonly lit = new Map<string, number>();
  // The arrows that draw bold, by their ids, for a diagram that is stepped through or shows one way of several
  marked?: string | string[];
  private packets: { arrow: ArrowSpec; start: number; seconds: number }[] = [];
  private time = 0;

  constructor(tiles: TileSpec[], arrows: ArrowSpec[]) {
    this.tiles = tiles;
    this.arrows = arrows;
  }

  // The tiles and the arrows' labels as elements in a rectangle. Each tile is a button whose id is "tile:" and its own.
  specs(ui: Ui, rect: Rect, size = 11.5): ElementSpec[] {
    const specs: ElementSpec[] = [];
    this.boxes.clear();
    for (const tile of this.tiles) {
      const block = ui.tile(
        tile.label,
        tile.part ? PART[tile.part] : INK.text,
        size,
      );
      const [tx, ty] =
        rect.w < 440 && tile.narrow ? tile.narrow : [tile.x, tile.y];
      // Tiles stay inside the rectangle
      const x = Math.max(
        rect.x + block.width / 2,
        Math.min(rect.x + rect.w - block.width / 2, rect.x + tx * rect.w),
      );
      const y = rect.y + ty * rect.h;
      this.boxes.set(tile.id, { x, y, w: block.width, h: block.height });
      specs.push(
        ui.button(
          ui.place(`tile:${tile.id}`, block, x, y, { from: { scale: 0.5 } }),
          `tile:${tile.id}`,
          `${tile.label}: what it is`,
        ),
      );
    }
    for (const arrow of this.arrows) {
      const ends = this.ends(arrow);
      if (arrow.label && ends) {
        const block = ui.text(arrow.label, {
          size: 9.5,
          color: arrow.part ? PART[arrow.part] : INK.dim,
        });
        const [ax, ay, bx, by] = ends;
        const length = Math.hypot(bx - ax, by - ay) || 1;
        // Beside the line, on the side the arrow itself is moved to, so a pair's labels are on its outsides
        const side = (arrow.aside ?? 0) < 0 ? -1 : 1;
        const [px, py] = [-(by - ay) / length, (bx - ax) / length];
        specs.push(
          ui.place(
            `arrow:${arrow.id}`,
            block,
            (ax + bx) / 2 + px * side * (block.width / 2 + 6),
            (ay + by) / 2 + py * side * 9,
          ),
        );
      }
    }
    return specs;
  }

  // The tiles in a rectangle, and under them a line that says what the tile tapped last is
  explained(
    ui: Ui,
    rect: Rect,
    size: number,
    about?: { text: string; part?: Part },
  ): ElementSpec[] {
    const line = 40;
    const specs = this.specs(ui, { ...rect, h: rect.h - line }, size);
    const block = ui.text(about?.text ?? "tap a part to read what it is", {
      size: 12,
      lineHeight: 16,
      color: about ? (about.part ? PART[about.part] : INK.dim) : INK.faint,
      accent: INK.text,
      accentFont: MONO,
      align: "left",
      maxWidth: rect.w - 16,
    });
    specs.push(
      ui.place(
        "diagram:about",
        block,
        rect.x + 8 + block.width / 2,
        rect.y + rect.h - line + 6 + block.height / 2,
      ),
    );
    return specs;
  }

  // Where a tile is, once the diagram is laid out: its middle and its size
  box(id: string) {
    return this.boxes.get(id);
  }

  // What a tapped tile is, by the id its button has. The tile lights up.
  about(id: string) {
    const tile = this.tiles.find((each) => `tile:${each.id}` === id);
    if (tile) {
      this.light(tile.id);
    }
    return tile
      ? { text: `\`${tile.label}\`  ${tile.about}`, part: tile.part }
      : undefined;
  }

  // Sends a packet along an arrow, which lights the tile it reaches
  send(id: string, seconds = 0.55) {
    const arrow = this.arrows.find((each) => each.id === id);
    if (arrow) {
      this.packets.push({ arrow, start: this.time, seconds });
    }
  }

  // Lights a tile for a moment
  light(id: string) {
    this.lit.set(id, this.time);
  }

  // An arrow's two ends, on the edges of its tiles
  private ends({ from, to, aside = 0 }: ArrowSpec) {
    const a = this.boxes.get(from);
    const b = this.boxes.get(to);
    if (!a || !b) {
      return undefined;
    }
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length = Math.hypot(dx, dy) || 1;
    // How far along the line a tile's edge is from its middle
    const reach = (box: Box) =>
      Math.min(
        (box.w / 2 + 4) / Math.max(Math.abs(dx) / length, 1e-6),
        (box.h / 2 + 4) / Math.max(Math.abs(dy) / length, 1e-6),
      );
    const [ox, oy] = [(-dy / length) * aside, (dx / length) * aside];
    const [ra, rb] = [reach(a), reach(b)];
    if (ra + rb >= length) {
      return undefined;
    }
    return [
      a.x + (dx / length) * ra + ox,
      a.y + (dy / length) * ra + oy,
      b.x - (dx / length) * rb + ox,
      b.y - (dy / length) * rb + oy,
    ] as const;
  }

  // The arrows, the packets on their way and the tiles that are lit
  draw(dots: Dots, time: number) {
    this.time = time;
    for (const arrow of this.arrows) {
      const ends = this.ends(arrow);
      if (ends) {
        const [ax, ay, bx, by] = ends;
        const color = colorOf(arrow.part);
        const bold =
          arrow.id === this.marked ||
          (Array.isArray(this.marked) && this.marked.includes(arrow.id));
        const dim = this.marked !== undefined && !bold;
        dots.line(ax, ay, bx, by, bold ? 2.2 : 1.1, color, dim ? 0.35 : 0.7);
        dots.head(
          bx,
          by,
          bx - ax,
          by - ay,
          bold ? 8 : 6,
          bold ? 2.2 : 1.1,
          color,
          dim ? 0.4 : 0.9,
        );
      }
    }
    this.packets = this.packets.filter((packet) => {
      const ends = this.ends(packet.arrow);
      const share = (time - packet.start) / packet.seconds;
      if (!ends || share >= 1) {
        this.lit.set(packet.arrow.to, time);
        return false;
      }
      const [ax, ay, bx, by] = ends;
      const color = colorOf(packet.arrow.part);
      // A head and a short tail behind it
      for (let k = 0; k < 4; k += 1) {
        const at = Math.max(0, share - k * 0.045);
        const eased = at * at * (3 - 2 * at);
        dots.disc(
          ax + (bx - ax) * eased,
          ay + (by - ay) * eased,
          4 - k * 0.8,
          color,
          1 - k * 0.24,
          3,
        );
      }
      return true;
    });
    for (const [id, at] of this.lit) {
      const box = this.boxes.get(id);
      const glow = Math.exp(-(time - at) * 3);
      if (!box || glow < 0.02) {
        this.lit.delete(id);
        continue;
      }
      const tile = this.tiles.find((each) => each.id === id);
      dots.frame(
        box.x - box.w / 2 - 3,
        box.y - box.h / 2 - 3,
        box.w + 6,
        box.h + 6,
        1.6,
        colorOf(tile?.part),
        glow,
        3,
      );
    }
  }
}
