// The protocol checker: the real LodPageTable and LodQueue in a World, driven
// through every order of events within small bounds, and through long random
// runs. Every state is checked for the invariants, and for a way to rest.
import { World, type View, type WorldOptions } from "./world.js";
import { rng } from "../helpers.js";

// The size of the cases explored
export interface Bounds {
  slots: number;
  reserve?: number;
  window?: number;
  placeLimit?: number;
  // Trees added before anything else, and the chunks of each
  trees: number;
  chunks: number;
  // The viewpoints, and what a camera may want
  keys: string[];
  views: View[];
  // Whether a view may also ask for one of the trees and leave the others out
  subsets?: boolean;
  // The most live objects
  lists: number;
  // The most loads that fail, loads that fail for good, aborted loads whose
  // results still come, trees removed, trees added later, selectors disposed,
  // and requests that queue behind another of their key, in one run
  failures?: number;
  finals?: number;
  ghosts?: number;
  removals?: number;
  additions?: number;
  disposals?: number;
  queued?: number;
  // How long a retired chunk that a list still reads counts as coming free.
  // By default for ever: every list is released in time, and none leaves a chunk overdue.
  overdueAfterMs?: number;
  makeTable?: WorldOptions["makeTable"];
  makeQueue?: WorldOptions["makeQueue"];
}

interface Used {
  failures: number;
  finals: number;
  removals: number;
  additions: number;
  disposals: number;
  queued: number;
}

interface Node {
  world: World;
  used: Used;
}

export interface Explored {
  states: number;
  transitions: number;
  depth: number;
  // The first thing found wrong, and the events that led to it
  problem?: string;
  trace?: string[];
}

// A deep copy that keeps every object's class: the worlds hold arrays, maps,
// sets and objects of plain fields
function copy<T>(value: T): T {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(copy) as T;
  }
  if (value instanceof Map) {
    const made = new Map<unknown, unknown>();
    for (const [key, each] of value) {
      made.set(key, copy(each));
    }
    return made as T;
  }
  if (value instanceof Set) {
    return new Set(value) as T;
  }
  const made = Object.create(Object.getPrototypeOf(value) as object) as Record<
    string,
    unknown
  >;
  for (const key of Object.keys(value)) {
    made[key] = copy((value as Record<string, unknown>)[key]);
  }
  return made as T;
}

function cloneNode({ world, used }: Node): Node {
  return { world: copy(world), used: { ...used } };
}

type Fields = Record<string, unknown>;

// Two 53-bit hashes of a string (cyrb53), which stand for a state among millions
function hash(text: string): string {
  const parts: number[] = [];
  for (const seed of [0, 0x9e3779b9]) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    parts.push(4294967296 * (2097151 & h2) + (h1 >>> 0));
  }
  return `${parts[0].toString(36)}.${parts[1].toString(36)}`;
}

