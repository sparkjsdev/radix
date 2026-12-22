# Checks

Radix has five sets of checks: core checks in Node (no browser), checks of the package's commands as built, GPU checks in the browser on both backends, a comparison of rendered images with the base commit's, and a check of these docs. Performance is measured separately, by the benchmarks at the end. GitHub Actions runs the types, lint, layout, core checks, the commands' checks, docs and the site build, a step each, on every pull request to `main` and every push to it (`.github/workflows/ci-linux.yml`), and on macOS the visual tests, on pull requests only, then the GPU checks, a step per backend (`.github/workflows/ci-macos.yml`). The macOS job does not block a merge, as it does not always get a runner.

| What | Command | Needs |
|---|---|---|
| core checks | `npm test` | Node 26, the version in `.nvmrc` |
| the package's commands | `npm run test:cli` (builds `dist/` first) | Node |
| GPU checks, both backends | `npm run test:browser` | Chrome |
| GPU checks, one backend | `npx vitest run --project webgpu` or `--project webgpu-gl` | Chrome |
| images against the base commit, both backends | `npm run test:visual` | Chrome and the base commit in git |
| images against the base commit, one backend | `npx vitest run --project visual-webgpu` or `--project visual-webgpu-gl` | Chrome and the base commit in git |
| example pages, both backends | `npm run test:e2e` (Playwright Test, `test/e2e/examples.spec.ts`) | `npm run build` and Chrome |
| docs | `npm run test:docs` | Node |
| types | `npm run typecheck` | Node |
| lint | `npm run lint` (oxlint, `.oxlintrc.json`, with six rules that read types through oxlint-tsgolint) | Node |
| layout | `npm run format:check` (`.oxfmtrc.json`) | Node |

## test: core checks in Node

`npm test` (Vitest, `test/unit/core/`) runs without a browser. It checks:

- RAD: round trips in several chunks with the header fields Spark's reader needs; `readHeader` and `readChunk`, into every layout and with clustered SH as labels or as SH per splat; `onChunk`, and `write`'s `columns` and `meta`; zstd (read and written), raw-deflate, and uncompressed columns, and `s8_rows` SH; gzip or zlib under `"gz"`, and unknown compressions and encodings, are errors that name the column. Every property written in each of Spark's encodings reads back within the encoding's step, with bytes laid out as Spark's encoder lays them out, and SH of degree 4 in the same layout; clustered SH holds the palette's entries, fewer or more than chunk 0 has splats; the default, `radEncodings: "auto"`, picks what Spark's encoder picks, with ranges at the ranks Spark takes of a sort, and halves for colors and scales too wide for 8 bits; every property has one encoding and one range in all of a file's chunks.
- `ArrayData`: types, shared arrays, growth, copies, transfer, `swap`, and `setFromTransferable` keeping the existing objects.
- RDX: round trips of whole and chunked files, chunks read out of order, range reads, and chunked URLs.
- Codecs: every field stays within its bit budget (rounded octahedral normals within 0.06 degrees, and the generic and fixed-size codecs agree), and covariance round trips.
- Splat access: `Splats.loadCenter` matches `Splats.load` for every layout. `Splats.store` and `Splats.storePbr` each leave the other's bits unchanged, and together they produce the same words as `Splats.encodeExt` (likewise for the cov and packed layouts). `Splats.get` / `Splats.find` look up the splat bundle by explicit name, then by the standard names, then by formats.
- Layouts: `SplatFiles.decode` decodes every format into `packedSplats` with an encoding and into `covSplats`. The packed `encoding` is optional: the defaults apply when it is left out, partial fields are filled from the defaults, and an RDX file keeps its own encoding. `Splats.convert` returns data already in the layout unchanged, converts data in another layout, shares the other bundles, and renames a bundle without copying its arrays. `SplatData` typing is checked too.
- Packed `lodOpacity`: opacities up to 2 round trip with it and are at most 1 without it. `Splats.convert` turns it on for a table with an opacity above 1 unless asked, and `RadFile` writes and reads it as `splatEncoding.lodOpacity`.
- Types: `Splats.loadPbr` is refused for packed and cov bundles and for untyped ones, and accepted after `Splats.isExt`.
- Files:
  - PLY with and without PBR, point clouds, and SH degrees.
  - Compressed PLY round trips in table and Morton order, and older SuperSplat files (without color ranges, with an `sh` element).
  - SPZ versions 2, 3, and 4 round trip, without a table's LoD tree. Flag bits Radix does not define and bytes after the SH change nothing, and `meta.flags` is the header's byte. SPZ 4 at SH degrees 0 and 4, with its records, unpacks to the same columns as version 3 and is detected by its `NGSP` header. Version 4 inside gzip reads as version 3 with SH degree 4.
  - SPZ extension records: safe orbit, coordinate system (with and without conversion), and unknown types skipped.
  - `SpzFile.unpack` of streams in chunks of 1, 7, and random sizes gives the same columns, rejects early ends, and with `sh: false` stops before SPZ 4's SH stream.
  - Tampered SPZ 4 files are rejected: table of contents, stream counts and sizes, trailing bytes, point counts, truncated and corrupt streams.
  - RAD with several chunks and extra columns, as a LoD tree's; a chunk read by itself, which keeps its opacities above 1 and its SH labels; chunks handed out as files (`chunkFile`); the header's bounds; format detection; and `SplatFiles.encode` / `decode` for every format.
