import { expect, test } from "vitest";
import { score } from "./scores.js";

const W = 256;
const H = 192;

const image = (value: (x: number, y: number, c: number) => number) => {
  const pixels = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        pixels[(y * W + x) * 4 + c] = value(x, y, c);
      }
    }
  }
  return pixels;
};

const flat = image((x, y, c) => [200, 120, 40, 255][c]);

test("scores: equal images score Infinity, with no pixel differing", () => {
  expect(score(flat, flat.slice(), W, H)).toEqual({
    whole: Infinity,
    tile: Infinity,
    at: [0, 0],
    differing: 0,
    share: 0,
    largest: 0,
    channel: "red",
  });
});

test("scores: one level in every channel of every pixel scores 48.1 dB", () => {
  const scores = score(
    flat,
    image((x, y, c) => [201, 121, 41, 254][c]),
    W,
    H,
  );
  expect(scores.whole).toBeCloseTo(48.13, 2);
  expect(scores.tile).toBeCloseTo(48.13, 2);
  expect(scores.differing).toBe(W * H);
  expect(scores.share).toBe(1);
});

test("scores: a change in one tile of 48 scores the whole image 16.8 dB above that tile, and names its place and channel", () => {
  const changed = image((x, y, c) =>
    x >= 192 && x < 224 && y >= 32 && y < 64 && c === 2
      ? 50
      : [200, 120, 40, 255][c],
  );
  const scores = score(flat, changed, W, H);
  expect(scores.whole - scores.tile).toBeCloseTo(10 * Math.log10(48), 6);
  expect(scores).toMatchObject({
    at: [192, 32],
    differing: 32 * 32,
    share: (32 * 32) / (W * H),
    largest: 10,
    channel: "blue",
  });
});

test("scores: a size that is not a whole number of tiles throws", () => {
  expect(() => score(flat, flat, W, H - 1)).toThrow(/whole number of tiles/);
});
