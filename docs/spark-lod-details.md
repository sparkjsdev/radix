# spark-lod: the details

Every option, table and rule of the spark-lod add-on. [spark-lod.md](spark-lod.md) is the guide: what a tree, a cut and a page are, the loop, and what goes wrong most often. This page is the reference behind it.

Code: `addons/spark-lod/` (`LodSelector.ts`, `LodPager.ts`, `RadSource.ts`, `RadFetcher.ts`, `buildLod.ts`, `loadLodSplats.ts`, `workers.ts`), its `core/` (`LodCut.ts`, `LodPageTable.ts`, `LodQueue.ts`, `LodNodes.ts`, `LodRad.ts`, `LodBuilder.ts`, `lodQuality.ts`) and `cli/spark-build-lod.ts`.

- [Trees and nodes](#trees-and-nodes) and [Files](#files): `LodTree`, `LodNodes`, `LodRad`, `loadLodSplats`.
- [Selecting](#selecting-lodselector): `LodSelector`, its queue, the questions it answers, foveation, and what happens when it is disposed or fails.
- [Streaming](#streaming-lodpager): `LodPager`, a page's life, chunk priorities, sources and failures.
- [Cuts](#cuts-lodcut): `LodCut`, the traversal itself.
- [Building trees](#building-trees-lodbuilder-and-buildlod): `LodBuilder`, `buildLod`, the command, and what the two methods cost and draw.
- [Valid states](#valid-states-and-how-they-are-checked): the rules, how the code is shaped to keep them, and the checks.
- [Measurements](#measurements), [Gotchas](#gotchas), [Examples](#examples) and the [export index](#export-index).

## Trees and nodes

A file stores a tree in a `lodTree` bundle beside the splats, one node per splat row. A traversal reads a second table, the nodes, which holds only what it needs.

- **`LodTree`** is the bundle (`LodTree.BUNDLE`: `node`, `uint32x2`): per row, its child count and the row of its first child. Row 0 is the root. A node's children are consecutive rows after it, and a row without children is one of the input splats. `LodTree.find(data)` returns the `lodTree` bundle of a table, or `undefined`.
- **`LodNodes`** is the traversal's table (`LodNodes.BUNDLE`: `node`, `uint32x5`, never saved), an `ArrayData` of its own (`LodNodesData`), 20 bytes per node: the center as three float32 words, the child count with the half float of the size's logarithm, and the first child. It goes to a worker by itself, and the splats can be dropped once they are on the GPU.
- **A node's size** is twice its mean scale, times what an opacity above 1 adds: 1 + 0.7 for each step of the stretched opacity above 1, as Spark computes it.

| Member | What it does |
|---|---|
| `LodTree.BUNDLE`, `LodTree.find(data)` | the `lodTree` bundle's definition, and a table's |
| `LodNodes.BUNDLE`, `LodNodes.STRIDE` | the `lodNodes` bundle's definition, and its 5 words per node |
| `LodNodes.from(data)` | the nodes of a table that has splats, of any layout, and a `lodTree` bundle |
| `LodNodes.leaves(nodes)` | the rows without children, in order, as a `Uint32Array`: the splats the tree was built from |
| `LodNodes.make(count)`, `LodNodes.fill(nodes, row, columns, count)` | an empty table, and rows filled from columns of floats, for a file reader |
| `LodNodes.nodeSize(nodes, i)`, `childCount(nodes, i)`, `childStart(nodes, i)` | one node's fields |

- A node has at most 65,535 children. More throws when nodes are built.
- `LodNodes.from` warns for a packed table without `lodOpacity`, whose merged nodes lost their opacities above 1 and are too small ([splats.md](splats.md#choosing-a-layout)).

## Files

```ts
import { loadLodSplats } from "@sparkjsdev/radix/addons/spark-lod";

// The splats and the nodes, decoded together on a worker
const { splats, lodNodes, shPalette } = await loadLodSplats("city-lod.rad");
```

`loadLodSplats(source, options?)` loads a file that has a tree. It takes the options of `loadSplats` (`layout`, `encoding`, `sh`, `coordinateSystem`, `name`, `onProgress`, `request`, `signal`; [files.md](files.md#loadsplats)), with `worker` a boolean: `true` (the default where workers are available) runs it on one of the add-on's workers, and `false` on this thread. It returns `{ splats, lodNodes, shPalette? }` (`LodSplats`):

- `splats` has no `lodTree` bundle. A file's other bundles are kept, such as an RDX file's own.
- A RAD file's nodes are built as it decodes. A file whose table has a `lodTree` bundle, such as an RDX file, gets them from `LodNodes.from` on the same worker.
- `shPalette` is the palette of a RAD file with clustered SH, as `loadSplatFile` returns it.
- Into `packedSplats`, `lodOpacity` is on unless `encoding` sets it. With `lodOpacity: false` the file's opacities above 1 are clipped to 1 as it is read, while its merged nodes stay the size they were given for those opacities, so coarse levels draw thinner than they were built. The same holds for `LodRad.read` and for a packed pool whose `encoding` turns it off. Only `LodBuilder.build` writes such a tree's nodes larger and opaque ([Packed splats without lodOpacity](#packed-splats-without-lodopacity)).
- A file without a tree rejects with an error whose message says "has no LoD tree". It does so at the file's first bytes: a download is stopped there, and bytes passed in stay with the caller.
- `tree: "optional"` takes any splat file. One without a tree resolves without `lodNodes` (`LodSplatsOrPlain`), from the same download and the same read, so a page that opens any file calls `loadLodSplats` once and builds a tree where there is none. The default is `"required"`.

`LodRad` reads and writes RAD files with a tree on the current thread, through the hooks of core's `RadFile` ([files.md](files.md#rad)):

| Member | What it does |
|---|---|
| `LodRad.read(bytes, options?)` | a RAD file as `{ splats, lodNodes, shPalette? }`, the splats with their `lodTree` bundle. Options: the read options of every reader (`layout`, `encoding`, `sh`, `onProgress`). One chunk of a chunked file (a `.radc` file) is refused, as `loadLodSplats` refuses it: its nodes name rows of the whole tree, so it is read with `readChunk` |
| `LodRad.readChunk(header, bytes, format?)` | one chunk as `{ splats, lodNodes, shPalette?, base }` (`LodRadChunk`), for paging: the splats from row 0 without a `lodTree` bundle, and the nodes, whose children are indices into the whole tree. `format` is `layout`, `encoding`, `sh`, and clustered SH's `palette` |
| `LodRad.write(data, options?)` | a table's splats, SH, and `lodTree` as a RAD file that Spark loads, whole or paged (but for SH of degree 4, and most palettes: [files.md](files.md#rad)). Options: `chunkSize`, `sh`, `radEncodings`, `radCompression`, `zstdLevel`, `shPalette` (clustered SH), `chunkFile`, `onProgress` |
| `LodRad.root(header)` | the root splat that a header holds, as plain numbers (`LodRadRoot`: `center`, `scales`, `quaternion`, `opacity`, `rgb`, `sh?`), or `undefined` for a file written without one |

- `LodRad.write` writes what Spark's reader needs: `lodTree` in the header and in every chunk, `splatEncoding.lodOpacity`, `allChunkBytes`, child counts as `u16`, and `"gz"` columns of raw deflate. A node with more than 65,535 children throws.
- **A RAD file is lossy by default.** Its columns are in the compact encodings that Spark's `build-lod` picks from the data, which round values: scales to 256 steps of their logarithm, colors and SH to bytes, orientations to 24 bits. A file read back differs from the table within those steps. `radEncodings` names an encoding per property, and `"f32"` for a property keeps its values in a larger file ([files.md](files.md#encodings)). Keep the source file where the exact values matter.
- **The header** holds the box of the splats' centers (`header.bounds`, from core's writer) and the root splat (`LodRad.root(header)`), so a viewer can frame a file, or draw it as one splat, before it fetches a chunk. Files from Spark's tools have neither.
- **Every chunk says how it is encoded** (`splatEncoding` in its own JSON, and the SH palette's size in chunk 0's), so a chunk file that Radix reads by itself keeps opacities above 1 and its SH labels. Spark reads a file's encoding from its header alone.
- **`chunkFile(index, bytes)`** hands each chunk out as it is encoded and returns the name the header lists it under. The bytes that `write` resolves to are then the header alone, as Spark's `--rad-chunked` writes, and the output is never held whole in memory.
- SparkJS 2.4.0 loaded, on Dec 17, 2026, trees of bonsai that the command built by each method, with SH, in the compact encodings (1.51M and 1.54M nodes): whole, with `paged: true` by range requests, and as a header with a file per chunk. Its pictures of cuts at its default budget, which does not bind for trees of this size, match the add-on's from the same camera. At a budget that binds the two may differ in the last nodes they refine ([Cuts](#cuts-lodcut)).
- A file read by core's `RadFile.read` or `loadSplats` gives every row as a splat and no tree.

## Selecting: LodSelector

A selector is one worker that holds the nodes of its trees, and a queue of cut requests. It keeps trees, and the app keeps instances: which trees to cut, where they stand, and what to draw them with.

### Adding trees

- **`selector.addTree({ splats?, lodNodes, shPalette? })`** adds a whole tree, as `loadLodSplats` and `buildLod` return it, and returns its handle (`LodTreeHandle`).
  - `splats` as an `ArrayData`: the selector uploads its splat and SH bundles and owns those arrays (`tree.splats`). It frees them after `tree.remove()`, once no list reads them.
  - `splats` as `GpuArrays`: the app's own arrays, which the app frees.
  - No `splats`: for a tree whose instances all have a `make`, which draws from wherever the app keeps the splats. Quake does this: it keeps every object's tree in the selector and only the nearest objects' splats on the GPU.
  - `lodNodes` is transferred to the worker, which leaves the table empty. Pass `lodNodes.clone()` to keep it.
- **`selector.addTree(source, { pager? })`** adds a streamed tree from a `LodSource`, in the selector's `pager` or the one given. The pager sends the worker the nodes of the tree's chunks as they land. Nothing of the tree loads until a `traverse` call is given it.
- **`selector.preload(trees?)`** starts loading the roots of streamed trees ahead of that first call, in the order the trees were added: every streamed tree of the selector, or the ones given. It is for a page that adds its trees well before it starts to draw. A tree asked for this way keeps its root in the pool until a viewpoint that was given the tree leaves it out.
- **A pager serves one selector:** the first to add a tree in it. A second selector throws.
- **`tree.remove()`** frees the tree's nodes on the worker, and takes a streamed tree out of its pager. Objects already returned stay drawable: their lists keep their slots, or the tree's own arrays, until they are released.

| Member of `LodTreeHandle` | What it is |
|---|---|
| `count` | the nodes of the tree |
| `splats` | the arrays its index lists read: its own, or its pager's pool; `undefined` for a tree added without splats |
| `shPalette` | the palette of a tree with clustered SH; a streamed tree's once its root is in the pool |
| `pager`, `source` | a streamed tree's pager and source |
| `removed` | whether `remove()` was called, or the selector or the tree's pager is gone |
| `ready` | whether the tree can be cut: a streamed tree once its root is in the pool |
| `error` | the error of a streamed tree's first chunk that failed to load for good, which is not tried again |
| `remove()` | takes the tree out of the selector |

### Traversing

**`selector.traverse(camera, instances, options?)`** runs one traversal of the instances it is given, from one camera.

- **`instances`** is an array or a plain object. Each value is a tree handle, or an instance the app owns (`LodInstance`). One tree in several instances is drawn several times from one copy of its nodes. An instance may be a new literal each call.
- **The result** has the same shape: an array in the same order, or an object with the same keys. Each value is that instance's new `SplatObject`, or `undefined` when it draws nothing: a streamed tree whose root has not loaded, or a tree removed since the call. A `SplatCollection` leaves out what is `undefined`, so the result goes to one as it is. A request in flight when the selector is disposed, or stops on an error, resolves with every instance `undefined`, and a call made after that returns nothing, so a failure of loading never reaches the loop. A call's promise rejects only when an instance's `make`, or the upload of a list, throws: it then gets none of its objects, and the ones made before the throw are released. The call itself throws for instances that are not an array or a plain object of this selector's trees, and for a tree added without splats whose instance has no `make`.
- **Every accepted call traverses** and makes a new index list and a new `SplatObject` for every instance given. Nothing is skipped and no cut is compared with another.
- **A subset** is a shorter list. Instances left out keep the objects they have, which the app goes on drawing. The budget is for that call, so an app that cuts a subset takes the counts of the objects it keeps off the budget.
- **A request is a snapshot:** the camera's pose and lens, the instances' matrices and the options are read at the call, so one camera object can be turned and queued several times.
- **A returned object owns its list** and its claim on pages until its `release`, which Radix calls once no renderer draws it. An object that never reaches a renderer is released by the app (`object.release()`), or its list and pages stay held. The selector holds returned objects weakly: one that the app drops without its release is released when it is garbage collected, with one warning, which may be long after.
- **A released object has no list.** Its release hands the list's textures back to the selector for the next cut, and leaves the object with empty arrays. An object put in a collection again after that throws "Bundle indices not in these GpuArrays" when it is drawn, and `SplatRenderer` warns once that an object came back after its release ([lifetimes.md](lifetimes.md)). An object that may be shown again stays in a live collection meanwhile, or is replaced by a new cut.
- **Selection:** `minPixels` alone is a linear stack traversal that refines every node larger on screen than that. With a `budget` the same pass runs first and stops at the budget; only then does a priority queue refine the largest node first across every instance given, until the budget is reached.

| Field of `LodInstance` | Default | What it does |
|---|---|---|
| `tree` | | the tree's handle |
| `matrixWorld` | the identity | the tree's world transform, or a function returning it. The cut reads it at the call, and the returned object carries the same matrix or function, so the object goes on following its holder between cuts |
| `detail` | 1 | a factor on every node's size: 2 refines as if twice as near |
| `foveation` | the call's | this instance's cones ([Foveation](#foveation)) |
| `generator` | the tree's | a generator over `{ splats, indices, shPalette }` in place of the default one, made once and kept |
| `modifiers` | none | `SplatModifier`s run in turn on each splat of the instance, in the tree's space, after its generator ([below](#modifiers)) |
| `params`, `projectionData` | | go onto the returned object as they are. Spark's per-mesh `maxSh` is `params: { maxShDegree }` |
| `make` | | builds the instance's `SplatObject` from its list (`LodList`: `{ tree, indices, count, splats, shPalette }`) in place of the default, for a generator with data of another shape. The selector adds its own release to the object's. A `make` stands in for `generator` and `modifiers`: the types refuse them beside it, and so does the call |

| Option of `traverse` (`LodTraverseOptions`) | Default | What it does |
|---|---|---|
| `key` | one default key | the viewpoint the request belongs to, any value. The selector keeps each key's latest request until `removeView(key)`, so a viewpoint passes the same key every time; it warns once past 32 keys |
| `queue` | `false` | joins the queue even when the key has a request outstanding, and always returns a promise |
| `budget` | the selector's | the most splats the call's instances draw together, or one per instance if that is more |
| `minPixels` | the selector's | the size on screen, in pixels, below which a node is not refined |
| `foveation` | the selector's | the cones ([Foveation](#foveation)) |
| `weight` | 1 | a factor on the request's chunk priorities, its share of a pool |
| `height` | the renderer's drawing buffer, or an XR camera's first eye | the height in pixels of the viewport the cut is drawn in, which `minPixels` is measured against, for a camera drawn in part of the canvas |

- An orthographic camera is cut by the size of a node in pixels, with no distance and no foveation: its picture does not show where along the view it stands.
- In an XR session, pass the app's camera or three's XR camera (`renderer.xr.getCamera()`). The selector cuts from the head that the renderer sorts from, which is the middle of the two eyes under the app camera's parent (`SplatRenderer.headOf`), with the first eye's lens and its viewport's height. A camera whose lens is another than the session's is cut as outside a session.
- An `ArrayCamera` outside a session is cut with its first camera's lens, for the drawing buffer's height.

### Modifiers

A modifier is a TSL function of a splat ([generators.md](generators.md#modifiers)). An instance's `modifiers` change the splats of that instance alone:

```ts
const time = uniform(0);
const wave: SplatModifier = (splat) => {
  const out = splat.toVar();
  const center = splat.get("center");
  out.get("center").assign(center.add(vec3(0, sin(center.x.add(time)), 0)));
  return out;
};
const instances = [{ tree: world }, { tree: statue, modifiers: [wave] }];
```

- **They run** in the tree's space, after the instance's `generator` or the default one, and before the renderer's own `modifier`, so the two combine. They work the same for a whole tree and a streamed one, with SH per splat or a palette.
- **Changing them asks for a cut.** `isDirty` is `true` when an instance's functions or their order differ from those of the key's latest request, or its `generator` does, and the objects of the next cut have the new ones. The functions are compared, so a new array of the same ones each frame changes nothing, and an array changed in place is noticed.
- **A value that changes often** belongs in a uniform that the modifier reads, as `time` above. It shows in the next render, and needs no cut and no compile. With the CPU sort, call `splatRenderer.requestSort()` when it moves splats.
- **Make each function once.** The same functions in the same order share one generator, and so its programs, across instances, trees and selectors. A new function compiles new ones, and the add-on warns once past 64. `SplatProjector.dispose(object.generator)` frees the programs of modifiers that are used no more.
- **A cut does not see what they do.** It picks nodes by their stored places and sizes, so splats that a modifier moves toward the camera or makes larger stay as coarse as they were. `detail` refines such an instance.
- An instance with a `make` builds its object with a generator of its own, which takes the modifiers: both together throw.

### The queue

- **One request per key by default.** A call whose key has no request waiting or in flight joins the queue and returns a promise. A call whose key already has one returns `undefined` and does nothing.
- **No key can starve another.** Requests run one at a time in the order they joined, and a different key always joins, so with two keys called every frame the cuts alternate.
- **`queue: true`** is for an app that wants every request to run, such as a set of stills. It is then the app's job not to queue without end.

### Asking whether to cut

Each of these is answered at once, and none of them changes what a cut does.

| Method | What it answers |
|---|---|
| `isDirty(camera, instances, options?)` | whether to call `traverse` now: the key is not busy, its last cut is shown, and the view has changed or an object of the key is stale. Of the key's objects it counts those of the trees among the instances given, so a loop that cuts a subset is not kept cutting by an instance of another tree. A stale object of the same tree that the subset leaves out does count, until it is cut again or released. It takes the options of `traverse`, and `shownBy` |
| `isBusy(key?)` | whether the key has a request waiting or in flight |
| `isStale(object)` | whether one returned object is out of date: a chunk that its cut wanted has arrived, or a chunk that its list reads was retired. An object of a whole tree is never stale, and neither is one of a tree that was removed, which no cut replaces |
| `isStale(key?)` | the same for a viewpoint: whether any live object that the key's requests returned is stale, or a tree that its latest cut returned nothing for now has its root. The selector tells the two calls apart by whether the argument is an object it returned |
| `hasChanged(camera, instances, options?)` | whether a request made now would differ from the latest request the key made. It is `true` for a key that has made none |
| `isSettled(camera, instances, options?)` | whether the view is at rest: its request was made and none is outstanding, its cut is shown, the view has not changed since, nothing is stale, and its pagers are at rest: no step is due, nothing is loading, staged, wanted or waiting to be taken in, and every retiring chunk is overdue |
| `settled(camera, instances, options?)` | a promise of that moment, for a page that waits for a view to finish loading, as a screenshot does. Options: those of `isDirty`, and `signal`. It rejects when the view never comes: with the error of one of its trees whose chunk failed to load for good (`tree.error`), with its pager's error when the pager stopped, and when the selector is disposed or stops |

- **`shownBy`** is the `SplatRenderer` that draws the cut, or a `SplatView` of it. With the CPU sort it makes `isDirty` wait until the key's latest cut is on screen: a collection is drawn there only once its sort lands, so cuts made faster than that are wasted work. With the GPU sort it waits for nothing.
- **Shown means** that the view's applied order draws every object of the key's latest cut that the view's collection holds. The order need not be of the newest collection, so an app that also rebuilds its collection for other reasons does not hold its cuts back. An object that the app keeps out of the collection is not waited for, and neither is one that is released. A loop therefore puts a cut in its collection before it next asks `isDirty`: a cut that landed and is not yet in the collection is waited for by nothing. Nothing is waited for of a `SplatView` that was disposed.
- **At rest with `shownBy`** also needs every live object of the key to be in the view's collection: between a cut's landing and the release of the objects it replaced, both claim pages, and the pool may still move.
- **The view** of a renderer is found as the renderer finds it: `splatRenderer.view` when set, else the view of `splatRenderer.viewKey(camera)`, where in an XR session the camera is three's own, which the renderer is drawn from. Pass a `SplatView` where the app switches views by hand.
- **`hasChanged` compares** the camera (its world position and direction, its lens, and the viewport height), the instances (which trees, and each `matrixWorld`, `detail`, `foveation`, `generator` and `modifiers`), and the options a cut depends on (`budget`, `minPixels`, `foveation`, `weight`).
- **`change: { distance, angle }`**, an option of the selector, sets how far the camera may move, in world units, or turn, in radians, before `hasChanged` counts it. The defaults are Spark's: 0.001, a millimeter in a scene in meters, and 0.009, half a degree. A head that is held still therefore asks for no cut. A turn is ignored when foveation is off, since such a cut does not depend on the view direction.
- **The lens and the viewport's height** count as changed past one part in 100,000, as in Spark, so a headset that reports its lens with a last digit that varies asks for no cut either. Instances' matrices, `detail` and the options are compared exactly.
- **`onInvalidate(tree)`** is called when an object of that tree turns stale, and when the tree's root arrives, which no object can report. It is for an app that renders on demand: a render asks `isDirty`, and a cut that lands asks for a render.
- **`tree.ready`** is whether a tree can be cut: always for a whole tree, and for a streamed one once its root is in the pool.
- **`tree.error`** is the error of a streamed tree's first chunk that failed to load for good ([Failures](#failures)). With the root's chunk the tree never draws, and with another what that chunk holds stays coarse. `isSettled` does not look at it: it only says that nothing more is coming.

### Several viewpoints on one selector

One selector, one worker and one copy of the nodes serve any number of viewpoints: each is a `traverse` call with its own camera, instances, options and key.

```ts
const main = { key: "main", shownBy: splats };
if (selector.isDirty(camera, instances, main)) {
  selector
    .traverse(camera, instances, main)
    ?.then((objects) => {
      splats.viewFor(camera).collection = new SplatCollection(objects);
    })
    .catch(console.error);
}
const map = { key: "map", budget: 200_000, weight: 0.25, shownBy: splats };
if (selector.isDirty(mapCamera, [world], map)) {
  selector
    .traverse(mapCamera, [world], map)
    ?.then((objects) => {
      splats.viewFor(mapCamera).collection = new SplatCollection(objects);
    })
    .catch(console.error);
}
```

- **`selector.removeView(key)`** forgets a viewpoint that is no longer drawn, the default one without a key. Its requests outstanding resolve with every instance `undefined`, a `settled` that waits for it rejects, and the trees that no other viewpoint asks for no longer hold a page for their roots. The objects it returned stay drawable, and hold their lists and pages, until their release: take them out of their collection too, as `splats.viewFor(camera).dispose()` does for a view with a collection of its own. A key that is used again starts anew.
- Pages are shared by every viewpoint through the pager's one table of chunk priorities.
- Keys share the selector's worker, so two viewpoints each get about half the cuts. Cutting them at once on two workers takes two selectors, each with its own pager and its own copy of the splats.

### Foveation

Three settings with Spark's names (`LodFoveation`), on the selector and over them per call and per instance: a setting that a call or an instance leaves out, or gives as `undefined`, is the one of the level above. A node's size on screen is multiplied by the factor, for `minPixels` and for the budget's order.

| Setting | Default | What it is |
|---|---|---|
| `coneFov0` | 90 | the full width, in degrees, of the cone around the view direction with no foveation. The factor is 1 inside it |
| `coneFov` | 120 | the full width of the cone at whose edge the factor reaches `coneFoveate`. Between the two cones it falls linearly in the cosine of the angle |
| `coneFoveate` | 0.4 | the factor at `coneFov` and everywhere outside it, behind the viewer included. 1 turns foveation off |

- An orthographic camera has no foveation, whatever the settings: it has no eye that an angle could be measured from.
- There is no `behindFoveate`. Spark goes on down to it (0.2 by default) from `coneFov` to behind the viewer; here the factor stays at `coneFoveate`. A cone may be up to 360 degrees wide, so a falloff that goes on behind the viewer is `coneFov: 360`.
- `{ coneFov0: 0, coneFov: 157, coneFoveate: 0.2 }` is the cosine of the angle from the view axis, down to 0.2, which the Doom and Quake pages use.

### Options, members and stats

| Option of `new LodSelector(options)` | Default | What it does |
|---|---|---|
| `renderer` | | the `WebGPURenderer` |
| `pager` | | the pager of streamed trees added without one of their own |
| `minPixels` | 1 | the size on screen, in pixels, below which a node is not refined |
| `budget` | `LodSelector.deviceBudget()` | the most splats one call's instances draw together. `Infinity` is no limit |
| `foveation` | `LodCut.DEFAULT_FOVEATION` | the cones |
| `change` | `{ distance: 0.001, angle: 0.009 }` | how far the camera may move, in world units, or turn, in radians, before `hasChanged` counts it |
| `onInvalidate` | | called with a tree when one of its objects turns stale, or its root arrives |
| `onError` | logs the error | called once when the selector stops on an error |
| `debug` | `false` | checks the queue's and the pagers' invariants after every cut, and throws on the first that is broken |

**`LodSelector.deviceBudget()`** is the default budget, Spark's for the device, told from the user agent as a pool's memory is: 2,500,000 splats on a desktop, 1,500,000 on iOS and iPadOS, 1,000,000 on Android, 750,000 on a Vision Pro and 500,000 on a standalone headset. An app that scales detail multiplies it.

`minPixels`, `budget`, `foveation`, `change`, `onInvalidate` and `onError` are also members, read at every call. A callback of the app's that throws is logged, and nothing stops. `selector.error` is the error the selector stopped on, and `selector.stats()` (`LodSelectorStats`) counts:

| Field of `stats` | What it counts |
|---|---|
| `trees`, `objects`, `queued` | trees in the selector, live objects it returned, and requests waiting or with the worker |
| `cuts` | cuts landed so far |
| `selected`, `visited`, `bound` | of the latest cut: the splats selected, the nodes looked at, and whether the budget stopped it |
| `cutMs`, `waitMs`, `landMs` | of the latest cut, in milliseconds: its time on the worker, the time from its call to its objects, and the main-thread time of its uploads and objects |
| `totalLandMs` | the main-thread time of every cut so far |

### Disposing and failures

- **`selector.dispose()`** stops its worker, resolves the requests in its queue with every instance `undefined`, and empties each pager it used: every chunk is dropped, since their nodes went with the worker, and the pager may then serve a new selector. With a chunk cache the chunks come back without a download. Objects already returned stay drawable until their release.
- **An error in the worker or in a check stops the selector** the same way: outstanding requests resolve with every instance `undefined`, `isDirty` answers `false`, and `onError` is called once with the error, which `selector.error` keeps. A `traverse` call after that returns `undefined`, or with `queue: true` a promise of every instance `undefined`, as after `dispose`, so a loop goes on with nothing to draw. `addTree` and `preload` throw. The request in flight resolves empty, so a loop that assigns each result to its collection, as the guide's does, clears its scene then. The objects it had stay drawable until their release: a page that would keep the last cut on screen leaves out a result that comes once `selector.error` is set. This never happens in normal use: it takes a worker that crashes or a broken invariant with `debug` on.
- **`pager.dispose()` first** takes the pager's trees out of the selector: a cut gives `undefined` for them, and a view that waited for them is at rest.

## Streaming: LodPager

A pager is one GPU pool and its page table: which chunk is in which slot, what to load and what to retire. It holds no nodes and serves one selector. An app may make several pagers, and they share nothing.

```ts
const pager = new LodPager({ renderer, megabytes: 512, sh: { degree: 1 } });
const selector = new LodSelector({ renderer, pager });
const world = selector.addTree(await RadSource.open("world-lod.rad"));
```

The pager needs no call from the app. Cuts, releases and loads ask for its planning step, which runs once, in a microtask after the code that asked.

### The pool

- **Size**, given one of two ways. Giving both throws.
  - `megabytes`, the pool's GPU memory (by default for the device, below). The pool gets as many pages as fit, counting the layout, the SH and the padding of the textures.
  - `pages`, the number of 65,536-splat pages, as Spark's `maxPagedSplats / 65536`. Its memory then follows from the layout and SH.
- **`pager.pages`** is the count the pool has, and **`LodPager.pagesFor(megabytes, { layout, sh })`** the count a budget gives: 512 pages of ext splats in 1024 MB, 96 pages of packed splats in 100 MB.
- **Layout:** `"extSplats"` (the default) or `"packedSplats"`, whose pool has `lodOpacity` on: half the GPU memory per splat, with half-float centers. A packed pool has one `encoding` for every file in it, and colors outside its range are clipped: Spark's hosted files run from about -0.05 to 1.17, so such a pool sets `rgbMin` and `rgbMax` wider than the default 0 to 1.
- **SH:** `sh: { degree }` keeps SH per splat, padded with zeros for files with fewer bands: 16 bytes a splat at degree 1, 64 at degree 3 and 96 at degree 4, in an ext pool.
- **Clustered SH:** `sh: { palette: true }` keeps a clustered file's labels in the pool, 2 bytes a splat, and one palette per file on the GPU, which each of the file's objects draws through. It is the pool to make for files with clustered SH, the more so for many of them: nothing is expanded, and no palette goes to a worker. `degree` is optional there (4 by default) and only caps the bands drawn: each file's palette keeps its own degree. A file with SH per splat draws without SH in such a pool.
- **Clustered SH into SH per splat:** in a pool of `sh: { degree }` a clustered file's chunks are expanded as they are decoded, with the palette that the file's chunk 0 holds. Each decode worker keeps the palettes of the 8 files it decoded for last. One that is asked for a chunk of another file says so before it decodes, and is sent the palette with the chunk.
- **Palettes are outside the pool's memory.** A pool of labels keeps one palette per file beside the pool, 4 MB for 65,536 entries at degree 3 and 8 MB at degree 4, so a hundred files of degree 3 take 400 MB that `megabytes` does not count. `stats().paletteBytes` is their sum. A removed tree's palette is freed once no object reads it.
- **Defaults by device,** read from the user agent:

  | Device | Pool, `megabytes` | `LodChunkCache`, megabytes |
  |---|---:|---:|
  | iOS and iPadOS | 256 | 512 |
  | Android | 512 | 512 |
  | a standalone headset (a Quest or a Pico, whose browser reports a desktop Linux or Android) | 512 | 512 |
  | desktop | 1024 | 1024 |

- **`pager.splats`** is the pool's `GpuArrays`, which the lists of streamed trees index. A splat's index in a streamed tree is its place in the pool, which changes when its chunk is retired and loaded again into another slot, so an effect keyed on the index is stable on a whole tree and not on a streamed one.

### A page's life

A chunk of a streamed tree is in one of five states (`LodPageState`):

| State | What holds |
|---|---|
| `absent` | nothing is held. A chunk whose load failed waits here for its retry time, and one whose load failed for good stays here |
| `loading` | its source is fetching and decoding it |
| `staged` | it is decoded and waits for a free slot |
| `resident` | uploaded to a slot, and known to the selector's worker |
| `retiring` | still in its slot for the lists that read it, and hidden from the worker, so no new cut reads it |

- A chunk loads when it is wanted: among the highest priorities, as many as the pool has slots less the reserve.
- In that ranking a chunk that is not absent counts 1.5 times its priority, so near-equal chunks do not swap back and forth.
- A resident chunk outside the set is retired only to refill the reserve, the lowest first. A pool with free slots to spare retires nothing.
- A retiring chunk that is wanted again is read again from the slot it kept. Otherwise its slot is free once the worker has acknowledged the removal and no live list reads it.
- A retiring chunk that a live list still reads 2 seconds on is **overdue**. This changes the planning and not the slot, which the list keeps either way: the slot no longer counts as coming free, and one chunk fewer should be resident, so the rest of the pool goes on as a smaller one. The pager warns once, and `stats().overdue` counts them. A chunk stops being overdue when the lists that read it are released, which frees its slot, or when it is wanted again, which makes it resident in the slot it kept.

### Chunk priorities

The pager steers its loads and retirements by one table, a priority per chunk. The table is a function of what is alive now and of nothing else, so it is the same whichever keys, subsets and order the cuts came in.

- **A claim** is made by one cut for one instance: a priority for each chunk of the instance's tree that the cut read or wanted, times the request's `weight`. A node's priority is its size on screen over that request's own `minPixels`, so views of different resolution compare without any setting.
- **A claim lives as long as the object it came with.** A new cut of the instance brings a new object with a new claim, and the old claim goes at the old object's release.
- **A chunk's priority is the highest over the live claims.** The table is computed again from the live claims the next time the pager plans, so a hundred releases inside one collection assignment cost one rebuild.
- **The roots of shown trees are outside the claims.** Chunk 0 of a streamed tree is wanted above every claim while the tree is shown: while it is among the instances of a viewpoint's latest `traverse` call or of one still outstanding, while an object of it is live, or since `selector.preload()` asked for it. A pool therefore needs a slot per streamed tree that is shown, besides the reserve, before any detail fits. Past that, some trees wait without a root and draw nothing, the pager warns once, and `pager.stats().rootless` counts them. A tree that no call was given takes no slot.
- **The root of a tree that is no longer shown stays while there is room for it,** below every claim. In a pool with slots to spare nothing changes when a view leaves a tree out: its root stays, or goes on loading, and the tree draws from the first cut that is given it again. Where the claims need the slot the root goes, the one shown longest ago first, and it is loaded again only once its tree is asked for. A page that shows one world after another therefore needs no `tree.remove()` to make room. A viewpoint that is no longer drawn lets its trees go with `selector.removeView(key)`.
- **Roots load nearest first.** Each `traverse` call asks the pager for the roots of the instances whose trees have none yet, and tells it how far its camera is from each. The roots that are still to come load in that order, as Spark's do, and those that `preload` asked for come after them, in the order their trees were added. With several viewpoints the distances are those of the one that asked last, so the viewpoints take turns.
- **The root of a shown tree that is in the pool, or on its way, keeps its place.** In a pool with fewer slots than trees shown, the trees left without a root are therefore the farthest ones at the time the pool filled, and roots do not swap in and out as the camera moves. A slot that comes free, when a tree is removed or left out, goes to the nearest of them.
- **Priorities never rise down a tree,** so parents outlive their children.

What follows from it:

- An instance that is drawn but not cut again goes on steering loads with the camera of its last cut, until it is cut again or released.
- On the CPU sort an old and a new object of one instance are both alive for a few frames, and both claims count.
- An object that is never released goes on claiming its pages.
- The objects of a removed tree keep the slots their lists read until they are released (`stats().held`), and the pool plans without those slots. In a pool that they fill, a tree added in their place has no slot for its root, and the pager warns of a tree without one: release the old tree's objects before waiting for the new tree, or size the pool for both.

### The planning step

- **What asks for a step:** a cut that lands, an object's release, a load that ends or fails, and a retry that comes due. Each only notes that a step is needed, and the step runs once, in a microtask, never inside a release callback or a collection assignment.
- **In a step** the pager computes the priority table again if it is out of date, places staged chunks into free slots, retires chunks to refill the reserve, and starts and stops loads.
- **`window`** (6) is the most chunks loading or staged at once. Loads of chunks that are no longer wanted are aborted.
- **`placeLimit`** (8) is the most chunks a frame takes. A step uploads at most that many, and the rest wait about a frame. Loads that end are taken in that many to a frame too, so a source that answers at once, as a `LodMemorySource` or a full chunk cache does, streams 8 chunks a frame and does not fill the pool in one long task. A frame here is a timer of 16 ms, since `requestAnimationFrame` may not run during an XR session.
- **The pager's clock stops while the page is hidden.** The waits before a retry and before a chunk is overdue are counted in the time the page was visible, so a tab left in the background finds nothing overdue, and comes back as it was left.
- **`reserve`** (8, or fewer in a pool of few pages) is how many slots the pager keeps free or coming free. A staged chunk takes a free slot at once, and the pager then retires the lowest chunk outside the wanted set to refill the reserve, so a load waits for a retirement only when more than `reserve` chunks arrive before any retiring slot comes free.

### Freeing a retired chunk

A retiring chunk keeps its slot while any live list reads it, and that list may belong to another viewpoint. Each object that reads the chunk has to be replaced by a cut without it:

1. The pager retires a chunk and hides its nodes from the selector's worker.
2. Every object whose list reads the chunk turns stale, and `onInvalidate(tree)` is called.
3. The app calls `traverse` for those instances. The new cut cannot read the retired chunk.
4. The app assigns the new objects, and the renderer releases the old ones.
5. The slot is free once the worker has acknowledged the removal and no list reads the chunk.

An object that is never replaced keeps the slots its list reads until it leaves its renderer. `pager.stats().retiring` counts such chunks, and the reserve absorbs up to `reserve` of them for 2 seconds each. After that they are overdue, and the pool plans without their slots: a view that is frozen, or an object the app forgot, costs the pages it reads and nothing more.

### Sources: LodSource, RadSource and LodChunkCache

A `LodSource` supplies one tree's chunks, 65,536 nodes each. Chunk c holds nodes c × 65,536 on, and chunk 0 the root.

| Member of `LodSource` | What it is |
|---|---|
| `count`, `chunks` | the nodes of the tree, and its chunks, the last one possibly of fewer nodes |
| `load(chunk, { signal, format })` | loads one chunk as `{ splats, lodNodes, shPalette? }` (`LodChunk`): the splats from row 0, and the nodes, whose children are indices into the whole tree. `signal` is aborted when the chunk is no longer wanted. `format` (`LodFormat`) is what the pool stores; a chunk in another layout or SH form is converted on the main thread |
| `touch?(chunks)` | called after a cut with the chunks that views need, from the least needed to the most, for a source that keeps a cache |

- A rejected `load` is a failed load, which the pager tries again after 1, 2, 4 and then 8 seconds for as long as the chunk is wanted. An error whose `fatal` is `true` says that no retry mends it: the chunk is not loaded again, and the rest goes on ([Failures](#failures)).

```ts
throw Object.assign(new Error("no such chunk"), { fatal: true });
```

- The pager transfers a chunk's `lodNodes` to its selector's worker, so a source that keeps its chunks gives a copy of the nodes each time. It leaves the `splats` as they are: a chunk in another layout or SH form is converted into a table of the pager's own. `load` may also return the chunk itself, where it has it at hand.

`LodMemorySource` is the source of a tree in memory, as `loadLodSplats` and `buildLod` return one. `addTree` with the tree itself uploads every splat; through this source the tree is paged, and the pool holds the chunks its views need:

```ts
const built = await buildLod(data);
const tree = selector.addTree(new LodMemorySource(built));
```

- `new LodMemorySource({ splats, lodNodes, shPalette? })` keeps the tree's arrays and copies a chunk's rows at each load: the splats, their SH, and with `shPalette` their labels, with which every chunk brings the palette.
- A tree goes to `addTree` whole or through a source, and not both: `addTree` empties the `lodNodes` it is given, and the source then fails its loads for good.

`RadSource` is the source of the RAD files Spark pages:

```ts
const cache = new LodChunkCache({ megabytes: 512 });
const source = await RadSource.open("world-lod.rad", { cache });
```

- **`RadSource.open(source, { cache?, request?, urlModifier?, timeoutMs?, signal? })`** takes a URL, a `RadFetcher`, a `Blob` (a `File` from a picker or a drop, read by slices) or the file's bytes. It reads the header by a range request (the first 64 KB, and more until it is whole), then each chunk by its range, or from its own file beside the header (Spark's `--rad-chunked`).
- **`open` rejects** for a file without a LoD tree, for one of several chunks that are not of 65,536 splats, for a file of ranges on a server that ignores `Range`, and for a header of chunk files given as a `Blob` or bytes, which do not reach the files beside it: such a header is opened by its address, or through a `RadFetcher`.
- **A file whose chunks are inside it needs a server that honors `Range`.** One that ignores it sends the whole file for every request, so `open` rejects and nothing is downloaded whole. Host such a file where `Range` is honored, write it as a header and a file per chunk (`spark-build-lod --chunked`), which any server serves, or load it whole with `loadLodSplats`.
- **`request`** is the fetch options of every request of a URL, the file's and each chunk file's: `headers`, `credentials`, `mode`, `cache` and the rest of `SplatRequestInit`, which is `RequestInit` without `signal`, `body`, `window` and `method` ([files.md](files.md#loadsplats); three's `setRequestHeader` and `setWithCredentials`). A file names its chunk files, so one that it names on another origin is asked for without the headers and the credentials.
- **`urlModifier(url)`** gives the address to fetch in place of each address the source asks for, as three's `LoadingManager.setURLModifier` does, and may return a promise: a signed address, or one on another host. A chunk file on the file's origin is asked for with the file's own query, where a signed address has its token, and the modifier is given that address.

```ts
const source = await RadSource.open("https://files.example/world-lod.rad", {
  request: { headers: { Authorization: token }, credentials: "include" },
  urlModifier: (url) => sign(url),
});
```

- **`timeoutMs`** is the longest a request may go without receiving bytes, in milliseconds, before it counts as failed and is tried again: 30,000 by default, and `Infinity` for no limit. A slow download that keeps coming never reaches it. It is also the longest a decode may take on its worker: a worker that gives no reply by then is replaced, and the chunk is tried again.
- **`RadFetcher`** is where a source's bytes come from: `fetchRange(offset, bytes, { signal, reload }?)` and `fetchFile(name, { signal, reload }?)`. `reload` asks for bytes read past any cache of the fetcher's. An app passes its own to fetch in its own way, as from a store of its own, with decryption or with a limit on the speed (the LoD primer's network slider, `examples/lod-primer/net.ts`). A fetch that rejects is tried again, unless its error's `fatal` is `true`.
- **Which loads fail for good:** a request that the server refuses (a status from 400 to 499 other than 408 and 429, as for a file that is missing), a range that a server answers with the whole file, a chunk that the file does not have, one that is not the size its header gives, and one that does not decode at its second try. A network error, a status of 500 or more, a stall, a decode worker that was lost and a chunk's first failed decode, which may be for want of memory, are tried again. A refused request is final whatever its reason, a signature that has expired included (401 or 403): a `urlModifier` signs each request as it is made, and a file opened by an address that expires is opened again by a new one.
- Chunks decode on the add-on's workers, into the pool's format.
- `source.header` is the file's `RadHeader`, `source.requests` counts its fetches (`RadRequests`: `ranges`, `files`, `failed`, `aborted` for those stopped because their chunk was no longer wanted, `bytes`), and `source.fetchChunk(chunk, signal?)` gives a chunk's bytes as the file stores them.
- **`LodChunkCache`** keeps chunks as they were fetched, still compressed, so a chunk retired from the GPU is decoded again from memory and not fetched again. `new LodChunkCache({ megabytes })` (512 on phones, 1024 on desktop) drops the least recently used chunks past its budget. One cache may serve every source and pager of a page, and after a cut each source marks its chunks used in priority order, so the chunks a view needs most are kept longest. A cached chunk whose size is not the one the file's header gives, as of another file that was at the address, is fetched again. So is one that did not decode, and that fetch also goes past the browser's HTTP cache (`cache: "reload"`), so its second try does not read the same bad copy. A custom `LodSource` may use the same class (`get`, `set`, `touch`, `bytes`, `size`, `clear`).

### Hosting a file

What a server needs for `RadSource` to stream from it:

- **Single `Range` requests,** answered with 206 and the bytes, for a file whose chunks are inside it. A range that starts past the file's end may be answered with 416, which is read as no bytes. A file written with `--chunked` needs no ranges: each chunk file is fetched whole.
- **CORS** for the page's origin, when the file is on another. The source reads the status and the bytes only, and never `Content-Range`, which a server need not expose.
- **No transfer compression.** An object stored with `Content-Encoding: gzip`, as Google Cloud Storage allows, is decompressed on its way out and its ranges are ignored, so `open` rejects it as it does any file on a server that ignores `Range`. Store the file as it is: its columns are compressed already.
- **A Content Security Policy** of the page has to allow `blob:` in `worker-src` and `script-src`, and the file's host in `connect-src`. The add-on's workers, as the main library's, are module workers made from `blob:` URLs, which import the main library's core module from another.

### Options, members and stats

| Option of `new LodPager(options)` | Default | What it does |
|---|---|---|
| `renderer` | | the `WebGPURenderer` |
| `megabytes` | 256 on iOS, 512 on Android and on a headset, 1024 on desktop | the pool's GPU memory |
| `pages` | | the pool's size in pages, in place of `megabytes` |
| `layout` | `"extSplats"` | or `"packedSplats"` |
| `encoding` | `Splats.DEFAULT_PACKED_ENCODING`, with `lodOpacity` on | a packed pool's encoding |
| `sh` | `false` | `{ degree, codec? }` for SH per splat or `{ palette: true, degree?, codec? }` for labels (`LodPagerSh`): the SH the pool keeps. `codec` is `"ext"` in an ext pool and `"packed"` in a packed one by default, and a pool of labels draws up to `degree` 4 by default |
| `reserve` | 8, or fewer in a pool of few pages | the slots kept free, or coming free |
| `window` | 6 | the most chunks loading or staged at once |
| `placeLimit` | 8 | the most chunks uploaded by one step, and the most loads taken in per frame |
| `retryDelayMs` | 1000 | the wait before a failed chunk loads again, in milliseconds, doubled with each failure in a row up to 8 times it |
| `onLoadError` | warns for the first failure and once more for a chunk that failed 4 times in a row, and logs an error for each tree with a chunk that failed for good | called for every load that failed, with the error and `{ source, chunk, failures, final }`: `final` is whether it failed for good, so the chunk is not tried again |
| `onError` | logs the error | called once when the pager stops on an error of its own |
| `debug` | `false` | checks the page table's invariants after every step, and throws on the first that is broken |

The constructor throws for an option of a value it cannot use, and names the option: `pages` a whole number of 1 or more, `megabytes` a number above 0, `reserve` a whole number of 0 or more, `window` and `placeLimit` whole numbers of 1 or more, and `retryDelayMs` 0 or more. Nothing is allocated then.

| Member | What it is |
|---|---|
| `pages`, `format`, `splats`, `generator` | the pool's pages, what it stores per splat, its arrays, and the generator of the default objects |
| `reserve`, `window`, `placeLimit` | the settings in use |
| `error` | the error the pager stopped on |
| `stats()` | counts of pages and loads (`LodPagerStats`) |
| `snapshot()` | the chunks that are in a slot, on their way to one or wanted, each as `{ source, chunk, state, slot, priority, readers, overdue }` (`LodPagerEntry`), for tools that draw a pool. The list is a copy |
| `dispose()` | frees the pool at once. Its trees leave their selector, whose cuts then give `undefined` for them. The app first takes the pager's objects out of its renderers, as with any `GpuArrays` it frees |
| `LodPager.pagesFor(megabytes, { layout?, sh? })` | the pages a memory budget gives |

| Field of `stats()` | What it counts |
|---|---|
| `pages`, `megabytes` | the pool's pages, and its GPU memory |
| `slots`, `free` | the slots, and those that hold nothing |
| `resident`, `retiring`, `staged`, `loading` | chunks in each state |
| `overdue` | retiring chunks that a live list has read for longer than 2 seconds, whose slots the pool does without |
| `wanted`, `failing` | absent chunks among those that should be resident, and those whose latest load failed |
| `dead` | chunks whose load failed for good, which are not loaded again until their tree is removed |
| `rootless` | trees whose root was asked for and has no slot to come to |
| `held` | slots that lists of removed trees still read |
| `claims` | live objects with a claim |
| `loads`, `failures`, `retired` | loads started, loads that failed, and chunks retired, so far |
| `placed`, `placeMs` | chunks uploaded so far, and the main-thread time of those uploads |
| `paletteBytes` | the GPU memory of the palettes of a pool of labels, in bytes, which `megabytes` does not count |

### Failures

- **A load that fails is tried again:** a network error, a status of 500 or more, a stall. The chunk is tried for as long as it is wanted, after 1, 2, 4 and then 8 seconds, and everything else goes on. Without `onLoadError` the pager warns for the first, and once more for a chunk that has failed four times in a row. `stats().failures` counts them.
- **A load that fails for good leaves its chunk out, and everything else goes on:** a source's error whose `fatal` is `true`, as `RadSource` gives for a file that is missing or a chunk that did not decode twice, and a chunk that does not fit its source's counts. The chunk is not loaded again until its tree is removed, and takes no place among the chunks that should be resident. With the root's chunk the tree draws nothing, and with another what the chunk holds stays coarse. The other chunks of the tree, and the other trees of the pager, stream on.
  - `tree.error` is the first such error of a tree, `stats().dead` counts the chunks, and `onLoadError` gets each with `final: true`. Without `onLoadError` the pager logs an error once per tree.
  - `selector.settled(...)` rejects with the error for a view of the tree, which would otherwise wait for what never comes. The loop itself needs nothing: `isDirty` goes on answering for the rest.
  - A chunk that failed for good has no way back while its tree stays. To try again, remove the tree and add its source again, which loads the tree anew.
- **The pager stops only on an error of its own:** an upload that throws, or a broken invariant with `debug` on. It reports through `onError`, `pager.error` keeps the error, a later `addTree` throws, and `settled` rejects for the views of its trees. What is already drawn stays drawn, and cuts of what is in the pool go on.
- **A load that never ends** holds one of the `window` places for as long as its chunk is wanted. `RadSource`'s `timeoutMs` ends a request that receives nothing, and a custom source needs its own.

## Cuts: LodCut

`LodCut` is the traversal the selector's worker runs, in the add-on's core, for code that cuts on its own thread or in Node.

```ts
import { LodCut } from "@sparkjsdev/radix/addons/spark-lod/core";

const cut = new LodCut();
const { lists, selected } = cut.select(
  [{
    chunks: [words], // the lodNodes words of a whole tree
    origin: [0, 1.6, 4], // the viewpoint and view direction, in the tree's frame
    facing: [0, 0, -1],
    scale: LodCut.scaleFor(1, camera.fov, height),
  }],
  { budget: 1_500_000 },
);
const indices = lists[0].indices; // valid until the next select
```

- **A node's error** is its size over its distance, foveated, times its instance's `scale`. At 1 or below the node is fine as it is. Its priority is its error, never above its parent's.
- **`select(trees, { budget, foveation, bound })`** refines every node above an error of 1 while the budget holds. Once the budget would be passed, the waiting node of highest priority is refined first, until the budget is reached. `bound` says that the budget is expected to bind, as the last cut of the view did, which saves the linear pass.
- **Every instance's root is in the cut before any node is refined,** so a budget that is smaller than the instances given draws each of them as one splat.
- **The order under a budget is exact to a bucket.** The waiting nodes are kept in buckets of priority, eight to an octave, the highest bucket first and the last node in first within one. A node may therefore be refined before another whose priority is up to 12.5 percent higher. Spark pops an exact heap, so at a budget that binds the two cuts may differ in the last nodes they refine.
- **A tree** (`LodCutTree`) is whole, with one array of words, or chunked, with an array per chunk of 65,536 nodes, `undefined` for a chunk that is not resident, and `slots`, each chunk's slot in a pool. A chunked tree's list holds positions in the pool, and comes with each chunk's priority and whether the list reads it (`LodCutList`: `indices`, `priorities`, `reads`, `rootless`). A node whose children's chunks are not all resident stays in the cut, and those chunks get its priority.
- A `LodCut` keeps its arrays between cuts, so a warm cut grows none of them, and lets go of the trees' words when a cut ends.
- `LodCut.scaleFor(pixels, fov, height, detail?)` is the scale at which a node is refined until it is about `pixels` across, and `LodCut.foveationFactor(foveation, cos)` the factor at a cosine from the view direction.

## Building trees: LodBuilder and buildLod

```ts
import { buildLod, LodRad } from "@sparkjsdev/radix/addons/spark-lod";

// On a worker. The table stays usable, since its splats and SH are copied
const built = await buildLod(data);
const tree = selector.addTree(built);
// Or a RAD file that Spark loads, whole or paged
const file = await LodRad.write(built.splats);
```

`LodBuilder.build(data, options?)` builds a tree over a table's splats on the calling thread, and `buildLod(data, options?)` does the same on one of the add-on's workers. Both return `{ splats, lodNodes }` (`LodBuilt`): a new table of splats in `layout`, ext by default, root first, with its `lodTree` bundle and the input's SH, and its nodes. The input may be in any layout and encoding, a packed file without `lodOpacity` included. That is what `LodRad.write`, `selector.addTree` and a `LodSource` in memory take.

- The input's splats are the tree's leaves. Splats with no size, with no opacity (one that the ext encoding rounds to 0 included), or with a center or a scale that is not finite are left out, and bundles other than the splats and SH are not kept. A splat whose rotation is zero or not finite is kept, unrotated, where Spark's tool drops it. Readers keep every splat of a file: leaving splats out is the builder's.
- A merged node has the mean center, color and SH of its children, weighted by area times opacity, the covariance of their mixture as scales and a rotation, and an opacity above 1 where they overlap. With `pbr: true` it also has their mean normal, roughness and metalness.
- Every node's children are consecutive rows after it, and the rows are laid out after Spark's `chunk_tree`: a batch of waiting nodes refines its largest first, by the size that a cut compares where Spark takes the longest side, until a chunk of 65,536 is full, and what still waits goes on in batches by place. A chunk therefore holds the nodes of one region at one range of sizes, which is what makes a tree page well.

| Option (`LodBuildOptions`) | Default | What it does |
|---|---|---|
| `method` | `"quick"` | `"quick"` is Spark's tiny-lod: leaves join by size, and at each level the nodes whose centers share a grid cell merge into one parent. `"quality"` follows Spark's bhatt-lod: each node, smallest first, merges with the neighbor most like it (the Bhattacharyya coefficient of the two Gaussians times `exp` of minus the squared color difference), and the binary tree is thinned to the parents whose area times opacity is at least `base` times that of the largest node kept below them |
| `base` | 1.5 for `"quick"`, 1.75 for `"quality"` | the growth of the grid cell per level, or how much larger than what is below it a kept parent is: from 1.1 to 16, Spark's range, and another value throws. Nearer 1 a tree has too many levels to build |
| `layout` | `"extSplats"` | the layout of the tree's splats. Into `packedSplats`, `lodOpacity` is on unless `encoding` sets it |
| `encoding` | | a packed layout's encoding. With `lodOpacity: false` the splats hold no opacity above 1, so each node that has one is written inflated ([below](#packed-splats-without-lodopacity)) |
| `pbr` | `false` | whether merged nodes get their children's normals, roughness and metalness, weighted as their colors are. Without it they have no normal, roughness 1 and metalness 0 |
| `onProgress` | | called with the fraction of the build done |

`buildLod` also takes `transfer` (default `false`: `true` hands the table to the worker, which leaves it empty, for a large one that is not needed again), `worker` (default `true` where workers are available) and `signal`. An aborted signal ends the build's worker at once, and the add-on starts another for the next call. A build on the calling thread (`worker: false`, or in Node) runs to its end.

### Packed splats without lodOpacity

A merged node stands for several splats through an opacity above 1, which packed splats hold only with `lodOpacity` ([splats.md](splats.md#choosing-a-layout)). A tree built as packed splats with `encoding: { lodOpacity: false }` is written another way:

- Each node whose opacity is above 1 gets larger scales and opacity 1. The factor is the one the renderer's `lodInflate` grows such a splat by when it draws it ([params.md](params.md)): the cube root of the weight that the opacity stands for.
- A node whose opacity is 1 or less, as a leaf's is, is written as it is, with the byte's full range for its opacity.
- The returned `lodNodes` are made before that, so the cut is the same as for the tree with `lodOpacity`.
- In Radix, with `lodInflate` on as it is by default, the tree draws as the one with `lodOpacity` does. Spark draws opacities above 1 as flatter-topped splats unless its own `lodInflate` is set, so there the two differ.
- Nodes made again from such splats, by `LodNodes.from` or by writing and reading a file, are sized from the larger scales: heavily merged nodes come out larger, and a cut refines them sooner. `LodNodes.from` also warns that packed splats without `lodOpacity` have merged nodes that are too small, which is not so for a tree built this way.

### From the command line

The package has a command, `spark-build-lod` (`addons/spark-lod/cli/spark-build-lod.ts`), which builds a tree over each splat file it is given, in Node, and writes it as a RAD file in the compact encodings that Spark's `build-lod` picks, which round values ([files.md](files.md#encodings)):

```sh
npx spark-build-lod scene.ply                         # scene-lod.rad beside scene.ply
npx spark-build-lod --chunked --out-dir worlds *.spz  # worlds/<name>-lod.rad and its chunk files
npx spark-build-lod --quick --out new.rad old-lod.rad
```

`npx` runs the command from the `node_modules` of a project that has `@sparkjsdev/radix` installed. It is no package of its own, so elsewhere `npx` does not find it. In a checkout of this repo, `npm run spark-build-lod -- scene.ply` builds the package and runs the same command.

- **Inputs** are PLY, compressed PLY, SPZ, RAD and RDX files. Of a file that already has a tree, the tool takes the leaves, the splats the tree was built from, and builds over them again. That covers RAD files with a tree, in one file or chunked, and RDX files with a `lodTree` bundle. Clustered SH becomes SH per splat.
- **Outputs** are named `<name>-lod.rad` and written beside each input, or into `--out-dir`. `--out` names the output of a single input. An output never replaces an input: building `scene-lod.rad` again takes `--out` or `--out-dir`.
- **`--chunked`** writes a header file and each chunk as `<name>-lod-<i>.radc` beside it, as Spark's `--rad-chunked` does, for a host that answers no range requests. `RadSource` and Spark's paged loading read such a file; `loadLodSplats` reads a single file.

| Option | Default | What it does |
|---|---|---|
| `--quality`, `--quick` | `--quality` | the method, as `LodBuildOptions.method`. The command builds ahead of time, so its default is Spark's quality method, as the default of Spark's command is; `LodBuilder` and `buildLod`, which a page may run while it loads, default to `"quick"` |
| `--base <n>` | 1.75, or 1.5 with `--quick` | as `LodBuildOptions.base`, from 1.1 to 16 |
| `--chunked` | one file | a header file and a `.radc` file per chunk |
| `--max-sh <n>` | the input's | the highest SH degree written, 0 to 4. Spark 2.4.0 reads files of up to 3 |
| `--zstd` | raw deflate | zstd columns, at level 19. Spark does not read them ([files.md](files.md#rad)) |
| `--zstd-level <n>` | 19 | `--zstd` at a level from 1 to 22 |
| `--min-box=<x,y,z>`, `--max-box=<x,y,z>` | | leave out the splats centered outside a box, in the file's coordinates |
| `--within-dist=<x,y,z,r>` | | leaves out the splats centered farther than `r` from a point |
| `--out <file>` | `<name>-lod.rad` | the output of a single input |
| `--out-dir <folder>` | each input's folder | the folder of the outputs |

The build runs on one thread and keeps the file, its splats and the tree in memory. Measured on Dec 17, 2026 on an Apple M3 Max (Node 24), with each method, beside the native `build-lod` of SparkJS 2.4.0 on the same files, with SH:

| File | Tool | Nodes | RAD file | Bytes per node | Time s | Peak memory GB |
|---|---|---:|---:|---:|---:|---:|
| seashell, 194k splats, SH of degree 3, a 46 MB PLY | Radix `--quality` | 286,289 | 9.79 MB | 34.2 | 2.4 | 0.40 |
| | Spark `--quality` | 286,329 | 9.94 MB | 34.7 | 1.3 | 0.21 |
| | Radix `--quick` | 282,721 | 9.58 MB | 33.9 | 1.6 | 0.39 |
| | Spark `--quick` | 282,720 | 9.74 MB | 34.5 | 0.6 | 0.17 |
| bonsai, 1.24M splats, SH of degree 3, a 309 MB PLY | Radix `--quality` | 1,511,829 | 67.3 MB | 44.5 | 16.9 | 1.57 |
| | Spark `--quality` | 1,606,895 | 72.4 MB | 45.0 | 11.8 | 0.84 |
| | Radix `--quick` | 1,538,653 | 68.7 MB | 44.7 | 8.6 | 1.31 |
| | Spark `--quick` | 1,633,814 | 73.9 MB | 45.2 | 3.5 | 0.86 |
| Coit, 39.0M splats, SH of degree 1, a 3.6 GB PLY | Radix `--quality` | 52,005,733 | 1.288 GB | 24.8 | 709 | 15.7 |
| | Spark `--quality` | 50,937,127 | 1.269 GB | 24.9 | 642 | 11.9 |
| | Radix `--quick` | 49,783,986 | 1.220 GB | 24.5 | 134 | 10.8 |
| | Spark `--quick` | 49,784,760 | 1.232 GB | 24.8 | 86 | 8.8 |

- **Time and memory:** the command takes 1.1 to 1.9 times as long as Spark's native tool with the quality method and 1.6 to 2.7 times with the quick one, and 1.2 to 2.3 times the memory. The times include reading the input and writing the file.
- **Size:** the files are 0.4 to 1.7 percent smaller per node than Spark's.
- **Encodings:** both tools chose the same encoding for every property of every file: `f32_lebytes` centers, `f16` alpha, `r8_delta` colors, `ln_0r8` scales over -12 to 9, `oct88r8` orientations, and `s8` SH over -1 to 1. The color ranges are equal for seashell (0 to 1) and within 0.005 for the others (Coit with `--quick`: -0.01495 to 1.1451, Spark's -0.01499 to 1.1465), where the trees differ in a few nodes and each tool holds colors at its own precision.
- **Nodes:** the tree of bonsai leaves out 82,110 splats that Spark's keeps as leaves, and Coit's 578. Both tools drop a splat with no size or no opacity. The builder reads opacities as ext splats hold them, in a byte, so it also drops those whose opacity rounds to 0 there.
- **Columns:** of Coit's with `--quick`, alpha takes 50.8 MB against Spark's 76.6 MB. The builder holds opacities as ext splats do, in a byte, so the column has about 200 different values where Spark's has thousands, and compresses better. Orientations take 148.9 MB against 134.7 MB. Spark's merge stops its eigenvector search at once for a covariance whose off-diagonal entries are below 1e-6, so most of its merged nodes smaller than 0.01 are aligned with the axes (91% of those in seven chunks of the file, against 0.2% of Radix's), and their orientations are a few codes that compress well. `LodBuilder`'s tolerance is relative to the covariance, so those nodes keep their orientations.
- **Float32:** with `center`, `alpha`, `rgb`, `scales` and `orientation` named `"f32"` in `radEncodings`, and SH as `s8`, Coit's quick tree was a file of 2.03 GB.

### What the two methods cost and draw

Measured on Dec 17, 2026 on an Apple M3 Max (Node 24, Chrome 159), by `npm run bench:lod-quality` ([checks.md](checks.md#benchmarks)), against SparkJS 2.4.0. The file is read without SH. Each tree is written as a RAD file in the compact encodings, Spark's by its `build-lod` and Radix's by `LodRad.write`, and read back with `LodRad`. It is cut at budgets of 5, 20 and 50 percent of the file's splats from six fixed views with no foveation, and drawn by Radix at 1280 × 720. Every picture is scored by PSNR against one reference, the file's own splats drawn alone, with the visual tests' whole-image score, as the mean over the views. "Leaves" is the tree's leaves drawn alone: what the file's encodings and the splats a build leaves out cost before any merging. The build times of Spark's methods are its native binary's and, in the next column, its wasm package's in Node.

| File | Tree | Leaves | Nodes | Build s | Spark wasm s | PSNR dB, leaves | at 5% | at 20% | at 50% |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| bonsai, 1.24M splats | `"quick"` | 1.16M | 1.54M | 1.33 | | 46.83 | 35.48 | 42.68 | 45.82 |
| | `"quality"` | 1.16M | 1.51M | 8.54 | | 46.84 | 36.09 | 42.95 | 45.85 |
| | Spark `--quick` | 1.24M | 1.63M | 0.71 | 2.53 | 46.99 | 35.46 | 42.70 | 45.83 |
| | Spark `--quality` | 1.24M | 1.61M | 8.59 | 20.79 | 46.78 | 35.90 | 42.86 | 45.67 |
| stump, 4.96M splats | `"quick"` | 4.75M | 6.90M | 7.49 | | 45.60 | 32.97 | 41.66 | 44.66 |
| | `"quality"` | 4.75M | 5.99M | 35.85 | | 45.43 | 31.42 | 40.19 | 44.48 |
| | `"quality"`, `base: 1.4` | 4.75M | 6.81M | 36.60 | | 45.25 | 32.32 | 40.81 | 44.29 |
| | `"quality"`, `base: 1.2` | 4.75M | 7.53M | 36.80 | | 45.25 | 32.88 | 41.21 | 44.29 |
| | Spark `--quick` | 4.96M | 7.18M | 4.80 | 14.60 | 45.60 | 32.91 | 41.56 | 44.63 |
| | Spark `--quality` | 4.96M | 6.23M | 32.04 | 65.75 | 45.23 | 31.25 | 39.90 | 44.24 |

- **The encodings set the ceiling.** A tree's leaves alone score 45 to 47 dB against the input, so that is the most any cut of a compact RAD file can reach. The leaves that Radix's builder leaves out and Spark's keeps, whose opacity rounds to 0 in an ext splat's byte, cost nothing that shows: its trees' leaves score within 0.2 dB of Spark's.
- **The quick method** takes 1.6 to 1.9 times the time of Spark's native build and about half that of its wasm build, and draws what Spark's quick tree draws, within 0.1 dB at every budget.
- **The quality method** is a direct port with each node's covariance, its determinant's logarithm and its color kept in typed arrays, grid cells as a hash table of chains, and comparisons that stop at the color term or the center term where those alone rule a neighbor out. It builds in 1.0 to 1.1 times the time of Spark's native build and 0.4 to 0.55 times that of its wasm build, and its cuts score 0.1 to 0.3 dB above those of Spark's own quality tree.
- **Which method draws better depends on the scene.** The quality method scores above the quick one on bonsai (0.6 dB at 5 percent, 0.3 at 20, and the same at 50) and below it on stump (1.5 dB at 5 and 20 percent, 0.2 at 50), where Spark's own quality tree is as far below its quick tree. A smaller `base` brings it close to the quick method there and no further. It also takes 4.8 to 6.4 times as long to build, so `"quick"` stays the default of `LodBuilder` and `buildLod`, which a page may run while it loads, and the command, which builds ahead of time, defaults to `--quality`, as Spark's does.

## Valid states and how they are checked

Fetches, decodes, cuts, uploads, sorts and releases all finish at times the add-on does not choose. No order of those events may put a pager or a selector in an invalid state.

### The rules

- **Upload before tell.** A chunk is uploaded to its slot before the selector's worker gets its nodes and slot, so every list reads splats that are already there.
- **Retire before reuse.** A retiring chunk's nodes are hidden from the selector's worker. Its slot is reused once the worker has acknowledged that and no live list reads it. A list holds its chunks from its creation until its object's `release`.
- **Holds keep drawn pages safe.** A slot is never reused while a live list reads it, however many cuts an app makes. Pacing cuts to the CPU sort, through `isDirty`'s `shownBy`, only saves work.
- **A reserve, so loads do not wait for releases.** The pager keeps `reserve` slots free or coming free, so a chunk that arrives has a slot without waiting for a list to be released.
- **A list that is never released costs only its own pages.** A retired chunk that a list still reads after 2 seconds is overdue, and the pool plans without its slot until the list is released.
- **A chunk that cannot be loaded costs only itself.** One whose load failed for good is not loaded again and takes no place among the chunks that should be resident, so every other chunk goes on.

### How the code is shaped so that these hold

- **One state machine, with no waiting inside.** All paging state lives in `LodPageTable` (`core/LodPageTable.ts`, no three, not exported). It changes only through `apply(event)`, a synchronous function that returns the effects to carry out: start or abort a load, upload a chunk to a slot, tell the worker to add, hide, show or drop a chunk, mark objects stale. `LodPager` only turns the outside world into events and carries out effects. The selector's queue, `LodQueue`, is a second, smaller machine of the same shape.
- **Every asynchronous result carries a token.** A load has a token per start, a hide and a drop each their own, and a queue an epoch. A result whose token is no longer current changes nothing, so an aborted load that still resolves, an acknowledgement from before a chunk was shown again, and anything that arrives after `dispose()` are dropped.
- **One worker, messages in order.** Adds, hides, drops and cut requests go to the worker over one channel and are handled in the order sent, and replies come back in that order. A cut posted before a hide may still read the chunk, but its reply, with its holds, arrives before the hide's acknowledgement does.
- **Releases only record.** Radix calls `release` inside a collection assignment or a sort's landing. The callback notes the event and asks for a planning step, which runs in a microtask.
- **Uploads are synchronous** on both backends, so "uploaded" is true when the call returns.

`LodPageTable.invariants()` and `LodQueue.invariants()` return the first of these that is broken: a slot holds at most one chunk, and a chunk is in at most one slot; a slot is written only when it is free; every live list's chunks are resident or retiring, in the slots they had when the list was made; chunks loading or staged number at most `window`; every claim and hold belongs to a live object; and a key has at most one request outstanding unless it asked to queue. `debug: true` on a pager or a selector runs them after every step and every cut and throws on the first that fails. The examples' e2e runs turn it on.

### The checks

- **Every order, on small cases** (`npm test -- protocol`, in Node). A checker drives the real `LodPageTable` and `LodQueue`, with a few lines standing in for the worker, the loader and the renderer, through every interleaving of events, breadth first from the empty state. It checks the invariants in each state, that the worker is told of a chunk only after its upload, that a slot is written only when nothing reads it, that every live list reads its chunks where it found them, and that every state can come to rest with every wanted chunk that fits resident. At rest it also works out for itself, from what the views asked for and what is drawn, that no tree that is shown lacks its root while a chunk of one that is not has a slot, and that no overdue chunk is hidden while everything that outranks it is resident. This is exhaustive within its bounds and is not a proof for every size.

  | Case: one tree of 3 chunks in 3 slots with 1 in reserve, unless said | States | Transitions |
  |---|---:|---:|
  | two viewpoints, 2 live lists | 14,161 | 38,331 |
  | one viewpoint, 3 live lists | 7,251 | 21,804 |
  | a load that fails, and an aborted load that still ends | 13,950 | 53,411 |
  | a load that fails for good, one that is tried again, and an aborted load that still ends | 19,480 | 86,400 |
  | two trees in 4 slots, two viewpoints | 70,829 | 152,220 |
  | a tree removed, and one added later | 44,643 | 116,606 |
  | the selector disposed, and a request that queues | 27,453 | 68,981 |
  | a view of both children | 16,576 | 52,378 |
  | a view that outranks another, and lists whose chunks become overdue | 6,980 | 19,252 |
  | two trees, of which a view asks for one or both | 47,781 | 102,682 |

  The other cases run with lists that are released before the 2 seconds after which a chunk is overdue, since that timer multiplies the states. `LOD_PROTOCOL=long npm test -- protocol` adds fourteen larger cases, of 52,979 to 1,301,253 states, three of them with loads that fail for good, two with overdue chunks and two with trees that views leave out, and takes about nine minutes on an Apple M3 Max.
- **Random long runs,** in the same harness with a seeded schedule, a fake clock and pools of 6 to 25 slots: delayed and reordered loads, failures, some of them for good, late releases as the CPU sort gives them, trees added and removed mid-load, and a selector disposed mid-cut. The default run is 6 seeds of 20,000 events, and the long one 40 seeds of 250,000.
- **Each rule broken on purpose.** A table that reuses a slot before the acknowledgement, one that drops holds early, one that applies results whatever their token, one that tells the worker before the upload, one that finds nothing overdue, one that loads a chunk again after it failed for good, one that keeps the root of every tree, one that leaves an overdue chunk hidden, and a queue whose keys are never busy must each make the checker fail, and four of them a random run as well.
- **The real thing, in the browser** (`npm run test:browser -- LodPager`), on both backends and both sorts, with `debug: true`: a `LodSource` whose loads are late by random times and fail every sixth time, a camera that jumps, trees added and removed, objects released late, and a pool of 7 pages for a tree of 10 chunks. After every cut the test reads back the pool rows that each returned list indexes, compares all of their words with the source's own splats, and checks that the nodes they are form a cut of the tree. At rest the cut of a roomy pool is the cut `LodCut` makes of the whole tree.

## Measurements

All on Dec 17, 2026 on an Apple M3 Max with 128 GB (macOS 15.4, Node 24.21, Chrome 159), with SparkJS 2.4.0 where Spark is named. The commands are in [checks.md](checks.md#benchmarks).

### Cuts, in Node

`npm run bench:lod -- --rounds 9 --spark <checkout>`: medians over 5 camera poses inside and outside the scene, 9 rounds each, with foveation off so that both traversals pick the same splats. The trees are generated ones of 1M, 10M and 50M nodes, laid out breadth first, and a 12.2M-node RAD file in Spark's layout (`grace`). Spark is SparkJS 2.4.0's wasm `traverse_lod_trees` in its default mode, which cuts chunked trees.

| Tree | Case | Selected | `LodCut` whole ms | `LodCut` chunked ms | Spark wasm ms |
|---|---|---:|---:|---:|---:|
| 1M | `minPixels` alone | 0.71M | 5.6 | 8.0 | |
| | a budget that does not bind | 0.71M | 5.6 | 7.9 | 186 |
| | a budget that binds, first cut | 0.18M | 8.4 | 9.1 | 17.1 |
| | a budget that binds, later cuts | 0.18M | 6.7 | 6.9 | 17.2 |
| 10M | `minPixels` alone | 6.51M | 55.1 | 78.9 | |
| | a budget that does not bind | 6.51M | 55.9 | 78.9 | 2217 |
| | a budget that binds, first cut | 1.50M | 115 | 117 | 228 |
| | a budget that binds, later cuts | 1.50M | 94.0 | 94.9 | 228 |
| 50M | `minPixels` alone | 18.0M | 184 | 246 | |
| | a budget that does not bind | 18.0M | 185 | 246 | 4846 |
| | a budget that binds, first cut | 1.50M | 128 | 132 | 218 |
| | a budget that binds, later cuts | 1.50M | 109 | 113 | 214 |
| grace, 12.2M | `minPixels` alone | 5.72M | 96.3 | 116 | |
| | a budget that does not bind | 5.72M | 96.8 | 116 | 1346 |
| | a budget that binds, first cut | 1.43M | 95.4 | 98.9 | 206 |
| | a budget that binds, later cuts | 1.43M | 69.4 | 68.2 | 209 |

- Spark's wasm traversal takes 1.65 to 3.1 times as long as `LodCut` where the budget binds, and 12 to 28 times as long where it does not, since in its default mode it is priority-first whatever the budget. Its `"dynamic"` mode was not timed.
- A cut costs 6 to 10 ns per visited node in the linear pass on a tree laid out breadth first, 13 to 16 ns on the file, and 27 to 63 ns per visited node where the budget binds.
- What made it fast: typed arrays only, with nothing allocated per node or per cut once warm; node sizes through a table of `exp` of every half float, and a size test before any square root or foveation; a linear pass whose stack holds runs of siblings, so that each node is read once; a bucket queue by float exponent for the budget in place of a heap; one slot lookup per run of nodes in a chunk; and the chunk and stride constants written as numbers, since a bundler turns a module's constants into variables that a hot loop loads again and again.

### Nodes, chunks and builds, in Node

| Step | Time |
|---|---:|
| `LodNodes.from`, ext or packed splats | 89 to 125 ms per million splats |
| what building nodes adds to a RAD decode (`LodRad.read` against `RadFile.read`) | 45 to 55 ms per million splats |
| `LodRad.readChunk`, 65,536 splats without SH: `"gz"` (raw deflate), zstd, uncompressed columns | 19, 12, 10 ms |
| `LodRad.readChunk`, 65,536 splats of an SH3 file: without its SH, with it | 29, 109 ms |
| `LodBuilder.build`, `"quick"`, without SH: 0.7M, 1.24M and 4.96M splats | 1.1 to 1.5 s per million input splats |
| `LodBuilder.build`, `"quality"`, on the same inputs | 6.1 to 7.2 s per million input splats |

### Streaming, in the browser

`npm run bench:gpu -- --matrix lod` drives the streaming ports (`examples/spark/streaming-lod` and `multi-lod`) in headless Chrome at 1280 × 720 on both backends, and SparkJS 2.4.0's own `streaming-lod` example from a local checkout in the same browser, on the same files, start pose, turn and budget (Spark's 2.5M splats for a desktop, 3.75M for Coit Tower), each with a pool of 256 pages. Each page is loaded three times: a value is the median of the loads, and a range in parentheses is the least and the most of them. First draw is the first frame with splats, and settled the last chunk's response before the network goes quiet, both from the navigation. The files come from Google Cloud Storage over one connection that carried 5 to 6 MB/s, so the times to settle follow the megabytes fetched.

| Run | First draw s | Settled s | Fetched MB | Frame ms while streaming: median / 95% / longest | Turned around: settled s, MB | Cuts | Cut ms on the worker | Main thread ms per cut | Main thread ms per chunk |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| spaceship (8.3M nodes), WebGPU | 1.04 | 18.9 (18.7 to 21.6) | 110 | 16.7 / 16.7 / 16.7 | 0, 0 | 87 | 203 | 0.79 | 0.94 |
| spaceship, WebGL2 | 1.32 | 21.8 (17.3 to 24.1) | 110 | 16.7 / 16.7 / 16.7 | 0, 0 | 96 | 188 | 0.24 | 0.12 |
| spaceship, Spark | 1.10 | 16.7 (14.8 to 18.5) | 91 | 16.7 / 16.7 / 16.8 | 0.9 (0.9 to 1.2), 6 | | | | |
| Coit Tower (50.9M nodes), WebGPU | 1.02 | 75.3 (67.3 to 76.6) | 402 | 16.7 / 16.7 / 16.7 | 17.6 (16.4 to 19.0), 101 | 285 | 216 | 0.65 | 0.94 |
| Coit Tower, WebGL2 | 1.02 | 72.1 (60.4 to 72.6) | 402 | 16.7 / 16.7 / 33.3 | 15.9 (15.7 to 16.1), 101 | 249 | 202 | 0.89 | 0.30 |
| Coit Tower, Spark | 1.07 | 62.2 (58.9 to 69.5) | 414 | 16.7 / 16.7 / 16.8 | 31.5 (30.2 to 36.5), 203 | | | | |
| 100 files of 1M (multi-lod), WebGPU | 1.35 (1.34 to 2.92) | 47.1 (45.3 to 49.6) | 303 | 16.7 / 16.7 / 16.7 | 13.8 (11.6 to 15.6), 94 | 261 | 51.9 | 3.12 | 0.66 |
| 100 files, WebGL2 | 2.30 (1.42 to 2.77) | 44.5 (43.8 to 45.9) | 303 | 16.7 / 16.7 / 16.7 | 15.6 (14.4 to 16.4), 94 | 236 | 50.5 | 0.70 | 0.08 |

- Frames stay at the display's rate while chunks stream in, here and in Spark. A cut costs the main thread under 1 ms for one instance and 0.7 to 3.1 ms for 100, which is the index-list uploads and the objects, and a placed chunk 0.1 to 0.9 ms.
- The first draw comes as soon as Spark's.
- **To settle,** Radix took longer than Spark on both worlds, on WebGPU: 18.9 s (18.7 to 21.6) against 16.7 s (14.8 to 18.5) on the spaceship, where Spark was sooner in every load, and 75.3 s (67.3 to 76.6) against 62.2 s (58.9 to 69.5) on Coit Tower, where the ranges overlap. On the spaceship Radix fetched 21 percent more of the file, since without `behindFoveate` it keeps more detail behind the viewer. On Coit Tower the two fetched about the same, and the rest of the difference was not traced; the tuning runs below settled the same view in 66.5 to 70.0 s.
- **After the turn,** Radix fetched half of what Spark did on Coit Tower and settled in about half the time.
- With the frame rate limit off (`--disable-frame-rate-limit`), the GPU process falls behind and every upload waits for it on the main thread, 100 ms per chunk. The matrix therefore runs at the display's rate.

### Tuning the pager

`npm run bench:gpu -- --matrix lod-tune` runs Coit Tower on WebGPU over one setting at a time, three loads each:

| Setting | Settled s | Fetched MB | Retired | Turned around: settled s | Longest frame ms |
|---|---:|---:|---:|---:|---:|
| defaults: `reserve` 8, `window` 6, `placeLimit` 8 | 68.9 (66.5 to 70.0) | 402 | 65 | 19.0 (17.2 to 20.8) | 16.7 |
| `reserve` 2 | 68.1 (59.2 to 77.2) | 412 | 70 | 16.6 (14.5 to 20.4) | 16.7 |
| `reserve` 32 | 60.9 (59.7 to 67.4) | 364 | 51 | 12.6 (10.8 to 13.6) | 16.7 |
| `window` 3 | 68.4 (65.9 to 71.8) | 402 | 65 | 15.6 (14.7 to 16.5) | 16.7 |
| `window` 12 | 67.3 (66.9 to 68.2) | 402 | 65 | 19.4 (14.8 to 20.5) | 16.7 |
| `placeLimit` 2 | 67.8 (67.1 to 71.7) | 402 | 65 | 17.8 (17.8 to 19.4) | 16.7 |
| `placeLimit` 16 | 67.1 (63.6 to 67.4) | 402 | 65 | 17.7 (14.6 to 18.1) | 16.7 |

The defaults stay. On this connection the window and the place limit make no difference beyond the spread between loads, since chunks arrive one at a time; an upload of 1 ms per chunk leaves a step of 8 well inside a frame. A larger reserve keeps fewer chunks resident, so it fetches less and settles sooner, with that much less detail in the pool.

## Gotchas

- An object that never reaches a renderer must be released by the app (`object.release()`), or its index list and its pages stay held until it is garbage collected. This includes the objects of a cut that the app decides not to show.
- A RAD file written by `LodRad.write` or the command is lossy: its compact encodings round values. Keep the source file, or name `"f32"` encodings in `radEncodings`.
- With the CPU sort, pass `shownBy` to `isDirty`. Without it cuts are made faster than they are shown, which is safe and wasted work.
- `lodNodes` given to `addTree` is transferred. A `LodSource` that keeps its chunks in memory gives a copy of each chunk's nodes.
- A pool needs a slot per streamed tree that is shown at one time, besides its reserve. `pager.stats().rootless` counts the trees that have none. A tree that a view left out gives its root's slot up when the pool needs it, and draws nothing when it comes back until its root is here again; with a `LodChunkCache` that takes no download.
- A streamed tree loads nothing until a `traverse` call is given it. `selector.preload()` loads its root ahead of that.
- A packed pool clips colors outside its `rgbMin` to `rgbMax`, and one encoding serves every file in it.
- Core's `RadFile.read` and `loadSplats` read a file that has a tree as splats alone, merged nodes included: drawn as it is, it shows every level at once. Read it with `loadLodSplats`, and draw its leaves (`LodNodes.leaves`) where no cut is wanted.
- An object whose release ran has no index list: it cannot be shown again. Keep it in a live collection, or cut again.
- Spark's "dynamic" traversal mode, its `behindFoveate`, its portals, a raycast against a cut, clustering SH as a tree is built (Spark's `--cluster-sh`; the command writes SH per splat), and recovery from a lost GPU device are not here.

## Examples

- `examples/lod-primer/` (`/build/examples/lod-primer/index.html`, `?module=0` to `10`, `?part=`) teaches the add-on in a title, nine lessons and a recap, each in a few parts, on a page drawn in splats.
  - Two views show every world: the camera that cuts are made for, steered by `CameraControls`, and an overview from above, where each splat is a disc in the color of its level or its size. A button swaps them.
  - The lessons: a tree's levels, how a node is merged from its children and how the two tables store a tree; a cut for a camera, and the index list it returns; a budget, and foveation; one turn of the loop a step at a time, with what crosses between the loop, the selector, its worker and the renderer, then the questions a loop can ask; streaming, one chunk's trip from the file to the pool, and a pool's size and format; a pool smaller than its world, the priorities that decide which chunks stay, and the steps that free a retired page; many worlds under one budget; two cameras as two keys, two pools, two selectors, and one tree in many instances; and a tree built in the page, drawn from memory or streamed from its file, with a picture of what the command writes.
  - The recap has a map of the parts, the whole loop, what is Radix's own beside Spark's, and a roam through a world of 5.8 million splats.
- `examples/lod/` (`/build/examples/lod/index.html?asset=grace | coit | sutro | ...`) is a viewer for files with a tree, the splat viewer's bar and panel with level of detail added. It shows one file at a time, in a pager and a selector made for it.
  - A hosted asset or the URL of a `.rad` file is streamed with `RadSource`, and an opened or dropped `.rad` file is paged from its bytes. Any other splat file is read whole, gets a tree from `buildLod` when it has none, and is paged from memory through a `LodMemorySource`.
  - The pool's format follows the file: SH up to the file's degree, and labels with the file's palette where its SH is clustered. The panel's Pool folder sets the memory, the layout, the highest SH degree kept and whether clustered SH stays as labels; a change makes a new pool, which the chunk cache fills without a download.
  - The bar and the panel set the budget, min pixels and the foveation, freeze the cuts and make one cut at a time, and tint the splats by pool page or by size. The monitors show the latest cut and what ended it, the pool's pages, the loads, and the bytes fetched.
  - "Copy view" in the Transform folder gives the camera's pose as a `view` entry for the asset list in `catalog.ts`.
- `examples/lod-scenarios/` (`/build/examples/lod-scenarios/index.html?scenario=basic | views | pools | independent | instances | subset | source`): each scenario combines pagers, selectors, cameras and instances in another way, and the page explains what it is made of and what it is doing.
  - Two cameras are drawn, A in a small view over B's, or the two side by side. Each view steers its own camera, in fly mode, and B circles the scene until it is steered. Each camera is drawn in the other's view as its frustum with the two cones of its foveation, so B shows where A's cut puts its detail.
  - A cut is made for the height of the view it is drawn in (the `height` option), so the small view's camera gets a coarser cut of the same scene. The page starts at `minPixels` 3, where the small view's cut ends before its budget does, and shows for each cut which of the two ended it.
  - A panel shows the scenario's trees, pagers, selectors and views as a diagram and in words, and the steps of a cut. For each view it shows whether it is cutting, waiting for the sort, up to date or frozen, why its latest request was made, and the cut's splats, budget and times. For each pager it shows the pool's resident, retiring and free slots and its loads, and for each file its requests. A log sums up each second.
  - The controls set the budget, min pixels and the foveation while the page runs, freeze the cuts and make one cut at a time, turn `shownBy` off, swap and resize the views, and tint the splats by pool page or by size, which is a uniform and needs no new cut. Each scenario adds its own, such as a view's weight. A pool's memory, `reserve`, `window` and `placeLimit` reload the page.
- The ports of Spark's LoD examples in `examples/spark/`: `lod`, `lod-on-demand`, `nonlod`, `streaming-lod`, `multi-lod`, `on-demand` and `basic-xr`, with what they share in `js/lod.ts`.
- `examples/doom/` and `examples/quake/` cut every level object with one selector: trees added without splats, a `make` over their lighting generators, and Quake's residency as the list of instances it passes.

## Export index

| Export | Kind | What it is |
|---|---|---|
| `LoadLodSplatsOptions` | type | the options of `loadLodSplats` |
| `buildLod` | function | builds a tree over a table's splats on a worker |
| `BuildLodOptions` | type | the options of `buildLod`: those of `LodBuilder.build`, and `transfer`, `worker`, `signal` |
| `loadLodSplats` | function | loads a file with a LoD tree as its splats and nodes ([Files](#files)) |
| `LodBuilder` | class | builds a tree over splats on the calling thread: `LodBuilder.build(data, options)` |
| `LodBuildMethod` | type | how a build merges splats: `"quick"` or `"quality"` |
| `LodBuildOptions` | type | the options of `LodBuilder.build`: `method`, `base`, `layout`, `encoding`, `pbr`, `onProgress` |
| `LodBuilt` | type | a built tree: `{ splats, lodNodes }`, the splats with their `lodTree` bundle |
| `LodChange` | type | how far a camera may move or turn before `hasChanged` counts it: `{ distance, angle }` |
| `LodChunk` | type | one chunk of a streamed tree, as a `LodSource` loads it: `{ splats, lodNodes, shPalette? }` |
| `LodChunkCache` | class | keeps fetched chunks, still compressed, for every source of a page |
| `LodCut` | class | cuts through trees from one viewpoint: `select(trees, { budget, foveation })` |
| `LodCutList` | type | one instance's part of a cut: its `indices`, and a chunked tree's `priorities` and `reads` |
| `LodCutOptions` | type | the options of `LodCut.select`: `budget`, `foveation`, `bound` |
| `LodCutResult` | type | what `LodCut.select` returns: `lists`, `selected`, `visited`, `bound` |
| `LodCutTree` | type | one instance of a tree as a cut sees it |
| `LodDirtyOptions` | type | the options of `isDirty`: those of `traverse`, and `shownBy` |
| `LodFormat` | type | what a pager's pool stores per splat: `{ layout, encoding?, sh }` |
| `LodFoveation` | type | cone foveation: `coneFov0`, `coneFov`, `coneFoveate` |
| `LodInstance` | type | a tree with a place in the world: `{ tree, matrixWorld?, detail?, foveation?, params?, projectionData? }`, with `generator?` and `modifiers?`, or with `make` |
| `LodInstanceLike` | type | a tree handle, or a `LodInstance` of one |
| `LodInstances` | type | what `traverse` cuts: an array or a plain object of trees and instances |
| `LodList` | type | what a cut gives an instance's `make`: `{ tree, indices, count, splats?, shPalette? }` |
| `LodLoadOptions` | type | what a `LodSource`'s `load` is given beside the chunk: `{ signal, format }` |
| `LodMemorySource` | class | a `LodSource` over a tree in memory, which pages it: `new LodMemorySource({ splats, lodNodes, shPalette? })` |
| `LodNodes` | class | the traversal's table of a tree ([Trees and nodes](#trees-and-nodes)) |
| `LodNodesData` | type | an `ArrayData` with one `lodNodes` bundle |
| `LodObjects` | type | what `traverse` resolves to: an object per instance, in the shape given |
| `LodPager` | class | one GPU pool of pages and the page table of the streamed trees in it |
| `LodPagerOptions` | type | the options of a `LodPager` |
| `LodPagerSh` | type | the SH a pager's pool keeps: `{ degree, codec? }` per splat, or `{ palette: true, degree?, codec? }` as labels |
| `LodPagerStats` | type | counts of a pager's pages and loads |
| `LodPagerEntry` | type | one chunk of a pager's pool, as `snapshot()` lists it |
| `LodPageState` | type | where a chunk is: `"absent"`, `"loading"`, `"staged"`, `"resident"`, or `"retiring"` |
| `LodPoint` | type | a point or direction as `[x, y, z]` |
| `LodRad` | class | RAD files with a LoD tree ([Files](#files)) |
| `LodRadChunk` | type | what `LodRad.readChunk` returns |
| `LodSelector` | class | cuts the instances each `traverse` call gives it, on one worker |
| `LodSelectorOptions` | type | the options of a `LodSelector` |
| `LodSelectorStats` | type | counts of a selector, and the times of its latest cut |
| `LodSource` | type | a supplier of one streamed tree's chunks: `count`, `chunks`, `load`, `touch?` |
| `LodRadRoot` | type | a tree's root splat as plain numbers, in a RAD file's header: `{ center, scales, quaternion, opacity, rgb, sh? }` (`LodRad.root(header)`) |
| `LodSplats` | type | a tree's splats with its nodes: `{ splats, lodNodes, shPalette? }` |
| `LodSplatsOrPlain` | type | what `loadLodSplats` gives with `tree: "optional"`: `{ splats, lodNodes?, shPalette? }`, without `lodNodes` for a file that has no tree |
| `LodTraverseOptions` | type | the options of one `traverse` call: `key`, `queue`, `budget`, `minPixels`, `foveation`, `weight`, `height` |
| `LodTree` | class | the `lodTree` bundle that files store ([Trees and nodes](#trees-and-nodes)) |
| `LodTreeHandle` | class | a tree in a selector, returned by `addTree`: `count`, `splats`, `ready`, `error`, `remove()` |
| `RadFetcher` | type | where a `RadSource` gets its bytes: `fetchRange(offset, bytes, options?)` and `fetchFile(name, options?)`, for an app that fetches in its own way |
| `RadFetchOptions` | type | what a `RadFetcher` is given with each fetch: `{ signal?, reload? }` |
| `RadRequests` | type | counts of a `RadSource`'s fetches: `ranges`, `files`, `failed`, `aborted`, `bytes` |
| `RadSource` | class | a RAD file with a tree read a chunk at a time, by range requests |
| `RadSourceOptions` | type | the options of `RadSource.open`: `cache`, `request`, `urlModifier`, `timeoutMs`, `signal` |
