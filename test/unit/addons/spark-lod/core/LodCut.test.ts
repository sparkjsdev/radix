import { expect, test } from "vitest";
import { ArrayData, Splats } from "@sparkjsdev/radix/core";
import {
  LodCut,
  LodNodes,
  LodTree,
  type LodCutTree,
  type LodFoveation,
} from "@sparkjsdev/radix/addons/spark-lod/core";
import { rng, treeSource } from "../helpers.js";

const CHUNK = 65536;
const NO_FOVEATION = { coneFoveate: 1 };

function treeOf(count: number, seed = 1) {
  return testTree(treeSource(count, { seed }));
}

function testTree(source: ArrayData) {
  const { count } = source;
  const nodes = LodNodes.from(source);
  const words = nodes.bundles.lodNodes.channels.node.data.subarray(
    0,
    count * 5,
  );
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const sizes = Float64Array.from({ length: count }, (_, i) =>
    LodNodes.nodeSize(nodes, i),
  );
  return { count, words, floats, sizes };
}
type TestTree = ReturnType<typeof treeOf>;

// A root with 3,000 children, then 4, 4 and 2 children a node, level by level
// in file order, every node large enough to be refined: a run of siblings
// longer than the run stack starts with, and runs that wait past its start
function wideTree() {
  const fans = [3000, 4, 4, 2];
  const levels = [1];
  for (const fan of fans) {
    levels.push(levels.at(-1)! * fan);
  }
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT, lodTree: LodTree.BUNDLE },
    count: levels.reduce((a, b) => a + b, 0),
  });
  const tree = data.bundles.lodTree.channels.node.data;
  const random = rng(11);
  let node = 0;
  let next = 0;
  for (const [level, width] of levels.entries()) {
    next += width;
    const fan = fans[level] ?? 0;
    for (let i = 0; i < width; i += 1, node += 1) {
      tree[node * 2] = fan;
      tree[node * 2 + 1] = fan > 0 ? next + i * fan : 0;
      const s = Splats.makeExtSplat();
      s.center = {
        x: random() * 8 - 4,
        y: random() * 8 - 4,
        z: random() * 8 - 4,
      };
      const scale = 4 / 2 ** level;
      s.scales = { x: scale, y: scale, z: scale };
      s.opacity = 1;
      Splats.encodeExt(data.bundles.extSplats, node, s);
    }
  }
  return testTree(data);
}

const whole = (tree: TestTree, view: Partial<LodCutTree> = {}): LodCutTree => ({
  chunks: [tree.words],
  origin: [3, 1, 12],
  facing: [0, 0, -1],
  scale: 300,
  ...view,
});

// The same tree in chunks of 65,536 nodes, in the slots given (-1 for a chunk that is not resident)
function chunked(
  tree: TestTree,
  slots: number[],
  view: Partial<LodCutTree> = {},
): LodCutTree {
  return {
    ...whole(tree, view),
    chunks: slots.map((slot, c) =>
      slot < 0
        ? undefined
        : tree.words.subarray(c * CHUNK * 5, (c + 1) * CHUNK * 5),
    ),
    slots: Int32Array.from(slots),
  };
}

const factorOf = (foveation: Partial<LodFoveation>, cos: number) =>
  LodCut.foveationFactor(foveation, cos);

// A node's error, as the cut defines it
function errorOf(tree: TestTree, view: LodCutTree, node: number) {
  const [x, y, z] = [0, 1, 2].map(
    (k) => tree.floats[node * 5 + k] - view.origin[k],
  );
  const d = Math.sqrt(Math.max(x * x + y * y + z * z, 1e-12));
  const cos =
    (view.facing[0] * x + view.facing[1] * y + view.facing[2] * z) / d;
  return (
    view.scale *
    tree.sizes[node] *
    (view.ortho ? 1 : factorOf(view.foveation ?? {}, cos) / d)
  );
}

