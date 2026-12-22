import { expect, test } from "vitest";
import { LodPageTable } from "../../../../../addons/spark-lod/core/LodPageTable.js";
import { World, type View } from "./world.js";

// Chunk c's parent is chunk (c - 1) >> 1: a root, its two children, and theirs
const NEAR = [9, 5, 4, 3, 2, 0, 0];
const FAR = [9, 0, 4, 0, 0, 3, 2];
// Chunk 5 above NEAR's chunk 1 by more than the hysteresis of 1.5
const OTHER = [9, 0, 8.5, 0, 0, 8, 0];

const states = (world: World, tree: number, chunks: number) =>
  Array.from({ length: chunks }, (_, c) => world.table.stateOf(tree, c));

test("LodPageTable: a tree's root loads from the first request that asks for it, and a cut's missing chunks load by priority, a window at a time", () => {
  const world = new World({ slots: 16, window: 2 });
  const tree = world.addTree(7);
  // Nothing of a tree loads before a request asks for it
  world.settle();
  expect(world.table.stateOf(tree, 0)).toBe("absent");
  expect(world.table.stats()).toMatchObject({
    loading: 0,
    wanted: 0,
    rootless: 0,
  });

  // The first request asks for the root, in its task, and returns no object without it
  const first = world.request("main", NEAR, [tree])!;
  expect(world.table.stateOf(tree, 0)).toBe("loading");
  expect(world.table.priorityOf(tree, 0)).toBe(Infinity);
  expect(world.table.stats()).toMatchObject({ loading: 1, free: 16 });
  world.settle();
  expect(world.latest.get("main")).toEqual([]);
  expect(world.roots.has(tree)).toBe(true);
  expect(world.table.stateOf(tree, 0)).toBe("resident");
  expect(first).toBeDefined();

  // The root is read, and its children are missing: they load, the higher first
  world.request("main", NEAR, [tree]);
  world.workerStep();
  world.mainStep();
  const [object] = world.latest.get("main")!;
  expect(world.objects.get(object)!.reads).toEqual([
    { chunk: 0, slot: world.table.slotOf(tree, 0) },
  ]);
  expect(states(world, tree, 3)).toEqual(["resident", "loading", "loading"]);
  expect(world.table.priorityOf(tree, 1)).toBe(5);
  expect(world.table.holdsOf(tree, 0)).toBe(1);
  expect(world.table.isStale(object)).toBe(false);

  // A missing chunk arrives: the object is out of date
  world.finishLoad(tree, 1, true);
  expect(world.table.stateOf(tree, 1)).toBe("resident");
  expect(world.stale.has(object)).toBe(true);
  expect(world.table.isStale(object)).toBe(true);
  world.settle();
  expect(states(world, tree, 3)).toEqual(["resident", "resident", "resident"]);
  // Chunks 3 and 4 were not asked for: the cut stopped at chunk 1
  expect(world.table.stateOf(tree, 3)).toBe("absent");

  // The next cut reads all three, wants 3 and 4, and the old object is released
  world.request("main", NEAR, [tree]);
  world.settle();
  world.release(object);
  expect(world.table.isStale(object)).toBe(false);
  world.request("main", NEAR, [tree]);
  world.settle();
  expect(states(world, tree, 7)).toEqual([
    "resident",
    "resident",
    "resident",
    "resident",
    "resident",
    "absent",
    "absent",
  ]);
  expect(world.check()).toBeUndefined();
  expect(world.table.stats()).toMatchObject({
    resident: 5,
    free: 11,
    loads: 5,
    claims: 2,
  });
});

