import { vi } from "vitest";

// A stand-in for fetch that serves files from memory: ranges or whole files,
// with failures, delays and a log of the requests
export class FakeServer {
  readonly files = new Map<string, Uint8Array>();
  // Whether Range is honored
  ranges = true;
  // The next requests answered with this status
  fail: number[] = [];
  // The next requests that end in a network error
  drop = 0;
  // Milliseconds before each answer
  delay: number | (() => number) = 0;
  // A body sent in pieces, each after this many milliseconds
  pace?: number[];
  // The bytes of the bodies sent in pieces so far
  sent = 0;
  // Every request, with its query
  readonly log: { url: string; range?: [number, number] }[] = [];
  // What each request carried: its headers but Range, its credentials and its cache mode
  readonly carried: {
    headers: Record<string, string>;
    credentials?: RequestCredentials;
    cache?: RequestCache;
  }[] = [];

  // A name is a path on the server's origin, or an address on another
  url(name: string) {
    return new URL(name, "https://files.test/").href;
  }

  put(name: string, bytes: Uint8Array) {
    this.files.set(this.url(name), bytes);
    return this.url(name);
  }

  // Replaces fetch until the returned function is called
  install() {
    vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
      this.answer(new URL(input).href, init),
    );
    return () => vi.unstubAllGlobals();
  }

  private async answer(url: string, init: RequestInit = {}) {
    const signal = init.signal ?? undefined;
    const header = new Headers(init.headers).get("Range");
    const match = header?.match(/^bytes=(\d+)-(\d+)$/);
    const range: [number, number] | undefined = match
      ? [Number(match[1]), Number(match[2]) + 1]
      : undefined;
    this.log.push({ url, range });
    const headers = Object.fromEntries(new Headers(init.headers));
    delete headers.range;
    const { credentials, cache } = init;
    this.carried.push({ headers, credentials, cache });
    const wait = typeof this.delay === "function" ? this.delay() : this.delay;
    if (wait > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, wait);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(signal.reason as Error);
        });
      });
    }
    signal?.throwIfAborted();
    if (this.drop > 0) {
      this.drop -= 1;
      throw new TypeError("Failed to fetch");
    }
    const status = this.fail.shift();
    if (status !== undefined) {
      return new Response("no", { status });
    }
    // A file is the same whatever its address's query
    const file = this.files.get(url.replace(/[?#].*$/, ""));
    if (!file) {
      return new Response("missing", { status: 404 });
    }
    if (!range || !this.ranges) {
      return new Response(this.body(file.slice(), signal), { status: 200 });
    }
    if (range[0] >= file.byteLength) {
      return new Response(null, { status: 416 });
    }
    return new Response(this.body(file.slice(range[0], range[1]), signal), {
      status: 206,
    });
  }

  private body(bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal) {
    const { pace } = this;
    if (!pace) {
      return bytes;
    }
    const size = Math.ceil(bytes.byteLength / pace.length);
    let piece = 0;
    const sent = (count: number) => (this.sent += count);
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (piece === pace.length) {
          controller.close();
          return;
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, pace[piece]);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(signal.reason as Error);
          });
        });
        const part = bytes.slice(piece * size, (piece + 1) * size);
        sent(part.byteLength);
        controller.enqueue(part);
        piece += 1;
      },
    });
  }
}