// The cut without a budget, node by node: every node above an error of 1 is
// refined while its children's chunks are resident
function reference(tree: TestTree, view: LodCutTree) {
  const selected: number[] = [];
  const priorities = new Float64Array(view.chunks.length);
  const resident = (node: number) =>
    !view.slots || view.chunks[Math.floor(node / CHUNK)] !== undefined;
  if (!resident(0)) {
    return { selected, priorities };
  }
  const visit = (node: number, priority: number) => {
    const children = tree.words[node * 5 + 3] & 0xffff;
    const first = tree.words[node * 5 + 4];
    if (children === 0 || !(priority > 1)) {
      selected.push(node);
      return;
    }
    let all = true;
    for (
      let c = Math.floor(first / CHUNK);
      c <= Math.floor((first + children - 1) / CHUNK);
      c += 1
    ) {
      if (view.slots) {
        priorities[c] = Math.max(priorities[c], priority);
      }
      all &&= resident(c * CHUNK);
    }
    if (!all) {
      selected.push(node);
      return;
    }
    for (let child = first; child < first + children; child += 1) {
      visit(child, Math.min(errorOf(tree, view, child), priority));
    }
  };
  const root = errorOf(tree, view, 0);
  if (view.slots) {
    priorities[0] = Math.max(root, 1e-30);
  }
  visit(0, root);
  return { selected, priorities };
}

const sorted = (values: Iterable<number>) => [...values].sort((a, b) => a - b);

// A list of a chunked tree back as nodes
const nodesOf = (list: Uint32Array, slots: ArrayLike<number>) =>
  Array.from(list, (position) => {
    const chunk = Array.prototype.indexOf.call(
      slots,
      Math.floor(position / CHUNK),
    );
    return chunk * CHUNK + (position % CHUNK);
  });

// What the budget's order must hold of a cut, given its selected nodes: the
// lowest priority among the nodes that were refined, and the highest among
// the selected nodes that could still be refined. A node's priority is its
// error, never above its parent's. A node whose children's chunks are not all
// resident could not be refined, whatever the budget.
function orderOf(tree: TestTree, view: LodCutTree, selected: number[]) {
  const chosen = new Set(selected);
  let refined = Infinity;
  let waiting = 0;
  const visit = (node: number, priority: number) => {
    const children = tree.words[node * 5 + 3] & 0xffff;
    const first = tree.words[node * 5 + 4];
    if (chosen.has(node)) {
      let resident = true;
      for (
        let c = Math.floor(first / CHUNK);
        children > 0 && c <= Math.floor((first + children - 1) / CHUNK);
        c += 1
      ) {
        resident &&= !view.slots || view.chunks[c] !== undefined;
      }
      if (children > 0 && resident && errorOf(tree, view, node) > 1) {
        waiting = Math.max(waiting, priority);
      }
      return;
    }
    refined = Math.min(refined, priority);
    for (let child = first; child < first + children; child += 1) {
      visit(child, Math.min(errorOf(tree, view, child), priority));
    }
  };
  visit(0, errorOf(tree, view, 0));
  return { refined, waiting };
}

// Whether the selected nodes cross every path from the root to a leaf once
function isCut(tree: TestTree, selected: number[]) {
  const chosen = new Uint8Array(tree.count);
  selected.forEach((node) => (chosen[node] += 1));
  const visit = (node: number, above: number): string | undefined => {
    const crossed = above + chosen[node];
    const children = tree.words[node * 5 + 3] & 0xffff;
    const first = tree.words[node * 5 + 4];
    if (children === 0) {
      return crossed === 1
        ? undefined
        : `leaf ${node} is crossed ${crossed} times`;
    }
    for (let child = first; child < first + children; child += 1) {
      const problem = visit(child, crossed);
      if (problem) {
        return problem;
      }
    }
    return undefined;
  };
  return visit(0, 0);
}

test("LodCut without a budget selects what a node-by-node traversal selects, whole and chunked", () => {
  const tree = treeOf(200000, 3);
  const cut = new LodCut();
  for (const foveation of [NO_FOVEATION, {}, { coneFov0: 30, coneFov: 300 }]) {
    for (const origin of [
      [3, 1, 12],
      [0.2, -0.1, 0.4],
      [40, 30, -25],
    ] as const) {
      const view = whole(tree, { origin, foveation });
      const expected = reference(tree, view);
      expect(expected.selected.length).toBeGreaterThan(1);
      const { lists, selected, bound } = cut.select([view]);
      expect(bound).toBe(false);
      expect(selected).toBe(expected.selected.length);
      expect(sorted(lists[0].indices)).toEqual(sorted(expected.selected));
      expect(lists[0].priorities).toBeUndefined();
      expect(isCut(tree, [...lists[0].indices])).toBeUndefined();

      // Every chunk resident, in slots of another order: the same nodes
      const slots = [2, 0, 3, 1];
      const paged = chunked(tree, slots, { origin, foveation });
      const pagedCut = cut.select([paged]).lists[0];
      expect(sorted(nodesOf(pagedCut.indices, slots))).toEqual(
        sorted(expected.selected),
      );
      const { priorities } = reference(tree, paged);
      expect([...pagedCut.priorities!]).toEqual(
        [...priorities].map((p) => Math.fround(p)),
      );
      expect([...pagedCut.reads!]).toEqual(
        slots.map((_, c) =>
          expected.selected.some((node) => Math.floor(node / CHUNK) === c)
            ? 1
            : 0,
        ),
      );
    }
  }
});

