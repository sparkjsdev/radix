# Add-ons

An add-on is a separate entry point of the package, built on the main library's public exports. The main library imports no add-on, so a page that uses none loads none of their code. Add-ons live in `addons/`, one folder each.

| Add-on | Import | What it does |
|---|---|---|
| spark-lod | `@sparkjsdev/radix/addons/spark-lod` | level of detail after Spark's: LoD trees and their files, paging, selection, and building ([spark-lod.md](spark-lod.md)) |

## Importing one

```ts
import { loadSplats } from "@sparkjsdev/radix";
import { loadLodSplats } from "@sparkjsdev/radix/addons/spark-lod";
```

With a bundler, the package's `exports` resolve both. A page that loads the built files itself adds the add-on to its import map, beside the main library:

```html
<script type="importmap">
  {
    "imports": {
      "three": "/node_modules/three/build/three.webgpu.js",
      "three/webgpu": "/node_modules/three/build/three.webgpu.js",
      "three/tsl": "/node_modules/three/build/three.tsl.js",
      "@sparkjsdev/radix": "/dist/radix.module.js",
      "@sparkjsdev/radix/addons/spark-lod": "/dist/addons/spark-lod.module.js"
    }
  }
</script>
```

An add-on's bundle imports `@sparkjsdev/radix`, so the page loads the main library once and the add-on shares its classes: an `ArrayData` or a `GpuArrays` from one works in the other.

## The core of an add-on

An add-on may have a `core/` of its own, with no three.js and no DOM, for workers and Node. It is a second entry point, `@sparkjsdev/radix/addons/<name>/core`, on `@sparkjsdev/radix/core`:

```ts
import { RadFile } from "@sparkjsdev/radix/core";
import { LodRad } from "@sparkjsdev/radix/addons/spark-lod/core";
```

The add-on's main entry re-exports its core, as the main library's does.

## How they are built

`npm run build` builds each add-on with the main library (`scripts/build.ts`):

| Source | Built file | Types |
|---|---|---|
| `addons/<name>/index.ts` | `dist/addons/<name>.module.js` | `dist/types/addons/<name>/index.d.ts` |
| `addons/<name>/core/index.ts` | `dist/addons/<name>/core.module.js` | `dist/types/addons/<name>/core/index.d.ts` |
| `addons/<name>/cli/<command>.ts` | `dist/addons/<name>/<command>.js`, a command for Node | |

- The main library stays outside an add-on's bundles. The main bundle imports `@sparkjsdev/radix`, also for what the add-on's sources import from `@sparkjsdev/radix/core`. The core bundle imports `@sparkjsdev/radix/core` and nothing else, which the build checks.
- An add-on's worker code is inlined in its main bundle as a string, as the main library's is. It keeps its imports of `@sparkjsdev/radix/core`, and the add-on points them at `WorkerPool.coreUrl` when it starts a worker, so its workers run on the core module the main library's workers run and carry no second copy of it ([workers.md](workers.md)).
- An add-on's command, in its `cli/` folder, is a script for Node that `package.json` names under `bin`, so that a project with the package installed runs it with `npx`. It imports Node's modules and the package's entry points by name, which the build checks; `tsconfig.node.json` typechecks it. spark-lod's is `spark-build-lod` ([spark-lod-details.md](spark-lod-details.md#from-the-command-line)).
- `npm run lint` enforces the layers: the main library imports no add-on; an add-on imports `@sparkjsdev/radix`, `@sparkjsdev/radix/core`, and three through `three/webgpu`, never `src/` or `dist/`; and an add-on's `core/` and its worker module import neither three nor the rest of the add-on, and of the main library `@sparkjsdev/radix/core` alone.
- `npm run typecheck` checks add-ons with the main library's configs: against the main library's sources (`tsconfig.browser.json`), their cores, their worker modules and their Node tests without the DOM (`tsconfig.core.json`), and their commands for Node (`tsconfig.node.json`). The build emits their declarations against the main library's built ones (`tsconfig.build.addons.json`).
- `npm run test:docs` fails when an export of an add-on is missing from the "Export index" section of its pages, `docs/<name>.md` or `docs/<name>-*.md`.
