import { expect, test } from "vitest";
import { LodQueue } from "../../../../../addons/spark-lod/core/LodQueue.js";

test("LodQueue: a key that is removed has its requests cancelled, and the one in flight only holds its place until its reply", () => {
  const queue = new LodQueue();
  const request = (id: number, key: string) =>
    queue.apply({ type: "request", id, key, queue: true });
  request(1, "a");
  request(2, "b");
  request(3, "a");
  expect(queue.apply({ type: "removeKey", key: "a" })).toEqual([
    { type: "cancel", id: 1 },
    { type: "cancel", id: 3 },
  ]);
  expect(queue.isBusy("a")).toBe(false);
  expect(queue.isBusy("b")).toBe(true);
  expect(queue.invariants()).toBeUndefined();
  // The worker is still at the first: used again, the key waits like any other
  expect(request(4, "a")).toEqual([]);
  expect(queue.isBusy("a")).toBe(true);
  // Removed again, what is in flight is not cancelled twice
  expect(queue.apply({ type: "removeKey", key: "a" })).toEqual([
    { type: "cancel", id: 4 },
  ]);
  expect(request(5, "a")).toEqual([]);
  // Its reply resolves nothing and lets the next one go
  expect(queue.apply({ type: "reply", id: 1, epoch: 0 })).toEqual([
    { type: "post", id: 2, epoch: 0 },
  ]);
  expect(queue.isBusy("a")).toBe(true);
  expect(queue.invariants()).toBeUndefined();
  expect(queue.apply({ type: "reply", id: 2, epoch: 0 })).toEqual([
    { type: "resolve", id: 2 },
    { type: "post", id: 5, epoch: 0 },
  ]);
  // One that waits for a removed key's reply when the selector stops
  queue.apply({ type: "removeKey", key: "a" });
  expect(queue.apply({ type: "stop" })).toEqual([]);
  expect(queue.apply({ type: "removeKey", key: "nothing" })).toEqual([]);
  expect(queue.invariants()).toBeUndefined();
});

test("LodQueue: one request per key unless it asks to queue, one with the worker at a time, in the order they joined", () => {
  const queue = new LodQueue();
  const types = (effects: { type: string; id: number }[]) =>
    effects.map(({ type, id }) => `${type} ${id}`);
  expect(
    types(queue.apply({ type: "request", id: 1, key: "a", queue: false })),
  ).toEqual(["post 1"]);
  expect(queue.isBusy("a")).toBe(true);
  expect(queue.isBusy("b")).toBe(false);
  // The key is busy: refused, unless it asks to queue
  expect(
    types(queue.apply({ type: "request", id: 2, key: "a", queue: false })),
  ).toEqual(["refuse 2"]);
  expect(
    types(queue.apply({ type: "request", id: 3, key: "b", queue: false })),
  ).toEqual([]);
  expect(
    types(queue.apply({ type: "request", id: 4, key: "a", queue: true })),
  ).toEqual([]);
  expect(queue.size).toBe(3);
  expect(queue.invariants()).toBeUndefined();
  // Another key is never starved: it is next
  expect(types(queue.apply({ type: "reply", id: 1, epoch: 0 }))).toEqual([
    "resolve 1",
    "post 3",
  ]);
  expect(queue.isBusy("a")).toBe(true);
  expect(types(queue.apply({ type: "reply", id: 3, epoch: 0 }))).toEqual([
    "resolve 3",
    "post 4",
  ]);
  expect(queue.isBusy("b")).toBe(false);
  expect(() => queue.apply({ type: "reply", id: 9, epoch: 0 })).toThrow(
    "answered while 4",
  );
  // Stopped: what is outstanding is cancelled, and a late reply changes nothing
  queue.apply({ type: "request", id: 5, key: "c", queue: false });
  expect(types(queue.apply({ type: "stop" }))).toEqual([
    "cancel 4",
    "cancel 5",
  ]);
  expect(queue.apply({ type: "reply", id: 4, epoch: 0 })).toEqual([]);
  expect(
    types(queue.apply({ type: "request", id: 6, key: "a", queue: false })),
  ).toEqual(["cancel 6"]);
  expect(queue.size).toBe(0);
  expect(queue.invariants()).toBeUndefined();
});
