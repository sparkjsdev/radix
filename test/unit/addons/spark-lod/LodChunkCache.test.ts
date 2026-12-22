import { expect, test } from "vitest";
import { LodChunkCache } from "../../../../addons/spark-lod/LodChunkCache.js";

const MB = 2 ** 20;
const bytes = (megabytes: number, fill = 0) =>
  new Uint8Array(megabytes * MB).fill(fill);
// Reading marks a chunk used, so a test asks this last
const held = (cache: LodChunkCache, file: unknown, chunks: number[]) =>
  chunks.filter((chunk) => cache.get(file, chunk) !== undefined);

test("LodChunkCache keeps chunks as stored, by file, and drops the least recently used past its budget", () => {
  const cache = new LodChunkCache({ megabytes: 100 });
  const chunk = bytes(40, 7);
  cache.set("a.rad", 3, chunk);
  expect(cache.get("a.rad", 3)).toBe(chunk);
  expect(cache.get("a.rad", 4)).toBeUndefined();
  expect(cache.get("b.rad", 3)).toBeUndefined();
  expect(cache.bytes).toBe(40 * MB);

  // The least recently stored go first, as many as the new one needs
  cache.clear();
  for (const each of [1, 2, 3]) {
    cache.set("a.rad", each, bytes(40));
  }
  expect(cache.bytes).toBe(80 * MB);
  expect(held(cache, "a.rad", [1, 2, 3])).toEqual([2, 3]);
  cache.clear();
  for (const each of [1, 2, 3, 4]) {
    cache.set("a.rad", each, bytes(25));
  }
  cache.set("a.rad", 5, bytes(60));
  expect(cache.bytes).toBe(85 * MB);
  expect(held(cache, "a.rad", [1, 2, 3, 4, 5])).toEqual([4, 5]);

  // Reading a chunk keeps it over chunks stored later
  cache.clear();
  cache.set("a.rad", 1, bytes(40));
  cache.set("a.rad", 2, bytes(40));
  cache.get("a.rad", 1);
  cache.set("a.rad", 3, bytes(40));
  expect(held(cache, "a.rad", [1, 2, 3])).toEqual([1, 3]);

  // Files share one budget and keep their chunks apart, by any key
  cache.clear();
  const [first, second, key] = [bytes(40, 1), bytes(40, 2), {}];
  cache.set("a.rad", 1, first);
  cache.set(key, 1, second);
  expect(cache.get("a.rad", 1)).toBe(first);
  expect(cache.get(key, 1)).toBe(second);
  cache.set(key, 2, bytes(40));
  expect(cache.get("a.rad", 1)).toBeUndefined();
  expect(cache.get(key, 1)).toBe(second);
  expect(cache.size).toBe(2);

  // Storing a chunk again replaces it, and one past the budget is not stored
  cache.clear();
  cache.set("a.rad", 1, bytes(40));
  const again = bytes(60);
  cache.set("a.rad", 1, again);
  expect(cache.get("a.rad", 1)).toBe(again);
  expect(cache.bytes).toBe(60 * MB);
  cache.set("a.rad", 2, bytes(101));
  expect(cache.get("a.rad", 2)).toBeUndefined();
  expect(cache.bytes).toBe(60 * MB);

  const none = new LodChunkCache({ megabytes: 0 });
  none.set("a.rad", 1, new Uint8Array(1));
  none.touch("a.rad", [1]);
  expect(none.get("a.rad", 1)).toBeUndefined();
  expect(new LodChunkCache().megabytes).toBe(1024);
});

test("LodChunkCache.touch keeps the touched chunks, the last one touched the longest", () => {
  const cache = new LodChunkCache({ megabytes: 120 });
  for (const each of [1, 2, 3]) {
    cache.set("a.rad", each, bytes(40));
  }
  cache.touch("a.rad", [2, 9, 1]);
  cache.set("a.rad", 4, bytes(40));
  expect(held(cache, "a.rad", [1, 2, 3, 4])).toEqual([1, 2, 4]);

  cache.clear();
  for (const each of [1, 2, 3]) {
    cache.set("a.rad", each, bytes(40));
  }
  cache.touch("a.rad", new Uint32Array([3, 2, 1]));
  cache.set("a.rad", 4, bytes(80));
  expect(held(cache, "a.rad", [1, 2, 3, 4])).toEqual([1, 4]);

  cache.touch("b.rad", [1, 2]);
  expect(cache.get("b.rad", 1)).toBeUndefined();
});
