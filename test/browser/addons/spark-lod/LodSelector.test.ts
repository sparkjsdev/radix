import * as THREE from "three";
import {
  SplatCollection,
  SplatGenerator,
  SplatRenderer,
  TSL,
  type AnySplatObject,
  type SplatModifier,
  type StoredSplats,
} from "@sparkjsdev/radix";
import {
  LodNodes,
  LodSelector,
  type LodInstance,
  type LodList,
} from "@sparkjsdev/radix/addons/spark-lod";
import { expect, vi } from "vitest";
import type { LodWorker } from "../../../../addons/spark-lod/workers.js";
import { rng, treeSource } from "../../../unit/addons/spark-lod/helpers.js";
import { onWebGPU, test } from "../../fixtures.js";
import { makeCamera, meanAbsDiff, presentXr } from "../../helpers.js";
import { indicesOf, referenceCut, show, sleep, wordsOf } from "./lod.js";

const COUNT = 60000;
const HEIGHT = 720;
const data = treeSource(COUNT, { seed: 3 });
const words = wordsOf(data);
const leaves = (() => {
  let count = 0;
  for (let node = 0; node < COUNT; node += 1) {
    count += (words[node * 5 + 3] & 0xffff) === 0 ? 1 : 0;
  }
  return count;
})();

const listOf = (object: AnySplatObject | undefined) =>
  indicesOf((object!.data as StoredSplats).indices!, object!.count);

test("a whole tree: the worker's cut is LodCut's, with a budget, foveation, an instance's matrix and detail", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6, debug: true });
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    expect(tree.count).toBe(COUNT);
    expect(Object.keys(tree.splats!.bundles)).toEqual(["extSplats"]);
    expect(tree.pager).toBeUndefined();

    const view = { camera, height: HEIGHT, minPixels: 6 };
    const plain = referenceCut(words, view);
    expect(plain.length).toBeGreaterThan(100);
    expect(plain.length).toBeLessThan(leaves);
    const [object] = (await selector.traverse(camera, [tree], {
      height: HEIGHT,
    }))!;
    expect(object!.count).toBe(plain.length);
    expect(await listOf(object)).toEqualValues(plain);
    expect(selector.stats()).toMatchObject({
      trees: 1,
      objects: 1,
      queued: 0,
      cuts: 1,
      selected: plain.length,
      bound: false,
    });

    const bound = referenceCut(words, { ...view, budget: 500 });
    expect(bound.length).toBeLessThanOrEqual(500);
    expect(bound.length).toBeGreaterThan(400);
    const [budgeted] = (await selector.traverse(camera, [tree], {
      height: HEIGHT,
      budget: 500,
    }))!;
    expect(await listOf(budgeted)).toEqualValues(bound);
    expect(selector.stats().bound).toBe(true);

    // Looking away, the foveation refines less
    camera.lookAt(30, 0, 20);
    const foveation = { coneFov0: 30, coneFov: 60, coneFoveate: 0.2 };
    const foveated = referenceCut(words, { ...view, foveation });
    expect(foveated.length).toBeLessThan(plain.length);
    const [away] = (await selector.traverse(camera, [tree], {
      height: HEIGHT,
      foveation,
    }))!;
    expect(await listOf(away)).toEqualValues(foveated);
    // An instance's own foveation is over the call's and the selector's
    const [own] = (await selector.traverse(camera, [{ tree, foveation }], {
      height: HEIGHT,
      foveation: { coneFoveate: 1 },
    }))!;
    expect(await listOf(own)).toEqualValues(foveated);
    own!.release!();
    camera.lookAt(0, 0, 0);
    // A field left undefined takes the selector's, and then the default
    const [unset] = (await selector.traverse(camera, [tree], {
      height: HEIGHT,
      foveation: { coneFov0: undefined, coneFoveate: undefined },
    }))!;
    expect(await listOf(unset)).toEqualValues(plain);
    unset!.release!();

    const matrixWorld = new THREE.Matrix4().compose(
      new THREE.Vector3(3, -1, 4),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.4)),
      new THREE.Vector3(2, 2, 2),
    );
    const instances = referenceCut(words, { ...view, matrixWorld, detail: 2 });
    expect(instances).not.toEqual(plain);
    const [moved] = (await selector.traverse(
      camera,
      [{ tree, matrixWorld, detail: 2 }],
      { height: HEIGHT },
    ))!;
    expect(await listOf(moved)).toEqualValues(instances);
    expect(moved!.matrixWorld).toBe(matrixWorld);

    // An orthographic camera has no distance to divide by
    const ortho = new THREE.OrthographicCamera(-8, 8, 4, -4, 0.1, 100);
    ortho.coordinateSystem = renderer.coordinateSystem;
    ortho.position.set(0, 0, 20);
    ortho.updateProjectionMatrix();
    const [flat] = (await selector.traverse(ortho, [tree], {
      height: HEIGHT,
      minPixels: 20,
    }))!;
    // Every node 20 pixels or less across, at 90 pixels per unit, under one that is larger
    const size = (node: number) =>
      LodNodes.expHalf()[words[node * 5 + 3] >>> 16] * (HEIGHT / 8);
    for (const node of await listOf(flat)) {
      expect(
        size(node) <= 20 || (words[node * 5 + 3] & 0xffff) === 0,
        `node ${node} of ${size(node)} pixels`,
      ).toBe(true);
    }
    expect(flat!.count).toBeGreaterThan(10);
    // Nor an eye that foveation could measure from: a turn asks for no cut,
    // and from nearer the cut is the same
    const seen = { height: HEIGHT, minPixels: 20 };
    ortho.rotateY(0.3);
    expect(selector.hasChanged(ortho, [tree], seen)).toBe(false);
    ortho.rotateY(-0.3);
    ortho.position.z = 6;
    expect(selector.hasChanged(ortho, [tree], seen)).toBe(true);
    const [nearer] = (await selector.traverse(ortho, [tree], seen))!;
    expect(await listOf(nearer)).toEqualValues(await listOf(flat));
    nearer!.release!();
    expect(flat!.count).toBeLessThan(leaves);
    for (const each of [object, budgeted, away, moved, flat]) {
      each!.release!();
    }
    expect(selector.stats().objects).toBe(0);
  } finally {
    selector.dispose();
  }
});