- zstd: Radix's encoder is read by fzstd and by Node's zstd, and Node's frames by fzstd, on random, skewed, RLE, and mixed data across block edges. A wrong size is refused.
- Axes: all 256 pairs of the 16 coordinate systems round trip; SH matches when seen from the converted direction; quaternions and permuted scales match M Σ Mᵀ; flips change only SH signs. `Axes.convert` on ext, cov, and packed tables (per-splat SH and a palette) matches converting one splat at a time.
- Spherical harmonics:
  - Each codec round trips at every degree within its budget: RMS color error at most 0.2 / 255 (ext) and 0.4 / 255 (packed), on values with ±5 outliers. Reading degrees 1 to 3 of a degree-4 entry equals a lower-degree encode.
  - `Sh.find` identifies each degree's channel set (`extShA`..`F`, `packedShA`..`E`) and rejects other names and partial sets.
  - Palettes use power-of-two strides by default, and convert and expand.
  - Every writer round trips through its reader: PLY, RDX, and RAD `f32` exactly; RAD `f16` and `s8`, compressed PLY, and SPZ within their steps. `sh: false` skips SH and records its degree.
  - Degree 4 round trips through PLY (72 `f_rest`), SPZ, RAD (per splat and clustered), and RDX; compressed PLY keeps its first 3 bands.
  - Loading defaults to ext and takes a codec; RDX keeps its codec unless asked.
  - RAD clustered SH written from a palette (`f32`, `f16`, and `s8` codes; labels over several chunks) reads back as that palette, in the `sh` codec or skipped. The PLY and RDX writers expand it per splat.
  - A hand-built RAD in Spark's clustered layout (`s8` codes in chunk 0, `u16` then `u32` labels) reads as an ext palette of its codes; one with 70,000 entries expands to per-splat SH.
  - `Sh.evaluate` along the axes, and for bands 1 to 4 against real SH computed from associated Legendre polynomials.
- Sort keys: keys are monotonic in distance and order splats back to front at 16, 24, and 32 bits, and non-finite distances give invalid keys. `SortKeys.sort` is stable, puts invalid keys last, and gives the same order at every key width. `ArrayData.INDICES` has the expected definition.