// A state's key: equal for states that differ only in the numbers of their
// ids, tokens and clocks, whose order is all the machines read
function keyOf({ world, used }: Node): string {
  const table = world.table as unknown as {
    pages: Map<number, Fields>;
    trees: Map<
      number,
      { chunks: number; asked: boolean; distance: number; order: number }
    >;
    claims: Map<
      number,
      { claim: Fields; slots: Map<number, number>; stale: boolean }
    >;
    free: number[];
    dropping: Map<number, number>;
    dirty: boolean;
    stepWanted: boolean;
  };
  const queue = world.queue as unknown as {
    waiting: { id: number; key: unknown; queue: boolean }[];
    flying?: { id: number; key: unknown; queue: boolean };
    outstanding: Map<unknown, number>;
    stopped: boolean;
  };
  const ids = new Set<number>();
  const tokens = new Set<number>();
  const clocks = new Set<number>();
  const pages = [...table.pages.values()];
  for (const page of pages) {
    // A token is read only while its load or its hide is outstanding
    if (page.state === "loading" || page.state === "retiring") {
      tokens.add(page.token as number);
    }
    clocks.add(page.needed as number);
  }
  [...table.claims.keys()].forEach((id) => ids.add(id));
  [...table.dropping.values()].forEach((token) => tokens.add(token));
  [...world.loads.values()].forEach(({ token }) => tokens.add(token));
  world.ghosts.forEach(({ token }) => tokens.add(token));
  [...world.objects.keys()].forEach((id) => ids.add(id));
  [...world.requests.keys()].forEach((id) => ids.add(id));
  for (const message of [...world.toWorker, ...world.toMain]) {
    if ("token" in message) {
      tokens.add(message.token);
    }
    if ("id" in message) {
      ids.add(message.id);
    }
  }
  const rank = (values: Set<number>) =>
    new Map([...values].sort((a, b) => a - b).map((value, i) => [value, i]));
  const [id, token, clock] = [rank(ids), rank(tokens), rank(clocks)];
  const orders = rank(
    new Set([...table.trees.values()].map(({ order }) => order)),
  );
  const { now } = world;
  const after = (time: number) =>
    time === Infinity ? -1 : Math.max(0, time - now);

  return hash(
    JSON.stringify([
      pages.map((page) => [
        page.tree,
        page.chunk,
        page.state,
        page.slot,
        page.priority === Infinity ? "root" : page.priority,
        clock.get(page.needed as number),
        page.wanted,
        [...(page.readers as Set<number>)].map((each) => id.get(each)),
        [...(page.missers as Set<number>)].map((each) => id.get(each)),
        token.get(page.token as number) ?? -1,
        page.acked,
        page.failures,
        after(page.retryAt as number),
        page.dead,
        page.gone,
        after(page.overdueAt as number),
        page.overdue,
      ]),
      [...table.trees].map(([tree, { chunks, asked, distance, order }]) => [
        tree,
        chunks,
        asked,
        distance === Infinity ? -1 : distance,
        orders.get(order),
      ]),
      [...table.claims].map(([each, { claim, slots, stale }]) => [
        id.get(each),
        claim.tree,
        claim.chunks,
        claim.priorities,
        claim.flags,
        [...slots],
        stale,
      ]),
      table.free,
      [...table.dropping].map(([tree, each]) => [tree, token.get(each)]),
      table.dirty,
      table.stepWanted,
      world.stepDue,
      after(world.wakeAt),
      world.laterDue,
      [...world.loads].map(([key, load]) => [key, token.get(load.token)]),
      world.ghosts.map((ghost) => [
        ghost.tree,
        ghost.chunk,
        token.get(ghost.token),
      ]),
      [...world.staged],
      [...world.dead],
      world.pool,
      [...world.objects.values()].map((object) => [
        id.get(object.id),
        object.key,
        object.tree,
        object.reads,
        object.wants,
      ]),
      [...world.requests].map(([each, request]) => [id.get(each), request]),
      // Which trees are asked for matters, and not in which order
      [...world.asked].map((each) => JSON.stringify(each)).sort(),
      [...world.ahead].sort((a, b) => a - b),
      world.joined.map((each) => id.get(each)),
      world.toWorker.map((message) => ({
        ...message,
        ...("token" in message ? { token: token.get(message.token) } : {}),
        ...("id" in message ? { id: id.get(message.id), epoch: 0 } : {}),
      })),
      world.toMain.map((reply) => ({
        ...reply,
        ...("token" in reply ? { token: token.get(reply.token) } : {}),
        ...("id" in reply ? { id: id.get(reply.id), epoch: 0 } : {}),
      })),
      [...world.known].map(([tree, chunks]) => [tree, [...chunks]]),
      world.nextTree,
      queue.waiting.map((request) => [
        id.get(request.id),
        request.key,
        request.queue,
      ]),
      queue.flying && [
        id.get(queue.flying.id),
        queue.flying.key,
        queue.flying.queue,
      ],
      [...queue.outstanding],
      queue.stopped,
      used,
    ]),
  );
}