test("a cut down to the leaves draws what the leaves draw", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, debug: true });
  const camera = makeCamera(renderer, [0, 0, 14]);
  const sortMode = onWebGPU ? "gpu" : "cpu";
  const splats = new SplatRenderer({ renderer, sortMode, autoSort: false });
  const scene = new THREE.Scene().add(splats);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const objects = (await selector.traverse(camera, [tree], {
      minPixels: 1e-6,
      height: HEIGHT,
    }))!;
    expect(objects[0]!.count).toBe(leaves);
    const cut = await show(renderer, splats, camera, objects, scene);

    const list = SplatGenerator.indices(
      renderer,
      LodNodes.leaves(LodNodes.from(data)),
    );
    const direct = await show(
      renderer,
      splats,
      camera,
      [
        {
          generator: tree.generator!,
          data: { splats: tree.splats!, indices: list },
          count: leaves,
        },
      ],
      scene,
    );
    expect(cut.reduce((sum, value) => sum + value, 0)).toBeGreaterThan(10000);
    // Splats at one depth may blend in another order
    expect(meanAbsDiff(cut, direct)).toBeLessThan(0.2);
    list.dispose();
  } finally {
    splats.dispose();
    selector.dispose();
  }
});

test("instances: the result has the request's shape, and an instance's generator, params and make reach its object", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6, debug: true });
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const bare = selector.addTree({ lodNodes: LodNodes.from(data) });
    expect(bare.splats).toBeUndefined();
    expect(() => selector.traverse(camera, [bare])).toThrow(/needs a make/);

    const generator = SplatGenerator.forArrays(tree.splats!, {
      remap: "indices",
      modifiers: [(splat) => splat],
    });
    const far = new THREE.Matrix4().makeTranslation(0, 0, -60);
    const lists: LodList[] = [];
    const released: string[] = [];
    const made = {
      generator: tree.generator!,
      count: 0,
      release: () => released.push("made"),
    };
    const objects = (await selector.traverse(
      camera,
      {
        near: tree,
        far: { tree, matrixWorld: () => far, params: { maxShDegree: 1 } },
        own: { tree, generator, projectionData: "data" },
        custom: {
          tree: bare,
          make: (list: LodList) => {
            lists.push(list);
            return Object.assign(made, {
              data: { splats: tree.splats!, indices: list.indices },
              count: list.count,
            });
          },
        },
      },
      { height: HEIGHT },
    ))!;
    expect(Object.keys(objects)).toEqual(["near", "far", "own", "custom"]);
    expect(objects.near!.generator).toBe(tree.generator);
    expect(objects.far!.count).toBeLessThan(objects.near!.count);
    expect(objects.far!.params).toEqual({ maxShDegree: 1 });
    expect(objects.own!.generator).toBe(generator);
    expect(objects.own!.projectionData).toBe("data");
    expect(objects.own!.count).toBe(objects.near!.count);
    expect(objects.custom).toBe(made);
    expect(lists).toHaveLength(1);
    expect(lists[0].tree).toBe(bare);
    expect(lists[0].count).toBe(objects.near!.count);
    expect(lists[0].splats).toBeUndefined();

    // The selector's release is added to the object's own
    expect(selector.stats().objects).toBe(4);
    objects.custom!.release!();
    objects.custom!.release!();
    expect(released).toEqual(["made", "made"]);
    expect(selector.stats().objects).toBe(3);
    objects.near!.release!();
    objects.far!.release!();
    objects.own!.release!();
    expect(selector.stats().objects).toBe(0);

    // A make that throws rejects its call, which gets no object: the ones
    // made before it are released as the app made them, and the selector goes on
    released.length = 0;
    const thrown = selector.traverse(
      camera,
      {
        first: {
          tree: bare,
          make: (list: LodList) => ({
            generator: tree.generator!,
            data: { splats: tree.splats!, indices: list.indices },
            count: list.count,
            release: () => released.push("first"),
          }),
        },
        second: {
          tree: bare,
          make: () => {
            throw new Error("the app's make threw");
          },
        },
      },
      { height: HEIGHT },
    )!;
    await expect(thrown).rejects.toThrow("the app's make threw");
    expect(released).toEqual(["first"]);
    expect(selector.stats().objects).toBe(0);
    expect(selector.error).toBeUndefined();
    const [after] = (await selector.traverse(camera, [tree], {
      height: HEIGHT,
    }))!;
    expect(after!.count).toBe(objects.near!.count);
    after!.release!();

    // An object's own release that throws still gives its list back
    const [faulty] = (await selector.traverse(
      camera,
      [
        {
          tree: bare,
          make: (list: LodList) => ({
            generator: tree.generator!,
            data: { splats: tree.splats!, indices: list.indices },
            count: list.count,
            release: () => {
              throw new Error("the app's release threw");
            },
          }),
        },
      ],
      { height: HEIGHT },
    ))!;
    expect(selector.stats().objects).toBe(1);
    expect(() => faulty!.release!()).toThrow("the app's release threw");
    expect(selector.stats().objects).toBe(0);

    expect(() =>
      selector.traverse(camera, tree as unknown as [typeof tree]),
    ).toThrow(TypeError);
    expect(() =>
      selector.traverse(camera, [{} as unknown as typeof tree]),
    ).toThrow(/no tree of this selector/);
    expect((await selector.traverse(camera, []))!).toEqual([]);
  } finally {
    selector.dispose();
  }
});

