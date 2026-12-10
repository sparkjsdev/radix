import * as THREE from "three";
import {
  GpuArrays,
  SplatProjection,
  TSL,
  type ProjectionMethod,
  type VertexParts,
} from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";
import {
  H,
  SplatProjectionProgram,
  W,
  collectionOf,
  decodeBound,
  drawMethod,
  eyeCulled,
  eyeWords,
  headWords,
  pixelAt,
  projectionOf,
  randomSplats,
  removeProjections,
  rng,
  splat,
  splatData,
  stereoCamera,
  stereoEyes,
} from "../helpers.js";

const { float, vec3, vec4 } = TSL;

const METHODS = SplatProjectionProgram.BUILTIN;
const scene = randomSplats(3000, 3);

test.afterAll(removeProjections);

test("projection: stereo with the head at eye v equals mono from eye v", async ({
  renderer,
}) => {
  const [cam0, cam1] = stereoEyes(renderer);
  const splats = GpuArrays.fromData(renderer, splatData(scene));
  try {
    for (const method of METHODS) {
      for (const [v, eye] of [
        [0, cam0],
        [1, cam1],
      ] as const) {
        const m = await projectionOf(renderer, [eye], collectionOf(splats), {
          method,
        });
        const s = await projectionOf(
          renderer,
          [cam0, cam1],
          collectionOf(splats),
          { method, head: eye },
        );
        // WebGL2 compilers fuse differently, so a float word (raygs' c^2) may be ulps apart
        let worst = { difference: 0, splat: 0 };
        for (let i = 0; i < m.count; i += 1) {
          const expected = m.words(i);
          const actual = [
            ...headWords(method, s.words(i)),
            ...eyeWords(method, s.words(i), v),
          ];
          expected.forEach((w, k) => {
            const difference = Math.abs(w - actual[k]);
            if (difference > worst.difference) {
              worst = { difference, splat: i };
            }
          });
        }
        expect(
          worst.difference,
          `${method} eye ${v}, splat ${worst.splat}`,
        ).toBeLessThanOrEqual(32);
        expect(s.keys.subarray(0, m.count), `${method} eye ${v}`).toEqual(
          m.keys,
        );
      }
    }
  } finally {
    splats.dispose();
  }
});

test("projection: ewa matches a CPU EWA reference", async ({ renderer }) => {
  const [cam0] = stereoEyes(renderer);
  const splats = scene.slice(0, 200);
  const arrays = GpuArrays.fromData(renderer, splatData(splats));
  const { words } = await projectionOf(renderer, [cam0], collectionOf(arrays), {
    method: "ewa",
    objectParams: { blurAmount: 0 },
  });
  arrays.dispose();

  const P = cam0.projectionMatrix.elements;
  const fx = (W / 2) * P[0];
  const fy = (H / 2) * P[5];
  const stdDev = Math.sqrt(8);
  const worst = {
    major: { error: 0, splat: 0 },
    minor: { error: 0, splat: 0 },
  };
  for (let i = 0; i < splats.length; i += 1) {
    const eye = words(i);
    if (eyeCulled("ewa", eye)) {
      continue;
    }
    const s = splats[i];
    const c = new THREE.Vector3(
      s.center.x,
      s.center.y,
      s.center.z,
    ).applyMatrix4(cam0.matrixWorldInverse);
    const R = new THREE.Matrix3().setFromMatrix4(
      new THREE.Matrix4().makeRotationFromQuaternion(
        new THREE.Quaternion(
          s.quaternion.x,
          s.quaternion.y,
          s.quaternion.z,
          s.quaternion.w,
        ),
      ),
    );
    const S = new THREE.Matrix3().set(
      s.scales.x,
      0,
      0,
      0,
      s.scales.y,
      0,
      0,
      0,
      s.scales.z,
    );
    const M = new THREE.Matrix3()
      .setFromMatrix4(cam0.matrixWorldInverse)
      .multiply(R)
      .multiply(S);
    const cov = M.clone().multiply(M.clone().transpose());
    const J = new THREE.Matrix3().set(
      fx / c.z,
      0,
      (-fx * c.x) / (c.z * c.z),
      0,
      fy / c.z,
      (-fy * c.y) / (c.z * c.z),
      0,
      0,
      0,
    );
    const cov2 = J.clone()
      .multiply(cov)
      .multiply(J.clone().transpose()).elements;
    const [a, b, d] = [cov2[0], cov2[3], cov2[4]];
    const avg = (a + d) / 2;
    const delta = Math.sqrt(Math.max(0, avg * avg - (a * d - b * b)));
    const major = stdDev * Math.sqrt(avg + delta);
    const minor = stdDev * Math.sqrt(Math.max(avg - delta, 0));

    const bound = decodeBound("ewa", eye);
    const errors = {
      major: Math.abs(bound.scales[0] / major - 1),
      minor: Math.abs(bound.scales[1] / minor - 1),
    };
    for (const axis of ["major", "minor"] as const) {
      if (errors[axis] > worst[axis].error) {
        worst[axis] = { error: errors[axis], splat: i };
      }
    }
  }
  expect(
    worst.major.error,
    `major axis, splat ${worst.major.splat}`,
  ).toBeLessThanOrEqual(0.01);
  expect(
    worst.minor.error,
    `minor axis, splat ${worst.minor.splat}`,
  ).toBeLessThanOrEqual(0.02);
});

