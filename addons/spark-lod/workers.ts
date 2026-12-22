// Module workers that run lodWorker.ts on the core module of the library's pool workers
import {
  ArrayData,
  WorkerPool,
  type Progress,
  type ProgressStage,
} from "@sparkjsdev/radix";
// oxlint-disable-next-line import/extensions
import code from "./lodWorker?module&inline";
import type { LodWorkerHandlers } from "./lodWorker.js";
import { bindCore } from "./workerCode.js";

export type LodWorkerCall = keyof LodWorkerHandlers & string;
export type LodWorkerArgs<N extends LodWorkerCall> = Parameters<
  LodWorkerHandlers[N]
>[0];
export type LodWorkerResult<N extends LodWorkerCall> = Awaited<
  ReturnType<LodWorkerHandlers[N]>
>;

export interface LodCallOptions {
  onProgress?: Progress;
  // Aborting rejects the call at once and aborts the handler's signal
  signal?: AbortSignal;
  // Aborting also terminates the call's worker, which LodWorkers replaces: for
  // a handler that reads no message until it is done, so never sees the abort
  terminate?: boolean;
  // The longest LodWorkers waits for the reply, in milliseconds. Its worker is
  // then terminated and replaced, and the call rejects with WorkerLost.
  timeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: Progress;
}

// What a call rejects with when its worker failed or was stopped: it says
// nothing of what the call asked for, which may be asked again
export class WorkerLost extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerLost";
  }
}

const blobUrl = (text: string) =>
  URL.createObjectURL(new Blob([text], { type: "text/javascript" }));

let startUrl: string | undefined;
let nextId = 1;

// A worker's startup code, made on first use so importing the add-on makes no
// blob URL. Its imports are static, so a page's CSP needs only worker-src blob:
function workerUrl() {
  if (!startUrl) {
    const module = blobUrl(bindCore(code, WorkerPool.coreUrl));
    startUrl = blobUrl(
      `import { serve } from ${JSON.stringify(module)}; serve();`,
    );
  }
  return startUrl;
}

// One worker that runs the add-on's handlers, its messages handled in the order
// sent. Arrays in arguments and results are transferred.
export class LodWorker {
  // Set once the worker failed or was terminated: every call then rejects with it
  dead?: Error;
  // Called once when the worker fails by itself
  onFailure?: (error: Error) => void;
  // Called once when it has replied to every call, or is gone
  onQuiet?: () => void;
  // The calls it has not replied to, those that were aborted among them
  private readonly unanswered = new Set<number>();
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();

  constructor() {
    this.worker = new Worker(workerUrl(), { type: "module" });
    this.worker.onmessage = (
      event: MessageEvent<{
        id: number;
        result?: unknown;
        error?: string;
        progress?: [number, ProgressStage];
      }>,
    ) => {
      const { id, result, error, progress } = event.data;
      const entry = this.pending.get(id);
      if (progress) {
        entry?.onProgress?.(progress[0], progress[1]);
        return;
      }
      this.pending.delete(id);
      if (error !== undefined) {
        entry?.reject(new Error(error));
      } else {
        entry?.resolve(result);
      }
      this.unanswered.delete(id);
      this.quiet();
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.fail(
        new WorkerLost(`Worker failed: ${event.message || "uncaught error"}`),
      );
    };
    this.worker.onmessageerror = () =>
      this.fail(new WorkerLost("Worker message could not be deserialized"));
  }

  // Whether it still has a call to reply to, an aborted one included
  get busy(): boolean {
    return this.unanswered.size > 0;
  }

  call<N extends LodWorkerCall>(
    name: N,
    args: LodWorkerArgs<N>,
    { onProgress, signal }: LodCallOptions = {},
  ): Promise<LodWorkerResult<N>> {
    if (this.dead) {
      return Promise.reject(this.dead);
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason as Error);
    }
    const id = nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const abort = () => {
        this.pending.delete(id);
        this.worker.postMessage({ id, cancel: true });
        reject(signal!.reason as Error);
      };
      const settle =
        <T>(finish: (value: T) => void) =>
        (value: T) => {
          signal?.removeEventListener("abort", abort);
          finish(value);
        };
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: settle(resolve),
        reject: settle(reject),
        onProgress,
      });
      this.worker.postMessage(
        { id, name, args },
        { transfer: ArrayData.transferables(args) },
      );
      this.unanswered.add(id);
    }) as Promise<LodWorkerResult<N>>;
  }

  // Stops the worker and rejects its pending calls
  terminate(reason: Error = new WorkerLost("Worker terminated")) {
    this.dead ??= reason;
    this.worker.terminate();
    this.pending.forEach(({ reject }) => reject(reason));
    this.pending.clear();
    this.unanswered.clear();
    this.quiet();
  }

  private quiet() {
    if (!this.busy) {
      const { onQuiet } = this;
      this.onQuiet = undefined;
      onQuiet?.();
    }
  }

  private fail(error: Error) {
    const first = !this.dead;
    this.terminate(error);
    if (first) {
      this.onFailure?.(error);
    }
  }
}

