import { expect, test } from "vitest";
import { RadFile } from "@sparkjsdev/radix/core";
import { expectEachRejected, fileSource, replaceText } from "./helpers.js";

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

test("RAD rejects broken files: cut short, edited magic, version, type and chunk count", async () => {
  const file = await RadFile.write(fileSource(1000, true));
  await expectEachRejected(RadFile.read, [
    ["cut in the header", file.slice(0, 60)],
    ["cut in the chunk", file.slice(0, Math.floor(file.byteLength / 2))],
    // Payloads are padded to 8 bytes, so a shorter cut may remove padding only
    ["cut by 8 bytes", file.slice(0, -8)],
    ["magic", replaceText(file, "RAD0", "RAD1")],
    ["version", replaceText(file, '"version":1,"type"', '"version":2,"type"')],
    ["type", replaceText(file, '"gsplat"', '"gsplaz"')],
    ["chunk magic", replaceText(file, "RADC", "RADX")],
    [
      "chunk count",
      replaceText(file, '"base":0,"count":1000', '"base":0,"count":1001'),
    ],
  ]);
});
