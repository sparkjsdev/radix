import * as THREE from "three";
import {
  GpuArrays,
  SortKeys,
  SplatCollection,
  SplatProjection,
  SplatRenderer,
  TSL,
  type SplatNode,
  type SplatView,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { onWebGPU, test } from "../fixtures.js";
import {
  H,
  PAIR,
  W,
  collectionOf,
  coloredSplat,
  makeCamera,
  makeSplats,
  pixelAt,
  presentXr,
  project,
  projectionOf,
  randomSplats,
  readProjection,
  readSortKeys,
  removeProjections,
  renderPixels,
  setCamera,
  splatData,
  tint,
  type Projection,
} from "../helpers.js";

const { float, length, vec3 } = TSL;

const scene3000 = randomSplats(3000, 3);

const sortMode = onWebGPU ? "gpu" : "cpu";
const scene600 = randomSplats(600, 21);

let camera: THREE.PerspectiveCamera;
let arrays: GpuArrays;
test.beforeAll(({ renderer }) => {
  camera = makeCamera(renderer);
  arrays = GpuArrays.fromData(renderer, splatData(scene600));
});
test.afterAll(() => arrays.dispose());

function expectSame(a: Projection, b: Projection, message: string) {
  expect(a.count, message).toBe(b.count);
  const differs = Array.from({ length: a.count }, (_, i) => i).findIndex(
    (i) =>
      a.keys[i] !== b.keys[i] || a.words(i).some((w, k) => w !== b.words(i)[k]),
  );
  expect(differs, `${message}: the first splat that differs`).toBe(-1);
}

// A render's autoSort step, then the version of the order its sort applies
async function autoStep(view: SplatView, lens: THREE.Camera) {
  const busy = () => (view as unknown as { autoSorting: boolean }).autoSorting;
  view.drawn(lens);
  for (let k = 0; k < 400 && busy(); k += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return view.order?.version ?? 0;
}

test.afterAll(removeProjections);

test("SplatView.sort: the order of sortKeys on the keys of a full projection (CPU sort)", async ({
  renderer,
}) => {
  const splats = GpuArrays.fromData(renderer, splatData(scene3000));
  const collection = collectionOf(splats);
  const splatRenderer = makeSplats(renderer, {
    method: "3dgut",
    sortBits: 24,
    sortMode: "cpu",
    collection,
  });
  const camera = makeCamera(renderer);
  try {
    const order = await splatRenderer.viewFor(camera).sort(camera);
    setCamera(renderer, [camera]);
    const projected = project(renderer, splatRenderer, collection);
    const expected = SortKeys.sort({
      keys: await readSortKeys(projected),
      count: collection.count,
      bits: 24,
    });
    projected.dispose();
    expect(order.collection).toBe(collection);
    expect(order.visible).toBe(expected.visible);
    expect(order.ordering.subarray(0, expected.visible)).toEqual(
      expected.ordering.subarray(0, expected.visible),
    );
  } finally {
    splatRenderer.dispose();
    splats.dispose();
  }
});

test("views: a view's settings over its renderer's project like a renderer of those settings; unset ones follow the renderer; a null modifier drops its modifier", async ({
  renderer,
}) => {
  const red = tint<SplatNode>(() => vec3(1, 0, 0));
  const m = new THREE.Matrix4().makeTranslation(0.2, 0, -0.5);
  const base = makeSplats(renderer, {
    collection: collectionOf(arrays),
    modifier: red,
    objectParams: { blurAmount: 0.3 },
  });
  const own = base.viewFor("own", {
    collection: collectionOf([arrays, m]),
    objectParams: { blurAmount: 0 },
    modifier: null,
    sortBits: 16,
  });
  const follows = base.viewFor("follows", { params: { maxStdDev: 2 } });
  const viaView = async (view: SplatView) => {
    setCamera(renderer, [camera]);
    const projected = project(
      renderer,
      base,
      view.collection ?? base.collection,
      { view },
    );
    const result = await readProjection(projected, base.method, 1);
    projected.dispose();
    return result;
  };
  try {
    expect(base.viewFor("own")).toBe(own);
    expect(base.views.size).toBe(2);
    expectSame(
      await viaView(own),
      await projectionOf(renderer, [camera], collectionOf([arrays, m]), {
        objectParams: { blurAmount: 0 },
        sortBits: 16,
      }),
      "a view's own collection, objectParams, null modifier and sortBits",
    );
    base.objectParams.blurAmount = 0.1;
    expectSame(
      await viaView(follows),
      await projectionOf(renderer, [camera], collectionOf(arrays), {
        modifier: red,
        objectParams: { blurAmount: 0.1 },
        params: { maxStdDev: 2 },
      }),
      "a view's unset settings",
    );
    follows.dispose();
    expect(base.views.has("follows"), "a disposed view on its renderer").toBe(
      false,
    );
  } finally {
    base.dispose();
  }
});

test("views: a render draws the renderer's settings, its camera's view, or the explicit view", async ({
  renderer,
}) => {
  const [red, blue, green] = [
    coloredSplat(renderer, [1, 0, 0]),
    coloredSplat(renderer, [0, 0, 1]),
    coloredSplat(renderer, [0, 1, 0]),
  ];
  const splats = makeSplats(renderer, {
    collection: collectionOf(red),
    sortMode,
  });
  const twin = camera.clone();
  splats.viewFor(twin, { collection: collectionOf(blue) });
  const explicit = splats.viewFor("explicit", {
    collection: collectionOf(green),
  });
  const drawn = new THREE.Scene().add(splats);
  const middle = async (from: THREE.Camera) => {
    if (sortMode === "cpu") {
      const view = splats.view ?? splats.viewFor(from);
      view.apply(await view.sort(from));
    }
    return pixelAt(await renderPixels(renderer, drawn, from), W / 2, H / 2);
  };
  try {
    const [a, b] = [await middle(camera), await middle(twin)];
    splats.view = explicit;
    const c = await middle(camera);
    expect(a[0], "the renderer's red").toBeGreaterThanOrEqual(150);
    expect(b[2], "the camera view's blue").toBeGreaterThanOrEqual(150);
    expect(c[1], "the explicit view's green").toBeGreaterThanOrEqual(150);
    expect(splats.views.size).toBe(sortMode === "cpu" ? 3 : 2);
  } finally {
    [splats, red, blue, green].forEach((x) => x.dispose());
  }
});

test("CPU sort: nothing drawn before an order; apply skips older versions; a newer order shows its own collection while the renderer's moved on", async ({
  renderer,
}) => {
  const [red, blue, green] = [
    coloredSplat(renderer, [1, 0, 0]),
    coloredSplat(renderer, [0, 0, 1]),
    coloredSplat(renderer, [0, 1, 0]),
  ];
  const m1 = collectionOf(red);
  const splatRenderer = makeSplats(renderer, {
    collection: m1,
    sortMode: "cpu",
  });
  const view = splatRenderer.viewFor(camera);
  const scene3 = new THREE.Scene().add(splatRenderer);
  const middle = async () =>
    pixelAt(await renderPixels(renderer, scene3, camera), W / 2, H / 2);
  try {
    expect((await middle())[3], "alpha before any order").toBe(0);
    const o1 = await view.sort(camera);
    const o2 = await view.sort(camera);
    expect(o1.collection).toBe(m1);
    expect(view.apply(o2), "the newer order applied").toBe(true);
    expect(view.apply(o1), "the older order applied after it").toBe(false);
    expect(
      (await middle())[0],
      "the applied order's collection's red",
    ).toBeGreaterThanOrEqual(150);
    splatRenderer.collection = collectionOf(blue);
    expect(
      (await middle())[0],
      "red until the new collection's order",
    ).toBeGreaterThanOrEqual(150);
    const pending = view.sort(camera);
    splatRenderer.collection = collectionOf(green);
    view.apply(await pending);
    const [r, g, b] = await middle();
    expect(b, "the blue collection's order's blue").toBeGreaterThan(150);
    expect(r, "red").toBeLessThan(30);
    expect(g, "green").toBeLessThan(30);
  } finally {
    [splatRenderer, red, blue, green].forEach((x) => x.dispose());
  }
});

test("CPU orders: a later landed order supersedes an earlier one; a switch to gpu drops the orders (releasing their objects), and apply refuses in gpu mode", async ({
  renderer,
}) => {
  let released = 0;
  const splatRenderer = makeSplats(renderer, { sortMode: "cpu" });
  const view = splatRenderer.viewFor(camera);
  try {
    splatRenderer.collection = new SplatCollection([
      SplatCollection.arrays(arrays, { release: () => (released += 1) }),
    ]);
    const [o1, o2] = [await view.sort(camera), await view.sort(camera)];
    expect(view.apply(o1), "an order after a later one landed").toBe(false);
    expect(view.apply(o2), "the later order").toBe(true);
    splatRenderer.collection = collectionOf(arrays);
    const pending = view.sort(camera);
    expect(released, "releases while its order is shown").toBe(0);
    splatRenderer.sortMode = "gpu";
    expect(released, "releases after a switch to gpu").toBe(1);
    const late = await pending;
    expect(view.apply(late), "applied in gpu mode").toBe(false);
    splatRenderer.sortMode = "cpu";
    expect(view.order, "the order after a switch to gpu").toBeUndefined();
    expect(view.apply(late), "applied after a switch to gpu").toBe(false);
  } finally {
    splatRenderer.dispose();
  }
});

test("an empty collection in cpu mode: at once the view draws nothing and holds no earlier collection, shown or being sorted; a sort that lands later is refused; the next collection is drawn from its own order; a view of its own collection keeps it", async ({
  renderer,
}) => {
  const [red, blue, green, freed] = [
    coloredSplat(renderer, [1, 0, 0]),
    coloredSplat(renderer, [0, 0, 1]),
    coloredSplat(renderer, [0, 1, 0]),
    coloredSplat(renderer, [0, 0, 1]),
  ];
  const released: string[] = [];
  const holding = (name: string, splats: GpuArrays) =>
    new SplatCollection([
      SplatCollection.arrays(splats, { release: () => released.push(name) }),
    ]);
  const splatRenderer = makeSplats(renderer, {
    collection: holding("shown", red),
    sortMode: "cpu",
  });
  const view = splatRenderer.viewFor(camera);
  const own = splatRenderer.viewFor("own", {
    collection: holding("own", green),
  });
  const drawn = new THREE.Scene().add(splatRenderer);
  const middle = async () =>
    pixelAt(await renderPixels(renderer, drawn, camera), W / 2, H / 2);
  try {
    view.apply(await view.sort(camera));
    own.apply(await own.sort(camera));
    expect(
      (await middle())[0],
      "the first collection's red",
    ).toBeGreaterThanOrEqual(150);

    splatRenderer.collection = SplatCollection.EMPTY;
    expect(released, "released once an empty collection is set").toEqual([
      "shown",
    ]);
    expect(view.order, "the shown collection's order").toBeUndefined();
    expect((await middle())[3], "alpha once an empty one is set").toBe(0);
    expect(
      own.order,
      "the order of a view of its own collection",
    ).toBeDefined();

    // Its release frees the splats the sort in flight read
    splatRenderer.collection = new SplatCollection([
      SplatCollection.arrays(freed, {
        release: () => {
          released.push("sorting");
          freed.dispose();
        },
      }),
    ]);
    const pending = view.sort(camera);
    splatRenderer.collection = new SplatCollection([]);
    expect(released, "released while being sorted").toEqual([
      "shown",
      "sorting",
    ]);
    expect(
      view.apply(await pending),
      "the order of an earlier collection applied",
    ).toBe(false);
    expect(view.order, "the order after that sort landed").toBeUndefined();
    expect((await middle())[3], "alpha after that sort landed").toBe(0);

    splatRenderer.collection = holding("earlier", blue);
    const stale = view.sort(camera);
    splatRenderer.collection = SplatCollection.EMPTY;
    splatRenderer.collection = holding("next", red);
    expect(
      view.apply(await stale),
      "an earlier collection's order applied after the next one was set",
    ).toBe(false);
    expect(released, "released once the next one was set").toEqual([
      "shown",
      "sorting",
      "earlier",
    ]);
    expect((await middle())[3], "alpha before the next one's order").toBe(0);
    expect(
      view.apply(await view.sort(camera)),
      "the next collection's order applied",
    ).toBe(true);
    const [r, , b] = await middle();
    expect(r, "the next collection's red").toBeGreaterThanOrEqual(150);
    expect(b, "blue").toBeLessThan(30);

    // The view's own collection, then the renderer's empty one once it has none
    own.collection = SplatCollection.EMPTY;
    expect(released.at(-1), "a view's own empty collection releases").toBe(
      "own",
    );
    expect(own.order, "its order").toBeUndefined();
    own.collection = holding("own again", green);
    own.apply(await own.sort(camera));
    splatRenderer.collection = SplatCollection.EMPTY;
    expect(released.at(-1), "the renderer's empty collection releases").toBe(
      "next",
    );
    expect(
      own.order,
      "the order of a view of its own collection",
    ).toBeDefined();
    own.collection = undefined;
    expect(released.at(-1), "a view following the renderer releases").toBe(
      "own again",
    );
    expect(own.order, "its order").toBeUndefined();
  } finally {
    [splatRenderer, red, blue, green, freed].forEach((x) => x.dispose());
  }
});

test("autoSort and an empty collection: the sort in flight for an earlier collection is not applied; with a next collection set, onInvalidate asks for the render that sorts it, and with none it is not called", async ({
  renderer,
}) => {
  const [red, blue] = [
    coloredSplat(renderer, [1, 0, 0]),
    coloredSplat(renderer, [0, 0, 1]),
  ];
  let released = 0;
  let invalidated = 0;
  const splats = makeSplats(renderer, {
    collection: new SplatCollection([
      SplatCollection.arrays(red, { release: () => (released += 1) }),
    ]),
    sortMode: "cpu",
    autoSort: { distance: 0, angle: 0 },
    onInvalidate: () => (invalidated += 1),
  });
  const view = splats.viewFor(camera);
  const next = collectionOf(blue);
  try {
    // A render starts the first sort, and the app's render of its change finds it in flight
    view.drawn(camera);
    splats.collection = SplatCollection.EMPTY;
    splats.collection = next;
    expect(released, "releases of the collection being sorted").toBe(1);
    expect(
      await autoStep(view, camera),
      "the order once the earlier sort landed",
    ).toBe(0);
    expect(invalidated, "onInvalidate for the next collection's sort").toBe(1);
    await autoStep(view, camera);
    expect(view.order?.collection, "the order's collection").toBe(next);
    expect(invalidated, "onInvalidate once its order was applied").toBe(2);

    splats.requestSort();
    view.drawn(camera);
    splats.collection = SplatCollection.EMPTY;
    expect(
      await autoStep(view, camera),
      "the order once emptied during a sort",
    ).toBe(0);
    expect(invalidated, "onInvalidate with no next collection").toBe(3);
  } finally {
    [splats, red, blue].forEach((x) => x.dispose());
  }
});

test("autoSort: with a sortGuard a lens change re-sorts, without one it does not; requestSort() re-sorts, also after a sort in flight", async ({
  renderer,
}) => {
  for (const sortGuard of [0.5, 0]) {
    const splats = makeSplats(renderer, {
      collection: collectionOf(arrays),
      sortMode: "cpu",
      autoSort: { distance: 1e9, angle: 1e9 },
      objectParams: { sortGuard },
    });
    const lens = makeCamera(renderer);
    const view = splats.viewFor(lens);
    const step = () => autoStep(view, lens);
    try {
      const [first, still] = [await step(), await step()];
      lens.fov = 40;
      lens.updateProjectionMatrix();
      const changed = await step();
      const label = `sortGuard ${sortGuard}`;
      expect(first, `${label}: the first version`).not.toBe(0);
      expect(still, `${label}: the version of an unchanged lens`).toBe(first);
      if (sortGuard > 0) {
        expect(changed, `${label}: after a lens change`).toBeGreaterThan(still);
      } else {
        expect(changed, `${label}: after a lens change`).toBe(still);
      }

      view.requestSort();
      const requested = await step();
      // Requested while a sort is in flight: one more sort after it
      view.requestSort();
      view.drawn(lens);
      view.requestSort();
      const [during, after, idle] = [await step(), await step(), await step()];
      expect(requested, `${label}: after requestSort`).toBe(changed + 1);
      expect(after, `${label}: after a request in flight`).toBe(during + 1);
      expect(idle, `${label}: once idle`).toBe(after);
    } finally {
      splats.dispose();
    }
  }
});

test("requestSort with autoSort off: a sort only when asked; onInvalidate for a request and an applied order, and for every view on the renderer's request", async ({
  renderer,
}) => {
  const invalidated: (string | undefined)[] = [];
  const splats = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode: "cpu",
    autoSort: false,
    onInvalidate: (view) => invalidated.push(view && String(view.key)),
  });
  const view = splats.viewFor("lens");
  const lens = makeCamera(renderer);
  try {
    const none = await autoStep(view, lens);
    view.requestSort();
    const asked = await autoStep(view, lens);
    const idle = await autoStep(view, lens);
    splats.requestSort();
    const again = await autoStep(view, lens);
    expect([none, asked, idle, again], "versions").toEqual([0, 1, 1, 2]);
    expect(invalidated.map((key) => key ?? "all")).toEqual([
      "lens",
      "lens",
      "all",
      "lens",
    ]);
  } finally {
    splats.dispose();
  }
});