test("an instance's modifiers draw, are one generator for the same functions, and ask for a cut when they change", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6, debug: true });
  const camera = makeCamera(renderer, [0, 0, 14]);
  const splats = new SplatRenderer({
    renderer,
    sortMode: onWebGPU ? "gpu" : "cpu",
    autoSort: false,
  });
  const scene = new THREE.Scene().add(splats);
  // Keeps one channel of the color
  const only =
    (r: number, g: number, b: number): SplatModifier =>
    (splat) => {
      const out = splat.toVar();
      out.get("rgb").assign(splat.get("rgb").mul(TSL.vec3(r, g, b)) as never);
      return out;
    };
  const [noRed, noBlue] = [only(0, 1, 1), only(1, 1, 0)];
  const channels = (pixels: Uint8Array) => {
    const sums = [0, 0, 0];
    pixels.forEach((value, i) => i % 4 < 3 && (sums[i % 4] += value));
    return sums;
  };
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const options = { height: HEIGHT };
    const draw = async (instances: LodInstance[]) => {
      expect(selector.isDirty(camera, instances, options)).toBe(true);
      const objects = (await selector.traverse(camera, instances, options))!;
      const pixels = await show(renderer, splats, camera, objects, scene);
      expect(selector.isDirty(camera, instances, options)).toBe(false);
      return { generator: objects[0]!.generator, sums: channels(pixels) };
    };

    const plain = await draw([{ tree }]);
    expect(Math.min(...plain.sums)).toBeGreaterThan(10000);
    expect(plain.generator).toBe(tree.generator);
    // No modifiers are none, however they are left out
    for (const modifiers of [undefined, []]) {
      expect(selector.isDirty(camera, [{ tree, modifiers }], options)).toBe(
        false,
      );
    }

    const one = await draw([{ tree, modifiers: [noRed] }]);
    expect(one.sums[0]).toBe(0);
    expect(Math.min(one.sums[1], one.sums[2])).toBeGreaterThan(10000);
    // The same function in a new array is no change
    expect(
      selector.isDirty(camera, [{ tree, modifiers: [noRed] }], options),
    ).toBe(false);

    // Both, in an array that is then changed in place
    const modifiers = [noRed, noBlue];
    const both = await draw([{ tree, modifiers }]);
    expect(both.sums[0]).toBe(0);
    expect(both.sums[2]).toBe(0);
    expect(both.sums[1]).toBeGreaterThan(10000);
    modifiers.reverse();
    expect(selector.isDirty(camera, [{ tree, modifiers }], options)).toBe(true);
    modifiers.pop();
    const last = await draw([{ tree, modifiers }]);
    expect(last.sums[2]).toBe(0);
    expect(last.sums[0]).toBeGreaterThan(10000);

    // The same functions share a generator, and none gives the tree's back
    expect((await draw([{ tree, modifiers: [noRed] }])).generator).toBe(
      one.generator,
    );
    expect((await draw([{ tree }])).generator).toBe(tree.generator);

    // They run after a generator of the instance's own, whose change asks for a cut too
    const generator = SplatGenerator.forArrays(tree.splats!, {
      remap: "indices",
      modifiers: [noBlue],
    });
    const own = await draw([{ tree, generator }]);
    expect(own.generator).toBe(generator);
    const after = await draw([{ tree, generator, modifiers: [noRed] }]);
    expect(after.sums[0] + after.sums[2]).toBe(0);
    expect(after.sums[1]).toBeGreaterThan(10000);

    // A make draws with a generator of its own: the types refuse another, and so does the call
    const make = () => ({ generator: tree.generator!, count: 0 });
    // @ts-expect-error modifiers beside a make
    const modified: LodInstance = { tree, make, modifiers: [noRed] };
    // @ts-expect-error a generator beside a make
    const generated: LodInstance = { tree, make, generator };
    for (const instance of [modified, generated]) {
      expect(() => selector.traverse(camera, [instance], options)).toThrow(
        "an instance with a make",
      );
    }
  } finally {
    splats.dispose();
    selector.dispose();
  }
});

test("a selector's budget is the device's unless it is given one, and Infinity is no limit", async ({
  renderer,
}) => {
  // The tests run on a desktop
  expect(LodSelector.deviceBudget()).toBe(2_500_000);
  const selector = new LodSelector({ renderer, minPixels: 1e-6 });
  const unlimited = new LodSelector({ renderer, budget: Infinity });
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    expect(selector.budget).toBe(2_500_000);
    expect(unlimited.budget).toBe(Infinity);
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const cut = async () => {
      const [object] = (await selector.traverse(camera, [tree], {
        queue: true,
      }))!;
      object!.release!();
      return object!.count;
    };
    // The members are read at every call
    const whole = await cut();
    expect(selector.stats().bound).toBe(false);
    selector.budget = whole - 1;
    expect(await cut()).toBeLessThan(whole);
    expect(selector.stats().bound).toBe(true);
  } finally {
    selector.dispose();
    unlimited.dispose();
  }
});

