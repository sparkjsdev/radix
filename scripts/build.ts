// Builds the library and its add-ons into dist/, then the example and benchmark pages and the docs' reference pages
//
//   npm run build [-- options]
//   --watch      rebuild the library, examples and docs as they change (npm run watch)
//   --lib-only   dist/ alone (npm's prepare)
import { execFileSync } from "node:child_process";
import { existsSync, watch } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import esbuild, { type BuildOptions, type Plugin } from "esbuild";
import { bindCore } from "../addons/spark-lod/workerCode.ts";
import { addonModules, inlineWorkerPlugin } from "./inline-worker-plugin.ts";
import { bundleOptions, libraryOptions } from "./library-options.ts";

const root = path.resolve(import.meta.dirname, "..");
process.chdir(root);

const CORE = "dist/radix-core.module.js";

// The core bundle must stay loadable without an import map
async function checkCore() {
  const imports =
    (await readFile(CORE, "utf8")).match(
      /^\s*(import|export)\b[^;]*?\bfrom\s*["'][^"']+["']/gm,
    ) ?? [];
  if (imports.length > 0) {
    throw new Error(`${CORE} imports other modules: ${imports.join(", ")}`);
  }
}

const importsOf = (code: string) =>
  [
    ...code.matchAll(
      /^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm,
    ),
  ].map((match) => match[1]);

async function checkAddons() {
  // An add-on's core bundle loads in Node and workers: it may import only the library's core
  for (const name of Object.keys(addons.cores)) {
    const file = `dist/addons/${name}.js`;
    const other = importsOf(await readFile(file, "utf8")).filter(
      (specifier) => specifier !== "@sparkjsdev/radix/core",
    );
    if (other.length > 0) {
      throw new Error(`${file} imports ${other.join(", ")}`);
    }
  }
  // A main bundle takes core from the main entry, so a page loads core once
  for (const name of Object.keys(addons.mains)) {
    const file = `dist/addons/${name}.js`;
    if (
      importsOf(await readFile(file, "utf8")).includes("@sparkjsdev/radix/core")
    ) {
      throw new Error(`${file} imports @sparkjsdev/radix/core`);
    }
  }
  // A command loads Node's modules and the package's entry points, each by name
  for (const name of Object.keys(addons.commands)) {
    const file = `dist/addons/${name}.js`;
    const other = importsOf(await readFile(file, "utf8")).filter(
      (specifier) =>
        !specifier.startsWith("node:") &&
        !/^@sparkjsdev\/radix(\/|$)/.test(specifier),
    );
    if (other.length > 0) {
      throw new Error(`${file} imports ${other.join(", ")}`);
    }
    await chmod(file, 0o755);
  }
  // Minified worker code keeps no core import that the add-on's bindCore misses
  for (const [file, code] of addonModules) {
    if (bindCore(code, "blob:core").includes("@sparkjsdev/radix/core")) {
      throw new Error(
        `${path.relative(root, file)}: a core import bindCore does not rewrite`,
      );
    }
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) =>
      entry.isDirectory()
        ? listFiles(path.join(dir, entry.name))
        : [path.join(dir, entry.name)],
    ),
  );
  return files.flat();
}

// The bundles and their source maps must not name the folder they are built in
async function checkPaths() {
  const named = [];
  for (const file of await listFiles("dist")) {
    if ((await readFile(file, "utf8")).includes(root)) {
      named.push(file);
    }
  }
  if (named.length > 0) {
    throw new Error(`${named.join(", ")} name the build folder ${root}`);
  }
}

// The package holds the notices of the third-party code in its bundles
async function copyNotices() {
  await mkdir("dist", { recursive: true });
  await copyFile("THIRD_PARTY_NOTICES.txt", "dist/THIRD_PARTY_NOTICES.txt");
}

function buildTypes() {
  const tsc = path.join(root, "node_modules/typescript/bin/tsc");
  const configs = ["tsconfig.build.json"];
  // The add-ons' declarations are emitted against the library's built ones
  if (Object.keys(addons.mains).length > 0) {
    configs.push("tsconfig.build.addons.json");
  }
  for (const config of configs) {
    execFileSync(process.execPath, [tsc, "-p", config], { stdio: "inherit" });
  }
}