test("LodPageTable: with a full pool the lowest chunk is retired for a higher one, and its slot is reused once released and acknowledged", () => {
  // Three chunks resident, one slot kept free
  const world = new World({ slots: 4, reserve: 1 });
  expect(world.table.reserve).toBe(1);
  const tree = world.addTree(7);
  world.preload();
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  // The root and its two children fill the set: chunks 3 and 4 do not fit
  expect(states(world, tree, 5)).toEqual([
    "resident",
    "resident",
    "resident",
    "absent",
    "absent",
  ]);
  const near = world.latest.get("a")!.at(-1)!;
  expect(world.table.stats()).toMatchObject({ free: 1, wanted: 0 });

  // Another view ranks a child of chunk 2 above chunk 1 by more than the
  // margin: chunk 1 is retired to refill the reserve once chunk 5 takes the free slot
  world.request("b", OTHER, [tree]);
  world.workerStep();
  world.mainStep();
  expect(world.table.stateOf(tree, 5)).toBe("loading");
  world.finishLoad(tree, 5, true);
  expect(world.table.stateOf(tree, 5)).toBe("resident");
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.table.stats()).toMatchObject({ free: 0, retiring: 1 });
  // The list that reads chunk 1 is out of date, and keeps its slot
  expect(world.stale.has(near)).toBe(true);
  const slot = world.table.slotOf(tree, 1)!;
  // A snapshot lists the chunks in a slot, each with the lists that read it
  const listed = world.table.snapshot();
  expect(listed.map(({ chunk, state }) => `${chunk} ${state}`).sort()).toEqual([
    "0 resident",
    "1 retiring",
    "2 resident",
    "5 resident",
  ]);
  expect(listed.find(({ chunk }) => chunk === 1)).toEqual({
    tree,
    chunk: 1,
    state: "retiring",
    slot,
    priority: world.table.priorityOf(tree, 1),
    readers: 1,
    overdue: false,
  });
  expect(listed.find(({ chunk }) => chunk === 0)!.priority).toBe(Infinity);
  expect(new Set(listed.map((entry) => entry.slot)).size).toBe(4);
  // It is a copy
  listed.length = 0;
  expect(world.table.snapshot()).toHaveLength(4);
  world.deliver();
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.pool[slot]).toBe(tree * 2 ** 24 + 1);

  // Released, with the worker's acknowledgement in: the slot is free
  for (const id of [...world.objects.keys()]) {
    if (world.objects.get(id)!.key === "a") {
      world.release(id);
    }
  }
  expect(world.table.stateOf(tree, 1)).toBe("absent");
  expect(world.table.stats()).toMatchObject({ free: 1, retiring: 0 });
  expect(world.table.stats().retired).toBe(1);
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a chunk within the hysteresis of a resident one does not take its place", () => {
  const world = new World({ slots: 4, reserve: 1 });
  const tree = world.addTree(7);
  world.preload();
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  expect(states(world, tree, 3)).toEqual(["resident", "resident", "resident"]);

  // Another view ranks a child of chunk 2 at 1.2 times chunk 1, inside the
  // margin of 1.5: it is wanted less than the chunk in the slot, and stays out
  world.request("b", [9, 0, 6.5, 0, 0, 6, 0], [tree]);
  world.settle();
  expect(world.table.priorityOf(tree, 5)).toBe(6);
  expect(world.table.stateOf(tree, 5)).toBe("absent");
  expect(world.table.stateOf(tree, 1)).toBe("resident");
  expect(world.table.stats()).toMatchObject({
    free: 1,
    retiring: 0,
    retired: 0,
    loads: 3,
    wanted: 0,
  });

  // Past the margin it comes, and chunk 1 is retired
  world.request("b", OTHER, [tree]);
  world.workerStep();
  world.mainStep();
  expect(world.table.stateOf(tree, 5)).toBe("loading");
  world.finishLoad(tree, 5, true);
  expect(world.table.stateOf(tree, 5)).toBe("resident");
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a retired chunk that a list still reads after overdueAfterMs is overdue, and the pool does without its slot until the list is released", () => {
  const world = new World({ slots: 4, reserve: 1 });
  expect(world.table.overdueAfterMs).toBe(2000);
  const tree = world.addTree(7);
  world.preload();
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  const near = world.latest.get("a")!.at(-1)!;
  world.request("b", OTHER, [tree]);
  world.workerStep();
  world.mainStep();
  world.finishLoad(tree, 5, true);
  world.deliver();
  // Chunk 1 is retired under the list of "a", which is never cut again: its
  // slot counts as coming free, so nothing else is retired
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.table.stats()).toMatchObject({
    free: 0,
    retiring: 1,
    overdue: 0,
    resident: 3,
    retired: 1,
  });
  expect(world.wakeAt).toBe(2000);
  const slot = world.table.slotOf(tree, 1)!;

  // Its time is up: the slot is taken as lost. One chunk fewer should be
  // resident, and the lowest one left makes room for the reserve.
  world.settle();
  expect(world.now).toBe(2000);
  expect(world.overdue.has(near)).toBe(true);
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.pool[slot]).toBe(tree * 2 ** 24 + 1);
  expect(world.table.stats()).toMatchObject({
    free: 1,
    retiring: 1,
    overdue: 1,
    resident: 2,
    staged: 0,
    wanted: 0,
    retired: 2,
  });
  expect(states(world, tree, 6)).toEqual([
    "resident",
    "retiring",
    "resident",
    "absent",
    "absent",
    "absent",
  ]);

  // The other view goes on in the smaller pool: its chunk 5 loads again once
  // it is cut for, into the slot kept free
  world.request("b", OTHER, [tree]);
  world.settle();
  expect(world.table.stats()).toMatchObject({ free: 1, overdue: 1, wanted: 0 });

  // The list is released at last: the slot comes back, and so does the room
  world.release(near);
  expect(world.table.stateOf(tree, 1)).toBe("absent");
  expect(world.table.stats()).toMatchObject({
    overdue: 0,
    retiring: 0,
    free: 2,
  });
  world.request("b", OTHER, [tree]);
  world.settle();
  world.request("b", OTHER, [tree]);
  world.settle();
  expect(world.table.stateOf(tree, 5)).toBe("resident");
  expect(world.table.stats()).toMatchObject({ resident: 3, free: 1 });
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a slot is not reused before the worker acknowledges, and a retiring chunk wanted again is shown again", () => {
  const world = new World({ slots: 4, reserve: 1 });
  const tree = world.addTree(7);
  world.preload();
  world.settle();
  world.request("a", NEAR, [tree]);
  world.settle();
  world.release(world.latest.get("a")![0]);
  world.request("a", NEAR, [tree]);
  world.settle();
  const near = world.latest.get("a")![0];
  world.request("b", OTHER, [tree]);
  world.deliver();
  const far = world.latest.get("b")![0];
  world.finishLoad(tree, 5, true);
  // Chunk 1 is retiring: the hide is with the worker, unanswered
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.toWorker.map((message) => message.type)).toContain("hide");
  const slot = world.table.slotOf(tree, 1);

  // The far view goes while a list still reads chunk 1: it is wanted again,
  // and read again from the slot it kept
  world.release(far);
  expect(world.table.stateOf(tree, 1)).toBe("resident");
  expect(world.table.slotOf(tree, 1)).toBe(slot);
  expect(world.toWorker.map((message) => message.type)).toContain("show");
  expect(world.table.stats().loads, "no load for the chunk shown again").toBe(
    4,
  );
  world.deliver();
  // The late acknowledgement of the hide changed nothing
  expect(world.table.stateOf(tree, 1)).toBe("resident");

  // Retired again, and released: no list reads it, but a cut sent before the
  // hide might, so the slot stays until the worker answers
  world.request("b", OTHER, [tree]);
  world.deliver();
  world.finishLoad(tree, 5, true);
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  world.release(near);
  expect(world.table.holdsOf(tree, 1)).toBe(0);
  expect(world.table.stateOf(tree, 1)).toBe("retiring");
  expect(world.table.stats().free).toBe(0);
  world.deliver();
  expect(world.table.stateOf(tree, 1)).toBe("absent");
  expect(world.table.stats().free).toBe(1);
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a failed load is tried again after 1, 2, 4 and then 8 seconds, while its chunk is wanted", () => {
  const world = new World({ slots: 8 });
  const tree = world.addTree(3);
  world.preload();
  const waits: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const before = world.now;
    world.finishLoad(tree, 0, false);
    expect(world.table.stateOf(tree, 0)).toBe("absent");
    expect(world.table.stats().failing).toBe(1);
    expect(world.tick()).toBe(true);
    waits.push(world.now - before);
    expect(world.table.stateOf(tree, 0)).toBe("loading");
  }
  expect(waits).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
  world.finishLoad(tree, 0, true);
  expect(world.table.stats()).toMatchObject({ failing: 0, failures: 6 });

  // A chunk that fails and is no longer wanted is left alone
  world.request("a", NEAR, [tree]);
  world.deliver();
  world.finishLoad(tree, 1, false);
  expect(world.wakeAt).toBe(world.now + 1000);
  world.release(world.latest.get("a")![0]);
  world.settle();
  expect(states(world, tree, 3)).toEqual(["resident", "absent", "absent"]);
  expect(world.loads.size).toBe(0);
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: loads of chunks that are no longer wanted stop, and their late results change nothing", () => {
  const world = new World({ slots: 8 });
  const tree = world.addTree(3);
  world.preload();
  world.settle();
  world.request("a", NEAR, [tree]);
  world.workerStep();
  world.mainStep();
  expect(world.loads.size).toBe(2);
  // The object goes before its chunks arrive
  world.release(world.latest.get("a")![0]);
  expect(world.loads.size).toBe(0);
  expect(world.ghosts.length).toBe(2);
  expect(states(world, tree, 3)).toEqual(["resident", "absent", "absent"]);
  world.finishGhost(0, true);
  // Even a failure for good, of a load that was stopped, says nothing of its chunk
  world.finishGhost(0, false, true);
  expect(states(world, tree, 3)).toEqual(["resident", "absent", "absent"]);
  expect(world.staged.size).toBe(0);
  expect(world.table.stats()).toMatchObject({ failing: 0, dead: 0, free: 7 });
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a chunk whose load failed for good is not loaded again, and its tree and the others go on without it", () => {
  const world = new World({ slots: 16 });
  const [a, b] = [world.addTree(7), world.addTree(7)];
  world.preload();
  world.settle();
  const cut = (trees: number[]) => {
    world.request("k", NEAR, trees);
    world.deliver();
  };
  const releaseAll = () =>
    world.batch(() =>
      [...world.objects.keys()].forEach((id) => world.release(id)),
    );

  // A child of tree a fails for good while its other child and tree b load
  cut([a, b]);
  expect(states(world, a, 3)).toEqual(["resident", "loading", "loading"]);
  world.finishLoad(a, 1, false, true);
  expect(world.table.isDead(a, 1)).toBe(true);
  expect(world.table.stateOf(a, 1)).toBe("absent");
  // No retry is due, and the chunk is no longer among those that should be resident
  expect(world.wakeAt).toBe(Infinity);
  expect(world.table.stats()).toMatchObject({
    dead: 1,
    failing: 0,
    failures: 1,
    wanted: 0,
  });
  world.settle();
  expect(states(world, a, 3)).toEqual(["resident", "absent", "resident"]);
  expect(states(world, b, 3)).toEqual(["resident", "resident", "resident"]);

  // Tree b goes on down to its children's children, and tree a's stay unknown
  cut([a, b]);
  world.settle();
  expect(states(world, b, 5).slice(3)).toEqual(["resident", "resident"]);
  expect(states(world, a, 5).slice(3)).toEqual(["absent", "absent"]);

  // Later cuts miss the chunk again, and nothing loads it or waits to: the
  // table is at rest
  for (let i = 0; i < 3; i += 1) {
    cut([a, b]);
    expect(world.loads.size).toBe(0);
    expect(world.laterDue || world.wakeAt < Infinity).toBe(false);
  }
  expect(world.table.stats()).toMatchObject({
    dead: 1,
    wanted: 0,
    loading: 0,
    staged: 0,
  });
  // It is remembered once nothing asks for it
  releaseAll();
  world.settle();
  expect(world.table.isDead(a, 1)).toBe(true);
  cut([a]);
  expect(world.loads.size).toBe(0);

  // A root that failed for good: its tree draws nothing, waits for no slot
  // and is not asked for again
  const c = world.addTree(7);
  cut([c]);
  expect(world.table.stateOf(c, 0)).toBe("loading");
  world.finishLoad(c, 0, false, true);
  world.settle();
  expect(world.roots.has(c)).toBe(false);
  expect(world.table.stats()).toMatchObject({
    dead: 2,
    rootless: 0,
    wanted: 0,
  });
  cut([c]);
  expect(world.latest.get("k")).toEqual([]);
  expect(world.loads.size).toBe(0);
  // From another distance it asks for nothing, where a root still to come
  // asks for a planning step
  const want = (of: World, tree: number) =>
    of.table.apply({ type: "want", trees: [tree], distances: [3] });
  expect(want(world, c)).toEqual([]);
  const fresh = new World({ slots: 16 });
  expect(want(fresh, fresh.addTree(7))).toEqual([{ type: "schedule" }]);

  // Removing a tree forgets what failed of it, and a tree added again loads anew
  releaseAll();
  world.removeTree(a);
  world.removeTree(c);
  world.settle();
  expect(world.table.stats()).toMatchObject({ dead: 0, held: 0 });
  const again = world.addTree(7);
  cut([again]);
  world.settle();
  expect(world.table.stateOf(again, 0)).toBe("resident");
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a removed tree's chunks keep their slots for the lists that read them, until release and the worker's answer", () => {
  const world = new World({ slots: 16 });
  const [a, b] = [world.addTree(3), world.addTree(3)];
  world.preload();
  world.settle();
  world.request("k", NEAR, [a, b]);
  world.deliver();
  const [objectA, objectB] = world.latest.get("k")!;
  expect(world.loads.size).toBe(4);
  // A cut in flight when the tree goes still returns a list that reads it
  world.request("k", NEAR, [a, b]);
  world.workerStep();
  world.removeTree(a);
  expect(world.table.hasTree(a)).toBe(false);
  expect(world.table.stats()).toMatchObject({ held: 1, loading: 2 });
  expect(world.loads.size, "its loads stopped").toBe(2);
  world.mainStep();
  const late = world.latest.get("k")!;
  expect(world.objects.get(late[0])!.tree).toBe(a);
  expect(world.table.holdsOf(a, 0)).toBe(2);
  world.settle();
  // Released by one, still read by the other
  world.release(objectA);
  expect(world.table.stats().held).toBe(1);
  world.release(late[0]);
  expect(world.table.stats()).toMatchObject({ held: 0 });
  expect(world.table.stateOf(a, 0)).toBe("absent");
  // The other tree is untouched
  expect(world.table.stateOf(b, 0)).toBe("resident");
  expect(world.table.holdsOf(b, 0)).toBe(2);
  world.release(objectB);
  world.release(late[1]);
  expect(world.check()).toBeUndefined();
  expect(() => world.table.apply({ type: "release", id: objectB })).toThrow(
    "is not live",
  );
  expect(() =>
    world.table.apply({ type: "addTree", tree: b, chunks: 3 }),
  ).toThrow("added twice");
});

