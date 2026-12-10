import { expect, test } from "vitest";
import { Zstd } from "@sparkjsdev/radix/core";
import { random } from "./helpers.js";

// The core config has no Node types: the zstd calls the zstd check compares with
type NodeZlib = {
  zstdCompressSync(bytes: Uint8Array): Uint8Array;
  zstdDecompressSync(bytes: Uint8Array): Uint8Array;
};
const NODE_ZLIB: string = "node:zlib";

test("zstd: our encoder read by fzstd and Node, Node's frames read by fzstd (random, skewed, RLE; block edges)", async () => {
  const zlib = (await import(NODE_ZLIB)) as NodeZlib;
  const kinds: Record<string, (n: number) => Uint8Array> = {
    random: (n) => Uint8Array.from({ length: n }, () => (random() * 256) | 0),
    skewed: (n) =>
      Uint8Array.from({ length: n }, () =>
        Math.min(255, Math.floor(-Math.log(1 - random()) * 6)),
      ),
    rle: (n) => new Uint8Array(n).fill(9),
    blocks: (n) =>
      Uint8Array.from({ length: n }, (_, i) =>
        (i >> 17) % 2 === 0 ? (random() < 0.9 ? 3 : 200) : (random() * 256) | 0,
      ),
  };
  for (const [kind, make] of Object.entries(kinds)) {
    for (const n of [
      0, 1, 63, 64, 1023, 1024, 16384, 131071, 131072, 131073, 300000,
    ]) {
      const bytes = make(n);
      const ours = await Zstd.compress(bytes, { native: false });
      expect(
        await Zstd.decompress(ours, n, { native: false }),
        `${kind} ${n}: ours read by fzstd`,
      ).toEqualValues(bytes);
      expect(
        zlib.zstdDecompressSync(ours),
        `${kind} ${n}: ours read by Node`,
      ).toEqualValues(bytes);
      expect(
        await Zstd.decompress(zlib.zstdCompressSync(bytes), n, {
          native: false,
        }),
        `${kind} ${n}: Node's read by fzstd`,
      ).toEqualValues(bytes);
    }
  }
  const frame = await Zstd.compress(new Uint8Array(10));
  await expect(Zstd.decompress(frame, 11), "wrong size").rejects.toThrow();
});