// Each add-on: addons/<name>/index.ts as dist/addons/<name>.module.js,
// addons/<name>/core/index.ts as dist/addons/<name>/core.module.js, and each
// addons/<name>/cli/<command>.ts as dist/addons/<name>/<command>.js, a command
// that package.json's bin names
async function findAddons() {
  const mains: Record<string, string> = {};
  const cores: Record<string, string> = {};
  const commands: Record<string, string> = {};
  const names = existsSync("addons")
    ? (await readdir("addons", { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];
  for (const name of names) {
    if (existsSync(`addons/${name}/index.ts`)) {
      mains[`${name}.module`] = `addons/${name}/index.ts`;
    }
    if (existsSync(`addons/${name}/core/index.ts`)) {
      cores[`${name}/core.module`] = `addons/${name}/core/index.ts`;
    }
    const cli = `addons/${name}/cli`;
    for (const file of existsSync(cli) ? await readdir(cli) : []) {
      if (file.endsWith(".ts")) {
        commands[`${name}/${file.slice(0, -3)}`] = `${cli}/${file}`;
      }
    }
  }
  return { mains, cores, commands };
}
const addons = await findAddons();

// The library stays outside the add-ons' bundles; core is where its core is imported from
const radixExternal = (core: string): Plugin => ({
  name: "radix-external",
  setup(build) {
    build.onResolve({ filter: /^@sparkjsdev\/radix(\/core)?$/ }, (args) => ({
      path: args.path === "@sparkjsdev/radix/core" ? core : args.path,
      external: true,
    }));
  },
});

// A command loads the package's entry points by name, as an app does
const packageExternal: Plugin = {
  name: "package-external",
  setup(build) {
    build.onResolve({ filter: /^@sparkjsdev\/radix(\/|$)/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

const options = libraryOptions("src", "dist");

// An add-on's main bundle takes core from @sparkjsdev/radix, which re-exports it
const addonOptions: BuildOptions[] = [
  {
    ...bundleOptions,
    entryPoints: addons.mains,
    outdir: "dist/addons",
    plugins: [
      radixExternal("@sparkjsdev/radix"),
      inlineWorkerPlugin({ minify: true }),
    ],
  },
  {
    ...bundleOptions,
    entryPoints: addons.cores,
    outdir: "dist/addons",
    plugins: [radixExternal("@sparkjsdev/radix/core")],
  },
  // A command runs in Node on the package's entry points, loaded by name
  {
    ...bundleOptions,
    entryPoints: addons.commands,
    outdir: "dist/addons",
    platform: "node" as const,
    banner: { js: "#!/usr/bin/env node" },
    plugins: [packageExternal],
  },
].filter((build) => Object.keys(build.entryPoints).length > 0);

const buildDocs = () =>
  execFileSync(process.execPath, ["scripts/build-docs.ts"], {
    stdio: "inherit",
  });

const { values } = parseArgs({
  options: {
    watch: { type: "boolean", default: false },
    "lib-only": { type: "boolean", default: false },
  },
});

if (values.watch) {
  for (const build of [options, ...addonOptions]) {
    await (await esbuild.context(build)).watch();
  }
  await copyNotices();
  console.log("Watching dist/radix.module.js...");
  const { watchExamples } = await import("./build-examples.ts");
  await watchExamples();
  buildDocs();
  let timer: NodeJS.Timeout | undefined;
  watch("docs", (_, file) => {
    if (file?.endsWith(".md")) {
      clearTimeout(timer);
      timer = setTimeout(buildDocs, 100);
    }
  });
} else {
  await rm("dist", { recursive: true, force: true });
  await Promise.all(
    [options, ...addonOptions].map((build) => esbuild.build(build)),
  );
  await copyNotices();
  await checkCore();
  await checkAddons();
  await checkPaths();
  buildTypes();
  console.log(
    `Built dist/radix.module.js, dist/radix-core.module.js, dist/types/${addonOptions.length > 0 ? " and dist/addons/" : ""}`,
  );
  if (!values["lib-only"]) {
    const { buildExamples } = await import("./build-examples.ts");
    const { buildBench } = await import("./build-bench.ts");
    await buildExamples();
    await buildBench();
    buildDocs();
  }
}
