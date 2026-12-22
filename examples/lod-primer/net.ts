// The slowed network: a RadFetcher of the page's own that holds the bytes of a
// file back to a chosen speed, so a stream can be watched and slowed on a real file
import type {
  RadFetcher,
  RadFetchOptions,
  RadRequests,
} from "@sparkjsdev/radix/addons/spark-lod";

// The speeds its slider stops at, in megabits a second, the last one as fast as the network is
export const SPEEDS = [1, 4, 16, 64, Infinity];

// One link that every fetcher of the page shares
export class Net {
  // Megabits a second
  speed = Infinity;
  // Whether the page was asked for that speed, which a lesson's own then does not replace
  asked = false;
  // Called when a fetch starts, and when all its bytes are here
  onStart?: (url: string) => void;
  onBytes?: (url: string, bytes: number) => void;
  // When the link is free again, in milliseconds
  private freeAt = 0;

  // A lesson's own speed, unless the page was asked for one
  prefer(speed: number) {
    if (!this.asked) {
      this.set(speed);
    }
  }

  // Another speed, from now: what waited at the old one holds nothing back
  set(speed: number) {
    this.speed = speed;
    this.freeAt = 0;
  }

  // The fetcher of a file
  fetcher(url: string): RadFetcher {
    return new DialFetcher(url, this);
  }

  // Resolves once bytes have come through the link, after those before them
  hold(bytes: number, signal?: AbortSignal) {
    if (!Number.isFinite(this.speed)) {
      return Promise.resolve();
    }
    const now = performance.now();
    const ms = (bytes * 8) / (this.speed * 1000);
    this.freeAt = Math.max(now, this.freeAt) + ms;
    const wait = this.freeAt - now;
    return new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        // Bytes nobody waits for hold nothing back
        this.freeAt = Math.max(performance.now(), this.freeAt - ms);
        reject(signal!.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop);
        resolve();
      }, wait);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }
}

// A request that the server refuses gets the same answer again, so its chunk
// fails for good, but for the two statuses that ask for another try
const refused = (status: number, what: string) =>
  Object.assign(new Error(`${status} for ${what}`), {
    fatal: status < 500 && status !== 408 && status !== 429,
  });

class DialFetcher implements RadFetcher {
  readonly requests: RadRequests = {
    ranges: 0,
    files: 0,
    failed: 0,
    aborted: 0,
    bytes: 0,
  };
  private readonly url: string;
  private readonly net: Net;

  constructor(url: string, net: Net) {
    this.url = url;
    this.net = net;
  }

  private async counted(
    kind: "ranges" | "files",
    signal: AbortSignal | undefined,
    get: () => Promise<Uint8Array<ArrayBuffer>>,
  ) {
    try {
      signal?.throwIfAborted();
      this.net.onStart?.(this.url);
      const bytes = await get();
      await this.net.hold(bytes.byteLength, signal);
      this.requests[kind] += 1;
      this.requests.bytes += bytes.byteLength;
      this.net.onBytes?.(this.url, bytes.byteLength);
      return bytes;
    } catch (error) {
      this.requests[signal?.aborted ? "aborted" : "failed"] += 1;
      throw error;
    }
  }

  fetchRange(
    offset: number,
    bytes: number,
    { signal, reload }: RadFetchOptions = {},
  ) {
    return this.counted("ranges", signal, async () => {
      const response = await fetch(this.url, {
        headers: { Range: `bytes=${offset}-${offset + bytes - 1}` },
        cache: reload ? "reload" : undefined,
        signal,
      });
      // Past the end of the file
      if (response.status === 416) {
        return new Uint8Array(0);
      }
      // 200 is the whole file, from a server that ignores Range: not read
      if (response.status !== 206) {
        void response.body?.cancel().catch(() => {});
        throw refused(response.status, "a range of the file");
      }
      return new Uint8Array(await response.arrayBuffer());
    });
  }

  fetchFile(name: string, { signal, reload }: RadFetchOptions = {}) {
    return this.counted("files", signal, async () => {
      const response = await fetch(new URL(name, this.url), {
        cache: reload ? "reload" : undefined,
        signal,
      });
      if (!response.ok) {
        throw refused(response.status, name);
      }
      return new Uint8Array(await response.arrayBuffer());
    });
  }
}
