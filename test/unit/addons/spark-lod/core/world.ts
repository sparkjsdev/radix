// A small world around the real LodPageTable and LodQueue: a loader, a pool, a
// worker whose messages are handled in order, and a renderer that releases
// objects. Each method is one task of the main thread or of the worker, so a
// test or the protocol checker decides the order in which things happen.
import { LodPageTable } from "../../../../../addons/spark-lod/core/LodPageTable.js";
import type {
  LodClaim,
  LodPageEffect,
  LodPageTableOptions,
} from "../../../../../addons/spark-lod/core/LodPageTable.js";
import {
  LodQueue,
  type LodQueueEffect,
} from "../../../../../addons/spark-lod/core/LodQueue.js";

const KEY = 2 ** 24;
const { READ, MISSING } = LodPageTable;

// What a camera wants of a tree: a priority per chunk, 0 for none. Chunk c's
// parent is chunk (c - 1) >> 1, and a view's priorities never rise down the tree.
export type View = readonly number[];

type Message =
  | { type: "add"; tree: number; chunk: number; slot: number }
  | { type: "hide"; tree: number; chunk: number; token: number }
  | { type: "show"; tree: number; chunk: number }
  | { type: "forget"; tree: number; chunk: number }
  | { type: "drop"; tree: number; token: number }
  | {
      type: "cut";
      id: number;
      epoch: number;
      view: View;
      trees: number[];
    };

interface CutList {
  tree: number;
  // The chunks the list reads, with the slots the worker had them at
  reads: { chunk: number; slot: number }[];
  claim: Omit<LodClaim, "id">;
}

type Reply =
  | { type: "hidden"; tree: number; chunk: number; token: number }
  | { type: "dropped"; tree: number; token: number }
  | { type: "cut"; id: number; epoch: number; lists: (CutList | undefined)[] };

// One object a cut returned, drawn until its release
export interface WorldObject {
  id: number;
  key: unknown;
  tree: number;
  reads: { chunk: number; slot: number }[];
  // The priority its cut gave each chunk it read or wanted
  wants: [number, number][];
}

export interface WorldOptions extends LodPageTableOptions {
  // The most aborted loads whose results may still come
  ghosts?: number;
  // A table with one rule broken, for the checks of the checker
  makeTable?: (options: LodPageTableOptions) => LodPageTable;
  makeQueue?: () => LodQueue;
}

export class World {
  table: LodPageTable;
  queue: LodQueue;
  now = 0;
  // The main thread
  stepDue = false;
  wakeAt = Infinity;
  laterDue = false;
  loads = new Map<number, { tree: number; chunk: number; token: number }>();
  // Loads that were aborted, whose results may still come, the latest few
  ghosts: { tree: number; chunk: number; token: number }[] = [];
  maxGhosts: number;
  staged = new Set<number>();
  // The chunks whose load failed for good
  dead = new Set<number>();
  // The chunk whose splats each slot holds
  pool: (number | undefined)[];
  objects = new Map<number, WorldObject>();
  stale = new Set<number>();
  // The objects whose lists left a chunk overdue
  overdue = new Set<number>();
  roots = new Set<number>();
  // Requests by id, as snapshots, and the order they joined in
  requests = new Map<number, { key: unknown; view: View; trees: number[] }>();
  joined: number[] = [];
  // What the latest cut of each key returned
  latest = new Map<unknown, number[]>();
  // The trees of each key's latest request, and those asked for ahead of one
  asked = new Map<unknown, number[]>();
  ahead = new Set<number>();
  // The worker
  toWorker: Message[] = [];
  toMain: Reply[] = [];
  known = new Map<number, Map<number, { slot: number; hidden: boolean }>>();
  nextTree = 0;
  nextId = 1;
  private depth = 0;
  // The first thing found wrong, by the table, the queue or the world
  problem?: string;

  constructor({ makeTable, makeQueue, ghosts = 2, ...options }: WorldOptions) {
    this.maxGhosts = ghosts;
    this.table = makeTable?.(options) ?? new LodPageTable(options);
    this.queue = makeQueue?.() ?? new LodQueue();
    this.pool = new Array<number | undefined>(this.table.slots).fill(undefined);
  }

  // The app

  addTree(chunks: number): number {
    const tree = this.nextTree++;
    this.task(() =>
      this.carry(this.table.apply({ type: "addTree", tree, chunks })),
    );
    return tree;
  }