test("the queue: one request per key unless a call asks to queue, and replies in the order of the requests", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, debug: true });
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const order: string[] = [];
    const note = (name: string) => () => order.push(name);
    const first = selector.traverse(camera, [tree]);
    expect(first).toBeInstanceOf(Promise);
    expect(selector.isBusy()).toBe(true);
    expect(selector.isBusy("map")).toBe(false);
    expect(selector.isDirty(camera, [tree])).toBe(false);
    expect(selector.traverse(camera, [tree])).toBeUndefined();

    const map = selector.traverse(camera, [tree], { key: "map" });
    expect(map).toBeInstanceOf(Promise);
    expect(selector.traverse(camera, [tree], { key: "map" })).toBeUndefined();
    // A queued request reads its own snapshot of the camera
    camera.position.set(0, 0, 60);
    const queued = selector.traverse(camera, [tree], { queue: true });
    camera.position.set(0, 0, 20);
    const again = selector.traverse(camera, [tree], { queue: true });
    expect(selector.stats().queued).toBe(4);

    const results = await Promise.all([
      first!.then((objects) => (note("first")(), objects)),
      map!.then((objects) => (note("map")(), objects)),
      queued!.then((objects) => (note("queued")(), objects)),
      again!.then((objects) => (note("again")(), objects)),
    ]);
    expect(order).toEqual(["first", "map", "queued", "again"]);
    expect(results[2][0]!.count).toBeLessThan(results[0][0]!.count);
    expect(results[3][0]!.count).toBe(results[0][0]!.count);
    expect(selector.isBusy()).toBe(false);
    expect(selector.stats()).toMatchObject({ queued: 0, cuts: 4, objects: 4 });
    results.flat().forEach((object) => object!.release!());
  } finally {
    selector.dispose();
  }
});

test("the camera read: in an XR session the middle of the eyes, under the rig three placed them in, with the first eye's lens and viewport", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6, debug: true });
  const rig = new THREE.Group();
  rig.position.set(4, 1, 14);
  rig.rotation.y = 0.5;
  // Eyes far enough apart that a cut from one is not the cut from between them
  const eyeAt = (x: number) => {
    const eye = makeCamera(renderer, [x, 1.6, 0], 0.9);
    eye.fov = 95;
    eye.updateProjectionMatrix();
    eye.rotation.x = -0.1;
    eye.updateMatrix();
    return eye;
  };
  const eyes = [-1.5, 1.5].map((x) =>
    Object.assign(eyeAt(x), { viewport: new THREE.Vector4(0, 0, 900, 1000) }),
  );
  rig.updateMatrixWorld();
  const under = (eye: THREE.Camera) =>
    rig.matrixWorld.clone().multiply(eye.matrix);
  let session: ReturnType<typeof presentXr> | undefined;
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const cutFrom = async (camera: THREE.Camera, height?: number) => {
      const [object] = (await selector.traverse(camera, [tree], {
        height,
        queue: true,
      }))!;
      const list = await listOf(object);
      object!.release!();
      return list;
    };
    // The cut of a plain camera with the eyes' lens, where a matrix puts it
    const cutAt = (matrixWorld: THREE.Matrix4) => {
      const plain = eyeAt(0);
      matrixWorld.decompose(plain.position, plain.quaternion, plain.scale);
      return cutFrom(plain, 1000);
    };
    const head = under(eyeAt(0));
    const expected = await cutAt(head);
    expect(expected.length).toBeGreaterThan(100);
    expect(await cutAt(under(eyes[0])), "from the first eye").not.toEqual(
      expected,
    );
    expect(await cutAt(eyeAt(0).matrix), "without the rig").not.toEqual(
      expected,
    );

    session = presentXr(renderer, rig, eyes);
    const { headset } = session;
    const instances = eyes.map((eye) => eye.matrixWorld.clone());
    expect(await cutFrom(headset)).toEqualValues(expected);
    expect(eyes.every((eye, v) => eye.matrixWorld.equals(instances[v]))).toBe(
      true,
    );

    // The app's camera under the rig, which three gives the session's pose and lens
    const camera = makeCamera(renderer);
    rig.add(camera);
    camera.projectionMatrix.copy(headset.projectionMatrix);
    expect(await cutFrom(camera)).toEqualValues(expected);

    // A camera with another lens is a view of the app's own, drawn into a target
    const other = makeCamera(renderer, [0, 0, 20]);
    const own = await cutFrom(other, HEIGHT);
    session.end();
    expect(await cutFrom(other, HEIGHT)).toEqualValues(own);

    // Outside a session an ArrayCamera is read where the app put it, with its
    // first camera's lens and the drawing buffer's height
    const stereo = new THREE.ArrayCamera(eyes);
    head.decompose(stereo.position, stereo.quaternion, stereo.scale);
    const plain = eyeAt(0);
    head.decompose(plain.position, plain.quaternion, plain.scale);
    const drawn = renderer.getDrawingBufferSize(new THREE.Vector2()).y;
    expect(await cutFrom(stereo)).toEqualValues(await cutFrom(plain, drawn));
  } finally {
    session?.end();
    selector.dispose();
  }
});

test("isDirty with shownBy in an XR session waits for the view of three's camera, which the renderer is drawn from", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6 });
  const splats = new SplatRenderer({
    renderer,
    sortMode: "cpu",
    autoSort: false,
  });
  const rig = new THREE.Group();
  rig.position.set(0, 0, 20);
  const eyes = [-0.03, 0.03].map((x) =>
    Object.assign(makeCamera(renderer, [x, 0, 0]), {
      viewport: new THREE.Vector4(0, 0, 900, 1000),
    }),
  );
  const session = presentXr(renderer, rig, eyes);
  const { headset } = session;
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    // The app's camera under the rig, with the session's lens, as three leaves it
    const camera = makeCamera(renderer);
    rig.add(camera);
    camera.projectionMatrix.copy(headset.projectionMatrix);
    const shown = { shownBy: splats };
    const objects = (await selector.traverse(camera, [tree], shown))!;
    splats.collection = new SplatCollection(objects as AnySplatObject[]);
    rig.position.x += 2;
    session.place();
    expect(selector.hasChanged(camera, [tree], shown)).toBe(true);
    // The cut is not shown until an order of three's camera draws it
    expect(selector.isDirty(camera, [tree], shown)).toBe(false);
    const view = splats.viewFor(headset);
    view.apply(await view.sort(headset));
    // The app's camera has no view of its own in a session
    expect(splats.views.get(camera)).toBeUndefined();
    expect(selector.isDirty(camera, [tree], shown)).toBe(true);
    expect(selector.isDirty(headset, [tree], shown)).toBe(true);
  } finally {
    session.end();
    splats.dispose();
    selector.dispose();
  }
});