test("LodCut's run stack grows with its priorities: a whole tree with a 3,000-child node, then a chunked one", () => {
  const tree = wideTree();
  const slots = [1, 2, 0];
  for (const foveation of [NO_FOVEATION, {}]) {
    const cut = new LodCut();
    const views = [
      whole(tree, { foveation }),
      chunked(tree, slots, { foveation }),
    ];
    const expected = reference(tree, views[1]);
    // Every node is refined, so the cut is the leaves
    expect(expected.selected.length).toBe(96000);
    const { lists } = cut.select(views);
    expect(sorted(lists[0].indices)).toEqual(sorted(expected.selected));
    expect(sorted(nodesOf(lists[1].indices, slots))).toEqual(
      sorted(expected.selected),
    );
    expect([...lists[1].priorities!]).toEqual(
      [...expected.priorities].map((p) => Math.fround(p)),
    );
    // The last chunk holds only leaves of the root's later children
    expect(lists[1].priorities![2]).toBeGreaterThan(1);
  }
});

test("LodCut over a chunked tree with chunks missing: their parents stay, and the chunks get their priority", () => {
  const tree = treeOf(200000, 5);
  const cut = new LodCut();
  for (const slots of [
    [0, -1, -1, -1],
    [5, 2, -1, 7],
    [1, -1, 0, -1],
  ]) {
    const view = chunked(tree, slots, { scale: 800 });
    const expected = reference(tree, view);
    const { lists } = cut.select([view]);
    const list = lists[0];
    expect(list.rootless).toBe(false);
    expect(sorted(nodesOf(list.indices, slots))).toEqual(
      sorted(expected.selected),
    );
    expect(isCut(tree, nodesOf(list.indices, slots))).toBeUndefined();
    expect([...list.priorities!]).toEqual(
      [...expected.priorities].map((p) => Math.fround(p)),
    );
    slots.forEach((slot, c) => {
      if (slot < 0) {
        expect(list.reads![c], `chunk ${c} is not read`).toBe(0);
        expect(list.priorities![c], `chunk ${c} is wanted`).toBeGreaterThan(1);
      }
    });
    // Priorities never rise down a tree: no chunk above the root's
    expect(Math.max(...list.priorities!)).toBe(list.priorities![0]);
  }

  // Without its root a tree selects nothing
  const rootless = cut.select([chunked(tree, [-1, 3, 2, 1])]).lists[0];
  expect(rootless.rootless).toBe(true);
  expect(rootless.indices.length).toBe(0);
  expect(Math.max(...rootless.reads!)).toBe(0);
});

