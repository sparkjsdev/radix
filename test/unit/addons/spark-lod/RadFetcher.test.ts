import { afterEach, expect, test, vi } from "vitest";
import {
  BytesFetcher,
  UrlFetcher,
} from "../../../../addons/spark-lod/RadFetcher.js";
import { FakeServer } from "./server.js";

const bytesOf = (length: number, seed = 1) =>
  Uint8Array.from({ length }, (_, i) => (i * 31 + seed) & 0xff);
const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: Error & { fatal?: boolean }) => error,
  );

const { any } = AbortSignal;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(AbortSignal, { any });
});

test("UrlFetcher: a range is one Range request, and of a server that ignores Range only the start of the file is read", async () => {
  const server = new FakeServer();
  const file = bytesOf(5000);
  const url = server.put("tree.rad", file);
  server.install();
  const fetcher = new UrlFetcher(url, {});

  expect(await fetcher.fetchRange(100, 50)).toEqual(file.slice(100, 150));
  expect(server.log).toEqual([{ url, range: [100, 150] }]);
  // A range that reaches past the end is the bytes that exist, and one that
  // starts there is empty
  expect(await fetcher.fetchRange(4990, 50)).toEqual(file.slice(4990));
  expect(await fetcher.fetchRange(5000, 50)).toEqual(new Uint8Array(0));
  expect(fetcher.requests).toEqual({
    ranges: 2,
    files: 0,
    failed: 0,
    aborted: 0,
    bytes: 60,
  });
  expect(fetcher.ignoresRange).toBe(false);

  // The whole file in answer to a range from 0: its start is the range, and
  // the rest of the body is not read
  server.ranges = false;
  server.pace = new Array<number>(50).fill(0);
  expect(await fetcher.fetchRange(0, 250)).toEqual(file.slice(0, 250));
  expect(fetcher.ignoresRange).toBe(true);
  expect(server.sent).toBeGreaterThanOrEqual(250);
  expect(server.sent).toBeLessThan(1000);
  server.pace = undefined;
  // Any other range cannot be had by itself, at every try
  const refused = await caught(fetcher.fetchRange(100, 50));
  expect(refused?.message).toBe(
    "tree.rad: the server ignores Range, so a part of the file cannot be fetched by itself",
  );
  expect(refused?.fatal).toBe(true);
  expect(fetcher.requests).toMatchObject({ ranges: 3, failed: 1 });

  // A file that ends within the range is the range, whatever its server
  // makes of Range
  const small = new UrlFetcher(server.put("small.rad", bytesOf(40)), {});
  expect(await small.fetchRange(0, 65536)).toEqual(bytesOf(40));
  expect(small.ignoresRange).toBe(false);
});

test("UrlFetcher: a refused request fails for good, and any other failure may be tried again", async () => {
  const server = new FakeServer();
  const url = server.put("tree.rad", bytesOf(500));
  server.install();
  const fetcher = new UrlFetcher(url, {});
  for (const [status, final] of [
    [400, true],
    [401, true],
    [403, true],
    [404, true],
    [408, false],
    [429, false],
    [500, false],
    [503, false],
  ] as const) {
    server.fail = [status];
    const error = await caught(fetcher.fetchRange(0, 10));
    expect(error?.message).toBe(`Failed to load tree.rad: ${status}`);
    expect(error?.fatal === true, `${status}`).toBe(final);
  }
  server.fail = [404];
  expect((await caught(fetcher.fetchFile("part.radc")))?.fatal).toBe(true);
  server.drop = 1;
  const dropped = await caught(fetcher.fetchRange(0, 10));
  expect(dropped?.message).toBe("Failed to fetch");
  expect(dropped?.fatal).toBeUndefined();
  expect(fetcher.requests).toMatchObject({ failed: 10, aborted: 0, bytes: 0 });
  // An address with a token shows only its file's name
  const signed = new UrlFetcher(`${url}?token=secret`, {});
  server.fail = [500];
  expect((await caught(signed.fetchRange(0, 10)))?.message).toBe(
    "Failed to load tree.rad: 500",
  );
});

