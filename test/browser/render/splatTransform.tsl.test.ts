import * as THREE from "three";
import {
  GpuArrays,
  SplatMath,
  TSL,
  type ExtSplat,
  type ProjectionMethod,
  type SplatNode,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { isUniformScale } from "../../../src/render/splatTransform.tsl.js";
import { onWebGPU, test } from "../fixtures.js";
import {
  H,
  W,
  collectionOf,
  differ,
  drawWith,
  makeCamera,
  makeSplats,
  pixelAt,
  projectionOf,
  randomSplats,
  splat,
  splatData,
  tint,
} from "../helpers.js";

const { vec3 } = TSL;

const sortMode = onWebGPU ? "gpu" : "cpu";
const scene = randomSplats(600, 21);

let camera: THREE.PerspectiveCamera;
let arrays: GpuArrays;
test.beforeAll(({ renderer }) => {
  camera = makeCamera(renderer);
  arrays = GpuArrays.fromData(renderer, splatData(scene));
});
test.afterAll(() => arrays.dispose());

// In float64, through the covariance so that any matrix works
function transformed(s: ExtSplat, m: THREE.Matrix4): ExtSplat {
  const out: ExtSplat = {
    ...s,
    center: new THREE.Vector3(s.center.x, s.center.y, s.center.z).applyMatrix4(
      m,
    ),
  };
  const cov = SplatMath.covFromScaleQuat(s.scales, s.quaternion, {
    xx: 0,
    yy: 0,
    zz: 0,
    xy: 0,
    xz: 0,
    yz: 0,
  });
  const S = new THREE.Matrix3().set(
    cov.xx,
    cov.xy,
    cov.xz,
    cov.xy,
    cov.yy,
    cov.yz,
    cov.xz,
    cov.yz,
    cov.zz,
  );
  const M = new THREE.Matrix3().setFromMatrix4(m);
  const e = M.clone().multiply(S).multiply(M.clone().transpose()).elements;
  const { values, basis } = SplatMath.symEigens({
    xx: e[0],
    yy: e[4],
    zz: e[8],
    xy: e[3],
    xz: e[6],
    yz: e[7],
  });
  out.scales = {
    x: Math.sqrt(Math.max(values.x, 0)),
    y: Math.sqrt(Math.max(values.y, 0)),
    z: Math.sqrt(Math.max(values.z, 0)),
  };
  out.quaternion = SplatMath.basisToQuat(basis, { x: 0, y: 0, z: 0, w: 1 });
  return out;
}

test("isUniformScale: rotations times a uniform scale pass; shear, non-uniform scale and mirrors fail", () => {
  const q = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 2, 3).normalize(),
    0.8,
  );
  const uniform = new THREE.Matrix4().compose(
    new THREE.Vector3(1, -2, 3),
    q,
    new THREE.Vector3(2.5, 2.5, 2.5),
  );
  const products = new THREE.Matrix4()
    .makeRotationY(0.3)
    .multiply(uniform)
    .multiply(
      new THREE.Matrix4()
        .makeRotationX(-1.1)
        .scale(new THREE.Vector3(0.4, 0.4, 0.4)),
    );
  const passes = [new THREE.Matrix4(), uniform, products];
  const fails = [
    new THREE.Matrix4().compose(
      new THREE.Vector3(),
      q,
      new THREE.Vector3(1, 2, 1),
    ),
    new THREE.Matrix4().makeShear(0.2, 0, 0, 0, 0, 0),
    new THREE.Matrix4().makeScale(-1, 1, 1),
    new THREE.Matrix4().makeScale(0, 0, 0),
  ];
  expect(passes.map((m) => isUniformScale(m))).toEqual([true, true, true]);
  expect(fails.map((m) => isUniformScale(m))).toEqual([
    false,
    false,
    false,
    false,
  ]);
});