test("LodCut under a budget refines the largest nodes first, over every tree given", () => {
  const a = treeOf(120000, 7);
  const b = treeOf(40000, 8);
  const cut = new LodCut();
  const views = [
    whole(a, { foveation: NO_FOVEATION }),
    whole(b, { origin: [1, 0, 2], foveation: NO_FOVEATION }),
    chunked(a, [1, 0], { origin: [-6, 2, 3], foveation: NO_FOVEATION }),
    // One chunk of two is missing: the nodes whose children it holds stay
    chunked(a, [2, -1], { origin: [2, -3, 5] }),
  ];
  const trees = [a, b, a, a];
  const free = cut.select(views);
  expect(free.bound).toBe(false);
  const total = free.selected;
  expect(total).toBeGreaterThan(20000);

  for (const budget of [3, 50, 5000, Math.floor(total / 2), total - 1]) {
    for (const bound of [false, true]) {
      const {
        lists,
        selected,
        bound: hit,
      } = cut.select(views, {
        budget,
        bound,
      });
      expect(hit, `budget ${budget}`).toBe(true);
      expect(selected).toBeLessThanOrEqual(Math.max(budget, views.length));
      // A node has at most 5 children here, so the budget is nearly used
      expect(selected).toBeGreaterThanOrEqual(
        Math.max(views.length, budget - 5),
      );
      const nodes = lists.map((list, i) =>
        views[i].slots
          ? nodesOf(list.indices, views[i].slots!)
          : [...list.indices],
      );
      nodes.forEach((list, i) =>
        expect(isCut(trees[i], list), `tree ${i}`).toBeUndefined(),
      );
      // Every node that was refined has a priority at least that of every
      // selected node that could still be refined, within a bucket of the
      // queue: an eighth of an octave, at most 9 / 8
      const orders = nodes.map((list, i) => orderOf(trees[i], views[i], list));
      const refined = Math.min(...orders.map((order) => order.refined));
      const waiting = Math.max(...orders.map((order) => order.waiting));
      expect(waiting, `budget ${budget}`).toBeGreaterThan(1);
      expect(refined * (9 / 8) * (1 + 1e-6)).toBeGreaterThanOrEqual(waiting);
      // The missing chunk is read by no list, and wanted
      const missing = lists[3];
      expect(missing.reads![1]).toBe(0);
      expect(
        nodes[3].every((node) => node < CHUNK),
        "no node of the missing chunk",
      ).toBe(true);
      // The hint only saves the linear pass: the same lists and priorities
      if (bound) {
        const unhinted = cut.select(views, { budget });
        unhinted.lists.forEach((list, i) => {
          expect(list.indices, `tree ${i}`).toEqualValues(lists[i].indices);
          expect(list.priorities ?? [], `tree ${i}`).toEqualValues(
            lists[i].priorities ?? [],
          );
        });
      }
    }
  }

  // A budget the cut fits in, with room for the children of a node left for
  // the missing chunk: the same as none, with either hint
  for (const bound of [false, true]) {
    const {
      lists,
      selected,
      bound: hit,
    } = cut.select(views, {
      budget: total + 5,
      bound,
    });
    expect(hit).toBe(false);
    expect(selected).toBe(total);
    lists.forEach((list, i) =>
      expect(sorted(list.indices)).toEqual(
        sorted(cut.select(views).lists[i].indices),
      ),
    );
  }
  // One node per tree at least
  expect(cut.select(views, { budget: 1 }).selected).toBe(4);
});

test("LodCut counts every root before it refines a tree, so a cut never passes its budget, with either hint", () => {
  const tree = treeOf(30000, 19);
  const cut = new LodCut();
  // The second instance is too far to refine: its root alone
  const views = [
    whole(tree, { foveation: NO_FOVEATION }),
    whole(tree, { foveation: NO_FOVEATION, scale: 1e-6 }),
  ];
  const free = cut.select(views);
  expect(free.lists[1].indices).toHaveLength(1);
  // What the first tree takes when nothing limits it, with no room for the other's root
  const budget = free.selected - 1;
  for (const bound of [false, true]) {
    const {
      selected,
      bound: hit,
      lists,
    } = cut.select(views, { budget, bound });
    expect(selected, `bound ${bound}`).toBeLessThanOrEqual(budget);
    expect(hit, `bound ${bound}`).toBe(true);
    expect(lists[1].indices).toHaveLength(1);
  }
});

