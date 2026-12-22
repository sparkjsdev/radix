import esbuild, { type Plugin } from "esbuild";
import path from "node:path";
import type { Plugin as VitePlugin } from "vitest/config";

const root = path.resolve(import.meta.dirname, "..");
const INLINE = /\?(worker|module)&inline$/;
const ADDONS = path.join(root, "addons") + path.sep;

interface InlineOptions {
  minify?: boolean;
  define?: Record<string, string>;
}

// An add-on's worker code keeps its core imports, which the add-on points at
// the library's core module for workers (WorkerPool.coreUrl), so it carries no
// second copy of core
const coreExternal: Plugin = {
  name: "core-external",
  setup(build) {
    build.onResolve({ filter: /^@sparkjsdev\/radix\/core$/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

// The add-ons' worker code built so far, by file, for the build's checks
export const addonModules = new Map<string, string>();

async function bundleInline(
  file: string,
  kind: string,
  { minify = false, define = {} }: InlineOptions = {},
) {
  const addon = file.startsWith(ADDONS);
  const result = await esbuild.build({
    entryPoints: [file],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify,
    define,
    write: false,
    metafile: true,
    plugins: addon ? [coreExternal] : [],
  });
  const code = result.outputFiles[0].text;
  if (addon) {
    addonModules.set(file, code);
  }
  const watchFiles = Object.keys(result.metafile.inputs);
  if (kind === "module") {
    return { contents: `export default ${JSON.stringify(code)};`, watchFiles };
  }

  return {
    contents: [
      `const workerCode = ${JSON.stringify(code)};`,
      `const workerUrl = URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" }));`,
      "export default class InlineWorker extends Worker {",
      "  constructor(options = {}) {",
      '    super(workerUrl, { ...options, type: "module" });',
      "  }",
      "}",
    ].join("\n"),
    watchFiles,
  };
}

// Inlines ?worker&inline and ?module&inline imports, so pages need no worker files
export function inlineWorkerPlugin(options: InlineOptions = {}): Plugin {
  return {
    name: "inline-worker",
    setup(build) {
      // esbuild writes paths outside the file namespace as given, so this one is repo-relative
      build.onResolve({ filter: INLINE }, (args) => {
        const file = path.resolve(
          args.resolveDir,
          args.path.replace(INLINE, ""),
        );
        return {
          path: path.relative(root, file).split(path.sep).join("/"),
          namespace: "inline-worker",
          pluginData: { kind: args.path.match(INLINE)![1], file },
        };
      });

      build.onLoad(
        { filter: /.*/, namespace: "inline-worker" },
        async (args) => ({
          ...(await bundleInline(
            args.pluginData.file,
            args.pluginData.kind,
            options,
          )),
          loader: "js",
        }),
      );
    },
  };
}

// The same for Vite, which Vitest's browser mode builds the tests with
export function inlineWorkerVitePlugin(
  options: InlineOptions = {},
): VitePlugin {
  const PREFIX = "\0inline-";
  return {
    name: "inline-worker",
    enforce: "pre",
    async resolveId(source, importer) {
      const match = source.match(INLINE);
      if (!match || !importer) {
        return null;
      }
      const resolved = await this.resolve(
        source.replace(INLINE, ""),
        importer,
        {
          skipSelf: true,
        },
      );
      return resolved ? `${PREFIX}${match[1]}:${resolved.id}` : null;
    },
    async load(id) {
      if (!id.startsWith(PREFIX)) {
        return null;
      }
      const [kind, file] = [
        id.slice(PREFIX.length, id.indexOf(":")),
        id.slice(id.indexOf(":") + 1),
      ];
      const { contents, watchFiles } = await bundleInline(file, kind, options);
      for (const watched of watchFiles) {
        this.addWatchFile(path.resolve(root, watched));
      }
      return contents;
    },
  };
}