// The workers for calls that keep no state in their worker: file and chunk
// decodes and tree builds. Up to SIZE of them, each made when a call first
// needs it, and shared by every pager and source of the page.
export class LodWorkers {
  static SIZE = 4;
  // The longest a worker may take to reply to a call that was aborted and had
  // no limit of its own, in milliseconds
  static ABORTED_MS = 30_000;

  private static workers: LodWorker[] = [];
  private static idle: LodWorker[] = [];
  private static waiting: ((worker: LodWorker) => void)[] = [];

  // Whether this context can make workers, which a page can and Node and workers cannot
  static get available(): boolean {
    return WorkerPool.available;
  }

  // Runs a handler on the next free worker, in the order of the calls. An
  // abort ends the call at once, also while it waits for a worker. The call's
  // worker comes back once it has replied: one that is at work still, or that
  // hangs, would keep the next call waiting.
  static async call<N extends LodWorkerCall>(
    name: N,
    args: LodWorkerArgs<N>,
    options: LodCallOptions = {},
  ): Promise<LodWorkerResult<N>> {
    const { signal, terminate, timeoutMs } = options;
    const worker = await LodWorkers.take(signal);
    const stop = () => worker.terminate(signal!.reason as Error);
    if (terminate) {
      signal?.addEventListener("abort", stop, { once: true });
    }
    // A worker that stays silent would keep its call, and its place, for good
    const limit = (ms: number) =>
      setTimeout(
        () =>
          worker.terminate(
            new WorkerLost(`Worker gave no reply to ${name} for ${ms} ms`),
          ),
        ms,
      );
    let silent =
      timeoutMs !== undefined && Number.isFinite(timeoutMs)
        ? limit(timeoutMs)
        : undefined;
    const back = () => {
      clearTimeout(silent);
      LodWorkers.give(worker);
    };
    try {
      return await worker.call(name, args, options);
    } finally {
      signal?.removeEventListener("abort", stop);
      if (worker.busy) {
        silent ??= limit(LodWorkers.ABORTED_MS);
        worker.onQuiet = back;
      } else {
        back();
      }
    }
  }

  // A free worker: an idle one, a new one, or the next to come back
  private static take(signal?: AbortSignal): Promise<LodWorker> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason as Error);
    }
    const worker = LodWorkers.idle.pop() ?? LodWorkers.spawn();
    if (worker) {
      return Promise.resolve(worker);
    }
    return new Promise<LodWorker>((resolve, reject) => {
      const waiter = (free: LodWorker) => {
        signal?.removeEventListener("abort", leave);
        resolve(free);
      };
      const leave = () => {
        LodWorkers.waiting = LodWorkers.waiting.filter(
          (each) => each !== waiter,
        );
        reject(signal!.reason as Error);
      };
      signal?.addEventListener("abort", leave, { once: true });
      LodWorkers.waiting.push(waiter);
    });
  }

  private static spawn() {
    if (LodWorkers.workers.length >= LodWorkers.SIZE) {
      return undefined;
    }
    const worker = new LodWorker();
    // One that fails leaves at once, so that no call is given it
    worker.onFailure = () => LodWorkers.drop(worker);
    LodWorkers.workers.push(worker);
    return worker;
  }

  // A worker that is gone leaves the pool, and a call that waits gets a new one
  private static drop(worker: LodWorker) {
    LodWorkers.workers = LodWorkers.workers.filter((each) => each !== worker);
    LodWorkers.idle = LodWorkers.idle.filter((each) => each !== worker);
    if (LodWorkers.waiting.length > 0) {
      const next = LodWorkers.spawn();
      if (next) {
        LodWorkers.waiting.shift()!(next);
      }
    }
  }

  // A worker comes back: to the next call waiting, or to the idle ones
  private static give(worker: LodWorker) {
    if (worker.dead) {
      LodWorkers.drop(worker);
      return;
    }
    const waiter = LodWorkers.waiting.shift();
    if (waiter) {
      waiter(worker);
    } else {
      LodWorkers.idle.push(worker);
    }
  }
}