test("hasChanged compares a request with the key's latest, and isDirty waits for the CPU sort to show a cut", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6, debug: true });
  const camera = makeCamera(renderer, [0, 0, 20]);
  const splats = new SplatRenderer({
    renderer,
    sortMode: "cpu",
    autoSort: false,
  });
  const scene = new THREE.Scene().add(splats);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const matrixWorld = new THREE.Matrix4();
    const instances = [{ tree, matrixWorld }];
    const options = { height: HEIGHT };
    expect(selector.hasChanged(camera, instances, options)).toBe(true);
    expect(selector.isStale()).toBe(false);
    expect(selector.isDirty(camera, instances, options)).toBe(true);

    const objects = (await selector.traverse(camera, instances, options))!;
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    expect(selector.isDirty(camera, instances, options)).toBe(false);
    // Another key has made no request
    expect(selector.hasChanged(camera, instances, { ...options, key: 1 })).toBe(
      true,
    );

    const changes: [string, () => void, () => void][] = [
      [
        "a move",
        () => (camera.position.x = 0.5),
        () => (camera.position.x = 0),
      ],
      ["a turn", () => camera.rotateY(0.2), () => camera.rotateY(-0.2)],
      [
        "a lens",
        () => ((camera.fov = 40), camera.updateProjectionMatrix()),
        () => ((camera.fov = 60), camera.updateProjectionMatrix()),
      ],
      [
        "an instance's matrix",
        () => matrixWorld.makeTranslation(1, 0, 0),
        () => matrixWorld.identity(),
      ],
    ];
    for (const [name, change, undo] of changes) {
      change();
      expect(selector.hasChanged(camera, instances, options), name).toBe(true);
      undo();
      expect(selector.hasChanged(camera, instances, options), name).toBe(false);
    }
    // Spark's thresholds by default: a millimeter, and with foveation a turn
    // of about half a degree
    expect(selector.change).toEqual({ distance: 1e-3, angle: 0.009 });
    camera.position.x = 5e-4;
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    camera.position.x = 2e-3;
    expect(selector.hasChanged(camera, instances, options)).toBe(true);
    camera.position.x = 0;
    camera.rotateY(0.005);
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    camera.rotateY(0.005);
    expect(selector.hasChanged(camera, instances, options)).toBe(true);
    camera.rotateY(-0.01);
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    // They are the selector's, read at every call
    selector.change.distance = 0.5;
    camera.position.x = 0.4;
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    selector.change.distance = 1e-3;
    expect(selector.hasChanged(camera, instances, options)).toBe(true);
    camera.position.x = 0;
    // A lens that differs by rounding alone is the same lens
    const lens = camera.projectionMatrix.elements;
    lens[5] *= 1 + 1e-7;
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    lens[5] *= 1 + 1e-4;
    expect(selector.hasChanged(camera, instances, options)).toBe(true);
    camera.updateProjectionMatrix();
    expect(selector.hasChanged(camera, instances, options)).toBe(false);
    for (const [name, other, list] of [
      ["the height", { height: 360 }, instances],
      ["the budget", { ...options, budget: 1000 }, instances],
      ["minPixels", { ...options, minPixels: 2 }, instances],
      ["the weight", { ...options, weight: 2 }, instances],
      ["the foveation", { ...options, foveation: { coneFov: 180 } }, instances],
      ["a detail", options, [{ tree, matrixWorld, detail: 2 }]],
      ["the instances", options, [...instances, tree]],
      ["the shape", options, { tree: instances[0] }],
    ] as const) {
      expect(selector.hasChanged(camera, list, other), name).toBe(true);
    }

    // A setting that is no number, as a budget read from a bad query, is
    // like itself: it does not ask for a cut at every frame
    const bad = { ...options, key: "bad", budget: Number("many") };
    (await selector.traverse(camera, instances, bad))![0]!.release!();
    expect(selector.hasChanged(camera, instances, bad)).toBe(false);
    expect(selector.hasChanged(camera, instances, { ...bad, budget: 5 })).toBe(
      true,
    );

    // Without foveation a cut does not depend on the view direction
    const flat = { ...options, key: "flat", foveation: { coneFoveate: 1 } };
    (await selector.traverse(camera, instances, flat))![0]!.release!();
    camera.rotateY(0.2);
    expect(selector.hasChanged(camera, instances, flat)).toBe(false);
    expect(selector.hasChanged(camera, instances, options)).toBe(true);
    camera.rotateY(-0.2);

    // A half turn counts from any direction: rounding may leave the dot of
    // the two directions just below -1
    const turns = { ...options, key: "turns" };
    const random = rng(9);
    const facing = camera.quaternion.clone();
    for (let i = 0; i < 40; i += 1) {
      camera.rotation.set(random() * 6 - 3, random() * 6 - 3, 0);
      (await selector.traverse(camera, instances, turns))![0]!.release!();
      expect(selector.hasChanged(camera, instances, turns)).toBe(false);
      camera.rotateY(Math.PI);
      expect(selector.hasChanged(camera, instances, turns), `turn ${i}`).toBe(
        true,
      );
    }
    camera.quaternion.copy(facing);

    // With the CPU sort a cut is shown once an order of its objects is
    // applied. Only objects in the view's collection are waited for: one the
    // app keeps out of it stops nothing.
    const shown = { ...options, shownBy: splats };
    camera.position.x = 2;
    expect(selector.isDirty(camera, instances, shown)).toBe(true);
    splats.collection = new SplatCollection(objects as AnySplatObject[]);
    expect(selector.isDirty(camera, instances, shown)).toBe(false);
    expect(selector.isDirty(camera, instances, options)).toBe(true);
    await show(renderer, splats, camera, objects, scene);
    expect(selector.isDirty(camera, instances, shown)).toBe(true);
    expect(
      selector.isDirty(camera, instances, {
        ...options,
        shownBy: splats.viewFor(camera),
      }),
    ).toBe(true);

    const next = (await selector.traverse(camera, instances, options))!;
    camera.position.x = 4;
    expect(selector.isDirty(camera, instances, shown)).toBe(true);
    // A collection that also holds other objects shows the cut as well
    splats.collection = new SplatCollection([
      ...next,
      ...objects,
    ] as AnySplatObject[]);
    expect(selector.isDirty(camera, instances, shown)).toBe(false);
    const view = splats.viewFor(camera);
    view.apply(await view.sort(camera));
    expect(selector.isDirty(camera, instances, shown)).toBe(true);
    // A cut whose objects are released is not waited for
    const last = (await selector.traverse(camera, instances, options))!;
    camera.position.x = 6;
    splats.collection = new SplatCollection(last as AnySplatObject[]);
    expect(selector.isDirty(camera, instances, shown)).toBe(false);
    last[0]!.release!();
    expect(selector.isDirty(camera, instances, shown)).toBe(true);

    // A view of its own is waited for the same way. Once it is disposed it
    // draws nothing more, so nothing is waited for of it.
    const fresh = (await selector.traverse(camera, instances, options))!;
    camera.position.x = 7;
    const aside = splats.viewFor("aside", {
      collection: new SplatCollection(fresh as AnySplatObject[]),
    });
    const through = { ...options, shownBy: aside };
    expect(selector.isDirty(camera, instances, through)).toBe(false);
    aside.dispose();
    expect(selector.isDirty(camera, instances, through)).toBe(true);

    // The GPU sort draws a collection at once
    if (onWebGPU) {
      splats.sortMode = "gpu";
      (await selector.traverse(camera, instances, options))!;
      camera.position.x = 8;
      expect(selector.isDirty(camera, instances, shown)).toBe(true);
    }
  } finally {
    splats.dispose();
    selector.dispose();
  }
});

