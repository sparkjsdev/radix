// The panel's picture of a scenario: its trees, pagers, selectors and views as a
// diagram and each in words, and how a cut comes about
import type { SplatRenderer } from "@sparkjsdev/radix";
import type {
  LodPager,
  LodSelector,
  LodTreeHandle,
  RadRequests,
} from "@sparkjsdev/radix/addons/spark-lod";
import { SIDE_COLORS } from "./cameras.js";
import { card, count, el, list, rich, section, text } from "./panel.js";
import type { LodDemo } from "./scenarios.js";

// What a scenario made, as the page's context recorded it
export interface LodParts {
  pagers: { name: string; pager: LodPager }[];
  selectors: {
    name: string;
    selector: LodSelector;
    // onInvalidate calls since the page last asked, by tree
    invalidations: Map<string, number>;
  }[];
  trees: {
    name: string;
    handle: LodTreeHandle;
    selector: LodSelector;
    // Where its nodes and splats come from, in words
    from: string;
    requests?: () => Readonly<RadRequests>;
  }[];
  renderers: SplatRenderer[];
}

export const PART_COLORS = {
  tree: "#e8c468",
  pager: "#5fd0b5",
  selector: "#b79cff",
};

interface Box {
  title: string;
  sub: string;
  color: string;
  tip: string;
  to: Box[];
}

const NS = "http://www.w3.org/2000/svg";
const [WIDTH, HEIGHT, PITCH, TOP] = [84, 32, 40, 20];
const COLUMNS = ["trees", "pagers", "selectors", "views"];

const svg = (
  parent: Element,
  tag: string,
  attributes: Record<string, string | number>,
  content = "",
) => {
  const element = parent.appendChild(document.createElementNS(NS, tag));
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, String(value));
  }
  element.textContent = content;
  return element;
};

function diagram(parent: HTMLElement, parts: LodParts, demo: LodDemo) {
  const pagers = new Map<LodPager, Box>();
  const selectors = new Map<LodSelector, Box>();
  for (const { name, pager } of parts.pagers) {
    pagers.set(pager, {
      title: name,
      sub: `${pager.pages} pages`,
      color: PART_COLORS.pager,
      tip: "A LodPager: a GPU pool of pages, and which chunks of its streamed trees are in it. It sends the nodes of each chunk that lands to its selector's worker.",
      to: [],
    });
  }
  for (const { name, selector } of parts.selectors) {
    selectors.set(selector, {
      title: name,
      sub: "one worker",
      color: PART_COLORS.selector,
      tip: "A LodSelector: one worker that keeps the nodes of its trees and cuts them for each traverse call.",
      to: [],
    });
  }
  const trees = parts.trees.map(({ name, handle, selector }): Box => {
    const pager = handle.pager && pagers.get(handle.pager);
    if (pager && !pager.to.includes(selectors.get(selector)!)) {
      pager.to.push(selectors.get(selector)!);
    }
    return {
      title: name,
      sub: pager ? "streamed" : "whole",
      color: PART_COLORS.tree,
      tip: pager
        ? "A streamed tree: its chunks are loaded into a pager's pool as cuts want them."
        : "A whole tree: all of its splats are in GPU arrays of its own, and all of its nodes with the selector's worker.",
      to: [pager ?? selectors.get(selector)!],
    };
  });
  const views = demo.views.map((view): Box => {
    const box = {
      title: `view ${view.side}`,
      sub: view.key.replace(/^the /, ""),
      color: SIDE_COLORS[view.side],
      tip: `Camera ${view.side}'s cuts: traverse calls with this key, whose objects go to ${view.target}.`,
      to: [],
    };
    selectors.get(view.selector)!.to.push(box);
    return box;
  });

  const columns = [trees, [...pagers.values()], [...selectors.values()], views];
  const rows = Math.max(...columns.map((column) => column.length));
  const gap = (368 - WIDTH * columns.length) / (columns.length - 1);
  const at = new Map<Box, [number, number]>();
  columns.forEach((column, i) =>
    column.forEach((box, row) =>
      at.set(box, [i * (WIDTH + gap), TOP + row * PITCH]),
    ),
  );

  const root = svg(parent, "svg", {
    class: "diagram",
    viewBox: `0 0 368 ${TOP + rows * PITCH}`,
  });
  COLUMNS.forEach((name, i) =>
    svg(root, "text", { x: i * (WIDTH + gap), y: 10, class: "column" }, name),
  );
  for (const [box, [x, y]] of at) {
    for (const next of box.to) {
      const [x2, y2] = at.get(next)!;
      const [x1, middle] = [x + WIDTH, (x + WIDTH + x2) / 2];
      svg(root, "path", {
        d: `M${x1} ${y + HEIGHT / 2} C${middle} ${y + HEIGHT / 2} ${middle} ${y2 + HEIGHT / 2} ${x2} ${y2 + HEIGHT / 2}`,
        stroke: box.color,
      });
    }
  }
  for (const [box, [x, y]] of at) {
    const group = svg(root, "g", {});
    svg(group, "title", {}, box.tip);
    svg(group, "rect", {
      x,
      y,
      width: WIDTH,
      height: HEIGHT,
      rx: 4,
      stroke: box.color,
    });
    svg(group, "text", { x: x + 6, y: y + 13, fill: box.color }, box.title);
    svg(group, "text", { x: x + 6, y: y + 25, class: "sub" }, box.sub);
  }
}

const megabytes = (value: number) => `${Math.round(value)} MB`;