test("projection: ewa, 3dgut and htgs bounds agree for small distant splats", async ({
  renderer,
}) => {
  const [cam0] = stereoEyes(renderer);
  const random = rng(5);
  const far = Array.from({ length: 200 }, () =>
    splat(
      [(random() - 0.5) * 20, (random() - 0.5) * 12, -30 - random() * 20],
      0.05 + random() * 0.05,
    ),
  );
  const arrays = GpuArrays.fromData(renderer, splatData(far));
  const bounds: Record<string, ReturnType<typeof decodeBound>[]> = {};
  try {
    for (const method of ["ewa", "3dgut", "htgs"] as ProjectionMethod[]) {
      const { words } = await projectionOf(
        renderer,
        [cam0],
        collectionOf(arrays),
        { method, objectParams: { blurAmount: 0 } },
      );
      bounds[method] = far.map((_, i) =>
        decodeBound(method, eyeWords(method, words(i), 0)),
      );
    }
  } finally {
    arrays.dispose();
  }
  const pixel = 2 / W;
  for (const method of ["3dgut", "htgs"]) {
    const worst = {
      ndc: { error: 0, splat: 0 },
      scale: { error: 0, splat: 0 },
    };
    for (let i = 0; i < far.length; i += 1) {
      const e = bounds.ewa[i];
      const o = bounds[method][i];
      const errors = {
        ndc: Math.max(
          Math.abs(o.ndc[0] - e.ndc[0]),
          Math.abs(o.ndc[1] - e.ndc[1]),
        ),
        scale: Math.abs(o.scales[0] / e.scales[0] - 1),
      };
      for (const what of ["ndc", "scale"] as const) {
        if (errors[what] > worst[what].error) {
          worst[what] = { error: errors[what], splat: i };
        }
      }
    }
    expect(
      worst.ndc.error,
      `${method} ndc, splat ${worst.ndc.splat}`,
    ).toBeLessThanOrEqual(pixel);
    expect(
      worst.scale.error,
      `${method} scale, splat ${worst.scale.splat}`,
    ).toBeLessThanOrEqual(0.06);
  }
});

test("center part: every built-in method gives the splat's center in the eye's view space, in mono and for each eye in stereo, and extends hands it on", async ({
  renderer,
}) => {
  // 13.9 px per unit at this depth
  const off = [splat([0.8, 0, -4], 0.3, [1, 1, 1], 1)];
  const { array } = stereoCamera(renderer, 0.3);
  // The center's pixel, and one either side of the square
  const row = (image: Uint8Array, x: number, width = W) =>
    [x - 6, x, x + 6].map((each) => pixelAt(image, each, H / 2, width)[3]);
  const expectOn = (alphas: number[], where: string) => {
    expect(alphas[0], where).toBe(0);
    expect(alphas[1], where).toBeGreaterThan(250);
    expect(alphas[2], where).toBe(0);
  };
  for (const base of SplatProjection.METHODS) {
    const parts = SplatProjection.get(base).vertex;
    // A square of 5.6 px about the center, in place of the method's quad
    const centered = SplatProjection.define(`t_center_${base}`, {
      extends: base as string,
      vertex: {
        placeCorner(ctx) {
          parts.placeCorner(ctx);
          ctx.out
            .get("position")
            .assign(
              ctx.view.projection.mul(
                vec4(
                  parts.center(ctx).add(vec3(ctx.corner.mul(0.2), 0.0)),
                  1.0,
                ),
              ),
            );
        },
      },
      fragment: ({ varyings: v }) => SplatProjection.output(v.rgb, float(1)),
    });
    expect(typeof centered.vertex, base).toBe("object");
    expect((centered.vertex as VertexParts).center, base).toBe(parts.center);
    expectOn(
      row(await drawMethod(renderer, off, centered.name), W / 2 + 11),
      `${base}, mono`,
    );
    const stereo = await drawMethod(renderer, off, centered.name, {}, array, {
      width: 2 * W,
      height: H,
    });
    // The left eye sees it 1.1 to its right, and the right eye 0.5
    expectOn(row(stereo, W / 2 + 15, 2 * W), `${base}, left eye`);
    expectOn(row(stereo, W + W / 2 + 7, 2 * W), `${base}, right eye`);
  }
}, 30_000);