test("LodCut refines a node by its own error, whatever its parent's priority rounds to", () => {
  // A root with one child that has two leaves. Seen from beside the child,
  // the root's error is barely above 1 and the child's far above it.
  const data = new ArrayData({
    bundles: { extSplats: Splats.EXT, lodTree: LodTree.BUNDLE },
    count: 4,
  });
  data.bundles.lodTree.channels.node.data.set([1, 1, 2, 2, 0, 0, 0, 0]);
  const s = Splats.makeExtSplat();
  const nodes: [number, number][] = [
    [0, 4],
    [10, 2],
    [10, 1],
    [10.5, 1],
  ];
  nodes.forEach(([x, scale], i) => {
    s.center = { x, y: 0, z: 0 };
    s.scales = { x: scale, y: scale, z: scale };
    s.opacity = 1;
    Splats.encodeExt(data.bundles.extSplats, i, s);
  });
  const tree = testTree(data);
  const view = (scale: number) =>
    whole(tree, { origin: [10, 0, 0.5], foveation: NO_FOVEATION, scale });
  // The scale at which the root's error is the smallest number above 1
  let scale = 1 / errorOf(tree, view(1), 0);
  while (!(errorOf(tree, view(scale), 0) > 1)) {
    scale *= 1 + 2 ** -52;
  }
  const root = errorOf(tree, view(scale), 0);
  expect(root).toBeGreaterThan(1);
  expect(Math.fround(root), "as the queue stores it").toBe(1);
  expect(errorOf(tree, view(scale), 1)).toBeGreaterThan(2);

  const cut = new LodCut();
  const linear = sorted(cut.select([view(scale)]).lists[0].indices);
  expect(linear).toEqual([2, 3]);
  // The same cut from the queue, which a bound hint goes to at once
  expect(
    sorted(
      cut.select([view(scale)], { budget: 100, bound: true }).lists[0].indices,
    ),
  ).toEqual(linear);
});

test("LodCut with a viewpoint that is not a number, as from a matrix without an inverse: the root alone, which holds its chunk", () => {
  const tree = treeOf(70000, 23);
  const cut = new LodCut();
  const slots = [3, 1];
  for (const bound of [false, true]) {
    const { lists, selected } = cut.select(
      [chunked(tree, slots, { origin: [NaN, NaN, NaN] })],
      { budget: 1000, bound },
    );
    expect(selected).toBe(1);
    expect(nodesOf(lists[0].indices, slots)).toEqual([0]);
    expect(lists[0].reads![0]).toBe(1);
    // A chunk without a priority above 0 would be left out of the list's claim
    expect(lists[0].priorities![0]).toBeGreaterThan(0);
  }
});

test("LodCut lets go of the trees' nodes after a select, so a tree removed since is not kept", () => {
  const tree = treeOf(70000, 29);
  const cut = new LodCut();
  const { lists } = cut.select([whole(tree), chunked(tree, [1, 0])]);
  expect(lists[0].indices.length).toBeGreaterThan(1);
  const { states } = cut as unknown as {
    states: { words: unknown[]; floats: unknown[]; slots?: unknown }[];
  };
  expect(
    states.map(({ words, floats, slots }) => [
      words.length,
      floats.length,
      slots,
    ]),
  ).toEqual([
    [0, 0, undefined],
    [0, 0, undefined],
  ]);
  // The lists are the cut's own, and the next select finds the trees again
  const again = cut.select([whole(tree), chunked(tree, [1, 0])]);
  expect(again.lists[1].indices.length).toBe(lists[1].indices.length);
});

test("LodCut foveation: 1 within coneFov0, linear in the cosine to coneFoveate at coneFov, and the same behind", () => {
  const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180);
  expect(LodCut.DEFAULT_FOVEATION).toEqual({
    coneFov0: 90,
    coneFov: 120,
    coneFoveate: 0.4,
  });
  expect(factorOf({}, 1)).toBe(1);
  expect(factorOf({}, cos(44))).toBe(1);
  expect(factorOf({}, cos(60))).toBeCloseTo(0.4, 6);
  expect(factorOf({}, cos(90))).toBe(0.4);
  expect(factorOf({}, -1)).toBe(0.4);
  const mid = (cos(45) + cos(60)) / 2;
  expect(factorOf({}, mid)).toBeCloseTo(0.7, 6);
  // A cone may reach behind the viewer
  expect(
    factorOf({ coneFov0: 0, coneFov: 360, coneFoveate: 0 }, 0),
  ).toBeCloseTo(0.5, 6);
  expect(factorOf({ coneFov0: 0, coneFov: 360, coneFoveate: 0 }, -1)).toBe(0);
  expect(factorOf({ coneFoveate: 1 }, -1)).toBe(1);
  // A cone inside coneFov0 is a step
  expect(factorOf({ coneFov0: 90, coneFov: 60 }, cos(46))).toBe(0.4);

  // Fewer nodes off the view direction, and none more than without foveation
  const tree = treeOf(100000, 11);
  const cut = new LodCut();
  const count = (view: Partial<LodCutTree>) =>
    cut.select([whole(tree, { origin: [0, 0, 0.5], ...view })]).selected;
  const full = count({ foveation: NO_FOVEATION });
  const ahead = count({ facing: [0, 0, -1] });
  const away = count({ facing: [0, 0, 1] });
  expect(ahead).toBeLessThan(full);
  expect(count({ foveation: { coneFov0: 360 } })).toBe(full);
  expect(count({ facing: [0, 0, 1], foveation: NO_FOVEATION })).toBe(full);
  expect(away).not.toBe(ahead);
  // An instance's foveation is over the call's
  expect(
    cut.select(
      [whole(tree, { origin: [0, 0, 0.5], foveation: NO_FOVEATION })],
      { foveation: { coneFoveate: 0.1 } },
    ).selected,
  ).toBe(full);
});

