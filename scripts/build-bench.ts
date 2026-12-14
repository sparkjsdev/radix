// Builds the benchmark page into build/bench/, on the library's source
//
//   npm run build:bench
import { copyFile } from "node:fs/promises";
import path from "node:path";
import esbuild from "esbuild";
import { inlineWorkerPlugin } from "./inline-worker-plugin.ts";

const root = path.resolve(import.meta.dirname, "..");

export async function buildBench({
  src = path.join(root, "src"),
  outdir = path.join(root, "build/bench"),
} = {}) {
  await esbuild.build({
    entryPoints: [path.join(root, "test/bench/main.ts")],
    bundle: true,
    format: "esm",
    outdir,
    alias: { "@sparkjsdev/radix": path.join(src, "index.ts") },
    target: "es2022",
    sourcemap: true,
    plugins: [inlineWorkerPlugin()],
    logLevel: "warning",
  });
  await copyFile(
    path.join(root, "test/bench/index.html"),
    path.join(outdir, "index.html"),
  );
  console.log(`Built ${path.relative(root, outdir)}/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await buildBench();
}