test("isSettled and settled: a view is at rest once a cut of it is shown, nothing changed since and nothing is on its way", async ({
  renderer,
}) => {
  const selector = new LodSelector({ renderer, minPixels: 6 });
  const camera = makeCamera(renderer, [0, 0, 20]);
  const splats = new SplatRenderer({
    renderer,
    sortMode: "cpu",
    autoSort: false,
  });
  const scene = new THREE.Scene().add(splats);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    expect(tree.ready).toBe(true);
    const instances = [tree];
    const options = { height: HEIGHT, shownBy: splats };
    // Not before the key has made a request
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    let rested = 0;
    const count = () => (rested += 1);
    const first = selector.settled(camera, instances, options).then(count);
    const objects = (await selector.traverse(camera, instances, options))!;
    // The cut landed, and its object has not reached the view's collection.
    // With no view to ask about, a cut that landed is at rest.
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    expect(selector.isSettled(camera, instances, { height: HEIGHT })).toBe(
      true,
    );
    // In the collection, it is waited for until an order draws it
    splats.collection = new SplatCollection(objects as AnySplatObject[]);
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    await show(renderer, splats, camera, objects, scene);
    await sleep(5);
    // An order that is applied tells the selector nothing: isDirty looks
    expect(rested).toBe(0);
    expect(selector.isDirty(camera, instances, options)).toBe(false);
    await first;
    expect(rested).toBe(1);
    expect(selector.isSettled(camera, instances, options)).toBe(true);

    // The camera moves: not at rest until a cut from there has taken the
    // place of the last one, whose object is released
    camera.position.x = 3;
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    const second = selector.settled(camera, instances, options).then(count);
    const next = (await selector.traverse(camera, instances, options))!;
    expect(selector.stats().objects).toBe(2);
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    await show(renderer, splats, camera, next, scene);
    expect(selector.stats().objects).toBe(1);
    expect(selector.isDirty(camera, instances, options)).toBe(false);
    await second;
    expect(rested).toBe(2);
    // An object kept out of the collection is one more to come or to go
    const aside = (await selector.traverse(camera, instances, options))!;
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    aside[0]!.release!();
    expect(selector.isSettled(camera, instances, options)).toBe(true);
    // Another key has cut nothing
    expect(selector.isSettled(camera, instances, { ...options, key: 1 })).toBe(
      false,
    );

    // Instances that cannot be read, as another selector's tree, end their
    // wait with why once a cut of the key lands, and stop nothing
    const elsewhere = new LodSelector({ renderer });
    try {
      const theirs = elsewhere.addTree({ lodNodes: LodNodes.from(data) });
      const later = { height: HEIGHT, key: "later" };
      const lost = selector.settled(camera, [theirs], later).then(
        () => undefined,
        (error: Error) => error,
      );
      const [cut] = (await selector.traverse(camera, instances, later))!;
      cut!.release!();
      expect((await lost)?.message).toContain("no tree of this selector");
      expect(selector.error).toBeUndefined();
      // Read at the call, they reject it
      await expect(selector.settled(camera, [theirs], later)).rejects.toThrow(
        "no tree of this selector",
      );
    } finally {
      elsewhere.dispose();
    }

    // A signal stops the wait, and so does the end of the selector
    camera.position.x = 5;
    const controller = new AbortController();
    const stopped = selector.settled(camera, instances, {
      ...options,
      signal: controller.signal,
    });
    controller.abort(new Error("enough"));
    await expect(stopped).rejects.toThrow("enough");
    const waiting = selector.settled(camera, instances, options);
    selector.dispose();
    await expect(waiting).rejects.toThrow("disposed");
    expect(selector.isSettled(camera, instances, options)).toBe(false);
    // A call after the end rejects as well, where traverse throws
    await expect(selector.settled(camera, instances)).rejects.toThrow(
      "disposed",
    );
  } finally {
    splats.dispose();
    selector.dispose();
  }
});

