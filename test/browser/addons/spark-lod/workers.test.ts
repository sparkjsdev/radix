import { expect, test, vi } from "vitest";
import {
  LodWorker,
  LodWorkers,
  WorkerLost,
} from "../../../../addons/spark-lod/workers.js";

test("LodWorker runs handlers on the library's core module, in the order of the calls", async () => {
  const worker = new LodWorker();
  try {
    const replies: number[] = [];
    await Promise.all(
      [1, 2, 3, 4].map((value) =>
        worker
          .call("ping", { value })
          .then((reply) => replies.push(reply.value)),
      ),
    );
    expect(replies).toEqual([1, 2, 3, 4]);
    await expect(
      worker.call("nothing" as "ping", { value: 0 }),
    ).rejects.toThrow("Unknown worker call nothing");
  } finally {
    worker.terminate();
  }
  await expect(worker.call("ping", { value: 5 })).rejects.toThrow(
    "Worker terminated",
  );
});

test("LodWorkers shares up to SIZE workers between calls", async () => {
  const replies = await Promise.all(
    Array.from({ length: 12 }, (_, value) =>
      LodWorkers.call("ping", { value }),
    ),
  );
  expect(replies.map((reply) => reply.value)).toEqual(
    Array.from({ length: 12 }, (_, value) => value),
  );
});

const pool = LodWorkers as unknown as {
  workers: LodWorker[];
  idle: LodWorker[];
  waiting: unknown[];
};

test("LodWorkers: an abort ends a call that waits for a worker, and the calls behind it go on", async () => {
  // Every worker is busy for a while
  let done = 0;
  const busy = Array.from({ length: LodWorkers.SIZE }, (_, value) =>
    LodWorkers.call("ping", { value, wait: 300 }).then(() => (done += 1)),
  );
  const controller = new AbortController();
  const waiting = LodWorkers.call(
    "ping",
    { value: 9 },
    { signal: controller.signal },
  );
  const behind = LodWorkers.call("ping", { value: 10 });
  expect(pool.waiting).toHaveLength(2);
  controller.abort(new Error("no longer wanted"));
  await expect(waiting).rejects.toThrow("no longer wanted");
  // At once: no worker has come back yet
  expect(done).toBe(0);
  expect(pool.waiting).toHaveLength(1);
  expect((await behind).value).toBe(10);
  await Promise.all(busy);
  expect(pool.idle).toHaveLength(LodWorkers.SIZE);
  // A signal that is aborted already ends a call before it takes a worker
  await expect(
    LodWorkers.call("ping", { value: 1 }, { signal: controller.signal }),
  ).rejects.toThrow("no longer wanted");
  expect(pool.idle).toHaveLength(LodWorkers.SIZE);
});