// Whether a world can come to rest from where it is, with every load
// succeeding from now on, and whether everything is given back once its
// objects are released
function rests(node: Node): string | undefined {
  const { world } = cloneNode(node);
  const fits = Math.max(0, world.table.slots - world.table.reserve);
  // The trees that a viewpoint asks for and whose roots may still come, which
  // is all that is wanted of a tree nothing reads
  const asked = (tree: number) =>
    world.table.hasTree(tree) && !world.table.isDead(tree, 0);
  try {
    if (!world.settle()) {
      return "it does not come to rest";
    }
    let stats = world.table.stats();
    if (world.problem) {
      return world.problem;
    }
    if (stats.loading > 0) {
      return `at rest ${stats.loading} chunks are loading`;
    }
    // What lists that are never released read is overdue, so what should be
    // resident always fits. Where nothing is overdue, such a list may keep a
    // chunk waiting for its slot.
    if (
      (stats.staged > 0 || stats.wanted > 0) &&
      (stats.free > 0 || Number.isFinite(world.table.overdueAfterMs))
    ) {
      return `at rest ${stats.staged} chunks are staged and ${stats.wanted} wanted, with ${stats.free} slots free`;
    }
    const misplaced = world.misplaced();
    if (misplaced) {
      return misplaced;
    }
    world.batch(() => {
      for (const object of [...world.objects.keys()]) {
        world.release(object);
      }
    });
    if (!world.settle()) {
      return "it does not come to rest once its objects are released";
    }
    stats = world.table.stats();
    for (const count of [
      "loading",
      "staged",
      "retiring",
      "overdue",
      "held",
      "wanted",
      "claims",
      "failing",
    ] as const) {
      if (stats[count] > 0) {
        return `with every object released, ${stats[count]} ${count} are left`;
      }
    }
    const trees = [...world.asking()].filter(asked).length;
    const again = world.misplaced();
    if (again) {
      return again;
    }
    if (stats.rootless !== Math.max(0, trees - fits)) {
      return `with every object released, ${stats.rootless} of ${trees} trees asked for have no root, where ${fits} fit`;
    }
    return world.problem;
  } catch (error) {
    return `threw ${(error as Error).message}`;
  }
}

// What can happen next in a state: each is one task of the main thread or of the worker
function actions(node: Node, bounds: Bounds): [string, (node: Node) => void][] {
  const { world, used } = node;
  const next: [string, (node: Node) => void][] = [];
  if (world.toWorker.length > 0) {
    next.push(["worker", ({ world }) => void world.workerStep()]);
  }
  if (world.toMain.length > 0) {
    next.push(["reply", ({ world }) => void world.mainStep()]);
  }
  for (const { tree, chunk } of world.loads.values()) {
    next.push([
      `loaded ${tree}:${chunk}`,
      ({ world }) => world.finishLoad(tree, chunk, true),
    ]);
    if (used.failures < (bounds.failures ?? 0)) {
      next.push([
        `failed ${tree}:${chunk}`,
        ({ world, used }) => {
          used.failures += 1;
          world.finishLoad(tree, chunk, false);
        },
      ]);
    }
    if (used.finals < (bounds.finals ?? 0)) {
      next.push([
        `failed for good ${tree}:${chunk}`,
        ({ world, used }) => {
          used.finals += 1;
          world.finishLoad(tree, chunk, false, true);
        },
      ]);
    }
  }
  world.ghosts.forEach(({ tree, chunk }, index) => {
    for (const ok of [true, false]) {
      next.push([
        `late ${ok ? "result" : "failure"} of ${tree}:${chunk}`,
        ({ world }) => world.finishGhost(index, ok),
      ]);
    }
    if ((bounds.finals ?? 0) > 0) {
      next.push([
        `late failure for good of ${tree}:${chunk}`,
        ({ world }) => world.finishGhost(index, false, true),
      ]);
    }
  });
  if (world.laterDue || world.wakeAt < Infinity) {
    next.push(["timer", ({ world }) => void world.tick()]);
  }

  const all = Array.from({ length: world.nextTree }, (_, tree) => tree).filter(
    (tree) => world.table.hasTree(tree),
  );
  // An object per tree may come of each request outstanding
  const coming = world.requests.size * all.length;
  for (const key of bounds.keys) {
    const busy = world.queue.isBusy(key);
    if (busy && used.queued >= (bounds.queued ?? 0)) {
      continue;
    }
    if (
      all.length === 0 ||
      world.objects.size + coming + all.length > bounds.lists
    ) {
      continue;
    }
    const sets = bounds.subsets
      ? [all, ...(all.length > 1 ? all.map((tree) => [tree]) : [])]
      : [all];
    bounds.views.forEach((view, v) =>
      sets.forEach((trees) =>
        next.push([
          `${busy ? "queue" : "request"} ${key} view ${v} of ${trees.join()}`,
          ({ world, used }) => {
            used.queued += busy ? 1 : 0;
            // Each key's camera is nearest to another end of the trees
            world.request(key, view, trees, busy, (tree) =>
              bounds.keys.indexOf(key) % 2 === 0 ? tree + 1 : 9 - tree,
            );
          },
        ]),
      ),
    );
  }
  for (const id of world.objects.keys()) {
    next.push([`release ${id}`, ({ world }) => world.release(id)]);
  }
  if (used.additions < (bounds.additions ?? 0)) {
    next.push([
      "add a tree",
      ({ world, used }) => {
        used.additions += 1;
        world.addTree(bounds.chunks);
      },
    ]);
  }
  if (used.removals < (bounds.removals ?? 0)) {
    for (const tree of all) {
      next.push([
        `remove tree ${tree}`,
        ({ world, used }) => {
          used.removals += 1;
          world.removeTree(tree);
        },
      ]);
    }
  }
  if (used.disposals < (bounds.disposals ?? 0)) {
    next.push([
      "dispose",
      ({ world, used }) => {
        used.disposals += 1;
        world.dispose(bounds.makeQueue);
        // The new selector streams the same files
        for (let i = 0; i < bounds.trees; i += 1) {
          world.addTree(bounds.chunks);
        }
      },
    ]);
  }
  return next;
}