test("LodPageTable: roots asked for ahead load in the order added and come before every claim, those past the slots wait without one, and a step places placeLimit chunks", () => {
  const world = new World({ slots: 4, reserve: 1, placeLimit: 2, window: 8 });
  const trees = [0, 1, 2, 3, 4].map(() => world.addTree(3));
  expect(world.table.stats()).toMatchObject({ loading: 0, rootless: 0 });
  world.preload();
  expect(world.table.stats()).toMatchObject({ loading: 3, rootless: 2 });
  world.batch(() => {
    for (const tree of trees.slice(0, 3)) {
      world.finishLoad(tree, 0, true);
    }
  });
  // Two placed by the step, the third after a frame's time
  expect(world.table.stats()).toMatchObject({ resident: 2, staged: 1 });
  expect(world.laterDue).toBe(true);
  world.tick();
  expect(world.table.stats()).toMatchObject({
    resident: 3,
    staged: 0,
    free: 1,
    rootless: 2,
  });
  // A claim, however high, takes no root's place
  world.request("k", [1e9, 1e9, 1e9], trees);
  world.settle();
  expect(world.latest.get("k")!.length).toBe(3);
  expect(world.table.stats()).toMatchObject({ resident: 3, rootless: 2 });
  // A tree removed makes room for the next root
  world.release(world.latest.get("k")![0]);
  world.removeTree(trees[0]);
  world.settle();
  expect(world.table.stateOf(trees[3], 0)).toBe("resident");
  expect(world.table.stats()).toMatchObject({ rootless: 1, held: 0 });
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: roots load nearest first, by the distance of the viewpoint that last asked, and those asked for ahead after them", () => {
  const world = new World({ slots: 16, window: 1 });
  const all = [0, 1, 2, 3, 4, 5].map(() => world.addTree(1));
  const [a, b, c, d, e, f] = all;
  const loading = () =>
    all.filter((tree) => world.table.stateOf(tree, 0) === "loading");
  expect(loading(), "none before a request").toEqual([]);

  // A camera nearest to e, then d, c and a. It does not place b.
  world.request("k", [1], [a, c, d, e], false, (tree) => 10 - tree);
  world.deliver();
  expect(loading()).toEqual([e]);
  world.preload([f]);

  // A second viewpoint, next to b: its distances count from now on
  world.request("j", [1], [b, c, d], false, (tree) => (tree === b ? 1 : 100));
  world.deliver();
  expect(loading(), "a load under way goes on").toEqual([e]);
  world.finishLoad(e, 0, true);
  expect(loading()).toEqual([b]);

  // The first asks again, from nearer to c than to d, and leaves a out: no
  // viewpoint asks for a now, so its root is not loaded
  world.request("k", [1], [c, d], false, (tree) => (tree === c ? 2 : 3));
  world.deliver();
  for (const [done, next] of [
    [b, c],
    [c, d],
    [d, f],
  ]) {
    world.finishLoad(done, 0, true);
    expect(loading()).toEqual([next]);
  }
  world.settle();
  expect(world.table.stateOf(a, 0)).toBe("absent");
  expect(world.table.stats()).toMatchObject({ resident: 5, rootless: 0 });
  // Until one asks for it again
  world.request("k", [1], [a, c, d]);
  world.settle();
  expect(world.table.stateOf(a, 0)).toBe("resident");
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: the root of a tree that no view asks for and no list reads stays while there is room, and is the first to go after what nothing wants", () => {
  // Room for 4 chunks
  const world = new World({ slots: 5, reserve: 1 });
  const [a, b, c, d] = [0, 1, 2, 3].map(() => world.addTree(3));
  // A view of one tree at a time, whose last objects are released
  const show = (trees: number[], view: View = [9]) => {
    const before = world.latest.get("k") ?? [];
    world.request("k", view, trees);
    world.deliver();
    world.batch(() => before.forEach((id) => world.release(id)));
    world.settle();
  };
  const roots = () =>
    [a, b, c, d].map((tree) => world.table.stateOf(tree, 0) === "resident");
  for (const tree of [a, b, c]) {
    show([tree]);
    show([tree]);
  }
  // With room for them, the roots of the trees left behind stay
  expect(roots()).toEqual([true, true, true, false]);
  expect(world.table.stats()).toMatchObject({ retired: 0, loads: 3 });
  // One that is still here draws at once when its tree comes back
  world.request("k", [9], [a]);
  world.deliver();
  expect(world.latest.get("k")).toHaveLength(1);
  expect(world.table.stats().loads).toBe(3);
  world.batch(() =>
    [...world.objects.keys()].slice(0, -1).forEach((id) => world.release(id)),
  );

  // A new view needs three chunks: the roots left longest ago make room
  show([d], [9, 5, 4]);
  show([d], [9, 5, 4]);
  expect(roots()).toEqual([true, false, false, true]);
  expect(world.table.stateOf(d, 1)).toBe("resident");
  expect(world.table.stateOf(d, 2)).toBe("resident");
  // They are not loaded again for as long as nothing asks for them, though there is room
  show([d]);
  expect(world.table.stats()).toMatchObject({ loading: 0, wanted: 0 });
  expect(roots()).toEqual([true, false, false, true]);

  // A tree that is drawn keeps its root, though no view asks for it: here one that the view leaves out
  show([d, a]);
  const kept = world.latest
    .get("k")!
    .find((id) => world.objects.get(id)!.tree === a)!;
  world.request("k", [9, 5, 4], [d]);
  world.deliver();
  world.settle();
  world.request("k", [9, 5, 4], [d]);
  world.settle();
  expect(world.table.priorityOf(a, 0)).toBe(Infinity);
  expect(world.table.stateOf(a, 0)).toBe("resident");
  world.release(kept);
  expect(world.table.priorityOf(a, 0)).toBeLessThan(1e-30);
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: a root that is loading when its tree is left out goes on while there is room, and stops where a view needs its place", () => {
  // Room for 2 chunks
  const world = new World({ slots: 3, reserve: 1 });
  const [a, b, c] = [0, 1, 2].map(() => world.addTree(1));
  world.request("k", [9], [a]);
  world.deliver();
  world.request("k", [9], [b]);
  world.deliver();
  expect([a, b].map((tree) => world.table.stateOf(tree, 0))).toEqual([
    "loading",
    "loading",
  ]);
  world.request("j", [9], [c]);
  world.deliver();
  expect([a, b, c].map((tree) => world.table.stateOf(tree, 0))).toEqual([
    "absent",
    "loading",
    "loading",
  ]);
  world.settle();
  expect(world.table.stats()).toMatchObject({ resident: 2, rootless: 0 });

  // A root asked for ahead is held until a view that was given its tree leaves it out
  world.preload([a]);
  expect(world.table.stats()).toMatchObject({ rootless: 1 });
  world.request("k", [9], []);
  world.settle();
  expect(world.table.stateOf(a, 0)).toBe("resident");
  expect(world.table.stats()).toMatchObject({ rootless: 0 });
  world.request("j", [9], [b, c]);
  world.settle();
  expect(world.table.stateOf(a, 0)).toBe("resident");
  expect(world.table.stats()).toMatchObject({ rootless: 1 });
  world.request("j", [9], [a, b, c]);
  world.deliver();
  world.request("j", [9], [b, c]);
  world.settle();
  expect(world.table.stateOf(a, 0), "while a list reads it").toBe("resident");
  world.batch(() =>
    [...world.objects.keys()].forEach((id) => world.release(id)),
  );
  world.settle();
  expect(world.table.stateOf(a, 0)).toBe("absent");
  expect(world.table.stats()).toMatchObject({ resident: 2, rootless: 0 });
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: an overdue chunk that ranks next is shown again in the slot it kept", () => {
  const world = new World({ slots: 3, reserve: 1 });
  const tree = world.addTree(3);
  const cut = (key: string, view: View) => {
    world.request(key, view, [tree]);
    world.settle();
    return world.latest.get(key)![0];
  };
  // A list reads chunk 1, and is never replaced
  world.preload();
  world.settle();
  cut("frozen", [9, 5]);
  const frozen = cut("frozen", [9, 5]);
  const slot = world.table.slotOf(tree, 1);
  // Chunk 2 outranks it for a while
  world.release([...world.objects.keys()].find((id) => id !== frozen)!);
  const other = cut("other", [9, 0, 8]);
  expect(states(world, tree, 3)).toEqual(["resident", "retiring", "absent"]);
  expect(world.table.stats()).toMatchObject({ overdue: 1, free: 1 });
  // Once that view goes, nothing else is above chunk 1
  world.release(other);
  world.settle();
  expect(states(world, tree, 3)).toEqual(["resident", "resident", "absent"]);
  expect(world.table.slotOf(tree, 1)).toBe(slot);
  expect(world.table.stats()).toMatchObject({ overdue: 0, free: 1 });
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: in a pool of fewer slots than trees the nearest roots come, and one that is held keeps its place when the camera moves", () => {
  // Room for two roots
  const world = new World({ slots: 3, reserve: 1, window: 8 });
  const trees = [0, 1, 2, 3].map(() => world.addTree(1));
  const states = () => trees.map((tree) => world.table.stateOf(tree, 0));
  // The last two are nearest
  world.request("k", [1], trees, false, (tree) => 10 - tree);
  expect(states()).toEqual(["absent", "absent", "loading", "loading"]);
  expect(world.table.stats()).toMatchObject({ rootless: 2 });

  // The camera goes to the other end while they load: nothing is given up
  world.deliver();
  world.request("k", [1], trees, false, (tree) => tree + 1);
  world.deliver();
  expect(states()).toEqual(["absent", "absent", "loading", "loading"]);
  expect(world.ghosts.length, "no load was stopped").toBe(0);
  world.settle();
  expect(states()).toEqual(["absent", "absent", "resident", "resident"]);
  expect(world.table.stats()).toMatchObject({ rootless: 2, retired: 0 });

  // A slot that comes free goes to the nearest root now
  world.removeTree(trees[3]);
  world.settle();
  expect(states()).toEqual(["resident", "absent", "resident", "absent"]);
  expect(world.table.stats()).toMatchObject({ rootless: 1, held: 0 });
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: disposing the selector empties the pager for a new one, and held slots wait for their lists", () => {
  const world = new World({ slots: 6 });
  const tree = world.addTree(3);
  world.preload();
  world.settle();
  world.request("k", NEAR, [tree]);
  world.settle();
  world.request("k", NEAR, [tree]);
  world.settle();
  const objects = [...world.objects.keys()];
  world.request("k", FAR, [tree]);
  world.dispose();
  expect(world.requests.size, "the request was cancelled").toBe(0);
  expect(world.table.hasTree(tree)).toBe(false);
  // The lists still read their slots, with no worker left to wait for
  expect(world.table.stats()).toMatchObject({ held: 3, resident: 0 });
  objects.forEach((id) => world.release(id));
  expect(world.table.stats()).toMatchObject({ held: 0, free: 6, claims: 0 });
  // A new selector streams the tree again
  const again = world.addTree(3);
  world.preload();
  world.settle();
  world.request("k", NEAR, [again]);
  world.settle();
  expect(world.latest.get("k")!.length).toBe(1);
  expect(world.check()).toBeUndefined();
});