test("autoSort: a turn re-sorts a depth sort and a projection's own sort distance, not a radial sort; changed sort settings and another sort distance re-sort", async ({
  renderer,
}) => {
  // Nearer splats first: the reverse of the default
  SplatProjection.define("t_reverse", {
    extends: "ewa",
    sortDistance: ({ head }) => float(100).sub(length(head.center)),
  });
  const pair = GpuArrays.fromData(renderer, splatData(PAIR));
  const splats = makeSplats(renderer, {
    collection: collectionOf(pair),
    sortMode: "cpu",
    autoSort: { distance: 1e9, angle: 0.1 },
  });
  const lens = makeCamera(renderer);
  const view = splats.viewFor(lens);
  const step = () => autoStep(view, lens);
  const turn = () => {
    lens.rotateY(0.3);
    lens.updateMatrixWorld();
  };
  try {
    const versions = [await step(), await step()];
    const then = async (change: () => void) => {
      change();
      versions.push(await step());
    };
    await then(turn);
    await then(() => (splats.sortRadial = false));
    await then(turn);
    await then(() => (splats.sortDepthBias = 3));
    await then(() => undefined);
    await then(() => (splats.method = "t_reverse"));
    await then(() => (splats.sortRadial = true));
    await then(turn);
    await then(() => (view.sortRadial = false));
    expect(versions).toEqual([1, 1, 1, 2, 3, 4, 4, 5, 6, 7, 8]);
  } finally {
    splats.dispose();
    pair.dispose();
  }
});

