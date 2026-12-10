// Builds the benchmark page into build/bench/, on the library's source
//
//   npm run build:bench
import { copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { inlineWorkerPlugin } from "./inline-worker-plugin.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "build/bench");

export async function buildBench() {
  await esbuild.build({
    entryPoints: [path.join(root, "test/bench/main.ts")],
    bundle: true,
    format: "esm",
    outdir,
    alias: { "@sparkjsdev/radix": path.join(root, "src/index.ts") },
    target: "es2022",
    sourcemap: true,
    plugins: [inlineWorkerPlugin()],
    logLevel: "warning",
  });
  await copyFile(
    path.join(root, "test/bench/index.html"),
    path.join(outdir, "index.html"),
  );
  console.log("Built build/bench/");
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await buildBench();
}
