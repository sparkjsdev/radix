import { fatal, fileName } from "./core/loadErrors.js";

/** What a RadSource gives its fetcher with each fetch. */
export interface RadFetchOptions {
  /**
   * Aborted when the bytes are no longer wanted. The fetch may then reject or
   * run to its end.
   */
  signal?: AbortSignal;
  /**
   * Whether to read past any cache, since the bytes that came last did not
   * decode.
   *
   * @default false
   */
  reload?: boolean;
}

/**
 * Where a paged RAD file's bytes come from: ranges of the file, and chunk
 * files beside it. RadSource.open takes one in place of a URL, for an app
 * that fetches in its own way: a store of its own, decryption, a limit on
 * the speed. A fetch that fails rejects, and the pager tries its chunk again
 * after a wait, unless the error's `fatal` is true: that says no retry mends
 * it, as for a file that is missing, and the chunk is left out.
 */
export interface RadFetcher {
  /**
   * Fetches bytes of the file. A range past the end gives the bytes that
   * exist.
   *
   * @return The bytes, which the source keeps: a copy of any the fetcher still
   *   needs.
   */
  fetchRange(
    offset: number,
    bytes: number,
    options?: RadFetchOptions,
  ): Promise<Uint8Array<ArrayBuffer>>;
  /**
   * Fetches a chunk file whole, of a file whose header names one per chunk.
   *
   * @param name The file's name, relative to the RAD file.
   */
  fetchFile(
    name: string,
    options?: RadFetchOptions,
  ): Promise<Uint8Array<ArrayBuffer>>;
  /** Counts of its fetches, where it keeps them. Its RadSource counts otherwise. */
  readonly requests?: RadRequests;
}

/** Counts of a RadSource's fetches. */
export interface RadRequests {
  /** Range requests answered with their range. */
  ranges: number;
  /** Chunk files fetched. */
  files: number;
  /** Fetches that failed. */
  failed: number;
  /** Fetches stopped because their chunk was no longer wanted. */
  aborted: number;
  /** The bytes received. */
  bytes: number;
}