test("CPU sort in an XR session: one order from the middle of the eyes under the rig, and a rig that moves re-sorts", async ({
  renderer,
}) => {
  const rig = new THREE.Group();
  rig.position.set(0.5, 0, 1);
  const eyes = [-0.3, 0.3].map((x) =>
    Object.assign(makeCamera(renderer, [x, 0, 0]), {
      viewport: new THREE.Vector4(0, 0, W, H),
    }),
  );
  const session = presentXr(renderer, rig, eyes);
  const { headset } = session;
  const splats = makeSplats(renderer, {
    collection: collectionOf(arrays),
    sortMode: "cpu",
    sortBits: 24,
    autoSort: { distance: 0.5, angle: 1e9 },
  });
  const view = splats.viewFor("head");
  const orderFrom = async (lens: THREE.Camera) => {
    const order = await view.sort(lens);
    return [...order.ordering.subarray(0, order.visible)];
  };
  const at = (matrixWorld: THREE.Matrix4) => {
    const plain = makeCamera(renderer);
    matrixWorld.decompose(plain.position, plain.quaternion, plain.scale);
    plain.updateMatrixWorld();
    return plain;
  };
  try {
    const order = await orderFrom(headset);
    expect(order.length).toBe(600);
    expect(order, "from the head").toEqual(
      await orderFrom(at(SplatRenderer.headOf(renderer, headset))),
    );
    expect(order, "from the first eye").not.toEqual(
      await orderFrom(at(eyes[0].matrixWorld)),
    );

    const step = () => autoStep(view, headset);
    const [first, still] = [await step(), await step()];
    rig.position.x += 2;
    session.place();
    const moved = await step();
    expect(first, "the first version").not.toBe(0);
    expect(still, "at rest").toBe(first);
    expect(moved, "after the rig moved").toBeGreaterThan(still);
    expect(await step(), "at rest again").toBe(moved);
  } finally {
    session.end();
    splats.dispose();
  }
});