  removeTree(tree: number) {
    this.task(() => this.carry(this.table.apply({ type: "removeTree", tree })));
  }

  // The trees that some viewpoint asks for: those of the requests
  // outstanding and of each key's latest, and those asked for ahead
  asking(): Set<number> {
    return new Set([
      ...[...this.requests.values()].flatMap(({ trees }) => trees),
      ...[...this.asked.values()].flat(),
      ...this.ahead,
    ]);
  }

  // Runs what changes the trees asked for, and tells the table of those that
  // no viewpoint asks for any longer
  private asks(change: () => void) {
    const before = this.asking();
    change();
    const after = this.asking();
    const left = [...before].filter((tree) => !after.has(tree));
    if (left.length > 0) {
      this.carry(this.table.apply({ type: "unwant", trees: left }));
    }
  }

  // A traverse call: the request's id, or undefined when its key is busy. An
  // accepted one asks for the roots of the trees that have none yet or that
  // no other request asks for, with how far its camera is from each.
  request(
    key: unknown,
    view: View,
    trees: number[],
    queue = false,
    distance: (tree: number) => number = (tree) => tree + 1,
  ): number | undefined {
    const id = this.nextId++;
    let accepted = true;
    this.task(() => {
      const before = this.asking();
      this.requests.set(id, { key, view, trees: [...trees] });
      const effects = this.queue.apply({ type: "request", id, key, queue });
      accepted = !effects.some(
        (effect) => effect.type === "refuse" || effect.type === "cancel",
      );
      if (accepted) {
        this.joined.push(id);
        const wanted = trees.filter(
          (tree) =>
            this.table.hasTree(tree) &&
            (this.table.stateOf(tree, 0) !== "resident" || !before.has(tree)),
        );
        if (wanted.length > 0) {
          this.carry(
            this.table.apply({
              type: "want",
              trees: wanted,
              distances: wanted.map(distance),
            }),
          );
        }
        this.asks(() => {
          this.asked.set(key, [...trees]);
          // A tree asked for ahead is a viewpoint's from here on
          trees.forEach((tree) => this.ahead.delete(tree));
        });
      } else {
        this.requests.delete(id);
      }
      this.carryQueue(effects);
    });
    return accepted ? id : undefined;
  }

  // The app asks for roots ahead of any request: by default every tree's
  preload(
    trees = Array.from({ length: this.nextTree }, (_, tree) => tree).filter(
      (tree) => this.table.hasTree(tree),
    ),
  ) {
    this.task(() => {
      const asking = this.asking();
      trees
        .filter((tree) => !asking.has(tree))
        .forEach((tree) => this.ahead.add(tree));
      this.carry(this.table.apply({ type: "want", trees }));
    });
  }

  // The renderer no longer draws an object
  release(id: number) {
    this.task(() => {
      if (!this.objects.delete(id)) {
        this.fail(`object ${id} released twice`);
        return;
      }
      this.stale.delete(id);
      this.overdue.delete(id);
      this.carry(this.table.apply({ type: "release", id }));
    });
  }

  // The selector is disposed: its worker stops, and its pager is emptied.
  // A new selector, with a new worker and queue, may then use the pager.
  dispose(makeQueue: () => LodQueue = () => new LodQueue()) {
    this.task(() => {
      this.carryQueue(this.queue.apply({ type: "stop" }));
      this.toWorker = [];
      this.toMain = [];
      this.known.clear();
      this.latest.clear();
      this.asked.clear();
      this.ahead.clear();
      this.carry(this.table.apply({ type: "reset" }));
      this.queue = makeQueue();
    });
  }

  // The loader

  // A load ends: with its chunk, in a failure that is tried again, or with
  // final in one that is for good
  finishLoad(tree: number, chunk: number, ok: boolean, final = false) {
    const load = this.loads.get(tree * KEY + chunk);
    if (!load) {
      throw new Error(`no load of ${tree}:${chunk}`);
    }
    this.loads.delete(tree * KEY + chunk);
    if (!ok && final) {
      this.dead.add(tree * KEY + chunk);
    }
    this.task(() =>
      this.carry(
        this.table.apply(
          ok
            ? { type: "loaded", ...load }
            : { type: "failed", ...load, now: this.now, final },
        ),
      ),
    );
  }

  // A load that was aborted still ends: its result carries its old token, so
  // even a failure for good says nothing of its chunk
  finishGhost(index: number, ok: boolean, final = false) {
    const [{ tree, chunk, token }] = this.ghosts.splice(index, 1);
    this.task(() =>
      this.carry(
        this.table.apply(
          ok
            ? { type: "loaded", tree, chunk, token }
            : { type: "failed", tree, chunk, token, now: this.now, final },
        ),
      ),
    );
  }

