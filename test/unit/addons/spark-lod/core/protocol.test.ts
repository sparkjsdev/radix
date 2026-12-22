import { expect, inject, test } from "vitest";
import { LodPageTable } from "../../../../../addons/spark-lod/core/LodPageTable.js";
import type {
  LodPageEffect,
  LodPageTableOptions,
} from "../../../../../addons/spark-lod/core/LodPageTable.js";
import { LodQueue } from "../../../../../addons/spark-lod/core/LodQueue.js";
import { explore, fuzz, type Bounds, type FuzzBounds } from "./protocol.js";
import { World, type View } from "./world.js";

declare module "vitest" {
  export interface ProvidedContext {
    lodProtocol: string;
  }
}

// LOD_PROTOCOL=long npm test -- protocol: larger bounds, and longer random runs
const mode = inject("lodProtocol");
const LONG = mode === "long";
// The long run, and LOD_PROTOCOL=counts, print each case's states and transitions
const COUNTS = LONG || mode === "counts";

// Chunk 1 and chunk 2 are the root's children: each view wants one of them more
const VIEWS = [
  [9, 5, 0],
  [9, 0, 5],
];

const OVERDUE_VIEWS = [VIEWS[0], [9, 0, 8]];

// One tree of 3 chunks in 3 slots with 1 in reserve, so its two children
// compete for one slot; 2 viewpoints; up to 3 live lists
const ONE: Bounds = {
  slots: 3,
  reserve: 1,
  trees: 1,
  chunks: 3,
  keys: ["a", "b"],
  views: VIEWS,
  lists: 3,
};
// Two trees in 4 slots: their roots, and one slot for four chunks
const TWO: Bounds = { ...ONE, slots: 4, trees: 2, lists: 2 };

const CASES: [string, Bounds][] = [
  ["one tree, two viewpoints", { ...ONE, lists: 2 }],
  ["one viewpoint, three live lists", { ...ONE, keys: ["a"] }],
  [
    "a load that fails, an aborted load that still ends",
    { ...ONE, keys: ["a"], lists: 2, failures: 1, ghosts: 1 },
  ],
  [
    "a load that fails for good, one that is tried again, an aborted load that still ends",
    { ...ONE, keys: ["a"], lists: 2, finals: 1, failures: 1, ghosts: 1 },
  ],
  ["two trees, two viewpoints", TWO],
  [
    "a tree removed, and one added later",
    { ...ONE, keys: ["a"], lists: 2, removals: 1, additions: 1 },
  ],
  [
    "the selector disposed, and a request that queues",
    { ...ONE, keys: ["a"], lists: 2, disposals: 1, queued: 1 },
  ],
  [
    "a view of both children",
    { ...ONE, keys: ["a"], views: [...VIEWS, [9, 5, 4]] },
  ],
  // The second view outranks the first by more than the hysteresis, so a
  // chunk is retired under a list, which makes it overdue if it is not released in time
  [
    "a view that outranks another, and lists whose chunks become overdue",
    {
      ...ONE,
      keys: ["a"],
      lists: 2,
      views: OVERDUE_VIEWS,
      overdueAfterMs: 2000,
    },
  ],
  // Room for one root and one chunk below it, so a tree that is left out gives its root up
  [
    "two trees, of which a view asks for one or both",
    { ...TWO, slots: 3, keys: ["a"], subsets: true },
  ],
];
// Minutes: more of each at once
const LONG_CASES: [string, Bounds][] = [
  ["two viewpoints, three live lists", ONE],
  [
    "three live lists, a failure, an aborted load that still ends",
    { ...ONE, keys: ["a"], failures: 1, ghosts: 1 },
  ],
  [
    "two failures, two aborted loads that still end",
    { ...ONE, keys: ["a"], failures: 2, ghosts: 2 },
  ],
  [
    "two viewpoints, a load that fails for good, an aborted load that still ends",
    { ...ONE, lists: 2, finals: 1, ghosts: 1 },
  ],
  [
    "a load that fails for good, a tree removed and one added, the selector disposed",
    {
      ...ONE,
      keys: ["a"],
      lists: 2,
      finals: 1,
      removals: 1,
      additions: 1,
      disposals: 1,
    },
  ],
  [
    "two trees, two loads that fail for good",
    { ...TWO, keys: ["a"], finals: 2 },
  ],
  ["two trees, three live lists", { ...TWO, keys: ["a"], lists: 3 }],
  [
    "two viewpoints, a tree removed and one added",
    { ...ONE, lists: 2, removals: 1, additions: 1 },
  ],
  [
    "two viewpoints, the selector disposed, a request that queues",
    { ...ONE, lists: 2, disposals: 1, queued: 1 },
  ],
  [
    "two viewpoints, a failure, an aborted load, the selector disposed",
    { ...ONE, failures: 1, ghosts: 1, disposals: 1, lists: 2 },
  ],
  [
    "two viewpoints, one outranking the other, and lists whose chunks become overdue",
    { ...ONE, lists: 2, views: OVERDUE_VIEWS, overdueAfterMs: 2000 },
  ],
  [
    "two viewpoints, two trees, of which each asks for one or both",
    { ...TWO, slots: 3, subsets: true },
  ],
  [
    "two trees of which a view asks for one or both, a failure, a request that queues",
    {
      ...TWO,
      slots: 3,
      keys: ["a"],
      subsets: true,
      failures: 1,
      queued: 1,
    },
  ],
  [
    "three live lists whose chunks become overdue, a failure",
    {
      ...ONE,
      keys: ["a"],
      views: OVERDUE_VIEWS,
      overdueAfterMs: 2000,
      failures: 1,
    },
  ],
];

