// The library's bundles, built from a source folder into an output folder
import path from "node:path";
import type { BuildOptions } from "esbuild";
import { inlineWorkerPlugin } from "./inline-worker-plugin.ts";

export const libraryOptions = (src: string, outdir: string): BuildOptions => ({
  entryPoints: {
    "radix.module": path.join(src, "index.ts"),
    "radix-core.module": path.join(src, "core/index.ts"),
  },
  bundle: true,
  format: "esm",
  outdir,
  external: ["three", "three/webgpu", "three/tsl"],
  target: "es2022",
  sourcemap: true,
  // An app's minifier can't shrink the workers' code, a string in the bundle
  plugins: [inlineWorkerPlugin({ minify: true })],
});