  // Time passes to the next timer: a retry that is due, or the rest of the staged chunks
  tick(): boolean {
    if (this.laterDue) {
      this.laterDue = false;
    } else if (this.wakeAt < Infinity) {
      this.now = Math.max(this.now, this.wakeAt);
      this.wakeAt = Infinity;
    } else {
      return false;
    }
    this.stepDue = true;
    this.plan();
    this.check();
    return true;
  }

  // The worker handles its next message
  workerStep(): boolean {
    const message = this.toWorker.shift();
    if (!message) {
      return false;
    }
    const chunks = (tree: number) => {
      let map = this.known.get(tree);
      if (!map) {
        map = new Map();
        this.known.set(tree, map);
      }
      return map;
    };
    switch (message.type) {
      case "add":
        if (this.pool[message.slot] !== message.tree * KEY + message.chunk) {
          this.fail(
            `the worker was told ${message.tree}:${message.chunk} at slot ${message.slot} before its upload`,
          );
        }
        chunks(message.tree).set(message.chunk, {
          slot: message.slot,
          hidden: false,
        });
        break;
      case "hide": {
        const known = this.known.get(message.tree)?.get(message.chunk);
        if (known) {
          known.hidden = true;
        }
        const { tree, chunk, token } = message;
        this.toMain.push({ type: "hidden", tree, chunk, token });
        break;
      }
      case "show": {
        const known = this.known.get(message.tree)?.get(message.chunk);
        if (!known) {
          this.fail(
            `the worker was told to show ${message.tree}:${message.chunk}, which it does not have`,
          );
        } else {
          known.hidden = false;
        }
        break;
      }
      case "forget":
        this.known.get(message.tree)?.delete(message.chunk);
        break;
      case "drop":
        this.known.delete(message.tree);
        this.toMain.push({
          type: "dropped",
          tree: message.tree,
          token: message.token,
        });
        break;
      case "cut":
        this.toMain.push({
          type: "cut",
          id: message.id,
          epoch: message.epoch,
          lists: message.trees.map((tree) => this.cutTree(tree, message.view)),
        });
        break;
    }
    this.check();
    return true;
  }

  // The main thread takes the worker's next reply
  mainStep(): boolean {
    const reply = this.toMain.shift();
    if (!reply) {
      return false;
    }
    this.task(() => {
      if (reply.type === "hidden" || reply.type === "dropped") {
        this.carry(this.table.apply(reply));
        return;
      }
      const effects = this.queue.apply({
        type: "reply",
        id: reply.id,
        epoch: reply.epoch,
      });
      this.carryQueue(effects);
      if (!effects.some((effect) => effect.type === "resolve")) {
        return;
      }
      if (this.joined.shift() !== reply.id) {
        this.fail(`request ${reply.id} resolved out of order`);
      }
      const request = this.requests.get(reply.id)!;
      const claims: LodClaim[] = [];
      const returned: number[] = [];
      for (const list of reply.lists) {
        if (!list) {
          continue;
        }
        const id = this.nextId++;
        this.objects.set(id, {
          id,
          key: request.key,
          tree: list.tree,
          reads: list.reads,
          wants: Array.from(list.claim.chunks, (chunk, i) => [
            chunk,
            list.claim.priorities[i],
          ]),
        });
        claims.push({ id, ...list.claim });
        returned.push(id);
      }
      this.latest.set(request.key, returned);
      this.carry(this.table.apply({ type: "cut", claims }));
      this.asks(() => this.requests.delete(reply.id));
    });
    return true;
  }

  // The worker handles every message it has, and the main thread takes every reply
  deliver() {
    while (this.workerStep() || this.mainStep());
  }

  // Everything that can end does, with every load succeeding, until nothing
  // is left to do. Returns false when it does not come to rest.
  settle(limit = 1000): boolean {
    for (let i = 0; i < limit; i += 1) {
      if (this.workerStep() || this.mainStep()) {
        continue;
      }
      const load = this.loads.values().next().value;
      if (load) {
        this.finishLoad(load.tree, load.chunk, true);
        continue;
      }
      if (!this.tick()) {
        return true;
      }
    }
    return false;
  }