test("LodCut scale: more detail the closer and the larger the scale; an orthographic view ignores distance", () => {
  const tree = treeOf(100000, 13);
  const cut = new LodCut();
  const count = (view: Partial<LodCutTree>) =>
    cut.select([whole(tree, { foveation: NO_FOVEATION, ...view })]).selected;
  expect(count({ scale: 600 })).toBeGreaterThan(count({ scale: 300 }));
  expect(count({ origin: [0, 0, 6] })).toBeGreaterThan(
    count({ origin: [0, 0, 60] }),
  );
  expect(count({ scale: 1e-6 })).toBe(1);
  expect(count({ ortho: true, scale: 20, origin: [0, 0, 6] })).toBe(
    count({ ortho: true, scale: 20, origin: [0, 0, 600] }),
  );
  const view = whole(tree, { ortho: true, scale: 20 });
  expect(sorted(cut.select([view]).lists[0].indices)).toEqual(
    sorted(reference(tree, view).selected),
  );
  // Nor has it any foveation, which would be by an angle that the picture does
  // not show: moving back, aside or turning changes nothing, whole or chunked
  const foveation = { coneFov0: 20, coneFov: 60, coneFoveate: 0.1 };
  const flat = count({ ortho: true, scale: 20 });
  const moved: Partial<LodCutTree>[] = [
    { origin: [0, 0, 6] },
    { origin: [0, 0, 600] },
    { origin: [25, 3, 6] },
    { facing: [1, 0, 0] },
  ];
  for (const each of moved) {
    const seen = { ortho: true, scale: 20, foveation, ...each };
    expect(count(seen)).toBe(flat);
    const paged = chunked(tree, [1, 0], seen);
    expect(cut.select([paged]).selected).toBe(flat);
    // Under a budget too, where the largest nodes come first
    expect(
      sorted(cut.select([paged], { budget: 400 }).lists[0].indices),
    ).toEqual(
      sorted(
        cut.select([chunked(tree, [1, 0], { ortho: true, scale: 20 })], {
          budget: 400,
        }).lists[0].indices,
      ),
    );
  }
  // A perspective camera at the same place has it
  expect(count({ foveation, origin: [0, 0, 6] })).toBeLessThan(
    count({ origin: [0, 0, 6] }),
  );
  // 1 pixel at a 60 degree lens 1000 pixels high
  expect(LodCut.scaleFor(1, 60, 1000)).toBeCloseTo(
    1000 / (2 * Math.tan(Math.PI / 6)),
    6,
  );
  expect(LodCut.scaleFor(2, 60, 1000, 4)).toBeCloseTo(
    2 * LodCut.scaleFor(1, 60, 1000),
    6,
  );
});

test("LodCut keeps its buffers: lists of one select are replaced by the next, and many instances share a tree", () => {
  const tree = treeOf(30000, 17);
  const cut = new LodCut();
  const random = rng(5);
  const views = Array.from({ length: 100 }, () =>
    whole(tree, {
      origin: [random() * 40 - 20, random() * 10, random() * 40 - 20],
    }),
  );
  const first = cut.select(views);
  const counts = first.lists.map((list) => list.indices.length);
  const copies = first.lists.map((list) => list.indices.slice());
  const second = cut.select(views);
  expect(second.lists.map((list) => list.indices.length)).toEqual(counts);
  second.lists.forEach((list, i) => expect(list.indices).toEqual(copies[i]));
  expect(new Set(counts).size).toBeGreaterThan(50);
  // A shorter call reuses the first lists' buffers
  const one = cut.select(views.slice(3, 4));
  expect(one.lists.length).toBe(1);
  expect(one.lists[0].indices).toEqual(copies[3]);
});