// A promise's result, or the signal's reason once it aborts
export function until<T>(
  signal: AbortSignal | undefined,
  promise: Promise<T>,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    if (signal.aborted) {
      abort();
    } else {
      signal.addEventListener("abort", abort, { once: true });
    }
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export const makeRequests = (): RadRequests => ({
  ranges: 0,
  files: 0,
  failed: 0,
  aborted: 0,
  bytes: 0,
});

// Stops a request that receives nothing for a while: armed again with every
// byte. Its signal also aborts with the caller's, so the request has one
// signal to follow, which takes no AbortSignal.any.
class Stall {
  readonly controller = new AbortController();
  private readonly ms: number;
  private readonly name: string;
  private timer?: ReturnType<typeof setTimeout>;
  private unfollow?: () => void;

  constructor(ms: number, name: string, signal?: AbortSignal) {
    this.ms = ms;
    this.name = name;
    if (signal?.aborted) {
      this.controller.abort(signal.reason);
      return;
    }
    if (signal) {
      const abort = () => this.controller.abort(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      this.unfollow = () => signal.removeEventListener("abort", abort);
    }
    this.arm();
  }

  arm() {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () =>
        this.controller.abort(
          new DOMException(
            `${this.name} received nothing for ${this.ms} ms`,
            "TimeoutError",
          ),
        ),
      this.ms,
    );
  }

  stop() {
    clearTimeout(this.timer);
    this.unfollow?.();
  }
}

// What the fetches of a URL take beside the fetch options
export interface UrlFetcherOptions {
  // The longest a request may go without receiving bytes, in milliseconds. Infinity for no limit.
  timeoutMs?: number;
  // The address to fetch in place of each address asked for, such as a signed one
  urlModifier?: (url: string) => string | Promise<string>;
}

// One Range request per range: 206 is the range (shorter at the end of the
// file), 416 an empty range past it. A server that ignores Range (200) gives
// the whole file: its start is read for a range from 0, which is how a header
// is read anywhere, and any other range is refused.
export class UrlFetcher implements RadFetcher {
  readonly requests = makeRequests();
  // Whether the server answered a range with more than the range: the whole file
  ignoresRange = false;
  private readonly url: string;
  private readonly init: RequestInit;
  private readonly timeoutMs: number;
  private readonly urlModifier?: UrlFetcherOptions["urlModifier"];

  constructor(
    url: string,
    init: RequestInit,
    { timeoutMs = Infinity, urlModifier }: UrlFetcherOptions = {},
  ) {
    this.url = url;
    this.init = init;
    this.timeoutMs = timeoutMs;
    this.urlModifier = urlModifier;
  }

  // A request the pager stopped is not one that failed
  private ended(signal?: AbortSignal) {
    this.requests[signal?.aborted ? "aborted" : "failed"] += 1;
  }

  private async fetch(
    url: string,
    headers: Headers,
    { signal, reload }: RadFetchOptions,
    init = this.init,
  ) {
    const stall = Number.isFinite(this.timeoutMs)
      ? new Stall(this.timeoutMs, fileName(url), signal)
      : undefined;
    const following = stall ? stall.controller.signal : signal;
    try {
      // The modifier is an app's: one that never answers ends with the request's signal
      const address = this.urlModifier
        ? await until(following, Promise.resolve(this.urlModifier(url)))
        : url;
      const response = await fetch(address, {
        ...init,
        ...(reload ? { cache: "reload" } : undefined),
        headers,
        signal: following,
      });
      stall?.arm();
      return { response, stall };
    } catch (error) {
      stall?.stop();
      this.ended(signal);
      throw error;
    }
  }

  // The body's bytes, or its first `limit` and whether it goes on past them:
  // the rest is then not read
  private async read(
    { response, stall }: { response: Response; stall?: Stall },
    signal?: AbortSignal,
    limit = Infinity,
  ) {
    try {
      let bytes: Uint8Array<ArrayBuffer>;
      let more = false;
      if (response.body && (stall || limit < Infinity)) {
        const parts: Uint8Array[] = [];
        let length = 0;
        const reader = response.body.getReader();
        while (!more) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          stall?.arm();
          parts.push(value);
          length += value.byteLength;
          more = length > limit;
        }
        if (more) {
          void reader.cancel().catch(() => {});
        }
        bytes = new Uint8Array(Math.min(length, limit));
        let at = 0;
        for (const part of parts) {
          bytes.set(part.subarray(0, bytes.byteLength - at), at);
          at += part.byteLength;
        }
      } else {
        bytes = new Uint8Array(await response.arrayBuffer());
        more = bytes.byteLength > limit;
        if (more) {
          bytes = bytes.slice(0, limit);
        }
      }
      this.requests.bytes += bytes.byteLength;
      return { bytes, more };
    } catch (error) {
      this.ended(signal);
      throw error;
    } finally {
      stall?.stop();
    }
  }

  private async body(
    answer: { response: Response; stall?: Stall },
    signal?: AbortSignal,
  ) {
    return (await this.read(answer, signal)).bytes;
  }

  private failed(
    url: string,
    { response, stall }: { response: Response; stall?: Stall },
  ): never {
    stall?.stop();
    this.requests.failed += 1;
    void response.body?.cancel().catch(() => {});
    const { status } = response;
    const error = new Error(`Failed to load ${fileName(url)}: ${status}`);
    // A request that is refused, as for a file that is missing, gets the same
    // answer when it is made again. One that timed out or came too often does not.
    throw status >= 400 && status < 500 && status !== 408 && status !== 429
      ? fatal(error)
      : error;
  }

  async fetchRange(
    offset: number,
    bytes: number,
    options: RadFetchOptions = {},
  ) {
    const { signal } = options;
    const headers = new Headers(this.init.headers);
    headers.set("Range", `bytes=${offset}-${offset + bytes - 1}`);
    const answer = await this.fetch(this.url, headers, options);
    const { status, ok } = answer.response;
    // CORS exposes no Content-Range on some hosts: the status tells the cases apart
    if (status === 206) {
      this.requests.ranges += 1;
      return this.body(answer, signal);
    }
    if (status === 416) {
      answer.stall?.stop();
      return new Uint8Array(0);
    }
    if (!ok) {
      this.failed(this.url, answer);
    }
    // The whole file. Its start is the range from 0, and a file that ends
    // within the range is the range, whatever its server makes of Range.
    if (offset === 0) {
      this.requests.ranges += 1;
      const start = await this.read(answer, signal, bytes);
      this.ignoresRange ||= start.more;
      return start.bytes;
    }
    this.ignoresRange = true;
    answer.stall?.stop();
    this.requests.failed += 1;
    void answer.response.body?.cancel().catch(() => {});
    throw fatal(
      new Error(
        `${fileName(this.url)}: the server ignores Range, so a part of the file cannot be fetched by itself`,
      ),
    );
  }

  async fetchFile(name: string, options: RadFetchOptions = {}) {
    const base = new URL(
      this.url,
      typeof location === "undefined" ? undefined : location.href,
    );
    const address = new URL(name, base);
    const beside = address.origin === base.origin;
    // A chunk file beside the header is asked for with the header's query,
    // where a signed address has its token
    if (!address.search && beside) {
      address.search = base.search;
    }
    const url = address.href;
    // A file names its chunk files, so one on another origin gets none of
    // what the app sends the file's own: no headers, and no credentials
    const plain = { ...this.init };
    delete plain.headers;
    delete plain.credentials;
    const answer = beside
      ? await this.fetch(url, new Headers(this.init.headers), options)
      : await this.fetch(url, new Headers(), options, plain);
    if (!answer.response.ok) {
      this.failed(url, answer);
    }
    this.requests.files += 1;
    return this.body(answer, options.signal);
  }
}

// Ranges of a file in memory
export class BytesFetcher implements RadFetcher {
  readonly requests = makeRequests();
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  async fetchRange(offset: number, bytes: number) {
    const range = this.bytes.slice(
      offset,
      offset + bytes,
    ) as Uint8Array<ArrayBuffer>;
    this.requests.ranges += 1;
    this.requests.bytes += range.byteLength;
    return range;
  }

  async fetchFile(name: string): Promise<Uint8Array<ArrayBuffer>> {
    throw new Error(`A RAD file in memory has no chunk file ${name}`);
  }
}

// Ranges of a Blob, such as a File the user opened, read as they are asked for
export class BlobFetcher implements RadFetcher {
  readonly requests = makeRequests();
  private readonly blob: Blob;

  constructor(blob: Blob) {
    this.blob = blob;
  }

  async fetchRange(offset: number, bytes: number) {
    const range = new Uint8Array(
      await this.blob.slice(offset, offset + bytes).arrayBuffer(),
    );
    this.requests.ranges += 1;
    this.requests.bytes += range.byteLength;
    return range;
  }

  async fetchFile(name: string): Promise<Uint8Array<ArrayBuffer>> {
    throw new Error(
      `A RAD file opened alone has no chunk file ${name}: open its address, or a single file`,
    );
  }
}
