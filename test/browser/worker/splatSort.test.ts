import { sortSplatKeys } from "@sparkjsdev/radix";
import { expect, test } from "vitest";
import { rng } from "../helpers.js";

test("sortSplatKeys: a worker and this thread agree", async () => {
  const random = rng(9);
  const keys = new Uint32Array(50000).map(() =>
    random() < 0.1 ? 0xffffff : Math.floor(random() * 0xfeffff),
  );
  const here = await sortSplatKeys(keys.slice(), { bits: 24, worker: false });
  const there = await sortSplatKeys(keys.slice(), { bits: 24, worker: true });
  expect(there.visible).toBe(here.visible);
  expect(there.ordering).toEqual(here.ordering);
  expect(there.keys.length, "keys returned").toBe(keys.length);
});
