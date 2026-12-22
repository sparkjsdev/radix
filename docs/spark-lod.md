# spark-lod: level of detail

The spark-lod add-on draws scenes that are too large to draw whole. A splat file can hold more splats than a frame can draw: a scan may have 100 million, and Spark's own budgets for a frame are 2.5 million on a desktop, 1 to 1.5 million on a phone and 500,000 to 750,000 on a headset. Level of detail draws a part of the file, chosen for each frame from where the camera is. The method and the file format are Spark's.

Use it when a file has more splats than your frame budget, when a file is too large to download before the first frame, or when many files share one screen. A file that fits in memory and in a frame needs none of it.

To learn it by doing, open the LoD primer, `/build/examples/lod-primer/index.html` (`examples/lod-primer/`): nine short lessons, each in a few parts, that go through every class with something to move: a tree's levels, a camera and its cut, a budget, the loop a step at a time, a stream, a pool that is smaller than its world, and several cameras, pools and selectors together. This page is the guide, and [spark-lod-details.md](spark-lod-details.md) has every option, table and rule.

Import it as `@sparkjsdev/radix/addons/spark-lod`, or its three-free part as `@sparkjsdev/radix/addons/spark-lod/core` ([addons.md](addons.md)).

Code: `addons/spark-lod/`, with the parts that need neither three nor the DOM in `core/`, and the command in `cli/`.

## A tree, a cut and a page

- **A tree** stores, above a file's splats, merged splats that stand for groups of them. Each node of the tree is one splat. The leaves are the file's own splats, and the root is the whole scene as one splat. A tree is built once, ahead of time, and saved with the file.
- **A cut** is what one frame draws: every part of the tree once, at some level. Near the camera it reaches down to the leaves, and far away it stops at coarse nodes. A cut is made for one camera, within a budget of splats.
- **A page** is 65,536 splats of GPU memory. A streamed tree arrives in chunks of that size, and the chunks that the cuts need most are kept in a pool of pages.

Three classes do the work. A selector works by itself on whole trees, and a pager and a source serve a selector for streamed ones:

| Class | What it does |
|---|---|
| `LodSelector` | keeps trees on a worker and makes cuts. `traverse(camera, instances)` resolves to a `SplatObject` per tree, which an ordinary `SplatCollection` draws |
| `LodPager` | owns the pool of pages for streamed trees, and decides which chunks are in it |
| `RadSource` | fetches a RAD file's chunks by byte range, for a pager |

`buildLod` builds a tree, `loadLodSplats` loads a file that has one, and `LodRad` reads and writes such files.

## Draw a whole file

A file that fits in memory is loaded whole, tree included. The selector uploads its splats and cuts them.

```ts
import { SplatCollection, SplatRenderer } from "@sparkjsdev/radix";
import { LodSelector, loadLodSplats } from "@sparkjsdev/radix/addons/spark-lod";

const selector = new LodSelector({ renderer, budget: 1_500_000 });
const city = selector.addTree(await loadLodSplats("city-lod.rad"));

const splats = new SplatRenderer({ renderer });
scene.add(splats);
const options = { shownBy: splats };

renderer.setAnimationLoop(() => {
  if (selector.isDirty(camera, [city], options)) {
    selector
      .traverse(camera, [city], options)
      ?.then((objects) => {
        splats.collection = new SplatCollection(objects);
      })
      .catch(console.error);
  }
  renderer.render(scene, camera);
});
```

## Stream a large file

A file that is too large to load whole is streamed. A pager holds the pool, a source fetches chunks, and the loop is the same.

```ts
import { LodPager, LodSelector, RadSource } from "@sparkjsdev/radix/addons/spark-lod";

const pager = new LodPager({ renderer, megabytes: 512, sh: { degree: 1 } });
const selector = new LodSelector({ renderer, pager, budget: 1_500_000 });
const world = selector.addTree(await RadSource.open("world-lod.rad"));
```

- `RadSource.open` reads the file's header, 64 KB or so. Nothing else loads until a cut is given the tree. The server has to honor `Range` requests, or the file be written as a header and a file per chunk (`--chunked`): a file is never downloaded whole ([hosting a file](spark-lod-details.md#hosting-a-file)).
- The first cut asks for the root's chunk, and the scene draws from that chunk on, coarse at first. Each later cut asks for the chunks it wanted and did not find, and the scene sharpens as they land.
- The pager needs no call from the app. It loads, places and retires chunks as cuts land and objects are released.
- A whole tree and a streamed one can share a selector, a cut and a budget: `selector.traverse(camera, [city, world])`.