const report = ({ problem, trace }: { problem?: string; trace?: string[] }) =>
  problem && `${problem}\n  after: ${trace?.join(" > ")}`;

test.for(LONG ? [...CASES, ...LONG_CASES] : CASES)(
  "protocol: every order of events keeps the invariants and can come to rest: %s",
  { timeout: LONG ? 3_600_000 : 120_000 },
  ([name, bounds]) => {
    const start = performance.now();
    const result = explore(bounds);
    if (COUNTS) {
      console.log(
        `${name}: ${result.states} states, ${result.transitions} transitions, depth ${result.depth}, ${Math.round(performance.now() - start)} ms`,
      );
    }
    expect(report(result)).toBeUndefined();
    // The bounds are large enough to page: thousands of states
    expect(result.states).toBeGreaterThan(1000);
  },
);

// One rule broken each. The checker must find every one of them.
class ReusedBeforeTheWorkerAnswers extends LodPageTable {
  protected released() {
    return true;
  }
}
class HoldsDroppedEarly extends LodPageTable {
  protected holds() {
    return 0;
  }
}
class NoTokenCheck extends LodPageTable {
  protected current() {
    return true;
  }
}
class ToldBeforeUpload extends LodPageTable {
  protected placing(tree: number, chunk: number, slot: number) {
    return [
      { type: "tell", tree, chunk, slot },
      { type: "upload", tree, chunk, slot },
    ] satisfies LodPageEffect[];
  }
}
class NeverOverdue extends LodPageTable {
  protected isOverdue() {
    return false;
  }
}
class LoadsWhatFailedForGood extends LodPageTable {
  protected loads() {
    return true;
  }
}
class KeepsEveryRoot extends LodPageTable {
  protected wantsRoot() {
    return true;
  }
}
class HidesWhatIsOverdue extends LodPageTable {
  protected fits(_page: object, room: boolean) {
    return room;
  }
}
class NeverBusy extends LodQueue {
  isBusy() {
    return false;
  }
}