test("LodWorkers: a worker that fails while idle leaves the pool at once, and no call is given it", async () => {
  await Promise.all(
    Array.from({ length: LodWorkers.SIZE }, (_, value) =>
      LodWorkers.call("ping", { value, wait: 20 }),
    ),
  );
  expect(pool.idle).toHaveLength(LodWorkers.SIZE);
  // The one the next call would take
  const doomed = pool.idle.at(-1)!;
  (doomed as unknown as { worker: Worker }).worker.dispatchEvent(
    new ErrorEvent("error", { message: "out of memory", cancelable: true }),
  );
  expect(doomed.dead?.message).toBe("Worker failed: out of memory");
  expect(doomed.dead).toBeInstanceOf(WorkerLost);
  expect(pool.workers).not.toContain(doomed);
  expect(pool.idle).not.toContain(doomed);
  expect((await LodWorkers.call("ping", { value: 3 })).value).toBe(3);
  // The pool is whole again once it needs to be
  const replies = await Promise.all(
    Array.from({ length: 8 }, (_, value) =>
      LodWorkers.call("ping", { value, wait: 20 }),
    ),
  );
  expect(replies.map((reply) => reply.value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(pool.workers).toHaveLength(LodWorkers.SIZE);
  expect(pool.workers.some((worker) => worker.dead)).toBe(false);

  // A worker that fails under a call: the call rejects with what says so,
  // and a call that waits gets a new worker
  const calls = Array.from({ length: LodWorkers.SIZE + 1 }, (_, value) =>
    LodWorkers.call("ping", { value, wait: 100 }).then(
      (reply) => reply.value,
      (error: Error) => error,
    ),
  );
  const busy = pool.workers[0];
  (busy as unknown as { worker: Worker }).worker.dispatchEvent(
    new ErrorEvent("error", { message: "crashed", cancelable: true }),
  );
  const results = await Promise.all(calls);
  const lost = results.filter((result) => result instanceof WorkerLost);
  expect(lost).toHaveLength(1);
  expect(results.filter((result) => typeof result === "number")).toHaveLength(
    LodWorkers.SIZE,
  );
  expect(pool.workers).toHaveLength(LodWorkers.SIZE);
  expect(pool.workers).not.toContain(busy);
});

test("LodWorkers: a worker that gives no reply within a call's timeoutMs is taken for lost and replaced, and the call may be made again", async () => {
  // A handler that never answers, as a decode that hangs
  const silent = LodWorkers.call(
    "ping",
    { value: 1, wait: 600_000 },
    { timeoutMs: 40 },
  ).catch((error: Error) => error);
  const busy = pool.workers.find((worker) => !pool.idle.includes(worker))!;
  const lost = await silent;
  expect(lost).toBeInstanceOf(WorkerLost);
  expect((lost as Error).message).toBe(
    "Worker gave no reply to ping for 40 ms",
  );
  expect(busy.dead).toBe(lost);
  expect(pool.workers).not.toContain(busy);
  // A call that answers in time leaves its worker in the pool, and no timer behind
  const reply = await LodWorkers.call(
    "ping",
    { value: 2 },
    { timeoutMs: 20_000 },
  );
  expect(reply.value).toBe(2);
  expect(pool.workers.some((worker) => worker.dead)).toBe(false);
  // Without a limit a call takes as long as it takes
  expect(
    (
      await LodWorkers.call(
        "ping",
        { value: 3, wait: 80 },
        { timeoutMs: Infinity },
      )
    ).value,
  ).toBe(3);
});

test("LodWorkers: a worker whose call was aborted comes back once it has replied, and one that never replies is replaced", async () => {
  // Aborts a call that a worker is at, and gives that worker
  const abort = async (wait: number, timeoutMs?: number) => {
    const controller = new AbortController();
    const call = LodWorkers.call(
      "ping",
      { value: 1, wait },
      { signal: controller.signal, timeoutMs },
    ).catch((error: Error) => error);
    const held = pool.workers.find((worker) => !pool.idle.includes(worker))!;
    // Once the worker has been sent the call
    await vi.waitFor(() => expect(held.busy).toBe(true));
    controller.abort(new Error("no longer wanted"));
    expect(((await call) as Error).message).toBe("no longer wanted");
    return held;
  };
  // At work still when its call ended: the next call goes to another worker
  const slow = await abort(200, 20_000);
  expect(pool.idle).not.toContain(slow);
  expect((await LodWorkers.call("ping", { value: 2 })).value).toBe(2);
  await vi.waitFor(() => expect(pool.idle).toContain(slow));
  expect(slow.dead).toBeUndefined();

  // One that hangs is never given a call, and its call's limit still ends it
  const hung = await abort(600_000, 100);
  expect(pool.idle).not.toContain(hung);
  const replies = await Promise.all(
    Array.from({ length: 8 }, (_, value) => LodWorkers.call("ping", { value })),
  );
  expect(replies.map((reply) => reply.value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  await vi.waitFor(() => expect(pool.workers).not.toContain(hung));
  expect(hung.dead).toBeInstanceOf(WorkerLost);

  // So does a limit of the pool's own, for a call that had none
  const { ABORTED_MS } = LodWorkers;
  LodWorkers.ABORTED_MS = 100;
  try {
    const unlimited = await abort(600_000);
    expect(pool.idle).not.toContain(unlimited);
    await vi.waitFor(() => expect(pool.workers).not.toContain(unlimited));
    expect(unlimited.dead).toBeInstanceOf(WorkerLost);
  } finally {
    LodWorkers.ABORTED_MS = ABORTED_MS;
  }
});