test("an object dropped without its release is released when it is collected, with one warning", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const selector = new LodSelector({ renderer, minPixels: 6 });
  // What the selector's registry of dropped objects calls with an object's id
  const internals = selector as unknown as {
    entries: Map<number, { object: WeakRef<AnySplatObject> }>;
    collected(id: number): void;
  };
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const cut = async () =>
      (await selector.traverse(camera, [tree], { queue: true }))![0]!;
    // Two objects that the app drops, and one that it keeps
    const dropped = [await cut(), await cut()];
    const kept = await cut();
    expect(selector.stats().objects).toBe(3);
    const ids = [...internals.entries]
      .filter(([, entry]) => dropped.includes(entry.object.deref()!))
      .map(([id]) => id);
    expect(ids).toHaveLength(2);

    ids.forEach((id) => internals.collected(id));
    expect(selector.stats().objects).toBe(1);
    expect(await listOf(kept)).toHaveLength(kept.count);
    // Once, however many objects were dropped
    const warnings = warned.mock.calls
      .map(([text]) => String(text))
      .filter((text) => text.startsWith("LodSelector:"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("dropped without its release");
    // An object that was released is not released again when it is collected
    ids.forEach((id) => internals.collected(id));
    kept.release!();
    expect(selector.stats().objects).toBe(0);
  } finally {
    warned.mockRestore();
    selector.dispose();
  }
});

test("a released object's index list is empty: drawn again, the object fails at its bind, and the renderer warns once", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // The renderer's warning is made once for the page
  (SplatRenderer as unknown as { warnedReleased: boolean }).warnedReleased =
    false;
  const selector = new LodSelector({ renderer, minPixels: 6 });
  const camera = makeCamera(renderer, [0, 0, 20]);
  const sortMode = onWebGPU ? "gpu" : "cpu";
  const splats = new SplatRenderer({ renderer, sortMode, autoSort: false });
  const scene = new THREE.Scene().add(splats);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const cut = async () =>
      (await selector.traverse(camera, [tree], { queue: true }))![0]!;
    const first = await cut();
    const { indices } = first.data as StoredSplats;
    await show(renderer, splats, camera, [first], scene);
    // The next cut takes its place, so the renderer releases it
    const second = await cut();
    await show(renderer, splats, camera, [second], scene);
    expect(selector.stats().objects).toBe(1);
    // Its list went back to the selector without the object's arrays, which
    // hold nothing: the next cut's list is written into textures of its own
    expect(indices!.capacity).toBe(0);
    expect(Object.keys(indices!.bundles)).toEqual([]);
    const third = await cut();
    expect(await listOf(third)).toEqualValues(await listOf(second));
    expect(warned).not.toHaveBeenCalled();

    // Put back in a collection, the released object draws no other cut's
    // list: its bind fails, and the renderer says what happened
    await expect(
      show(renderer, splats, camera, [first], scene),
    ).rejects.toThrow("Bundle indices not in these GpuArrays");
    await expect(
      show(renderer, splats, camera, [first, third], scene),
    ).rejects.toThrow("Bundle indices");
    const warnings = warned.mock.calls.map(([text]) => String(text));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("in a collection again after its release");
    await show(renderer, splats, camera, [third], scene);
  } finally {
    warned.mockRestore();
    splats.dispose();
    selector.dispose();
  }
});

test("a view that is removed after each use leaves nothing behind, so its keys are not counted", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const selector = new LodSelector({ renderer, minPixels: 40, debug: true });
  const camera = makeCamera(renderer, [0, 0, 20]);
  const internals = selector as unknown as {
    keys: Map<unknown, { index: number }>;
  };
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const kept = { key: "kept" };
    const [mine] = (await selector.traverse(camera, [tree], kept))!;
    for (let i = 0; i < 40; i += 1) {
      const key = {};
      const [object] = (await selector.traverse(camera, [tree], { key }))!;
      expect(internals.keys.get(key)!.index).toBe(1);
      selector.removeView(key);
      // What it returned is drawable until its release
      expect(object!.count).toBeGreaterThan(0);
      object!.release!();
    }
    expect(internals.keys.size).toBe(1);
    expect(warned).not.toHaveBeenCalled();

    // Its requests, the one with the worker and the one behind it, draw
    // nothing. Those of other views land.
    const queued = { queue: true } as const;
    const gone = [1, 2].map(() =>
      selector.traverse(camera, [tree], { key: "gone", ...queued }),
    );
    const other = selector.traverse(camera, [tree], { ...kept, ...queued });
    selector.removeView("gone");
    expect(selector.isBusy("gone")).toBe(false);
    expect(await Promise.all(gone)).toEqual([[undefined], [undefined]]);
    const [landed] = await other;
    expect(landed!.count).toBe(mine!.count);
    expect(selector.stats()).toMatchObject({ objects: 2, queued: 0 });

    // A key that is used again starts anew
    expect(selector.isDirty(camera, [tree], { key: "gone" })).toBe(true);
    const [again] = (await selector.traverse(camera, [tree], {
      key: "gone",
    }))!;
    expect(again!.count).toBe(mine!.count);
    // The default key, a key that was never used, and a wait for the view
    selector.removeView();
    const wait = selector.settled(camera, [tree], { key: "later" });
    selector.removeView("later");
    await expect(wait).rejects.toThrow("the view was removed");
    [mine, landed, again].forEach((object) => object!.release!());
  } finally {
    warned.mockRestore();
    selector.dispose();
  }
  selector.removeView("kept");
});