test("transforms: an object's matrix equals the splats pre-transformed by it (uniform, non-uniform, mirrored), every method", async ({
  renderer,
}) => {
  const q = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0.3, 1, 0.2).normalize(),
    0.6,
  );
  const matrices: [string, THREE.Matrix4][] = [
    [
      "uniform",
      new THREE.Matrix4().compose(
        new THREE.Vector3(0.2, -0.1, -1),
        q,
        new THREE.Vector3(1.4, 1.4, 1.4),
      ),
    ],
    [
      "non-uniform",
      new THREE.Matrix4().compose(
        new THREE.Vector3(0.1, 0.2, -0.5),
        q,
        new THREE.Vector3(1, 1.8, 0.6),
      ),
    ],
    [
      "mirrored",
      new THREE.Matrix4()
        .makeScale(-1, 1, 1)
        .premultiply(new THREE.Matrix4().makeRotationY(0.2))
        .setPosition(0, 0.1, -0.3),
    ],
  ];
  for (const [name, m] of matrices) {
    const pre = GpuArrays.fromData(
      renderer,
      splatData(scene.map((s) => transformed(s, m))),
    );
    try {
      for (const method of [
        "ewa",
        "3dgut",
        "htgs",
        "raygs",
      ] as ProjectionMethod[]) {
        const a = await projectionOf(
          renderer,
          [camera],
          collectionOf([arrays, m]),
          { method },
        );
        const b = await projectionOf(renderer, [camera], collectionOf(pre), {
          method,
        });
        expect(differ(method, a, b), `${name} ${method}`).toBeUndefined();
      }
    } finally {
      pre.dispose();
    }
  }
});

test("modifier space: an identity modifier in each space projects like none; a world height modifier colors objects by world height", async ({
  renderer,
}) => {
  const frame = new THREE.Matrix4().compose(
    new THREE.Vector3(1, 2, -3),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.5, 0.2)),
    new THREE.Vector3(2, 2, 2),
  );
  const m = new THREE.Matrix4().makeRotationX(0.2).setPosition(0.1, 0, 0);
  for (const method of ["ewa", "3dgut"] as ProjectionMethod[]) {
    const none = await projectionOf(
      renderer,
      [camera],
      collectionOf([arrays, m]),
      { method },
    );
    for (const modifierSpace of ["object", "world", frame, "view"] as const) {
      const identity = await projectionOf(
        renderer,
        [camera],
        collectionOf([arrays, m]),
        { method, modifier: (s) => s, modifierSpace },
      );
      expect(
        differ(method, none, identity),
        `${method} ${typeof modifierSpace === "string" ? modifierSpace : "frame"}`,
      ).toBeUndefined();
    }
  }

  const dot = GpuArrays.fromData(
    renderer,
    splatData([splat([0, 0, 0], 0.15, [1, 1, 1], 1)]),
  );
  const low = new THREE.Matrix4().makeTranslation(-1, 0.25, -4);
  const high = new THREE.Matrix4().makeTranslation(1, 0.75, -4);
  const splats = makeSplats(renderer, {
    collection: collectionOf([dot, low], [dot, high]),
    sortMode,
    modifierSpace: "world",
    modifier: tint<SplatNode>((s) => vec3(s.get("center").y)),
  });
  try {
    const pixels = await drawWith(renderer, splats, camera);
    const brightest = (x0: number) => {
      let best = [0, 0, 0, 0];
      for (let y = 0; y < H; y += 1) {
        for (let x = x0; x < x0 + W / 2; x += 1) {
          const p = pixelAt(pixels, x, y);
          best = p[3] > best[3] ? p : best;
        }
      }
      return (best[0] * 255) / Math.max(best[3], 1);
    };
    const [a, b] = [brightest(0), brightest(W / 2)];
    expect(Math.abs(a - 64), `height 0.25 colors ${a}`).toBeLessThanOrEqual(12);
    expect(Math.abs(b - 191), `height 0.75 colors ${b}`).toBeLessThanOrEqual(
      12,
    );
  } finally {
    splats.dispose();
    dot.dispose();
  }
});