const broken: [string, Partial<Bounds>, RegExp][] = [
  [
    "a slot reused before the worker acknowledges",
    {
      makeTable: (options: LodPageTableOptions) =>
        new ReusedBeforeTheWorkerAnswers(options),
    },
    /is written while object|reads \d+:\d+ at slot|which is absent/,
  ],
  [
    "holds dropped while a list still reads",
    {
      makeTable: (options: LodPageTableOptions) =>
        new HoldsDroppedEarly(options),
    },
    /lists|is written while object|reads \d+:\d+ at slot/,
  ],
  [
    "results applied whatever their token",
    {
      makeTable: (options: LodPageTableOptions) => new NoTokenCheck(options),
    },
    /./,
  ],
  [
    "the worker told of a chunk before its upload",
    {
      makeTable: (options: LodPageTableOptions) =>
        new ToldBeforeUpload(options),
    },
    /before its upload/,
  ],
  [
    "a key that is never busy",
    { makeQueue: () => new NeverBusy() },
    /without asking to queue/,
  ],
  [
    "a chunk loaded again after it failed for good",
    {
      makeTable: (options: LodPageTableOptions) =>
        new LoadsWhatFailedForGood(options),
      finals: 1,
    },
    /failed for good/,
  ],
  [
    "the root of a tree that nothing shows kept from one that is shown",
    {
      ...TWO,
      slots: 2,
      keys: ["a"],
      subsets: true,
      makeTable: (options: LodPageTableOptions) => new KeepsEveryRoot(options),
    },
    /has no root, while \d+:0, which nothing shows/,
  ],
  [
    "a chunk hidden in the slot it holds, with nothing above it missing",
    {
      keys: ["a"],
      lists: 2,
      views: OVERDUE_VIEWS,
      overdueAfterMs: 2000,
      makeTable: (options: LodPageTableOptions) =>
        new HidesWhatIsOverdue(options),
    },
    /is hidden in the slot it holds/,
  ],
];

test.for(broken)("protocol: the checker finds %s", ([, change, expected]) => {
  const result = explore({ ...ONE, failures: 1, ghosts: 1, ...change });
  expect(result.problem).toMatch(expected);
});

// A tree of 15 chunks, chunk c's children 2c + 1 and 2c + 2. One view wants
// the left half, and is cut until its chunks are resident, then never again:
// its list goes on reading them. The other wants the right half three times
// as much, and is drawn: it cuts again as chunks arrive, and each new list
// takes the place of the last.
const LEFT = [9, 5, 0, 4, 4, 0, 0, 3, 3, 3, 3, 0, 0, 0, 0];
const RIGHT = [27, 0, 15, 0, 0, 12, 11, 0, 0, 0, 0, 9, 9, 8, 8];
const RIGHT_TURNED = [27, 0, 15, 0, 0, 6, 12, 0, 0, 0, 0, 4, 4, 9, 9];

// Cuts a key's view again and again, as a loop that draws it does, with every
// load succeeding, until nothing changes and no timer is left
function draw(world: World, key: string, view: View, tree: number) {
  for (let round = 0, calm = 0; round < 500; round += 1) {
    const before = world.latest.get(key) ?? [];
    const was = JSON.stringify(world.table.stats());
    world.request(key, view, [tree]);
    world.deliver();
    world.batch(() =>
      before.forEach((id) => world.objects.has(id) && world.release(id)),
    );
    [...world.loads.values()].forEach((load) =>
      world.finishLoad(load.tree, load.chunk, true),
    );
    world.deliver();
    calm = JSON.stringify(world.table.stats()) === was ? calm + 1 : 0;
    if (calm >= 2 && !world.tick()) {
      return;
    }
  }
  throw new Error("the view did not come to rest");
}