test("UrlFetcher: a request that receives nothing for timeoutMs fails, and one that the caller aborts is no failure", async () => {
  const server = new FakeServer();
  const file = bytesOf(4000);
  const url = server.put("tree.rad", file);
  server.install();
  // A request follows one signal, the stall's, which the caller's aborts:
  // nothing here needs AbortSignal.any
  Object.assign(AbortSignal, { any: undefined });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const fetcher = new UrlFetcher(url, {}, { timeoutMs: 200 });
  const never = new AbortController().signal;

  // An answer that does not come
  server.delay = 5000;
  const late = caught(fetcher.fetchRange(0, 100, { signal: never }));
  await vi.advanceTimersByTimeAsync(199);
  expect(fetcher.requests.failed).toBe(0);
  await vi.advanceTimersByTimeAsync(2);
  const timedOut = await late;
  expect(timedOut?.name).toBe("TimeoutError");
  expect(timedOut?.message).toBe("tree.rad received nothing for 200 ms");
  expect(timedOut?.fatal).toBeUndefined();
  expect(fetcher.requests).toMatchObject({ failed: 1, aborted: 0 });

  // A body that stops coming, and one that is slow and keeps coming
  server.delay = 0;
  server.pace = [50, 50, 900, 50];
  const stalled = caught(fetcher.fetchRange(0, 4000, { signal: never }));
  await vi.advanceTimersByTimeAsync(400);
  expect((await stalled)?.name).toBe("TimeoutError");
  expect(fetcher.requests.failed).toBe(2);
  server.pace = [150, 150, 150, 150, 150];
  const slow = fetcher.fetchRange(0, 4000, { signal: never });
  await vi.advanceTimersByTimeAsync(800);
  expect(await slow).toEqual(file);

  // The caller's abort ends a request that waits for its answer, and one
  // whose body is coming, with the caller's reason
  server.pace = undefined;
  server.delay = 5000;
  const waiting = new AbortController();
  const stopped = caught(
    fetcher.fetchRange(0, 100, { signal: waiting.signal }),
  );
  await vi.advanceTimersByTimeAsync(50);
  waiting.abort(new Error("no longer wanted"));
  expect((await stopped)?.message).toBe("no longer wanted");
  server.delay = 0;
  server.pace = [50, 50, 50, 50];
  const reading = new AbortController();
  const cut = caught(fetcher.fetchFile("tree.rad", { signal: reading.signal }));
  await vi.advanceTimersByTimeAsync(120);
  reading.abort(new Error("gone"));
  expect((await cut)?.message).toBe("gone");
  // A signal that was aborted before the call
  expect(
    (await caught(fetcher.fetchRange(0, 100, { signal: reading.signal })))
      ?.message,
  ).toBe("gone");
  expect(fetcher.requests).toMatchObject({ failed: 2, aborted: 3 });
  // No timer is left behind by any of these
  expect(vi.getTimerCount()).toBe(0);

  // Without a timeoutMs nothing is too slow
  server.pace = undefined;
  server.delay = 60_000;
  const patient = new UrlFetcher(url, {});
  const whenever = patient.fetchRange(0, 100);
  await vi.advanceTimersByTimeAsync(60_001);
  expect(await whenever).toEqual(file.slice(0, 100));
});

test("UrlFetcher: chunk files beside the file get its query, its headers and its credentials, and one on another origin gets none of them", async () => {
  const server = new FakeServer();
  const [near, far, own] = [bytesOf(300, 2), bytesOf(300, 3), bytesOf(300, 4)];
  server.put("dir/tree.rad", bytesOf(100));
  server.put("dir/parts/tree-0.radc", near);
  server.put("https://cdn.test/tree-1.radc", far);
  server.put("dir/tree-2.radc", own);
  server.install();
  const url = `${server.url("dir/tree.rad")}?token=abc#part`;
  const init: RequestInit = {
    headers: { Authorization: "Bearer t" },
    credentials: "include",
    cache: "no-store",
  };
  const fetcher = new UrlFetcher(url, init);

  expect(await fetcher.fetchRange(0, 10)).toEqual(bytesOf(100).slice(0, 10));
  expect(server.carried.at(-1)).toEqual({
    headers: { authorization: "Bearer t" },
    credentials: "include",
    cache: "no-store",
  });
  expect(await fetcher.fetchFile("parts/tree-0.radc")).toEqual(near);
  expect(server.log.at(-1)?.url).toBe(
    `${server.url("dir/parts/tree-0.radc")}?token=abc`,
  );
  expect(server.carried.at(-1)).toEqual({
    headers: { authorization: "Bearer t" },
    credentials: "include",
    cache: "no-store",
  });
  // A name with a query of its own keeps it
  expect(await fetcher.fetchFile("tree-2.radc?v=2")).toEqual(own);
  expect(server.log.at(-1)?.url).toBe(`${server.url("dir/tree-2.radc")}?v=2`);

  // The file names its chunk files, so what the app sends the file's origin
  // stays there
  expect(await fetcher.fetchFile("https://cdn.test/tree-1.radc")).toEqual(far);
  expect(server.log.at(-1)?.url).toBe("https://cdn.test/tree-1.radc");
  expect(server.carried.at(-1)).toEqual({
    headers: {},
    credentials: undefined,
    cache: "no-store",
  });
  expect(await fetcher.fetchFile("//cdn.test/tree-1.radc")).toEqual(far);
  expect(server.carried.at(-1)).toEqual({
    headers: {},
    credentials: undefined,
    cache: "no-store",
  });
  // The caller's options are its own still
  expect(init).toEqual({
    headers: { Authorization: "Bearer t" },
    credentials: "include",
    cache: "no-store",
  });
  expect(fetcher.requests).toMatchObject({ ranges: 1, files: 4, failed: 0 });

  // A urlModifier is given every address, a chunk file's with the file's
  // query, and what it returns is fetched
  const asked: string[] = [];
  const signing = new UrlFetcher(
    url,
    {},
    {
      urlModifier: async (address) => {
        asked.push(address);
        await Promise.resolve();
        if (address.includes("tree-2")) {
          throw new Error("no signature for that");
        }
        return address.replace("token=abc", `token=${asked.length}`);
      },
    },
  );
  await signing.fetchRange(0, 10);
  await signing.fetchFile("parts/tree-0.radc");
  expect(asked).toEqual([
    url,
    `${server.url("dir/parts/tree-0.radc")}?token=abc`,
  ]);
  // The file's fragment is no part of a chunk file's address
  expect(server.log.slice(-2).map((request) => request.url)).toEqual([
    `${server.url("dir/tree.rad")}?token=1#part`,
    `${server.url("dir/parts/tree-0.radc")}?token=2`,
  ]);
  // One that throws is a failed fetch, counted once, which may be tried again
  const unsigned = await caught(signing.fetchFile("tree-2.radc"));
  expect(unsigned?.message).toBe("no signature for that");
  expect(unsigned?.fatal).toBeUndefined();
  expect(signing.requests).toMatchObject({ ranges: 1, files: 1, failed: 1 });
});