function start(bounds: Bounds): Node {
  const { slots, reserve, window, placeLimit, makeTable, makeQueue } = bounds;
  const world = new World({
    slots,
    reserve,
    window,
    placeLimit,
    overdueAfterMs: bounds.overdueAfterMs ?? Infinity,
    ghosts: bounds.ghosts ?? 0,
    makeTable,
    makeQueue,
  });
  for (let i = 0; i < bounds.trees; i += 1) {
    world.addTree(bounds.chunks);
  }
  return {
    world,
    used: {
      failures: 0,
      finals: 0,
      removals: 0,
      additions: 0,
      disposals: 0,
      queued: 0,
    },
  };
}

// Every state the events can reach within the bounds, breadth first, each
// checked. Stops at the first problem, or past `limit` states.
export function explore(bounds: Bounds, limit = Infinity): Explored {
  const first = start(bounds);
  const seen = new Map<string, { from?: string; label: string }>();
  const firstKey = keyOf(first);
  seen.set(firstKey, { label: "start" });
  let frontier: [string, Node][] = [[firstKey, first]];
  let transitions = 0;
  let depth = 0;
  const traceTo = (key: string, last?: string) => {
    const trace: string[] = last ? [last] : [];
    for (
      let at = seen.get(key);
      at;
      at = at.from ? seen.get(at.from) : undefined
    ) {
      trace.unshift(at.label);
    }
    return trace;
  };
  const found = (problem: string, key: string, last?: string): Explored => ({
    states: seen.size,
    transitions,
    depth,
    problem,
    trace: traceTo(key, last),
  });
  const initial = first.world.check() ?? rests(first);
  if (initial) {
    return found(initial, firstKey);
  }

  while (frontier.length > 0 && seen.size < limit) {
    const next: [string, Node][] = [];
    depth += 1;
    for (const [key, node] of frontier) {
      for (const [label, act] of actions(node, bounds)) {
        const made = cloneNode(node);
        transitions += 1;
        try {
          act(made);
        } catch (error) {
          return found(`threw ${(error as Error).message}`, key, label);
        }
        const problem = made.world.check();
        if (problem) {
          return found(problem, key, label);
        }
        const madeKey = keyOf(made);
        if (seen.has(madeKey)) {
          continue;
        }
        seen.set(madeKey, { from: key, label });
        const stuck = rests(made);
        if (stuck) {
          return found(stuck, madeKey);
        }
        next.push([madeKey, made]);
      }
    }
    frontier = next;
  }
  return { states: seen.size, transitions, depth };
}

// The shape of the long random runs
export interface FuzzBounds {
  slots: number;
  reserve?: number;
  window?: number;
  placeLimit?: number;
  trees: number;
  chunks: number;
  keys: number;
  // The chance that a load fails, that a failure is for good, and that an
  // event is a tree added or removed, or the selector disposed
  failure?: number;
  final?: number;
  churn?: number;
  makeTable?: WorldOptions["makeTable"];
  makeQueue?: WorldOptions["makeQueue"];
}

