import { expect, test } from "vitest";
import { RadFile } from "@sparkjsdev/radix/core";
import { fileSource } from "./helpers.js";

test("RAD round trip in several chunks, with the LoD tree", async () => {
  const source = fileSource(70000, true);
  const file = await RadFile.write(source, { chunkSize: 30000 });
  const { splats: loaded } = await RadFile.read(file);
  expect(loaded).toMatchSplats(source, {
    center: 1e-4,
    ln: 2 ** -9,
    rgb: 2 / 255,
    opacity: 1 / 128,
    degrees: 0.1,
  });
  expect(loaded).toHaveTreeOf(source);
});