  // What is wrong, if anything: the machines' own checks, and what only the
  // world can see
  check(): string | undefined {
    this.problem ??=
      this.table.invariants() ?? this.queue.invariants() ?? this.inspect();
    return this.problem;
  }

  private fail(problem: string) {
    this.problem ??= problem;
  }

  private inspect(): string | undefined {
    // Every live list reads splats that are in the pool, in the slots it was made with
    for (const object of this.objects.values()) {
      for (const { chunk, slot } of object.reads) {
        if (this.pool[slot] !== object.tree * KEY + chunk) {
          return `object ${object.id} reads ${object.tree}:${chunk} at slot ${slot}, which holds ${String(this.pool[slot])}`;
        }
      }
      if (!this.table.hasClaim(object.id)) {
        return `object ${object.id} is live without a claim`;
      }
    }
    if (this.table.stats().claims !== this.objects.size) {
      return `${this.table.stats().claims} claims for ${this.objects.size} live objects`;
    }
    // The worker reads a chunk only where its splats are
    for (const [tree, chunks] of this.known) {
      for (const [chunk, { slot, hidden }] of chunks) {
        if (!hidden && this.pool[slot] !== tree * KEY + chunk) {
          return `the worker reads ${tree}:${chunk} at slot ${slot}, which holds ${String(this.pool[slot])}`;
        }
        if (!hidden && this.table.slotOf(tree, chunk) !== slot) {
          return `the worker reads ${tree}:${chunk} at slot ${slot}, and the table has it at ${String(this.table.slotOf(tree, chunk))}`;
        }
      }
    }
    const busy = new Set([...this.loads.keys(), ...this.staged]).size;
    if (busy > this.table.window) {
      return `${busy} chunks are loading or staged, past the window of ${this.table.window}`;
    }
    return undefined;
  }

  // What a pool at rest has got wrong, from what the views asked for and what
  // is drawn, and not from what the table takes for wanted
  misplaced(): string | undefined {
    const { table } = this;
    const objects = [...this.objects.values()];
    const shown = [
      ...new Set([...this.asking(), ...objects.map(({ tree }) => tree)]),
    ].filter((tree) => table.hasTree(tree));
    const resident = (tree: number, chunk: number) =>
      table.stateOf(tree, chunk) === "resident";
    // No page goes to a tree that nothing shows while one that is shown lacks its root
    const rootless = shown.find(
      (tree) => !resident(tree, 0) && !this.dead.has(tree * KEY),
    );
    const spare = table
      .snapshot()
      .find(({ tree, state }) => state === "resident" && !shown.includes(tree));
    if (rootless !== undefined && spare) {
      return `at rest tree ${rootless} has no root, while ${spare.tree}:${spare.chunk}, which nothing shows, is resident`;
    }
    // A chunk that is overdue is hidden only where one it does not outrank is
    // missing too: it is in a slot already, so it takes no other's place
    const wants = new Map<number, number>(
      shown
        .filter((tree) => !this.dead.has(tree * KEY))
        .map((tree) => [tree * KEY, Infinity]),
    );
    for (const { tree, wants: each } of objects) {
      for (const [chunk, priority] of each) {
        const key = tree * KEY + chunk;
        if (table.hasTree(tree) && !this.dead.has(key)) {
          wants.set(key, Math.max(priority, wants.get(key) ?? 0));
        }
      }
    }
    for (const { tree, chunk, overdue } of table.snapshot()) {
      const priority = wants.get(tree * KEY + chunk);
      if (!overdue || priority === undefined) {
        continue;
      }
      const above = [...wants].some(
        ([key, each]) =>
          each > priority * table.hysteresis &&
          !resident(Math.floor(key / KEY), key % KEY),
      );
      if (!above) {
        return `at rest ${tree}:${chunk} is hidden in the slot it holds, and every chunk that outranks it is resident`;
      }
    }
    return undefined;
  }

  // Several things in one task of the main thread, as a collection assignment releases many objects
  batch(run: () => void) {
    this.task(run);
  }

  // One task of the main thread, and the steps it asked for, which run before the next task
  private task(run: () => void) {
    this.depth += 1;
    run();
    this.depth -= 1;
    if (this.depth > 0) {
      return;
    }
    this.plan();
    this.check();
  }

  // The steps that are due: a step may ask for another
  private plan() {
    for (let steps = 0; this.stepDue; steps += 1) {
      if (steps > 20) {
        this.fail("the steps do not end");
        return;
      }
      this.stepDue = false;
      this.carry(this.table.apply({ type: "step", now: this.now }));
    }
  }

