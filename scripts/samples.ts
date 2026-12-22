// The hosted samples (scripts/hosted-data.ts) as files in splats/, which git ignores
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { radixUrl } from "./hosted-data.ts";

// What bench:core times
export const CORPUS = [
  "butterfly-ai.rdx",
  "ceramic.rdx",
  "sutro-2m.rdx",
  "bicycle.rdx",
  "grace-interior-10m.rdx",
];

const folder = path.resolve(import.meta.dirname, "../splats");
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;

// The paths of samples of the hosted rdx/ folder, each downloaded first where
// it is missing. It reports to stderr, which leaves a script's output alone.
export async function samples(names: string[]): Promise<string[]> {
  const files = names.map((name) => path.join(folder, name));
  for (const [i, file] of files.entries()) {
    if (!existsSync(file)) {
      await download(`${radixUrl("rdx")}${names[i]}`, file);
    }
  }
  return files;
}

async function download(url: string, file: string) {
  const name = `splats/${path.basename(file)}`;
  const response = await fetch(url).catch((error: unknown) => {
    throw new Error(`${name}: ${url} could not be reached`, { cause: error });
  });
  if (!response.ok || !response.body) {
    throw new Error(`${name}: ${url} answered ${response.status}`);
  }
  mkdirSync(folder, { recursive: true });

  const total = Number(response.headers.get("content-length") ?? 0);
  const tty = process.stderr.isTTY;
  process.stderr.write(
    `Downloading ${name}${total ? `, ${mb(total)}` : ""}${tty ? "" : "\n"}`,
  );
  const reader = response.body.getReader();
  async function* chunks() {
    let bytes = 0;
    let shown = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      bytes += value.byteLength;
      const now = mb(bytes);
      if (tty && now !== shown) {
        shown = now;
        process.stderr.write(
          `\r\x1b[KDownloading ${name}, ${now}${total ? ` of ${mb(total)}` : ""}`,
        );
      }
      yield value;
    }
  }

  // Under another name until it is whole. The next run writes over what a stopped one left.
  const partial = `${file}.part`;
  try {
    await pipeline(chunks, createWriteStream(partial));
    await rename(partial, file);
  } finally {
    await rm(partial, { force: true });
    if (tty) {
      process.stderr.write("\n");
    }
  }
}
