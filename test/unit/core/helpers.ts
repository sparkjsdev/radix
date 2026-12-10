import { test } from "vitest";

// Deterministic random numbers (mulberry32)
const SEED = 12345;
let seed = SEED;
export function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function check(
  name: string,
  fn: () => string | undefined | Promise<string | undefined>,
) {
  // Vitest places a failure at the first test file line in its stack, which only the check's call has
  const callSite = new Error().stack?.split("\n").slice(2).join("\n") ?? "";
  test(name, async () => {
    seed = SEED;
    const detail = await fn();
    if (detail !== undefined) {
      const error = new Error(detail);
      error.stack = `Error: ${detail}\n${callSite}`;
      throw error;
    }
  });
}