test("LodPageTable: ranked lists each tree's chunks from the least needed to the most", () => {
  const world = new World({ slots: 16 });
  const [a, b] = [world.addTree(7), world.addTree(7)];
  world.preload();
  world.settle();
  for (let i = 0; i < 3; i += 1) {
    world.request("k", NEAR, [a]);
    world.request("j", FAR, [b]);
    world.settle();
  }
  const ranked = world.table.ranked();
  expect(ranked.get(a)).toEqual([4, 3, 2, 1, 0]);
  expect(ranked.get(b)).toEqual([6, 5, 2, 0]);
  expect(new LodPageTable({ slots: 1 }).reserve).toBe(0);
  expect(new LodPageTable({ slots: 256 }).reserve).toBe(8);
  expect(new LodPageTable({ slots: 5, reserve: 9 }).reserve).toBe(4);
  expect(() => new LodPageTable({ slots: 0 })).toThrow("at least one slot");
});

test("LodPageTable refuses options that are no counts or times, by name", () => {
  for (const [options, name] of [
    [{ slots: 2.5 }, "slots"],
    [{ slots: 4, reserve: -1 }, "reserve"],
    [{ slots: 4, reserve: 1.5 }, "reserve"],
    [{ slots: 4, window: 0 }, "window"],
    [{ slots: 4, window: NaN }, "window"],
    [{ slots: 4, placeLimit: 0.5 }, "placeLimit"],
    [{ slots: 4, hysteresis: 0.5 }, "hysteresis"],
    [{ slots: 4, retryDelayMs: NaN }, "retryDelayMs"],
    [{ slots: 4, maxRetryDelayMs: -1 }, "maxRetryDelayMs"],
    [{ slots: 4, overdueAfterMs: NaN }, "overdueAfterMs"],
  ] as const) {
    expect(() => new LodPageTable(options), name).toThrow(
      `LodPageTable: ${name} must be`,
    );
  }
  // A wait may have no end
  expect(
    new LodPageTable({ slots: 4, overdueAfterMs: Infinity }).overdueAfterMs,
  ).toBe(Infinity);
});