export function showSetup(panel: HTMLElement, parts: LodParts, demo: LodDemo) {
  const body = section(panel, "Setup: what this scenario is made of");
  diagram(body, parts, demo);
  text(
    body,
    "Arrows follow the data: a streamed tree's chunks go into a pager's pool, the pager gives their nodes to its selector's worker, a whole tree's nodes go there directly, and the selector's cuts go to views. Point at a box for what it is.",
    "help",
  );

  const words = el("div", "body");
  const details = el(
    "details",
    "inner",
    el("summary", "", "Each part in words"),
    words,
  );
  body.append(details);
  for (const { name, handle, from } of parts.trees) {
    const pager = parts.pagers.find((each) => each.pager === handle.pager);
    text(
      card(words, `Tree \`${name}\``, PART_COLORS.tree),
      pager
        ? `${from}. Streamed: ${count(handle.count)} nodes in ${handle.source?.chunks ?? "?"} chunks of 65,536, loaded into \`${pager.name}\` as cuts want them. Chunk 0 holds the root, and stays while a view shows the tree.`
        : `${from}. Whole: ${count(handle.count)} nodes, all with the selector's worker, and their splats in GPU arrays of the tree's own.`,
    );
  }
  for (const { name, pager } of parts.pagers) {
    const { sh, layout } = pager.format;
    text(
      card(words, `Pager \`${name}\``, PART_COLORS.pager),
      `A GPU pool of ${pager.pages} pages of 65,536 \`${layout}\` each, ${megabytes(pager.stats().megabytes)}, ${sh ? `with SH of degree ${sh.degree}` : "without SH"}. It keeps ${pager.reserve} slots free or coming free (\`reserve\`), has up to ${pager.window} chunks loading or decoded at once (\`window\`), and uploads up to ${pager.placeLimit} in one step (\`placeLimit\`).`,
    );
  }
  for (const { name, selector } of parts.selectors) {
    const held = parts.trees
      .filter((tree) => tree.selector === selector)
      .map((tree) => `\`${tree.name}\``);
    text(
      card(words, `Selector \`${name}\``, PART_COLORS.selector),
      `One worker that keeps the nodes of ${held.join(" and ")}. Each \`traverse\` call cuts the instances it is given from one camera and resolves to a new \`SplatObject\` per instance, which reads the tree's arrays, or a pool, through an index list of its own.`,
    );
  }
  for (const view of demo.views) {
    const selector = parts.selectors.find(
      (each) => each.selector === view.selector,
    );
    text(
      card(words, `View ${view.side}`, SIDE_COLORS[view.side]),
      `Camera ${view.side} is cut by \`${selector?.name}\` with ${view.key}. Each call's instances are ${view.instances}, and the objects go to \`${view.target}\`.`,
    );
  }
  text(
    card(words, "Drawing"),
    `${parts.renderers.length === 1 ? "One `SplatRenderer` draws" : `${parts.renderers.length} \`SplatRenderer\`s draw`} the objects. A cut's objects stay drawn until the next cut's replace them, and each then releases its index list and its claim on pages.`,
  );
}

const LOOP = [
  "Every frame the page asks `selector.isDirty(camera, instances, { shownBy })` for each view: is the view's key free, is its last cut on screen, and has the camera, a setting or a page of the pool changed since its last request?",
  "If so the page calls `selector.traverse(camera, instances, options)`. The call copies the camera's pose and lens and the instances' matrices, and goes to the selector's worker.",
  "The worker cuts. From each tree's root it replaces a node by its children while the node is larger on screen than min pixels and the budget holds. A node whose children are in a chunk that is not in the pool stays in the cut, and the cut notes that it wants that chunk.",
  "The reply is one index list per instance. On the main thread the selector uploads each list and makes a `SplatObject` that reads the tree's arrays, or the pool, through it. The page puts the objects into a `SplatCollection`, and they are drawn.",
  "Each object carries a claim: the chunks its cut read and the ones it wanted, with a priority each. The pager ranks every chunk by the live claims, loads the highest ones that are missing, and retires the lowest ones when the pool is full.",
  "When a chunk lands or is retired, the objects whose cuts wanted it or read it turn stale, `isDirty` is true again, and the next cut uses the pool as it is then.",
  "When a new cut's objects replace the old ones in the collection, Radix releases the old ones once nothing draws or sorts them: their index lists are reused and their claims end.",
];

const TERMS = [
  "`tree`: the input splats as leaves and, above them, merged splats that each stand for the group below. Every node is one splat.",
  "`cut`: the nodes chosen for one camera. Every leaf is covered by exactly one of them, so the cut draws the whole scene once, coarsely where little is seen.",
  "`instance`: a tree with a matrix and a `detail` factor. One tree may be placed many times.",
  "`key`: a viewpoint of a selector. A key has one request outstanding at a time, and its last request is what `isDirty` compares with.",
  "`chunk`: 65,536 consecutive nodes of a streamed tree, which is the unit that is fetched. Chunk 0 holds the root.",
  "`page`, `slot`: room for one chunk in a pager's pool on the GPU.",
  "`claim`: what one object of a cut asks of the pool, for as long as the object lives.",
  "`stale`: said of an object whose cut would come out differently now.",
  "`release`: the callback of a `SplatObject` that Radix calls once nothing draws or sorts it.",
];

export function showLoop(panel: HTMLElement) {
  const body = section(
    panel,
    "How it works: a cut step by step, and the terms",
    false,
  );
  body.append(
    el("ol", "", ...LOOP.map((step) => el("li", "", ...rich(step)))),
    el("h4", "", "Terms"),
  );
  list(body, TERMS);
}