test("UrlFetcher: a fetch with reload goes past the browser's cache, and any other as the app asks", async () => {
  const server = new FakeServer();
  const url = server.put("tree.rad", bytesOf(100));
  server.put("tree-0.radc", bytesOf(40));
  server.put("https://cdn.test/tree-1.radc", bytesOf(40));
  server.install();
  const fetcher = new UrlFetcher(url, { cache: "no-cache" });
  await fetcher.fetchRange(0, 10);
  await fetcher.fetchRange(0, 10, { reload: true });
  await fetcher.fetchFile("tree-0.radc", { reload: true });
  await fetcher.fetchFile("https://cdn.test/tree-1.radc", { reload: true });
  await fetcher.fetchFile("tree-0.radc", { reload: false });
  expect(server.carried.map(({ cache }) => cache)).toEqual([
    "no-cache",
    "reload",
    "reload",
    "reload",
    "no-cache",
  ]);
});

test("UrlFetcher: a urlModifier that never answers ends at timeoutMs, or with the caller's abort", async () => {
  const server = new FakeServer();
  const url = server.put("tree.rad", bytesOf(100));
  server.install();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const silent = () => new Promise<string>(() => {});
  const fetcher = new UrlFetcher(
    url,
    {},
    { timeoutMs: 200, urlModifier: silent },
  );

  const late = caught(fetcher.fetchRange(0, 10));
  await vi.advanceTimersByTimeAsync(199);
  expect(fetcher.requests.failed).toBe(0);
  await vi.advanceTimersByTimeAsync(2);
  expect((await late)?.name).toBe("TimeoutError");
  expect(fetcher.requests).toMatchObject({ failed: 1, aborted: 0 });

  const unwanted = new AbortController();
  const stopped = caught(
    fetcher.fetchFile("part.radc", { signal: unwanted.signal }),
  );
  unwanted.abort(new Error("no longer wanted"));
  expect((await stopped)?.message).toBe("no longer wanted");
  expect(fetcher.requests).toMatchObject({ failed: 1, aborted: 1 });

  // Without a timeoutMs the caller's abort alone ends it
  const patient = new UrlFetcher(url, {}, { urlModifier: silent });
  const waiting = new AbortController();
  const waited = caught(patient.fetchRange(0, 10, { signal: waiting.signal }));
  await vi.advanceTimersByTimeAsync(600_000);
  waiting.abort(new Error("gone"));
  expect((await waited)?.message).toBe("gone");
  expect(patient.requests).toMatchObject({ failed: 0, aborted: 1 });

  // Nothing was asked of the server, and no timer is left behind
  expect(server.log).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("BytesFetcher: ranges of a file in memory, counted, and no chunk file", async () => {
  const file = bytesOf(1000);
  const fetcher = new BytesFetcher(file);
  expect(await fetcher.fetchRange(100, 50)).toEqual(file.slice(100, 150));
  // A range past the end gives the bytes that exist
  expect(await fetcher.fetchRange(990, 50)).toEqual(file.slice(990));
  expect(fetcher.requests).toMatchObject({ ranges: 2, bytes: 60, failed: 0 });
  await expect(fetcher.fetchFile("part.radc")).rejects.toThrow(
    "no chunk file part.radc",
  );
});