The spark-lod add-on's parts that need no browser are checked there too (`test/unit/addons/spark-lod/`, a file per module, those of the add-on's `core/` in a `core/` folder; [spark-lod-details.md](spark-lod-details.md#the-checks)):

- `LodNodes.from` gives the same children and centers from ext, cov and packed tables. A tree written by `LodRad.write` reads back, whole and chunk by chunk, with the fields Spark reads; in its default encodings the file is smaller than in float32, with the same tree and nodes within the encodings' steps; the header holds the root splat; into packed splats `lodOpacity` is on unless asked; files and tables without a tree are refused, and so is one chunk of a chunked file.
- Sources and devices: `LodChunkCache` keeps chunks by file and drops the least recently used past its budget, the touched ones last; `LodFormats.fit` brings a chunk into a pool's layout, encoding and SH, and leaves the table it is given as it was; a worker's chunk decoder keeps the palettes of the files it decoded for last, says before it decodes that it lacks one, and gives the palette with what it expands; the device class that a user agent gives, a standalone headset's included.
- The fetches of a URL (`RadFetcher.test.ts`, against a stand-in for `fetch`): ranges, and of a server that ignores `Range` only the start of the file; the statuses that fail for good; a request that stalls past `timeoutMs`, and one the caller aborts, with no `AbortSignal.any`; a fetch that goes past the browser's cache; chunk files with the file's query, headers and credentials on its origin and none of them on another; a `urlModifier`, and one that never answers, which `timeoutMs` and an abort end; a fetcher of bytes, which counts its ranges.
- `LodCut`: without a budget it selects what a node-by-node traversal selects, whole and chunked; with chunks missing their parents stay and the chunks get their priority; under a budget the largest nodes are refined first over every tree given, against an exact reference to within a bucket of priority, with the linear pass and the queue agreeing on what a hint gives and on trees with chunks missing; every root is in the cut before any node is refined; a viewpoint that is not a number selects the roots; foveation; the scale, and an orthographic view; many instances of one tree.
- `LodPageTable`: options that are refused, a page's life step by step, priorities from claims and their weights, the reserve, hysteresis, the window, retries after 1, 2, 4 and 8 seconds, a chunk whose load failed for good and is not loaded again, removed trees, roots that load from the first request that asks for their tree, nearest first, and keep their place once held, the roots of trees that no view asks for and no list reads, which stay while there is room and go first, oldest first, an overdue chunk that is shown again when it ranks next, retired chunks that a list still reads overdue after 2 seconds and freed at its release, `snapshot()`, and `invariants()`.
- The protocol: every interleaving of events on small cases, random long runs, a check of a pool at rest against what the views asked for and what is drawn, and one broken variant per rule that the checker must find (`npm test -- protocol`; `LOD_PROTOCOL=long` for larger bounds, about nine minutes, and `LOD_PROTOCOL=counts` to print each case's states and transitions; the config hands the variable to the test, which runs without Node's types).
- `LodBuilder`: both methods give a valid tree whose leaves are the input's splats with their SH, parents that lie within their children and span them, a layout in chunks of nearby nodes, the same tree for the same input, and a tree that `LodRad` writes and reads. Splats with no size, no opacity or a value that is not finite are left out; a sparse cloud is still cut down to every leaf; with `pbr` a merged node has its children's normal, roughness and metalness; packed splats without `lodOpacity` take each node above opacity 1 larger and opaque; and a `base` outside 1.1 to 16 is refused.
- The `spark-build-lod` command, in `npm run test:cli` and not in `npm test` (`test/cli/spark-build-lod.test.ts`: the script builds `dist/` and the test runs the command as the package ships it): a PLY file becomes a tree with every splat a leaf; `--quick --chunked` writes a header and chunk files that read back by chunk and build again; the crops, `--max-sh`, `--base` and `--zstd` change what is written; a wrong call exits with 1 and writes nothing, an output that is an input by another name and an option without a value included.

`tsconfig.core.json` also typechecks the tests, so their `@ts-expect-error` lines test the types.

The tests sit in a file per module they check, such as `spz.test.ts`. `npm test -- spz` runs the files whose path contains `spz`, `npm test -- -t "SPZ 4"` the tests whose name contains `SPZ 4`, and `npm test -- test/unit/core/spz.test.ts:<line>` the test that starts on that line. `--reporter=json` writes the results to `.vitest/json/output.json`. In an AI agent's shell, Vitest prints only the failures and a summary. Under GitHub Actions, each failure is also an annotation on its line.

## test:browser: GPU checks in the browser

`npm run test:browser` (Vitest in browser mode, `test/browser/` but `visual/`) runs the checks in Chrome twice: as the `webgpu` instance on the WebGPU backend and as `webgpu-gl` on the WebGL2 backend. Each test file gets a renderer of its own, and the files run one at a time, since they share the GPU. The checks:

- Upload and readback for every GPU format, packed and unpacked.
- Ranges that start in the middle of a row, GPU copies, and capacity growth.
- On WebGL2, an upload, a readback, and a copy raise no GL error after the array texture bound to the unit was disposed (Chrome can keep a deleted texture as the unit's binding).
- `GpuArrayReader` in a fragment shader, compared with the CPU data.
- The splat functions that fill `THREE.Vector3`, `Quaternion`, and `Color`.
- Splat readers against CPU decoding for every layout and load function, bound by their default bundle names, and `GpuSplatReader.from(arrays)` picking the layout. The packed reader is checked with and without `lodOpacity`.
- `GpuSplats.store*` encoding against the CPU's bits, through the fragment writer and, on WebGPU, through the compute writer, the packed one with and without `lodOpacity`. Splats whose code is one step off must still decode within the encoder's budgets.
- `GpuArrayWriter` ranges across rows and layers, packing 1, 2, and 4, `writeBatch`, and the writer's limits.
- `GpuArrays.swap` with a rebound reader.
- Spherical harmonics:
  - `GpuShReader` decodes ext and packed SH like `Sh` on the CPU: per splat at degrees 1 to 4 of a degree-4 bundle, and through palettes of degree 3 (strides 4 and 3) and 4 (strides 8, and 6 or 5).
  - The projection adds each object's SH from its own view origin, matching the same splats with that color baked in. Two placements are tested, one turned and scaled, and degree 4 per splat.
  - `objectParams.maxShDegree` caps the bands: 1 and 3 on degree-4 data, and 0 matches no SH.
  - Palettes of both codecs draw in one collection.
  - A RAD with clustered SH is written on a worker (the palette's arrays come back). `loadSplatFile` loads the same palette on a worker and on the page, and `loadSplats` expands it to the same per-splat SH on both.
  - A `GpuShReader` in a custom remapped generator matches `fromSplats`.
- The projected word codecs: ewa's `depth20` within 2^-16 of the depth (clamped to 2^-14 to 2^18) and `angle12` within π / 8192; the ray methods' center within 5e-6 rad of its direction (octahedron corners, axes, and both sides of the fold included) with its distance, whatever the last head word holds below bit 24.
- `createRenderer` with `profile`, `hdr`, and `directCanvas`.
- `loadSplats` / `writeSplats` give the same results with every `worker` choice. A pool makes no workers until it is used, and the data comes back from a failed write. `loadSplats` into `packedSplats` with an encoding gives the same bits on a worker and on the current thread. A `signal` aborted before the load, or on its first progress report, rejects with its reason on a worker and here, and the pool then loads again; a load queued behind a lease leaves the queue when aborted. `request` reaches `fetch` here and goes to a worker, a `Headers` object too.

WebGPU only. These are skipped on WebGL2, where `storage: true` must throw instead:

- `WgpuBuffer` upload, read, clear, `copyFrom`, growing with `keep`, and an atomic counter.
- `WgpuCompute` dispatched with 5M threads (more than 65535 workgroups), 2D workgroups, and an indirect buffer. `WgpuComputeBatch` in one pass and split.
- `WgpuArrayWriter` for every storable format at packing 1, 2, and 4: a range across layers with `first`, a batch, and the same texels as the source and as the fragment writer.
- The compute writer's limits, and its refusal of arrays made without `storage` (also a type error, checked with `@ts-expect-error`). The fragment writer's refusal of storage arrays (a type error, and a throw on arrays typed with a `boolean` storage setting).
- `WgpuArrayStore` writing in reversed order, writing packed texels, and rebinding after `swap`.
- Storage arrays: upload, read, `copyFrom`, `swap`, and readers in fragment and compute shaders.

Projection, sorting, and drawing (the WebGPU-only checks are skipped on WebGL2):

- `WgpuRadixSort` against `SortKeys.sort` with 16-, 24-, and 32-bit keys, both scan tiers, and counts of 0, 1, around one block, and 70000 (WebGPU).
- `WgpuCompact` with sort keys read from an RGBA8 texture, followed by `sortIndirect`, against `SortKeys.sort` (WebGPU).
- Every projection method on every splat layout with 1 and 2 eyes. The compute and fragment writers give the same words and sort keys (WebGPU). In stereo, with the head placed at one eye, that eye gives its mono words (WebGL2 compilers may round raygs' float c² a few ulps apart).
- A TSL generator that gives only splats, or only covariances, projects like the same splats read from arrays. Two objects of one collection at different offsets equal one object that holds both.
- ewa bounds against a CPU EWA reference, and ewa, 3dgut, and htgs bounds agreeing for small, distant splats.
- Culling behind the camera, off screen, and under `minAlpha`, with sort keys marked invalid only when `cullKeys` asks for it.
- Sort keys against `SortKeys.compute` at every sort key width, switched by the uniform alone.
- `WgpuSplatSorter` against `SortKeys.sort` of the read-back sort keys, with its indirect arguments (WebGPU). `sortSplatKeys` on a worker and inline. A view's `sort` against `SortKeys.sort` of a full projection's sort keys.
- Rendered images: one splat gives a centered, symmetric falloff for every method. A small, far splat gives its exact falloff. Two splats blend back to front, and blend the other way with a reversed order. GPU and CPU orders give the same image (WebGPU). `Hdr` tone mapping leaves a frame below the knee unchanged. A negative color draws as black into a half-float target, never NaN. An opaque mesh in front of a splat hides it and one behind does not, with and without `logarithmicDepthBuffer`. A renderer that drew nothing before its splats arrived draws them correctly. A two-eye `ArrayCamera` matches the mono render of each eye.
- `objectParams.sortGuard` drops the sort keys of splats beyond the widened view and behind the head, and drops none at 0. With two eyes whose lenses differ it keeps a splat that either eye may show, in the projection and in the keys pass.

Collections, renderers, and views:

- `isUniformScale`: rotations times a uniform scale (and products of them) pass; shear, non-uniform scale, mirrors, and zero fail.
- An object's world transform (its `matrixWorld`: uniform, non-uniform, or mirrored) against the same splats pre-transformed by it on the CPU, for every method.
- The static uniforms: one program dispatched twice in a frame with two matrices gives the same result as each dispatch alone. Two `SplatRenderer`s in one render each draw their own splats.
- The program cache: one program per generator across frames and renderers. Two modifiers build 2 programs, then none. New data, a modifier space, or a moved frame build none. A disposed generator's programs are rebuilt. `SplatCollection.object` refuses data that does not match its generator's (`@ts-expect-error`).
- Form selection: a covariance-only generator is never diagonalized under ewa, and is diagonalized under 3dgut.
- Modifiers: the modifier that matches the form runs. A view-space depth modifier colors splats by depth. An identity modifier in each space projects like no modifier. A world height modifier colors objects by their world height.
- `SplatGenerator.fromSplats`: an index list or a TSL remap gives the same result as reading those splats directly. New index lists compile nothing. In a subset drawn through an index list (such as a LoD subset), `splat.index` stays the index of the source splat. Modifiers run in turn.
- Views: a view's collection, `objectParams`, `null` modifier, and `sortBits` project like a renderer with those settings; its unset settings follow the renderer; `viewFor` returns the same view for a key; a disposed view leaves its renderer. A render draws the renderer's settings, its camera's view, or the explicit `view`; in gpu mode a render makes no view. `viewKey`: renders from cameras made anew share the view of their key; by default each camera makes one (cpu mode).
- The CPU sort: nothing is drawn before an order arrives. `apply` skips older versions. A newer order shows its own collection while the renderer's collection has moved on. A later landed order supersedes an earlier one. A switch to gpu mode drops the orders and releases their objects, and `apply` refuses in gpu mode. An empty collection (the renderer's, a view's own, or the renderer's once the view has none): at that assignment the view draws nothing and releases the earlier collection, shown or being sorted (its release may free the splats the sort read); the order of a sort that lands later is refused, also once a next collection is set, which is drawn from its own order; a view of its own collection keeps its order.
- Object release: an object is released once, when no renderer's live collection holds it. Kept objects and other renderers still hold their objects. A view's own collection holds its objects until the view is disposed. `dispose()` releases the renderer's objects. A release may set a renderer's collection. Shown and in-flight collections (and landed collections not yet applied) hold their objects.
- Sort workers: cpu renderers and their views share `SplatRenderer.sortPool` (4 workers), sorting in parallel. A gpu renderer refuses `sort()`. A renderer with `sortWorker` sorts there instead. Both pools outlive their renderers. Disposing the renderer during a sort rejects the sort, keeps no sort key arrays or views, and leaves the shared pool working. A disposed renderer left in the scene draws nothing, makes no textures, and throws nothing, `prepare` too, in gpu and cpu modes; its `sortKeys` and a disposed pool reject.
- `SplatRenderer` refuses a view that belongs to another renderer. A render that does not follow its `prepare` projects again (WebGPU).
- A camera in the other clip-space convention projects like one in the renderer's convention, and is left unchanged.
- `autoSort` re-sorts on a lens change when a `sortGuard` is set, and does not without one. `requestSort()` makes it sort again; a request made while a sort is in flight starts one more sort after it finishes. With `autoSort: false`, a view sorts only when asked. `onInvalidate` is called for a request, for an applied order, and once for every view on the renderer's `requestSort()`. When the collection is emptied during an `autoSort` sort, that sort's order is not applied; `onInvalidate` is then called if a next collection was set, whose sort the render starts, and is not called if none was.

Projections an app defines, the sort settings, and multiple render targets:

- A projection that extends ewa unchanged draws ewa's exact image on ewa's programs, and `SplatProjection.get` returns the frozen definition with its default parts.
- Parts: a `color` part tints, an `alpha` part replaces the falloff, and `fixedQuadSize` keeps the quad that a faint splat would shrink.
- A projection from scratch (its own words, whole vertex and fragment stages, and a flat `uint` varying) draws discs in mono and through a two-eye `ArrayCamera`. In stereo, the fragment stage's `view` is the eye being drawn.
- `extends`: words appended after ewa's and after 3dgut's and a merged varying reach the fragment stage, and `bind` gets each object's `projectionData` and context.
- The `center` part of every built-in method gives the splat's center in the eye's view space, in mono and for each eye in stereo, and `extends` hands it on.
- Sorting: a projection's `sortDistance` orders the draw. `sortRadial: false` gives every built-in method depth-plus-bias keys, also behind the head's plane, with no new program, and the draw follows. `autoSort` re-sorts on a turn for a depth sort and for a projection's own sort distance, never for the radial sort, and when the sort settings or the method's sort distance change. A covariance generator under a ray method with its own sort distance is not diagonalized for the CPU sort's keys.
- A `material` callback changes the draw's state, and the next method starts from Radix's state again, also for state Radix does not set itself. A change an app makes to the renderer's material lasts through the first render and a change of eye count, which do not run the callback again, and a change of projection resets it. A callback that replaces `vertexNode` or `fragmentNode` throws where a renderer is made with the projection and where one changes to it, and the renderer draws again with the method it had.
- The vertex stage: `placeCorner` may assign `rgb` and `opacity` itself, and a whole stage's negative color is clamped at 0. A fragment alpha above 1 is drawn as 1, in the color and in what the `outputs` part gets, for parts and for a whole fragment stage. Varyings named after keywords of WGSL (`type`, `target`) and of GLSL (`sample`, `output`) reach the fragment stage, and `out.get` throws for a name that is no output.
- Names: a projection defined again is drawn at the next render and its programs are freed unless another projection shares them; `remove` frees them; a removed or unknown method throws. `define` and `remove` throw for each wrong definition, and a stereo render where a projection's words pass 12.
- Multiple render targets: every built-in method draws inside an MRT as into one target and leaves blending targets it does not name. A weighted view depth equals the mix of depths the color shows, for any order of the targets, and one renderer drawn into MRTs and single targets in turn shows ewa's image. An output without a blend mode is overwritten under the splats, and `blendOutputs` keeps modes already set. The color goes to the target named `output` wherever it is, encoded for that texture, and a pass without one is warned about once. Multisampled targets match the single-sample image. Through `pass()` and `RenderPipeline`, the canvas shows ewa's image and the pass's targets hold the weighted depth.
- A G-buffer velocity projection: each splat's NDC step since the last frame, zero at rest, for a moved object and a moved camera, equal to three's `velocity` for a mesh moved with it. Through three's `motionBlur`, an NDC step times (0.5, -0.5) is the step in a pass's texture coordinates.

The spark-lod add-on (`test/browser/addons/spark-lod/`), on both backends:

- Its workers run the handlers on the library's core module in the order of the calls, and share up to four between calls; an abort ends a call that waits for a worker, a worker that fails leaves the pool at once, and one whose call was aborted comes back once it has replied, or is replaced; `loadLodSplats` on a worker and on this thread, from bytes and a URL, and its rejection of a file without a tree at the first bytes; `loadLodSplats` with `tree: "optional"` on a file without a tree; `buildLod` against `LodBuilder.build`, with and without `transfer`, and aborted, which ends its worker.
- `RadSource` against a stand-in server: the header and chunks by range requests; a server that ignores `Range`, on which a file of ranges is refused without being downloaded and a file of chunk files opens; a header of chunk files refused as bytes or a `Blob`; a signed address's query on its chunk files, and a `urlModifier`; failures that may be tried again and those that are for good (a refused request, a chunk that is cut short or does not decode twice); a cached chunk of another size than the header gives, which is fetched again; a chunk that did not decode, which is read past both caches at its next try; a decode worker that gives no reply within `timeoutMs`; a request that stalls past `timeoutMs`, which is 30 seconds by default; fetches stopped because their chunk is no longer wanted; a `RadFetcher` of the test's own; a `Blob`; clustered SH as SH per splat or as labels and a palette, across more files than a decode worker keeps palettes for, with a chunk dropped while others wait for the palette, and a root whose load is stopped during its decode.
- `LodSelector`: the worker's cut of a whole tree is `LodCut`'s, with a budget, foveation, an instance's matrix and detail, and an orthographic camera, which has no foveation; a cut down to the leaves draws what the leaves draw; the result's shape, and an instance's `generator`, `params` and `make`, with a `make` and a `release` that throw; an instance's `modifiers`, which draw, share a generator for the same functions, and make `isDirty` true when they or the `generator` change; the queue; `hasChanged` with Spark's thresholds and a lens that differs in its last digits, `isStale`, and `isDirty` with `shownBy` on the CPU sort, with a view that was disposed, with a subset of a key's instances, and in an XR session, where the view is that of three's camera; `isSettled` and `settled`, with instances that cannot be read; a camera under an XR rig, read from the middle of its eyes; an object dropped without its release, which is released when the registry reports it collected; a released object, whose list is empty and which throws when drawn again; foveation merged from the selector, the call and the instance; the warning past 32 keys, and `removeView`, with requests outstanding and a wait for the view; `remove`, and `dispose` and a stop on an error, which both resolve the requests in flight, and after which `traverse` returns nothing.
- `LodPager`, with `debug: true`: options that are refused, with nothing allocated; `pagesFor`; a streamed tree whose cut settles to the whole tree's; a pool of 7 pages for 10 chunks with late and failing loads, a jumping camera, trees added and removed, objects released late, on both sorts, where after every cut the pool rows each list indexes are read back and compared with the source's splats; a pager that serves one selector, leaves out a chunk whose load failed for good while its other trees stream on, reports each failed load through `onLoadError`, and leaves trees past its slots without a root; `settled`, which rejects for a tree that failed or a pager that stopped and resolves when a pager is disposed; a view that is frozen, whose retired pages become overdue and are listed by `snapshot()`; a pager disposed before its selector; a source that answers at once with tables it keeps, whose chunks are taken in `placeLimit` to a frame; a clock that stops while the page is hidden; a request's `weight` on its chunks' priorities; roots that load nearest to the camera first; one world shown after another in a pool with no room for all their roots; RAD files in pools of packed splats, SH per splat, and labels with a palette; and `LodMemorySource`, whose chunks are copies of a tree's rows and bring the palette of clustered SH.

`snorm8` is skipped on WebGL2, where it cannot be read back.

The tests sit in a file per module they check, in the folders of `src/`, such as `gpu/GpuArrays.test.ts`, with shared helpers in `helpers.ts` and the renderer in `fixtures.ts`. `npm run test:browser -- CameraControls` runs the files whose path contains `CameraControls`, and `npm run test:browser -- -t "SH:"` the tests whose name contains `SH:`. Vitest drives the installed Chrome, whose WebGPU runs on the machine's GPU.

## test:visual: rendered images against the base commit

`npm run test:visual` (`test/browser/visual/`) draws seeded scenes with the ewa and raygs projection methods twice in one Chrome page, once with the working tree's `src/` and once with the base commit's, as the `visual-webgpu` and `visual-webgpu-gl` instances, and compares the images. The base is `VISUAL_BASE`, by default the commit where the branch left `main` (`git merge-base HEAD main`), and `scripts/visual-global-setup.ts` extracts its `src/` into `build/visual-base/` before the run. A comparison fails when its PSNR over the whole image or over its worst 32×32 tile, over all four channels, is below 60 dB, about the score of one level of error in one channel value of 16, and then writes the base, head and difference images to `build/visual/<backend>/`, with the worst tile outlined in red on the difference. A scene the base cannot draw is skipped with the base's error. The scenes:

- A crowd of 20,000 overlapping splats of random size, rotation, color and opacity.
- A fan of splats 100 times longer than wide, and splats smaller than a pixel on a jittered grid.
- Rows of red, green, blue, white and black splats with opacities from below `minAlpha` to 1, each over a white and a black band, as ext splats and as packed splats.
- Overlapping ext splats with opacities from 1 to 2, as a LoD tree's merged nodes have.
- SH of degrees 1 to 4 in the ext and packed codecs, across a wide field of view.
- The ramps and the SH bands again, through an orthographic camera.
- Splats all around the camera, some across the near plane, also drawn with 3dgut and htgs.
- Layers 1, 10 and 100 units away behind a near splat.

A pull request that changes the images on purpose says so, and names the scenes and methods that change.

On a pull request, the macOS job compares with the commit the pull request merges into, and when a comparison fails it uploads `build/visual/` as the `visual-images` artifact.

`VISUAL_REPORT=1 npm run test:visual` also writes Vitest's HTML report to `build/visual-report/index.html`, one file that opens from disk. Under each comparison it shows the two scores, how many pixels differ and by how much, and the base, head and difference images.

## The docs check

`npm run docs` (`scripts/build-docs.ts`) writes the HTML version of every page to `docs/ref/`, which is gitignored; `npm run build` runs it too. `npm run test:docs` (`--check`) writes the pages and fails when:

- a relative link or `#anchor` in any `.md` page or docs `.html` page does not resolve (anchors follow GitHub's heading ids);
- an export of a Radix `index.ts` appears on no `.md` page, in inline code or in a code block;
- an export of an add-on is not in the "Export index" section of one of its pages ([addons.md](addons.md)).

## Builds and servers

| Command | What it does |
|---|---|
| `npm run build` | `dist/`, the example pages (`build/examples/`), the benchmark page (`build/bench/`) and `docs/ref/` |
| `npm run watch` | rebuild the library, the example pages and `docs/ref/` as files change |
| `npm run build:examples` / `npm run build:bench` | the example pages alone / the benchmark page alone |
| `npm run build:single-file` | each example page but the Spark ports as one HTML file, `build/examples/<name>/<name>.html` (runs `npm run build` first) |
| `npm run build:site` / `npm run preview` | a static site of the examples, docs and highlighted sources in `build/site/`, with a landing page that links to them (runs `npm run build` and `npm run build:single-file` first), served on port 8002 |
| `npm run publish:site` | builds the static site and pushes it to the `gh-pages` branch (`-- --no-push` commits only) |
| `npm start` | http-server on the repo root, port 8000 |
| `npm run start:lan` | `npm start` open to a network you trust, for phones (WebGL2 backend only, `.git` readable) |
| `npm run lint:fix` | oxlint's fixes |
| `npm run format` | lay out TypeScript, JavaScript, JSON, CSS and YAML with oxfmt |
| `npm run generate:rdx -- <in.ply> <out.rdx>` | convert a PLY past Node's 2 GiB read limit into one RDX file |
| `npm run spark-build-lod -- <file> ...` | the add-on's `spark-build-lod` command from this checkout: build a LoD tree over each splat file and write it as a RAD file, one file or chunked ([spark-lod-details.md](spark-lod-details.md#from-the-command-line)) |

## test:e2e: the example pages

`npm run test:e2e` (Playwright Test, `test/e2e/examples.spec.ts`, after `npm run build`) loads every example page and Spark port in headless Chrome on both backends, from a server it starts, waits for the page's ready handle, and fails a page whose canvas is blank or that reports an error. `-- --grep "lod|streaming-lod"` runs the pages whose path and query match, and `-- --project webgpu` one backend. A page's own check is a function beside the page that the test calls once the page draws:

- The LoD primer (`radixLodPrimer.checkLesson()`, `examples/lod-primer/lessonCheck.ts`) opens each of its eleven screens (a title, nine lessons and a recap) on one of its worlds, with no sound and little motion, and goes through the parts of each. Every part must show what it teaches, with no error: a built tree, a first cut, chunks in its pool, a cut for each of two cameras, or a file read, built and written.
- The LoD viewer (`radixLod.checkPaging()`, `examples/lod/pagingCheck.ts`) opens two assets in pools of 96 MB with the pager's and the selector's `debug` checks on: one read by range requests into ext splats with SH, and one of chunk files with clustered SH into packed splats with labels. Each must settle within its budget with every chunk loaded: none that failed for good, and none still failing. A load that failed and came at a later try is the network's doing and no fault.
- The LoD scenarios page (`radixLodScenarios.checkCuts()`, `examples/lod-scenarios/cutsCheck.ts`) runs its seven scenarios in pools of 48 MB with the pagers' and selectors' `debug` checks on, and each must end with chunks in every pool and splats in every cut.
- The streaming ports (`streaming-lod`, `multi-lod`, `on-demand`; `radixSparkLod.checkPaging()`, `examples/spark/js/lodCheck.ts`) run with small pools and budgets and `?debug=1`. The test takes its picture once the view is at rest (`radixSparkLod.settled()`). Each must settle within its budget with every chunk loaded, as the viewer's, and no file left without its root while slots are free; turned to a second pose it must fetch or change its cut and settle again, and a small pool must be full and give pages up.
- The LCC viewer (`radixLcc.checkWalk()`, `examples/lcc/walkCheck.ts`) walks on a scene's collision mesh.

## Benchmarks

Performance is measured by benchmarks rather than by the checks: `npm run bench:core` (core benchmarks in Node, on the samples or files given with `--file`) and `npm run bench:gpu -- --matrix <name>` (builds `/build/bench/index.html` and times it in headless Chrome on a server of its own, on the hosted samples or their copies in `splats/`; `-- --help` lists the options). Each configuration runs 10 rounds after 2 warm-up rounds, and the table gives the median and 90th percentile of its frame times, the spread between rounds and the machine it ran on. `npm run bench:core` and the frame matrices time the working tree and the base commit (`--base`, by default `git merge-base HEAD main`) in turn, the one that goes first swapping every round, and call a change slower or faster when it is over the threshold (`--threshold`, 5%) and its 95% interval leaves out no change, or noisy when either side's rounds spread over 10%. A summary of the results is in [performance.md](performance.md). Radix is compared with SparkJS and PlayCanvas on the same scenes and camera paths in [bench.html](bench.html), the summary, and [bench-report.html](bench-report.html), every result.

`bench:core` and `bench:lod-quality` read their samples from `splats/`, which git ignores, and first download the ones missing there from the hosted data (`scripts/samples.ts`): 382 MB for the five of `bench:core`, of which `bicycle.rdx` is 139 MB.

The spark-lod add-on has three more, whose results are in [spark-lod-details.md](spark-lod-details.md#measurements). They time the working tree alone: the first two compare methods and traversals with each other, and a change is compared by two runs.

- `npm run bench:lod` times its core in Node: cuts of generated trees and of RAD files (`--file`), `LodNodes.from`, chunk decodes and tree builds, beside Spark's wasm traversal when given a checkout of Spark (`--spark`).
- `npm run bench:lod-quality` builds a tree with each method over a splat file (`--file`, by default the sample `bicycle.rdx`), and with Spark's `build-lod` (`--spark-lod <binary>`, `--spark <checkout>` for its wasm build's time), writes each as a RAD file in the compact encodings, and scores each tree's leaves and its cuts by PSNR against one reference, the input's splats drawn alone, on a page it builds and serves (`test/bench/lodQuality.ts`).
- `npm run bench:gpu -- --matrix lod` builds the examples and loads the streaming ports while they stream, on both backends, and Spark's own example with `--spark <checkout>`; `--matrix lod-tune` runs one world over the pager's `reserve`, `window` and `placeLimit`. Each page is loaded 3 times (`--rounds`), and the table gives the median of its loads and the range of its times.
