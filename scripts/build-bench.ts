// Builds the benchmark pages into build/bench/, on the library's and the add-ons' source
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
  // The LoD page runs the working tree's add-on, so only that tree's source gets one
  const lod = src === path.join(root, "src");
  await esbuild.build({
    entryPoints: [
      path.join(root, "test/bench/main.ts"),
      ...(lod ? [path.join(root, "test/bench/lodQuality.ts")] : []),
    ],
    bundle: true,
    format: "esm",
    outdir,
    alias: {
      "@sparkjsdev/radix/addons/spark-lod": path.join(
        root,
        "addons/spark-lod/index.ts",
      ),
      "@sparkjsdev/radix/core": path.join(src, "core/index.ts"),
      "@sparkjsdev/radix": path.join(src, "index.ts"),
    },
    target: "es2022",
    sourcemap: true,
    plugins: [inlineWorkerPlugin()],
    logLevel: "warning",
  });
  for (const page of lod
    ? ["index.html", "lod-quality.html"]
    : ["index.html"]) {
    await copyFile(
      path.join(root, "test/bench", page),
      path.join(outdir, page),
    );
  }
  console.log(`Built ${path.relative(root, outdir)}/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await buildBench();
}