  private carry(effects: LodPageEffect[]) {
    for (const effect of effects) {
      switch (effect.type) {
        case "schedule":
          this.stepDue = true;
          break;
        case "wake":
          this.wakeAt = Math.min(this.wakeAt, effect.at);
          break;
        case "later":
          this.laterDue = true;
          break;
        case "load": {
          const key = effect.tree * KEY + effect.chunk;
          if (this.loads.has(key) || this.staged.has(key)) {
            this.fail(`${effect.tree}:${effect.chunk} is loaded twice`);
          }
          if (this.dead.has(key)) {
            this.fail(
              `${effect.tree}:${effect.chunk} is loaded again after it failed for good`,
            );
          }
          const { tree, chunk, token } = effect;
          this.loads.set(key, { tree, chunk, token });
          break;
        }
        case "abort": {
          const key = effect.tree * KEY + effect.chunk;
          const load = this.loads.get(key);
          if (load) {
            this.ghosts.push(load);
            // The oldest results never come
            if (this.ghosts.length > this.maxGhosts) {
              this.ghosts.shift();
            }
          }
          this.loads.delete(key);
          this.staged.delete(key);
          break;
        }
        case "stage":
          this.staged.add(effect.tree * KEY + effect.chunk);
          break;
        case "upload": {
          const key = effect.tree * KEY + effect.chunk;
          if (!this.staged.has(key)) {
            this.fail(`${effect.tree}:${effect.chunk} is uploaded unstaged`);
          }
          // Written only when free: no live list and no worker reads what it held
          const held = this.pool[effect.slot];
          for (const object of this.objects.values()) {
            if (object.reads.some(({ slot }) => slot === effect.slot)) {
              this.fail(
                `slot ${effect.slot} is written while object ${object.id} reads ${String(held)} there`,
              );
            }
          }
          this.pool[effect.slot] = key;
          break;
        }
        case "tell":
          if (this.pool[effect.slot] !== effect.tree * KEY + effect.chunk) {
            this.fail(
              `the worker is told ${effect.tree}:${effect.chunk} at slot ${effect.slot} before its upload`,
            );
          }
          this.staged.delete(effect.tree * KEY + effect.chunk);
          this.toWorker.push({
            type: "add",
            tree: effect.tree,
            chunk: effect.chunk,
            slot: effect.slot,
          });
          break;
        case "hide":
        case "show":
        case "forget":
        case "drop":
          this.toWorker.push(effect);
          break;
        case "stale":
          effect.ids.forEach((id) => this.stale.add(id));
          break;
        case "overdue":
          effect.ids.forEach((id) => this.overdue.add(id));
          break;
        case "root":
          this.roots.add(effect.tree);
          break;
        case "ranked":
          break;
      }
    }
  }

  private carryQueue(effects: LodQueueEffect[]) {
    for (const effect of effects) {
      if (effect.type === "post") {
        const { view, trees } = this.requests.get(effect.id)!;
        this.toWorker.push({
          type: "cut",
          id: effect.id,
          epoch: effect.epoch,
          view,
          trees,
        });
      } else if (effect.type === "cancel") {
        this.requests.delete(effect.id);
        this.joined = this.joined.filter((id) => id !== effect.id);
      }
    }
  }

  // The worker's cut of one tree: it reads the chunks it has, from the root
  // down, and misses the first one it lacks on each path
  private cutTree(tree: number, view: View): CutList | undefined {
    const known = this.known.get(tree);
    const has = (chunk: number) => {
      const entry = known?.get(chunk);
      return entry && !entry.hidden ? entry : undefined;
    };
    if (!has(0)) {
      return undefined;
    }
    const reads: { chunk: number; slot: number }[] = [];
    const chunks: number[] = [];
    const priorities: number[] = [];
    const flags: number[] = [];
    const visit = (chunk: number, priority: number) => {
      const entry = has(chunk);
      chunks.push(chunk);
      priorities.push(priority);
      flags.push(entry ? READ : MISSING);
      if (!entry) {
        return;
      }
      reads.push({ chunk, slot: entry.slot });
      for (const child of [2 * chunk + 1, 2 * chunk + 2]) {
        if ((view[child] ?? 0) > 0) {
          visit(child, Math.min(view[child], priority));
        }
      }
    };
    visit(0, view[0] > 0 ? view[0] : 1e-30);
    return { tree, reads, claim: { tree, chunks, priorities, flags } };
  }
}