## The loop, line by line

```ts
if (selector.isDirty(camera, instances, options)) {
  selector
    .traverse(camera, instances, options)
    ?.then((objects) => {
      splats.collection = new SplatCollection(objects);
    })
    .catch(console.error);
}
```

- **`isDirty`** answers whether to cut now: the camera moved by a millimeter or turned by half a degree, as in Spark, a setting changed, a chunk arrived that the last cut wanted, or a chunk that the last cut reads was retired. It is `false` while a cut is under way.
- **`traverse`** takes a snapshot of the camera and the instances and sends it to the selector's worker, so a cut takes a frame or more to come back. It returns `undefined` when a cut is already under way.
- **The result** is a new `SplatObject` per instance, or `undefined` for a streamed tree whose root has not arrived, which a `SplatCollection` leaves out. An object reads its tree's splats through an index list of its own.
- **Assigning the collection** shows the new objects. The objects of the cut before leave the collection, and Radix calls their `release`, which frees their index lists and their claim on pages. Assign it before the next frame asks `isDirty`, as here: `shownBy` waits only for objects that the collection holds.
- **`shownBy`** names the renderer that draws the cut. With the CPU sort (WebGL2) a collection shows only once its sort lands, and `isDirty` waits for that, so cuts are not made faster than they are shown. With the GPU sort it waits for nothing.
- A page that must show its first cut before it goes on awaits one, and shows it as the loop does: `const objects = await selector.traverse(camera, instances, { queue: true })`. A page that waits for a view to finish loading, as a screenshot does, awaits `selector.settled(camera, instances, options)`.
- **Failures of loading do not reach the loop.** A chunk that cannot be loaded, as of a file that is missing, is left out while the rest streams on, and `tree.error` says why. A selector that stops on an error of its own tells `onError` and resolves its request with nothing to draw, so this loop then clears the scene: a page that would keep its last cut up leaves that result out once `selector.error` is set. From then on `isDirty` is `false` and `traverse` returns nothing, as after `dispose`. `settled` rejects, with the reason its view will never be complete.
- **The `catch`** is for what the app itself can get wrong: the promise rejects when an instance's own `make` or the upload of a list throws, and `traverse` throws at the call for instances that are not trees of the selector.

`instances` is a list of trees or of instances of them, which the app owns. An instance is a tree with a place in the world:

| Field of an instance | Default | What it does |
|---|---|---|
| `tree` | | the handle that `addTree` returned |
| `matrixWorld` | the identity | where the tree stands: a matrix, or a function that returns it |
| `detail` | 1 | a factor on every node's size: 2 refines as if twice as near |
| `modifiers` | none | functions that change each splat of the instance, such as its color or place: `modifiers: [wave]` |
| `generator`, `params`, `make` | | another generator, object params, or a function that builds the object, for custom drawing ([details](spark-lod-details.md#traversing)). An instance with a `make` has no `generator` and no `modifiers` |

## Budget and minPixels

Two numbers decide how fine a cut is. Both are options of the selector and of each `traverse` call.

| Option | Default | What it means |
|---|---|---|
| `minPixels` | 1 | a node smaller than this on screen is not split. 1 is as fine as the screen shows, and a larger value is coarser everywhere |
| `budget` | the device's, 2.5 million on a desktop | the most splats a cut draws. The selector splits the largest node on screen first, until the budget is spent. `Infinity` is no limit |
| `foveation` | `{ coneFov0: 90, coneFov: 120, coneFoveate: 0.4 }` | nodes outside a cone around the view direction count as smaller, so the budget goes where the camera looks |

- The default budget is Spark's for the device: 2.5 million splats on a desktop, 1.5 million on iOS, 1 million on Android, 750,000 on a Vision Pro and 500,000 on a standalone headset. `LodSelector.deviceBudget()` gives it, so an app with a quality setting takes a share of it: `selector.budget = LodSelector.deviceBudget() * 0.5`.
- With a budget, leave `minPixels` at 1. With `budget: Infinity`, `minPixels` alone bounds the cut, and the count follows the scene.
- A cut is made for the viewport's height in pixels. For a camera drawn in part of the canvas, pass that part's `height`.

## Several trees and several views

- **Many trees:** one `traverse` call takes any number of instances, and one budget is spent across them. One tree in several instances is drawn several times from one copy of its nodes.
- **Many views:** each viewpoint is a call with its own camera and a `key` of its own, and gets its own objects. The views share the selector, the trees and the pool. When a view is no longer drawn, call `selector.removeView(key)` ([details](spark-lod-details.md#several-viewpoints-on-one-selector)).
- **XR:** pass the app's camera. In a session the selector cuts from the head that the splats are sorted from, the middle of the two eyes, with the first eye's lens and viewport.

## Build a tree

In a page, `buildLod` builds a tree over any splats on a worker:

```ts
import { loadSplats } from "@sparkjsdev/radix";
import { buildLod, LodRad } from "@sparkjsdev/radix/addons/spark-lod";

const built = await buildLod(await loadSplats("scene.ply"));
const tree = selector.addTree(built);
// Or save it: a RAD file that Radix and Spark load, whole or streamed
const file = await LodRad.write(built.splats);
```

`addTree(built)` uploads every splat of the tree. A tree that is too large for that is paged from memory as a file is from a server: `selector.addTree(new LodMemorySource(built))`, on a selector with a pager.

From the command line, the package's `spark-build-lod` does the same for files:

```sh
npx spark-build-lod scene.ply        # writes scene-lod.rad beside it
npx spark-build-lod --chunked *.spz  # a header and a file per chunk
```

`npx` finds the command in a project that has `@sparkjsdev/radix` installed.

| Method | Default of | What it is |
|---|---|---|
| `"quick"` | `buildLod`, `LodBuilder.build` | Spark's tiny-lod: splats that share a grid cell merge, level by level |
| `"quality"` | the command (`--quick` for the other) | Spark's bhatt-lod: each splat merges with the neighbor most like it. Several times slower to build, and which of the two draws better depends on the scene ([measured](spark-lod-details.md#what-the-two-methods-cost-and-draw)) |

A RAD file is lossy by default. Its compact encodings round values, which keeps the file small. Keep the source file, and see [files.md](files.md#encodings) for encodings that keep more.

## Gotchas

- **Release what you do not show.** An object that `traverse` returned and that never reaches a renderer keeps its index list and its pages. Call `object.release()` for it. The selector releases a dropped object when it is garbage collected, with a warning, which may be long after.
- **Do not show an object again after its release.** An object is released once it has left every live collection, and its index list is then gone: in a collection again it throws when it is drawn, and Radix warns. Keep the object in a collection for as long as it may be shown, or cut again.
- **Pass `shownBy` with the CPU sort.** Without it, on WebGL2, cuts are made faster than their sorts land. That is safe, and wasted work.
- **Size the pool for its roots.** Every streamed tree that is shown needs a page for its root's chunk before any detail fits. A view of 100 trees needs more than 100 pages. A tree that the views leave out keeps its page only while there is room. `pager.stats().rootless` counts the trees whose root has no page to come to, and `tree.ready` says whether a tree has its root.
- **Keep the nodes when you need them.** `addTree` hands a whole tree's `lodNodes` to the worker, which leaves the table empty. Pass `lodNodes.clone()` to keep it.
- **Read a tree's file with `loadLodSplats`.** Core's `loadSplats` reads the same file as splats alone, merged nodes included, and draws every level at once.
- **A view that is kept alive keeps its pages.** An object that stays in a collection without being cut again holds the pages it reads. After 2 seconds the pager counts them as overdue and plans without them. The objects of a removed tree hold theirs the same way, so in a full pool a world is released before the one that takes its place can load.

## Where to read more

- [spark-lod-details.md](spark-lod-details.md): [the selector](spark-lod-details.md#selecting-lodselector) (queue, questions, stats, failures), [the pager](spark-lod-details.md#streaming-lodpager) (a page's life, priorities, sources), [`LodCut`](spark-lod-details.md#cuts-lodcut), [building](spark-lod-details.md#building-trees-lodbuilder-and-buildlod), [the rules and their checks](spark-lod-details.md#valid-states-and-how-they-are-checked), [measurements](spark-lod-details.md#measurements) and the [export index](spark-lod-details.md#export-index).
- Examples: the LoD primer (`examples/lod-primer/`), the LoD viewer (`examples/lod/`), the add-on's parts in seven combinations (the LoD scenarios, `examples/lod-scenarios/`), and the ports of Spark's LoD examples (`examples/spark/`). [The details page](spark-lod-details.md#examples) says what each shows.
- [files.md](files.md#rad) for the RAD format, and [addons.md](addons.md) for how an add-on is imported and built.