// What is wrong once the drawn view is at rest beside the one never cut again
function frozenView(
  makeTable?: (options: LodPageTableOptions) => LodPageTable,
) {
  const world = new World({ slots: 12, reserve: 2, makeTable });
  const tree = world.addTree(15);
  const reads = (key: string) =>
    world.latest
      .get(key)!
      .flatMap((id) => world.objects.get(id)!.reads.map(({ chunk }) => chunk))
      .sort((a, b) => a - b);
  const atRest = (label: string) => {
    const { staged, wanted, loading, free } = world.table.stats();
    return (
      world.check() ??
      (staged + wanted + loading > 0
        ? `${label}: ${staged} chunks are staged, ${wanted} wanted and ${loading} loading`
        : free < world.table.reserve
          ? `${label}: ${free} slots are free, under the reserve`
          : undefined)
    );
  };
  draw(world, "frozen", LEFT, tree);
  const frozen = reads("frozen");
  draw(world, "drawn", RIGHT, tree);
  const first = {
    problem: atRest("beside the frozen view"),
    reads: reads("drawn"),
  };
  draw(world, "drawn", RIGHT_TURNED, tree);
  const turned = { problem: atRest("after a turn"), reads: reads("drawn") };
  const { overdue } = world.table.stats();
  const holders = world.overdue.size;
  // The frozen view is released at last
  world.batch(() =>
    world.latest.get("frozen")!.forEach((id) => world.release(id)),
  );
  draw(world, "drawn", RIGHT_TURNED, tree);
  const freed = {
    problem: atRest("with the frozen view released"),
    reads: reads("drawn"),
  };
  return { world, frozen, first, turned, overdue, holders, freed };
}

test("protocol: a view that is never cut again leaves the chunks it reads overdue, and the view that is drawn goes on in the rest of the pool", () => {
  const { world, frozen, first, turned, overdue, holders, freed } =
    frozenView();
  // The frozen list reads the root and its half, 8 of the 10 slots outside the reserve
  expect(frozen).toEqual([0, 1, 3, 4, 7, 8, 9, 10]);
  expect(first.problem).toBeUndefined();
  expect(turned.problem).toBeUndefined();
  // Its 7 chunks were retired for the drawn view and stay in their slots:
  // the pool goes on as one of 5 slots, 3 of them outside the reserve
  expect(overdue).toBe(7);
  expect(first.reads).toEqual([0, 2, 5]);
  // The drawn view turns, and its chunks follow
  expect(turned.reads).toEqual([0, 2, 6]);
  // One object holds them: the frozen view's list
  expect(holders).toBe(1);

  // Released, the frozen view's slots come back, and the drawn view fills them
  expect(freed.problem).toBeUndefined();
  expect(freed.reads).toEqual([0, 2, 5, 6, 11, 12, 13, 14]);
  expect(world.table.stats()).toMatchObject({
    overdue: 0,
    retiring: 0,
    free: 4,
  });
});

test("protocol: the checker finds chunks that are never overdue", () => {
  // The frozen list's chunks count as coming free for ever, so the drawn
  // view's chunks wait for slots that never come
  const { first, turned } = frozenView((options) => new NeverOverdue(options));
  expect(first.problem ?? turned.problem).toMatch(/staged|under the reserve/);
});

const FUZZ: FuzzBounds = {
  slots: 12,
  reserve: 3,
  trees: 4,
  chunks: 15,
  keys: 3,
};

test(
  "protocol: long random runs keep the invariants, with late releases, failures, some of them for good, trees coming and going, and disposals",
  {
    timeout: LONG ? 3_600_000 : 120_000,
  },
  () => {
    const runs = LONG ? 40 : 6;
    const events = LONG ? 250_000 : 20_000;
    let loads = 0;
    let retired = 0;
    let dead = 0;
    for (let seed = 1; seed <= runs; seed += 1) {
      const result = fuzz(seed, events, {
        ...FUZZ,
        // Pools from tight to roomy
        slots: 6 + ((seed * 5) % 20),
        window: 1 + (seed % 6),
      });
      expect(result.problem).toBeUndefined();
      loads += result.loads;
      retired += result.retired;
      dead += result.dead;
    }
    // The runs did page: chunks were loaded and retired many times over, and
    // some failed for good
    expect(loads).toBeGreaterThan(runs * 200);
    expect(retired).toBeGreaterThan(runs * 50);
    expect(dead).toBeGreaterThan(runs);
  },
);

test.for(broken.slice(0, 4))(
  "protocol: a random run finds %s",
  ([, change]) => {
    const found = [1, 2, 3, 4, 5, 6, 7, 8].some(
      (seed) =>
        fuzz(seed, 30_000, {
          ...FUZZ,
          ...(change as Partial<FuzzBounds>),
          slots: 6,
        }).problem !== undefined,
    );
    expect(found).toBe(true);
  },
);