test("a selector warns once when more than 32 keys have made requests", async ({
  renderer,
}) => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const warnings = () =>
    warned.mock.calls
      .map(([text]) => String(text))
      .filter((text) => text.startsWith("LodSelector:"));
  const selector = new LodSelector({ renderer, minPixels: 40 });
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    const cut = async (key: unknown) =>
      (await selector.traverse(camera, [tree], { key, queue: true }))![0]!
        .release!();
    // 32 viewpoints, each cut again and again, are a page's own business
    for (let round = 0; round < 2; round += 1) {
      for (let key = 0; key < 32; key += 1) {
        await cut(key);
      }
    }
    expect(warnings()).toEqual([]);
    // A key made anew for each call is kept for the selector's life
    await cut({});
    await cut({});
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("33 keys have made requests");
    expect(warnings()[0]).toContain("removeView");
  } finally {
    warned.mockRestore();
    selector.dispose();
  }
});

test("remove and dispose: objects stay drawable, requests in flight draw nothing and later calls throw", async ({
  renderer,
}) => {
  const errors: Error[] = [];
  const selector = new LodSelector({
    renderer,
    minPixels: 6,
    debug: true,
    onError: (error) => errors.push(error),
  });
  const camera = makeCamera(renderer, [0, 0, 20]);
  const tree = selector.addTree({
    splats: data.clone(),
    lodNodes: LodNodes.from(data),
  });
  const other = selector.addTree({
    splats: data.clone(),
    lodNodes: LodNodes.from(data),
  });
  const nodes = LodNodes.from(data);
  selector.addTree({ lodNodes: nodes });
  expect(() => selector.addTree({ lodNodes: nodes })).toThrow(/is empty/);

  const [kept, removed] = (await selector.traverse(camera, [tree, other]))!;
  // A request made before the removal, answered after it, draws nothing of the tree
  const flying = selector.traverse(camera, [tree, other], { queue: true })!;
  other.remove();
  other.remove();
  expect(other.removed).toBe(true);
  expect(selector.stats().trees).toBe(2);
  const [still, gone] = await flying;
  expect(still!.count).toBe(kept!.count);
  expect(gone).toBeUndefined();
  // Kept to the end, so that it is not collected and released on the way
  const later = (await selector.traverse(camera, [tree, other]))!;
  expect(later[1]).toBeUndefined();
  // The removed tree's object still reads its arrays
  const list = await listOf(removed);
  expect(list).toHaveLength(removed!.count);
  expect((removed!.data as StoredSplats).splats.count).toBe(COUNT);
  removed!.release!();

  // Requests in flight at dispose resolve in their shape, with nothing to draw
  const pending = selector.traverse(camera, [tree], { queue: true })!;
  const waiting = selector.traverse(camera, { only: tree }, { queue: true })!;
  selector.dispose();
  selector.dispose();
  expect(await pending).toEqual([undefined]);
  expect(await waiting).toEqual({ only: undefined });
  // And so does every call after it: a loop goes on, with nothing to draw
  expect(selector.traverse(camera, [tree])).toBeUndefined();
  expect(await selector.traverse(camera, [tree], { queue: true })).toEqual([
    undefined,
  ]);
  expect(
    await selector.traverse(camera, { only: tree }, { queue: true }),
  ).toEqual({ only: undefined });
  expect(() => selector.addTree({ lodNodes: LodNodes.from(data) })).toThrow(
    /disposed/,
  );
  expect(() => selector.preload()).toThrow(/disposed/);
  expect(selector.isDirty(camera, [tree])).toBe(false);
  expect(tree.removed).toBe(true);
  // Objects outlive the selector
  expect(await listOf(kept)).toHaveLength(kept!.count);
  kept!.release!();
  still!.release!();
  expect(selector.stats().objects).toBe(1);
  later[0]!.release!();
  expect(selector.stats().objects).toBe(0);
  expect(errors).toEqual([]);
});

test("a selector that stops on an error resolves its requests with nothing to draw and reports once, and callbacks that throw stop nothing", async ({
  renderer,
}) => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const errors: Error[] = [];
  const selector = new LodSelector({
    renderer,
    minPixels: 6,
    onError: (error) => {
      errors.push(error);
      throw new Error("the app's onError threw");
    },
  });
  const camera = makeCamera(renderer, [0, 0, 20]);
  try {
    const tree = selector.addTree({
      splats: data.clone(),
      lodNodes: LodNodes.from(data),
    });
    (await selector.traverse(camera, [tree]))![0]!.release!();
    // One request with the worker, one behind it, and a view waited for
    const pending = selector.traverse(camera, [tree], { queue: true })!;
    const waiting = selector.traverse(camera, { only: tree }, { queue: true })!;
    const resting = selector.settled(camera, [tree]).then(
      () => undefined,
      (error: Error) => error,
    );
    (selector as unknown as { worker: LodWorker }).worker.terminate(
      new Error("the worker is gone"),
    );
    // The loop's requests end as at a dispose, in their shape, so it needs no catch
    expect(await pending).toEqual([undefined]);
    expect(await waiting).toEqual({ only: undefined });
    // The error is the selector's, told once, and what a wait for a view rejects with
    const [first] = errors;
    expect(errors).toHaveLength(1);
    expect(first.message).toBe("the worker is gone");
    expect(selector.error).toBe(first);
    expect(await resting).toBe(first);
    expect(selector.isDirty(camera, [tree])).toBe(false);
    // A call after the stop draws nothing, and a tree cannot be added
    expect(selector.traverse(camera, [tree])).toBeUndefined();
    expect(await selector.traverse(camera, [tree], { queue: true })).toEqual([
      undefined,
    ]);
    expect(() => selector.addTree({ lodNodes: LodNodes.from(data) })).toThrow(
      "the selector stopped: the worker is gone",
    );
    expect(logged.mock.calls.map(([text]) => text)).toEqual([
      "LodSelector: onError threw:",
    ]);
  } finally {
    logged.mockRestore();
    selector.dispose();
  }
});