// One long run with a seeded schedule: loads that end late, out of order or
// in failure, some of them for good, objects released late as a CPU sort
// releases them, trees added and removed while they load, and the selector
// disposed while it cuts
export function fuzz(
  seed: number,
  events: number,
  bounds: FuzzBounds,
): {
  problem?: string;
  at: number;
  loads: number;
  retired: number;
  dead: number;
} {
  const random = rng(seed);
  const pick = <T>(list: readonly T[]) =>
    list[Math.floor(random() * list.length)];
  const { slots, reserve, window, placeLimit, makeTable, makeQueue } = bounds;
  const world = new World({
    slots,
    reserve,
    window,
    placeLimit,
    makeTable,
    makeQueue,
  });
  const failure = bounds.failure ?? 0.05;
  const final = bounds.final ?? 0.1;
  const churn = bounds.churn ?? 0.004;
  for (let i = 0; i < bounds.trees; i += 1) {
    world.addTree(bounds.chunks);
  }
  // Priorities that never rise down the chunks, with some subtrees left out
  const view = (): View => {
    const priorities = [1 + random() * 99];
    for (let chunk = 1; chunk < bounds.chunks; chunk += 1) {
      const parent = priorities[(chunk - 1) >> 1];
      priorities.push(random() < 0.3 ? 0 : parent * random());
    }
    return priorities;
  };
  const liveTrees = () =>
    Array.from({ length: world.nextTree }, (_, tree) => tree).filter((tree) =>
      world.table.hasTree(tree),
    );
  // Objects whose release is due at an event, as a sort that lands late gives them
  const due: { at: number; id: number }[] = [];
  const shown = new Map<unknown, number[]>();
  const done = (at: number, problem?: string) => ({
    problem: problem && `seed ${seed}, event ${at}: ${problem}`,
    at,
    loads: world.table.stats().loads,
    retired: world.table.stats().retired,
    dead: world.dead.size,
  });

  for (let at = 0; at < events; at += 1) {
    try {
      // The objects of a key's last cut, once a newer one is shown
      for (const [key, latest] of world.latest) {
        const before = shown.get(key);
        if (before !== latest) {
          for (const id of before ?? []) {
            due.push({ at: at + Math.floor(random() * 12), id });
          }
          shown.set(key, latest);
        }
      }
      for (let i = due.length - 1; i >= 0; i -= 1) {
        if (due[i].at <= at) {
          const [{ id }] = due.splice(i, 1);
          if (world.objects.has(id)) {
            world.release(id);
          }
        }
      }

      const roll = random();
      const loads = [...world.loads.values()];
      if (roll < 0.22) {
        world.workerStep();
      } else if (roll < 0.44) {
        world.mainStep();
      } else if (roll < 0.62 && loads.length > 0) {
        const { tree, chunk } = pick(loads);
        world.finishLoad(tree, chunk, random() >= failure, random() < final);
      } else if (roll < 0.66 && world.ghosts.length > 0) {
        world.finishGhost(
          Math.floor(random() * world.ghosts.length),
          random() < 0.5,
          random() < 0.5,
        );
      } else if (roll < 0.72) {
        world.tick();
      } else if (roll < 0.94) {
        const key = `view ${Math.floor(random() * bounds.keys)}`;
        // A subset of the trees, as an app that cuts some of its objects
        const trees = liveTrees().filter(() => random() < 0.8);
        if (trees.length > 0 && world.objects.size < 12 * bounds.trees) {
          world.request(
            key,
            view(),
            trees,
            random() < 0.05,
            (tree) => ((tree * 7 + at) % 5) + 1,
          );
        }
      } else if (roll < 0.94 + churn) {
        const trees = liveTrees();
        if (random() < 0.5 && trees.length > 1) {
          world.removeTree(pick(trees));
        } else if (trees.length < bounds.trees + 2) {
          // Every other one with its root asked for ahead of any request
          const tree = world.addTree(bounds.chunks);
          if (at % 2 === 0) {
            world.preload([tree]);
          }
        }
      } else if (roll < 0.94 + churn * 1.25) {
        world.dispose(makeQueue);
        shown.clear();
        for (let i = 0; i < bounds.trees; i += 1) {
          world.addTree(bounds.chunks);
        }
      } else if (world.objects.size > 0 && random() < 0.3) {
        // An object the app drops before it is shown
        world.release(pick([...world.objects.keys()]));
      }
      if (world.problem) {
        return done(at, world.problem);
      }
      // Now and then: whether it could still come to rest
      if (at % 997 === 0) {
        const used = {
          failures: 0,
          finals: 0,
          removals: 0,
          additions: 0,
          disposals: 0,
          queued: 0,
        };
        const stuck = rests({ world, used });
        if (stuck) {
          return done(at, stuck);
        }
      }
    } catch (error) {
      return done(at, `threw ${(error as Error).message}`);
    }
  }
  return done(events);
}
