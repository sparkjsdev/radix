/** What happened to a selector's requests, given to LodQueue.apply. */
export type LodQueueEvent =
  /** traverse was called. With queue, the request joins even when its key has one outstanding. */
  | { type: "request"; id: number; key: unknown; queue: boolean }
  /** The worker answered the request in flight. */
  | { type: "reply"; id: number; epoch: number }
  /** A key's viewpoint is gone: its requests are not to land. */
  | { type: "removeKey"; key: unknown }
  /** The selector was disposed, or its worker failed. */
  | { type: "stop" };

/** What a LodQueue asks its selector to do, returned by apply in order. */
export type LodQueueEffect =
  /** The key has a request outstanding: traverse returns undefined. */
  | { type: "refuse"; id: number }
  /** Send the request to the worker. Its reply carries the epoch. */
  | { type: "post"; id: number; epoch: number }
  /** The request's cut landed: resolve its promise. */
  | { type: "resolve"; id: number }
  /** The selector stopped or its key was removed: resolve the request's promise with nothing to draw. */
  | { type: "cancel"; id: number };

interface Request {
  id: number;
  key: unknown;
  queue: boolean;
}

/**
 * The requests of a selector as a state machine with no waiting inside: one
 * request is with the worker at a time, the others wait in the order they
 * joined, and a key has one request outstanding unless it asked to queue. So
 * no key can starve another, and replies resolve in the order of the requests.
 */
export class LodQueue {
  private waiting: Request[] = [];
  private flying?: Request;
  // Whether the request in flight was cancelled: only its reply is waited for
  private dropped = false;
  private outstanding = new Map<unknown, number>();
  private epoch = 0;
  private stopped = false;

  /** Whether a key has a request waiting or with the worker. */
  isBusy(key: unknown): boolean {
    return (this.outstanding.get(key) ?? 0) > 0;
  }

  /** The requests waiting or with the worker. */
  get size(): number {
    return this.waiting.length + (this.flying ? 1 : 0);
  }

  /**
   * Takes what happened and returns what to do, in order.
   *
   * @return The effects, which the caller carries out before the next event.
   */
  apply(event: LodQueueEvent): LodQueueEffect[] {
    const effects: LodQueueEffect[] = [];
    switch (event.type) {
      case "request": {
        const { id, key, queue } = event;
        if (this.stopped) {
          effects.push({ type: "cancel", id });
          break;
        }
        if (!queue && this.isBusy(key)) {
          effects.push({ type: "refuse", id });
          break;
        }
        this.outstanding.set(key, (this.outstanding.get(key) ?? 0) + 1);
        this.waiting.push({ id, key, queue });
        this.pump(effects);
        break;
      }
      case "reply": {
        const { flying } = this;
        if (!this.current(event.epoch) || !flying) {
          break;
        }
        if (flying.id !== event.id) {
          throw new Error(
            `LodQueue: request ${event.id} answered while ${flying.id} is with the worker`,
          );
        }
        this.flying = undefined;
        if (this.dropped) {
          this.dropped = false;
        } else {
          this.done(flying);
          effects.push({ type: "resolve", id: flying.id });
        }
        this.pump(effects);
        break;
      }
      case "removeKey": {
        const { key } = event;
        if (this.flying && !this.dropped && this.flying.key === key) {
          this.dropped = true;
          effects.push({ type: "cancel", id: this.flying.id });
        }
        this.waiting = this.waiting.filter((request) => {
          if (request.key !== key) {
            return true;
          }
          effects.push({ type: "cancel", id: request.id });
          return false;
        });
        this.outstanding.delete(key);
        break;
      }
      case "stop":
        this.stopped = true;
        this.epoch += 1;
        for (const request of this.live()) {
          effects.push({ type: "cancel", id: request.id });
        }
        this.flying = undefined;
        this.dropped = false;
        this.waiting = [];
        this.outstanding.clear();
        break;
    }
    return effects;
  }

  /**
   * Checks what must always be true of the queue: each key's count is that of
   * its requests, and only a key's first outstanding request may have joined
   * without asking to queue.
   *
   * @return The first that is broken, or undefined.
   */
  invariants(): string | undefined {
    const counts = new Map<unknown, number>();
    for (const request of this.live()) {
      const before = counts.get(request.key) ?? 0;
      if (before > 0 && !request.queue) {
        return `request ${request.id} joined behind another of its key without asking to queue`;
      }
      counts.set(request.key, before + 1);
    }
    for (const [key, count] of this.outstanding) {
      if ((counts.get(key) ?? 0) !== count) {
        return `a key counts ${count} requests and has ${counts.get(key) ?? 0}`;
      }
    }
    for (const [key, count] of counts) {
      if (this.outstanding.get(key) !== count) {
        return `a key has ${count} requests and counts ${String(this.outstanding.get(key))}`;
      }
    }
    return undefined;
  }

  // The requests that are still to land
  private live(): Request[] {
    return [
      ...(this.flying && !this.dropped ? [this.flying] : []),
      ...this.waiting,
    ];
  }

  private pump(effects: LodQueueEffect[]) {
    if (!this.flying && this.waiting.length > 0) {
      this.flying = this.waiting.shift();
      effects.push({ type: "post", id: this.flying!.id, epoch: this.epoch });
    }
  }

  private done(request: Request) {
    const left = this.outstanding.get(request.key)! - 1;
    if (left > 0) {
      this.outstanding.set(request.key, left);
    } else {
      this.outstanding.delete(request.key);
    }
  }

  /** @internal Whether a reply's epoch is the queue's */
  protected current(epoch: number): boolean {
    return epoch === this.epoch;
  }
}
