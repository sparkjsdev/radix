// Checks of projections an app defines: parts, whole stages, extends, bind, the sort distance, the material and named outputs
import * as THREE from "three";
import { motionBlur } from "three/examples/jsm/tsl/display/MotionBlur.js";
import {
  BlendMode,
  MeshBasicNodeMaterial,
  RenderPipeline,
  type WebGPURenderer,
} from "three/webgpu";
import {
  GpuArrays,
  GpuEncoding,
  GpuSplatReader,
  GpuSplats,
  SplatCollection,
  SplatProjection,
  SplatProjector,
  SplatRenderer,
  TSL,
  type BuiltinSplatProjection,
  type ExtSplat,
  type ProjectionMethod,
  type SplatBindContext,
  type SplatProjectionDef,
  type SplatView,
  type TslNode,
  type VertexContext,
} from "@sparkjsdev/radix";
import { programOf } from "../../src/render/SplatProjector.js";
import {
  H,
  SplatProjectionProgram,
  W,
  collectionOf,
  drawSplats,
  drawWith,
  keyDistance,
  makeCamera,
  makeSplats,
  meanAbsDiff,
  pixelAt,
  project,
  readProjection,
  setCamera,
  splat,
  splatData,
  webgpuOf,
  type Check,
} from "./renderUtils.js";

const {
  If,
  bool,
  dot,
  float,
  length,
  max,
  mrt,
  output,
  pass,
  positionView,
  select,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
  velocity,
} = TSL;

const METHODS = SplatProjection.METHODS;
// Half-float targets, so that weighted values above 1 survive
const HALF = THREE.HalfFloatType;
const PLANE_DEPTH = 10;
const AUX = [0.25, 0.5, 0.75, 1];

// Depths 6 and 4 with the same size in pixels
const PAIR = [
  splat([0, 0, -6], 0.6, [1, 0, 0], 0.5),
  splat([0, 0, -4], 0.4, [0, 0, 1], 0.5),
];

const fmt = (values: ArrayLike<number>) =>
  `[${Array.from(values, (v) => v.toFixed(3)).join(", ")}]`;

// The message of what a function throws, or undefined
function thrown(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return String(error instanceof Error ? error.message : error);
  }
  return undefined;
}

export async function runProjectionTests(
  renderer: WebGPURenderer,
  check: Check,
) {
  const webgpu = webgpuOf(renderer);
  const sortMode = webgpu ? ("gpu" as const) : ("cpu" as const);
  const camera = makeCamera(renderer);
  const pair = GpuArrays.fromData(renderer, splatData(PAIR));

  // Every name the checks register is removed at the end
  const made: string[] = [];
  const named = (name: string) => {
    made.push(name);
    return name;
  };

  const draw = (
    splats: ExtSplat[],
    method: ProjectionMethod,
    options: Parameters<typeof drawSplats>[2] = {},
    eye: THREE.Camera = camera,
    size?: Parameters<typeof drawSplats>[4],
  ) =>
    drawSplats(
      renderer,
      splats,
      { method, sortMode, objectParams: { blurAmount: 0 }, ...options },
      eye,
      size,
    );

  await check(
    "projection: one that extends ewa unchanged draws ewa's image with ewa's programs; get returns the frozen definition with its defaults",
    async () => {
      const same = SplatProjection.define(named("t_same"), { extends: "ewa" });
      const base = await draw(PAIR, "ewa");
      const programs = SplatProjector.programs;
      const image = await draw(PAIR, "t_same");
      if (
        meanAbsDiff(image, base) !== 0 ||
        pixelAt(image, W / 2, H / 2)[3] < 100
      ) {
        return `the images differ by ${meanAbsDiff(image, base)}, center ${pixelAt(image, W / 2, H / 2).join(",")}`;
      }
      if (SplatProjector.programs !== programs) {
        return `${SplatProjector.programs - programs} programs built for a projection with ewa's project`;
      }

      const ewa = SplatProjection.get("ewa");
      const defaults =
        same.name === "t_same" &&
        same.input === "cov" &&
        same.project === ewa.project &&
        same.sortDistance === SplatProjection.sortDistance &&
        typeof same.vertex === "object" &&
        same.vertex.quadSize === SplatProjection.gaussianQuadSize &&
        same.vertex.placeCorner === ewa.vertex.placeCorner &&
        ewa.fragment.alpha === SplatProjection.gaussianAlpha &&
        typeof ewa.fragment.color === "function" &&
        typeof ewa.fragment.outputs === "function";
      const frozen =
        Object.isFrozen(same) &&
        Object.isFrozen(same.vertex) &&
        Object.isFrozen(same.varyings) &&
        SplatProjection.get("t_same") === same;
      const listed =
        SplatProjection.names().slice(0, 4).join() === METHODS.join() &&
        SplatProjection.names().includes("t_same");
      return defaults && frozen && listed
        ? undefined
        : `defaults ${defaults}, frozen ${frozen}, listed ${listed}`;
    },
  );

  await check(
    "projection parts: a color part tints, an alpha part replaces the falloff, and fixedQuadSize keeps the quad a faint splat would shrink",
    async () => {
      SplatProjection.define(named("t_tint"), {
        extends: "ewa",
        fragment: {
          color: ({ rgb, alpha }) => ({ rgb: rgb.mul(vec3(1, 0, 0)), alpha }),
        },
      });
      SplatProjection.define(named("t_disc"), {
        extends: "ewa",
        fragment: {
          alpha: ({ varyings: v }) =>
            select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
        },
      });
      SplatProjection.define(named("t_flat"), {
        extends: "ewa",
        fragment: { alpha: ({ varyings: v }) => v.opacity },
      });
      SplatProjection.define(named("t_flatFixed"), {
        extends: "t_flat",
        vertex: { quadSize: SplatProjection.fixedQuadSize },
      });

      // 3.46 px per standard deviation
      const white = [splat([0, 0, -4], 0.25, [1, 1, 1], 1)];
      const tinted = pixelAt(await draw(white, "t_tint"), W / 2, H / 2);
      if (tinted[0] < 240 || tinted[1] !== 0 || tinted[2] !== 0) {
        return `tint: center ${tinted.join(",")}`;
      }
      const [gauss, disc] = [
        await draw(white, "ewa"),
        await draw(white, "t_disc"),
      ];
      const [inside, outside] = [
        pixelAt(disc, W / 2 + 2, H / 2)[3],
        pixelAt(disc, W / 2 + 7, H / 2)[3],
      ];
      if (
        inside < 250 ||
        outside !== 0 ||
        pixelAt(gauss, W / 2 + 7, H / 2)[3] < 20
      ) {
        return `disc: alpha ${inside} inside and ${outside} at 2 std devs, where ewa has ${pixelAt(gauss, W / 2 + 7, H / 2)[3]}`;
      }

      // 13.9 px per standard deviation: the quad shrinks to 2.55 of them at this opacity, 35 px, where the bound has 2.83, 39 px
      const faint = [splat([0, 0, -4], 1, [1, 1, 1], 0.05)];
      const at = async (method: string) =>
        pixelAt(await draw(faint, method), W / 2 + 37, H / 2)[3];
      const [shrunk, kept] = [await at("t_flat"), await at("t_flatFixed")];
      return shrunk === 0 && kept >= 10
        ? undefined
        : `flat alpha 37 px out: ${shrunk} with the shrunk quad, ${kept} with the fixed one`;
    },
  );

  // Billboard discs from scratch: 5 head words, 1 word per eye, a whole vertex and fragment stage
  const discs: SplatProjectionDef<"splat"> = {
    input: "splat",
    headWords: 5,
    eyeWords: 1,
    varyings: { uv: "vec2", id: "uint" },

    project({ splat: s, head, eyes, params }) {
      const ok = SplatProjection.cullInvisible(s, params).not().toVar();
      const visible = bool(false).toVar();
      const perEye: TslNode[][] = [];
      for (let v = 0; v < eyes; v += 1) {
        const eye = SplatProjection.splatInView(
          s,
          SplatProjection.eyeFrame(v),
          params,
        );
        const word = uint(0).toVar();
        If(ok.and(SplatProjection.cullDepth(eye).not()), () => {
          word.assign(uint(1));
          visible.assign(true);
        });
        perEye.push([word]);
      }
      const scales = s.splat.get("scales");
      const [dir, distance, low] = SplatProjection.encodeCenter(head.center);
      const last = GpuEncoding.encodeHalf(
        max(scales.x, max(scales.y, scales.z)),
      )
        .bitOr(SplatProjection.encodeOpacity(s.opacity).shiftLeft(uint(16)))
        .bitOr(low);
      return {
        head: [
          dir,
          distance,
          GpuEncoding.encodeExtRgb(s.splat.get("rgb")),
          last,
          s.splat.get("index"),
        ],
        eyes: perEye,
        visible,
      };
    },

    vertex({ head, eye, view, corner, out }) {
      If(eye[0].notEqual(uint(0)), () => {
        const center = view.fromHead
          .mul(
            vec4(SplatProjection.decodeCenter(head[0], head[1], head[3]), 1.0),
          )
          .xyz.toVar();
        const radius = GpuEncoding.decodeHalf(head[3].bitAnd(uint(0xffff)));
        out
          .get("position")
          .assign(
            view.projection.mul(
              vec4(center.add(vec3(corner.mul(radius), 0.0)), 1.0),
            ),
          );
        out.get("uv").assign(corner);
        out.get("id").assign(head[4]);
        out.get("rgb").assign(GpuEncoding.decodeExtRgb(head[2]));
        out
          .get("opacity")
          .assign(
            SplatProjection.decodeOpacity(
              head[3].shiftRight(uint(16)).bitAnd(uint(0xff)),
            ),
          );
      });
    },

    // Odd splats are green, so the flat id reaches the fragment
    fragment({ varyings: v }) {
      const rgb = select(
        v.id.bitAnd(uint(1)).equal(uint(1)),
        vec3(0, 1, 0),
        v.rgb,
      );
      return SplatProjection.output(
        rgb,
        select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
      );
    },
  };

  await check(
    "projection from scratch: its own words, whole vertex and fragment stages and a flat uint varying draw discs, in mono and in stereo",
    async () => {
      SplatProjection.define(named("t_discs"), discs);
      // 4.2 px in radius, 11.1 px either side of the center
      const two = [
        splat([-0.8, 0, -4], 0.3, [1, 0, 0], 1),
        splat([0.8, 0, -4], 0.3, [1, 0, 0], 1),
      ];
      const image = await draw(two, "t_discs");
      const [left, right] = [W / 2 - 11, W / 2 + 11];
      const [red, green] = [
        pixelAt(image, left, H / 2),
        pixelAt(image, right, H / 2),
      ];
      if (red[0] < 250 || red[1] !== 0 || green[1] < 250 || green[0] !== 0) {
        return `centers ${red.join(",")} (index 0, red) and ${green.join(",")} (index 1, green)`;
      }
      const [edge, corner] = [
        pixelAt(image, left + 3, H / 2)[3],
        pixelAt(image, left + 3, H / 2 + 3)[3],
      ];
      if (edge < 250 || corner !== 0) {
        return `alpha ${edge} inside the disc and ${corner} in the quad's corner`;
      }

      const eyes = [
        makeCamera(renderer, [-0.03, 0, 0]),
        makeCamera(renderer, [0.03, 0, 0]),
      ];
      eyes.forEach((eye, v) =>
        Object.assign(eye, { viewport: new THREE.Vector4(v * W, 0, W, H) }),
      );
      const array = new THREE.ArrayCamera(eyes);
      array.coordinateSystem = renderer.coordinateSystem;
      array.updateMatrixWorld();
      const stereo = await draw(two, "t_discs", {}, array, {
        width: 2 * W,
        height: H,
      });
      for (let v = 0; v < 2; v += 1) {
        const mono = await draw(two, "t_discs", {}, eyes[v]);
        const half = new Uint8Array(W * H * 4);
        for (let y = 0; y < H; y += 1) {
          half.set(
            stereo.subarray(
              (y * 2 * W + v * W) * 4,
              (y * 2 * W + v * W + W) * 4,
            ),
            y * W * 4,
          );
        }
        if (
          meanAbsDiff(half, mono) > 1.5 ||
          meanAbsDiff(mono, new Uint8Array(mono.length)) < 0.5
        ) {
          return `eye ${v}: mean difference ${meanAbsDiff(half, mono).toFixed(3)} from its mono render`;
        }
      }
      return undefined;
    },
  );

  await check(
    "projection stereo: the fragment stage's view is the eye being drawn",
    async () => {
      // The left eye sits left of the head, so its matrix from head space moves right
      SplatProjection.define(named("t_eye"), {
        extends: "ewa",
        fragment: {
          color: ({ view, alpha }) => ({
            rgb: select(
              view.fromHead.element(3).x.greaterThan(0.0),
              vec3(1, 0, 0),
              vec3(0, 1, 0),
            ),
            alpha,
          }),
        },
      });
      const eyes = [
        makeCamera(renderer, [-0.03, 0, 0]),
        makeCamera(renderer, [0.03, 0, 0]),
      ];
      eyes.forEach((eye, v) =>
        Object.assign(eye, { viewport: new THREE.Vector4(v * W, 0, W, H) }),
      );
      const array = new THREE.ArrayCamera(eyes);
      array.coordinateSystem = renderer.coordinateSystem;
      array.updateMatrixWorld();
      const stereo = await draw(
        [splat([0, 0, -4], 0.5, [1, 1, 1], 1)],
        "t_eye",
        {},
        array,
        { width: 2 * W, height: H },
      );
      const [left, right] = [
        pixelAt(stereo, W / 2, H / 2, 2 * W),
        pixelAt(stereo, W + W / 2, H / 2, 2 * W),
      ];
      return left[0] > 200 && left[1] === 0 && right[1] > 200 && right[0] === 0
        ? undefined
        : `left eye ${left.join(",")}, right eye ${right.join(",")}`;
    },
  );

  await check(
    "center part: every built-in method gives the splat's center in the eye's view space, in mono and for each eye in stereo, and extends hands it on",
    async () => {
      // 13.9 px per unit at this depth
      const off = [splat([0.8, 0, -4], 0.3, [1, 1, 1], 1)];
      const eyes = [
        makeCamera(renderer, [-0.3, 0, 0]),
        makeCamera(renderer, [0.3, 0, 0]),
      ];
      eyes.forEach((eye, v) =>
        Object.assign(eye, { viewport: new THREE.Vector4(v * W, 0, W, H) }),
      );
      const array = new THREE.ArrayCamera(eyes);
      array.coordinateSystem = renderer.coordinateSystem;
      array.updateMatrixWorld();
      for (const base of METHODS) {
        const parts = SplatProjection.get(base).vertex;
        // A square of 5.6 px about the center, in place of the method's quad
        const centered = SplatProjection.define(named(`t_center_${base}`), {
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
          fragment: ({ varyings: v }) =>
            SplatProjection.output(v.rgb, float(1)),
        });
        if (
          typeof centered.vertex !== "object" ||
          centered.vertex.center !== parts.center
        ) {
          return `${base}: extends did not keep the base's center part`;
        }
        // The center's pixel, and one either side of the square
        const row = (image: Uint8Array, x: number, width = W) =>
          [x - 6, x, x + 6].map(
            (each) => pixelAt(image, each, H / 2, width)[3],
          );
        const on = (alphas: number[]) =>
          alphas[0] === 0 && alphas[1] > 250 && alphas[2] === 0;
        const mono = row(await draw(off, centered.name), W / 2 + 11);
        const stereo = await draw(off, centered.name, {}, array, {
          width: 2 * W,
          height: H,
        });
        // The left eye sees it 1.1 to its right, and the right eye 0.5
        const [left, right] = [
          row(stereo, W / 2 + 15, 2 * W),
          row(stereo, W + W / 2 + 7, 2 * W),
        ];
        if (!on(mono) || !on(left) || !on(right)) {
          return `${base}: alpha beside, at and beside the center: ${mono.join(",")} in mono, ${left.join(",")} in the left eye, ${right.join(",")} in the right`;
        }
      }
      return undefined;
    },
  );

  await check(
    "projection extends: words appended after ewa's and after 3dgut's and a merged varying reach the fragment; bind gets each object's projectionData and context",
    async () => {
      const arrays = [-0.8, 0, 0].map((x) =>
        GpuArrays.fromData(
          renderer,
          splatData([splat([x, 0, -4], 0.3, [1, 0, 0], 1)]),
        ),
      );
      try {
        for (const baseName of ["ewa", "3dgut"] as const) {
          const base = SplatProjection.get(baseName) as BuiltinSplatProjection;
          const layer = uniform(0, "uint");
          const seen: { layer?: number; x: number }[] = [];
          const layered = SplatProjection.define(named(`t_layer_${baseName}`), {
            extends: baseName as string,
            headWords: base.headWords + 1,
            varyings: { layer: "uint" },
            bind(
              data: { layer: number } | undefined,
              context: SplatBindContext,
            ) {
              layer.value = data?.layer ?? 0;
              seen.push({
                layer: data?.layer,
                x: context.objectToWorld.elements[12],
              });
            },
            project(ctx) {
              const words = base.project(ctx as never);
              return { ...words, head: [...words.head, layer] };
            },
            vertex: {
              placeCorner(ctx) {
                base.vertex.placeCorner(ctx);
                ctx.out.get("layer").assign(ctx.head[base.headWords]);
              },
            },
            fragment: {
              color: ({ varyings: v, rgb, alpha }) => ({
                rgb: select(
                  v.layer.equal(uint(1)),
                  vec3(0, 1, 0),
                  select(v.layer.equal(uint(2)), vec3(0, 0, 1), rgb),
                ),
                alpha,
              }),
            },
          });
          if (
            Object.keys(layered.varyings).join() !==
            [...Object.keys(base.varyings), "layer"].join()
          ) {
            return `${baseName}: varyings ${Object.keys(layered.varyings).join(",")}`;
          }

          // Layer 1 on the left, none in the middle, and layer 2 moved to the right by its matrix
          const collection = new SplatCollection([
            SplatCollection.arrays(arrays[0], { projectionData: { layer: 1 } }),
            SplatCollection.arrays(arrays[1]),
            SplatCollection.arrays(arrays[2], {
              projectionData: { layer: 2 },
              matrixWorld: new THREE.Matrix4().makeTranslation(0.8, 0, 0),
            }),
          ]);
          const splats = makeSplats(renderer, {
            method: layered.name,
            collection,
            sortMode,
            objectParams: { blurAmount: 0 },
          });
          try {
            const image = await drawWith(renderer, splats, camera);
            const colors = [-11, 0, 11].map((dx) =>
              pixelAt(image, W / 2 + dx, H / 2),
            );
            const main = colors.map((c) =>
              c.indexOf(Math.max(c[0], c[1], c[2])),
            );
            if (main.join() !== "1,0,2" || colors.some((c) => c[3] < 200)) {
              return `${baseName}: colors ${colors.join(" | ")} (green, red, blue)`;
            }
            const last = seen.slice(-3);
            if (
              last.map((s) => s.layer).join() !== "1,,2" ||
              last.map((s) => s.x).join() !== "0,0,0.8"
            ) {
              return `${baseName}: bind saw ${JSON.stringify(last)}`;
            }
          } finally {
            splats.dispose();
          }
        }
        return undefined;
      } finally {
        arrays.forEach((a) => a.dispose());
      }
    },
  );

  // Nearer splats first: the reverse of the default
  SplatProjection.define(named("t_reverse"), {
    extends: "ewa",
    sortDistance: ({ head }) => float(100).sub(length(head.center)),
  });

  await check(
    "projection sort: a sortDistance of its own orders the draw",
    async () => {
      const stacked = [
        splat([0, 0, -6], 0.6, [1, 0, 0], 0.95),
        splat([0, 0, -4], 0.4, [0, 0, 1], 0.95),
      ];
      const [front, back] = [
        pixelAt(await draw(stacked, "ewa"), W / 2, H / 2),
        pixelAt(await draw(stacked, "t_reverse"), W / 2, H / 2),
      ];
      return front[2] > 200 && front[0] < 40 && back[0] > 200 && back[2] < 40
        ? undefined
        : `center ${front.join(",")} by default, ${back.join(",")} reversed`;
    },
  );

  await check(
    "sortRadial: false sorts every method by depth plus sortDepthBias, also behind the head's plane, with no new program; the draw follows",
    async () => {
      // B is nearer in depth and further in distance than A, and C is behind the head
      const centers: [number, number, number][] = [
        [0, 0, -4],
        [2, 0, -3.9],
        [0, 0, 0.5],
      ];
      const arrays = GpuArrays.fromData(
        renderer,
        splatData(centers.map((c) => splat(c, 0.2))),
      );
      const collection = collectionOf(arrays);
      try {
        for (const method of METHODS) {
          const splats = makeSplats(renderer, {
            method,
            sortBits: 32,
            sortDepthBias: 2,
          });
          const distances = async () => {
            setCamera(renderer, [camera]);
            const projected = project(renderer, splats, collection);
            const { keys } = await readProjection(projected, method, 1);
            projected.dispose();
            return [...keys].map(keyDistance);
          };
          const near = (got: number[], want: number[]) =>
            got.every((d, i) => Math.abs(d - want[i]) < 1e-4);
          try {
            const radial = await distances();
            const programs = SplatProjector.programs;
            splats.sortRadial = false;
            const depth = await distances();
            splats.sortRadial = true;
            const again = await distances();
            if (
              !near(
                radial,
                centers.map((c) => Math.hypot(...c)),
              ) ||
              !near(
                depth,
                centers.map((c) => -c[2] + 2),
              ) ||
              !near(again, radial)
            ) {
              return `${method}: radial ${fmt(radial)}, depth ${fmt(depth)}, radial again ${fmt(again)}`;
            }
            if (SplatProjector.programs !== programs) {
              return `${method}: ${SplatProjector.programs - programs} programs built by switching`;
            }
          } finally {
            splats.dispose();
          }
        }
      } finally {
        arrays.dispose();
      }

      // Between the two centers each covers about 0.43: the later one drawn shows more
      const overlapping = [
        splat([0, 0, -4], 0.8, [1, 0, 0], 0.95),
        splat([2, 0, -3.9], 0.8, [0, 0, 1], 0.95),
      ];
      const [radial, depth] = [
        pixelAt(await draw(overlapping, "ewa"), 78, H / 2),
        pixelAt(
          await draw(overlapping, "ewa", { sortRadial: false }),
          78,
          H / 2,
        ),
      ];
      return radial[0] > radial[2] + 20 && depth[2] > depth[0] + 20
        ? undefined
        : `between the splats: ${radial.join(",")} sorted radially, ${depth.join(",")} by depth`;
    },
  );

  const autoStep = async (view: SplatView, lens: THREE.Camera) => {
    const busy = () =>
      (view as unknown as { autoSorting: boolean }).autoSorting;
    view.drawn(lens);
    for (let k = 0; k < 400 && busy(); k += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return view.order?.version ?? 0;
  };

  await check(
    "autoSort: a turn re-sorts a depth sort and a projection's own sort distance, not a radial sort; changed sort settings and another sort distance re-sort",
    async () => {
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
        const want = [1, 1, 1, 2, 3, 4, 4, 5, 6, 7, 8];
        return versions.join() === want.join()
          ? undefined
          : `order versions ${versions.join(",")}, expected ${want.join(",")}`;
      } finally {
        splats.dispose();
      }
    },
  );

  await check(
    "keys program: a covariance generator under a ray method with its own sort distance is never diagonalized for the CPU sort's keys",
    async () => {
      SplatProjection.define(named("t_gutSort"), {
        extends: "3dgut",
        sortDistance: ({ head }) => length(head.center).mul(2.0),
      });
      const reader = GpuSplatReader.from(pair);
      const collection = new SplatCollection([
        {
          generator: {
            generateCovSplat: (i: TslNode) => reader.loadCovSplat(i),
          },
          count: pair.count,
        },
      ]);
      const splats = makeSplats(renderer, {
        method: "t_gutSort",
        collection,
        sortMode: "cpu",
        sortBits: 32,
      });
      const fromCov = GpuSplats.fromCov;
      let calls = 0;
      (GpuSplats as { fromCov: typeof fromCov }).fromCov = (c) => {
        calls += 1;
        return fromCov(c);
      };
      try {
        const { ordering, visible } = await splats.viewFor(camera).sort(camera);
        // Back to front by twice the distance: the splat at depth 6 first
        return calls === 0 && visible === 2 && ordering[0] === 0
          ? undefined
          : `${calls} fromCov calls, ${visible} visible, order ${ordering.slice(0, 2).join(",")}`;
      } finally {
        (GpuSplats as { fromCov: typeof fromCov }).fromCov = fromCov;
        splats.dispose();
      }
    },
  );

  await check(
    "projection material: its callback changes the draw's state, and the next method starts from Radix's again",
    async () => {
      SplatProjection.define(named("t_add"), {
        extends: "ewa",
        material(material) {
          material.blendDst = THREE.OneFactor;
          material.blendDstAlpha = THREE.OneFactor;
          // State Radix does not set itself
          material.polygonOffset = true;
          material.toneMapped = false;
        },
      });
      const stacked = GpuArrays.fromData(
        renderer,
        splatData([
          splat([0, 0, -6], 0.6, [1, 0, 0], 0.95),
          splat([0, 0, -4], 0.4, [0, 0, 1], 0.95),
        ]),
      );
      const splats = makeSplats(renderer, {
        method: "t_add",
        collection: collectionOf(stacked),
        sortMode,
        objectParams: { blurAmount: 0 },
      });
      try {
        const added = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        const additive =
          splats.material.blendDst === THREE.OneFactor &&
          splats.material.polygonOffset;
        splats.method = "ewa";
        const over = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        const restored =
          splats.material.blendDst === THREE.OneMinusSrcAlphaFactor &&
          splats.material.blendDstAlpha === THREE.OneMinusSrcAlphaFactor &&
          !splats.material.polygonOffset &&
          splats.material.toneMapped &&
          splats.material.name === "radix_splatDraw";
        return additive &&
          restored &&
          added[0] > 200 &&
          added[2] > 200 &&
          over[0] < 40 &&
          over[2] > 200
          ? undefined
          : `additive ${additive} center ${added.join(",")}; restored ${restored} center ${over.join(",")}`;
      } finally {
        splats.dispose();
        stacked.dispose();
      }
    },
  );

  await check(
    "app material: a change to the renderer's material lasts through the first render and a change of eye count, which do not run the callback again, and a change of projection resets it",
    async () => {
      let calls = 0;
      SplatProjection.define(named("t_counted"), {
        extends: "ewa",
        material() {
          calls += 1;
        },
      });
      const stacked = GpuArrays.fromData(
        renderer,
        splatData([
          splat([0, 0, -6], 0.6, [1, 0, 0], 0.95),
          splat([0, 0, -4], 0.4, [0, 0, 1], 0.95),
        ]),
      );
      const splats = makeSplats(renderer, {
        method: "t_counted",
        collection: collectionOf(stacked),
        sortMode,
        objectParams: { blurAmount: 0 },
      });
      const eyes = [
        makeCamera(renderer, [-0.03, 0, 0]),
        makeCamera(renderer, [0.03, 0, 0]),
      ];
      eyes.forEach((eye, v) =>
        Object.assign(eye, { viewport: new THREE.Vector4(v * W, 0, W, H) }),
      );
      const array = new THREE.ArrayCamera(eyes);
      array.coordinateSystem = renderer.coordinateSystem;
      array.updateMatrixWorld();
      try {
        // Additive, and a state Radix does not set itself
        const material = splats.material;
        material.blendDst = THREE.OneFactor;
        material.blendDstAlpha = THREE.OneFactor;
        material.depthTest = false;
        const edited = () =>
          splats.material === material &&
          material.blendDst === THREE.OneFactor &&
          material.blendDstAlpha === THREE.OneFactor &&
          !material.depthTest;
        const built = calls;

        const mono = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        const first = edited();
        const stereo = pixelAt(
          await drawWith(renderer, splats, array, { width: 2 * W, height: H }),
          W / 2,
          H / 2,
          2 * W,
        );
        const second = edited();
        const again = calls - built;

        splats.method = "ewa";
        const over = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        const reset =
          splats.material.blendDst === THREE.OneMinusSrcAlphaFactor &&
          splats.material.blendDstAlpha === THREE.OneMinusSrcAlphaFactor &&
          splats.material.depthTest;
        const added = (pixel: ArrayLike<number>) =>
          pixel[0] > 200 && pixel[2] > 200;
        return first &&
          second &&
          built === 1 &&
          again === 0 &&
          reset &&
          added(mono) &&
          added(stereo) &&
          over[0] < 40 &&
          over[2] > 200
          ? undefined
          : `kept after the first render ${first} (center ${mono.join(",")}) and in stereo ${second} (center ${stereo.join(",")}), with ${built} calls and ${again} more; reset ${reset} (center ${over.join(",")})`;
      } finally {
        splats.dispose();
        stacked.dispose();
      }
    },
  );

  await check(
    "material callback: one that replaces vertexNode or fragmentNode throws where a renderer is made with it and where one changes to it, and the renderer draws again with the method it had",
    async () => {
      SplatProjection.define(named("t_add2"), {
        extends: "ewa",
        material(material) {
          material.blendDst = THREE.OneFactor;
          material.blendDstAlpha = THREE.OneFactor;
        },
      });
      SplatProjection.define(named("t_wrapVertex"), {
        extends: "ewa",
        material(material) {
          material.depthTest = false;
          const position: TslNode = material.vertexNode;
          material.vertexNode = position.mul(vec4(0.5, 0.5, 1, 1));
        },
      });
      SplatProjection.define(named("t_wrapFragment"), {
        extends: "ewa",
        material(material) {
          const color: TslNode = material.fragmentNode;
          material.fragmentNode = color.mul(0.5);
        },
      });
      const stacked = GpuArrays.fromData(
        renderer,
        splatData([
          splat([0, 0, -6], 0.6, [1, 0, 0], 0.95),
          splat([0, 0, -4], 0.4, [0, 0, 1], 0.95),
        ]),
      );
      const options = {
        collection: collectionOf(stacked),
        sortMode,
        objectParams: { blurAmount: 0 },
      };
      const splats = makeSplats(renderer, { method: "t_add2", ...options });
      try {
        // With an order, which the CPU sort needs before it builds a draw
        await drawWith(renderer, splats, camera);
        for (const method of ["t_wrapVertex", "t_wrapFragment"]) {
          const made = thrown(() =>
            makeSplats(renderer, { method, ...options }).dispose(),
          );
          splats.method = method;
          const changed = thrown(() => splats.prepare(camera));
          const message = `"${method}": its material callback replaced`;
          if (!made?.includes(message) || !changed?.includes(message)) {
            return `${method}: made ${made ?? "no error"}; changed ${changed ?? "no error"}`;
          }
        }

        // The callback of the method it had runs again, on Radix's state
        splats.method = "t_add2";
        const added = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        return splats.material.depthTest && added[0] > 200 && added[2] > 200
          ? undefined
          : `back on the additive method: depthTest ${splats.material.depthTest}, center ${added.join(",")}`;
      } finally {
        splats.dispose();
        stacked.dispose();
      }
    },
  );

  await check(
    "projection names: defined again it is drawn at the next render and its programs are freed unless shared; remove frees them; a removed or unknown method throws",
    async () => {
      const ewa = SplatProjection.get("ewa");
      const color = (
        rgb: [number, number, number],
      ): SplatProjectionDef<"cov"> => ({
        extends: "ewa",
        // A project of its own, so a program of its own
        project: (ctx) => ewa.project(ctx),
        fragment: { color: ({ alpha }) => ({ rgb: vec3(...rgb), alpha }) },
      });
      const white = GpuArrays.fromData(
        renderer,
        splatData([splat([0, 0, -4], 0.5, [1, 1, 1], 1)]),
      );
      const collection = collectionOf(white);
      const generator = collection.objects[0].object.generator;
      const splats = makeSplats(renderer, {
        collection,
        sortMode,
        objectParams: { blurAmount: 0 },
      });
      // The program of a registered name for this generator, with a flag set when it is disposed
      const watched = (method: string) => {
        const writer = programOf(generator, {
          pass: "full",
          method,
          eyes: 1,
          webgpu,
        }) as unknown as { dispose(): void; freed?: boolean };
        const dispose = writer.dispose.bind(writer);
        writer.dispose = () => {
          writer.freed = true;
          dispose();
        };
        return writer;
      };
      try {
        SplatProjection.define(named("t_again"), color([1, 0, 0]));
        splats.method = "t_again";
        const first = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        const old = watched("t_again");
        SplatProjection.define("t_again", color([0, 1, 0]));
        const second = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        if (
          first[0] < 200 ||
          first[1] !== 0 ||
          second[1] < 200 ||
          second[0] !== 0 ||
          old.freed !== true
        ) {
          return `red then green: ${first.join(",")} then ${second.join(",")}; the replaced program freed: ${old.freed}`;
        }

        // t_child differs only in the draw, so it shares t_again's program
        SplatProjection.define(named("t_child"), {
          extends: "t_again",
          fragment: { color: ({ alpha }) => ({ rgb: vec3(0, 0, 1), alpha }) },
        });
        const shared = watched("t_again");
        if (
          programOf(generator, {
            pass: "full",
            method: "t_child",
            eyes: 1,
            webgpu,
          }) !== (shared as never)
        ) {
          return "a projection with its base's project built a program of its own";
        }
        SplatProjection.remove("t_again");
        const kept = shared.freed !== true;
        const gone = thrown(() => splats.prepare(camera));
        splats.method = "t_child";
        const third = pixelAt(
          await drawWith(renderer, splats, camera),
          W / 2,
          H / 2,
        );
        SplatProjection.remove("t_child");
        if (
          !kept ||
          shared.freed !== true ||
          third[2] < 200 ||
          !gone?.includes("t_again") ||
          SplatProjection.names().includes("t_child")
        ) {
          return `shared program kept ${kept}, then freed ${shared.freed}; the child drew ${third.join(",")}; a removed method: ${gone}`;
        }

        const unknown = [
          thrown(() => (splats.method = "t_nope")),
          thrown(() => new SplatRenderer({ renderer, method: "t_nope" })),
        ];
        return unknown.every((message) => message?.includes("t_nope")) &&
          splats.method === "t_child"
          ? undefined
          : `unknown methods: ${unknown.join(" | ")}`;
      } finally {
        splats.dispose();
        white.dispose();
      }
    },
  );

  await check(
    "projection validation: define and remove throw where a definition is wrong, and a stereo render where its words pass 12",
    async () => {
      const ewa = SplatProjection.get("ewa");
      const whole = {
        input: "splat",
        headWords: 1,
        eyeWords: 1,
        project: discs.project,
        vertex: discs.vertex,
        fragment: discs.fragment,
      } as SplatProjectionDef;
      const cases: [string, () => unknown][] = [
        ["built-in", () => SplatProjection.define("ewa", { extends: "ewa" })],
        ["built-in", () => SplatProjection.remove("3dgut")],
        [
          'no projection named "t_missing"',
          () => SplatProjection.define("t_bad", { extends: "t_missing" }),
        ],
        [
          'no projection named "t_missing"',
          () => SplatProjection.remove("t_missing"),
        ],
        ["needs an input", () => SplatProjection.define("t_bad", {})],
        ["needs a name", () => SplatProjection.define("", { extends: "ewa" })],
        [
          "every projection has",
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              varyings: { rgb: "vec3" },
            }),
        ],
        [
          '"a__b" is not a varying name',
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              varyings: { a__b: "float" },
            }),
        ],
        [
          '"2d" is not a varying name',
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              varyings: { "2d": "float" },
            }),
        ],
        [
          'has the type "mat3"',
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              varyings: { m: "mat3" as never },
            }),
        ],
        [
          "vertex parts need decode",
          () =>
            SplatProjection.define("t_bad", {
              ...whole,
              vertex: { placeCorner: ewa.vertex.placeCorner },
            }),
        ],
        [
          "need distanceSquared",
          () =>
            SplatProjection.define("t_bad", {
              ...whole,
              fragment: { color: ewa.fragment.color },
            }),
        ],
        [
          "center is not a function",
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              vertex: { center: 1 as never },
            }),
        ],
        [
          "needs project",
          () =>
            SplatProjection.define("t_bad", { ...whole, project: undefined }),
        ],
        [
          "13 words for one eye",
          () => SplatProjection.define("t_bad", { ...whole, headWords: 12 }),
        ],
        [
          "not a whole number",
          () => SplatProjection.define("t_bad", { ...whole, eyeWords: 1.5 }),
        ],
        [
          "0 head words (headWords is 2)",
          () =>
            SplatProjection.define("t_bad", { extends: "ewa", headWords: 2 }),
        ],
        [
          "4 words for eye 0 (eyeWords is 5)",
          () =>
            SplatProjection.define("t_bad", { extends: "ewa", eyeWords: 5 }),
        ],
        [
          '"depth" cannot name an output',
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              fragment: { outputs: () => ({ depth: vec4(0) }) },
            }),
        ],
        [
          '"output" cannot name an output',
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              fragment: { outputs: () => ({ output: vec4(0) }) },
            }),
        ],
        [
          "returned no color",
          () =>
            SplatProjection.define("t_bad", {
              extends: "ewa",
              fragment: () => undefined,
            }),
        ],
      ];
      for (const [want, run] of cases) {
        const message = thrown(run);
        if (!message?.includes(want)) {
          return `expected "${want}", got ${message === undefined ? "no error" : `"${message}"`}`;
        }
      }
      if (SplatProjection.names().includes("t_bad")) {
        return "a rejected definition was registered";
      }

      // 4 + 5 words in mono, 14 in stereo
      SplatProjection.define(named("t_wide"), {
        extends: "ewa",
        headWords: 4,
        eyeWords: 5,
        project(ctx) {
          const words = ewa.project(ctx);
          return {
            ...words,
            head: [uint(0), uint(0), uint(0), uint(0)],
            eyes: words.eyes.map((eye) => [...eye, uint(0)]),
          };
        },
      });
      const stereo = thrown(() =>
        SplatProjectionProgram.of("t_wide").outputs(2),
      );
      return SplatProjectionProgram.of("t_wide").words(1) === 9 &&
        stereo?.includes("14 words for 2 eyes")
        ? undefined
        : `stereo: ${stereo}`;
    },
  );

  // What three, WebGPU or WebGL complain about during a step
  const backend = renderer.backend as unknown as {
    device?: GPUDevice;
    gl?: WebGL2RenderingContext;
  };
  async function watch<T>(
    run: () => Promise<T>,
  ): Promise<{ value?: T; problems: string[] }> {
    const problems: string[] = [];
    const logged: string[] = [];
    const levels = ["error", "warn"] as const;
    const originals = levels.map((level) => console[level]);
    levels.forEach((level, k) => {
      console[level] = (...args: unknown[]) => {
        logged.push(
          args.map(String).join(" ").replace(/\s+/g, " ").slice(0, 200),
        );
        originals[k].apply(console, args);
      };
    });
    const { device, gl } = backend;
    while (gl && gl.getError() !== gl.NO_ERROR) {
      /* earlier errors */
    }
    device?.pushErrorScope("validation");
    let value: T | undefined;
    try {
      value = await run();
    } catch (error) {
      problems.push(`threw ${String(error).slice(0, 200)}`);
    }
    const scoped = await device?.popErrorScope();
    if (scoped) {
      problems.push(scoped.message.replace(/\s+/g, " ").slice(0, 200));
    }
    const glError = gl?.getError() ?? 0;
    if (glError !== 0) {
      problems.push(`GL error 0x${glError.toString(16)}`);
    }
    levels.forEach((level, k) => (console[level] = originals[k]));
    return { value, problems: [...problems, ...logged] };
  }

  // A scene of an opaque green plane behind a renderer's splats, with its CPU order ready
  async function stage(
    options: Parameters<typeof makeSplats>[1] = {},
    eye: THREE.Camera = camera,
  ) {
    const splats = makeSplats(renderer, {
      collection: collectionOf(pair),
      objectParams: { blurAmount: 0 },
      ...options,
    });
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new MeshBasicNodeMaterial({ color: 0x00ff00 }),
    );
    plane.position.z = -PLANE_DEPTH;
    const scene = new THREE.Scene().add(plane, splats);
    const sort = async () => {
      if (splats.sortMode === "cpu") {
        const view = splats.viewFor(eye);
        view.apply(await view.sort(eye));
      }
    };
    await sort();
    return {
      scene,
      splats,
      plane,
      sort,
      dispose: () => (
        splats.dispose(),
        plane.geometry.dispose(),
        plane.material.dispose()
      ),
    };
  }

  async function read(target: THREE.RenderTarget, index: number) {
    const raw = (await renderer.readRenderTargetPixelsAsync(
      target as never,
      0,
      0,
      W,
      H,
      index,
    )) as ArrayLike<number>;
    return raw instanceof Uint16Array
      ? Float32Array.from(raw, (v) => THREE.DataUtils.fromHalfFloat(v))
      : Float32Array.from(raw);
  }

  // Renders into half-float textures of these names, with an MRT when there is more than one
  async function shoot(
    scene: THREE.Scene,
    names: string[],
    mrtNode: TslNode = null,
    {
      samples = 0,
      eye = camera as THREE.Camera,
      types = [] as THREE.TextureDataType[],
    } = {},
  ) {
    const target = new THREE.RenderTarget(W, H, {
      count: names.length,
      type: HALF,
      samples,
    });
    names.forEach((name, i) =>
      Object.assign(target.textures[i], { name, type: types[i] ?? HALF }),
    );
    const { value, problems } = await watch(async () => {
      renderer.setRenderTarget(target as never);
      renderer.setMRT(mrtNode);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, eye);
      renderer.setRenderTarget(null);
      renderer.setMRT(null);
      const textures: Record<string, Float32Array> = {};
      for (let i = 0; i < names.length; i += 1) {
        textures[names[i]] = await read(target, i);
      }
      return textures;
    });
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    target.dispose();
    return { textures: value ?? {}, problems };
  }

  const at = (pixels: Float32Array | undefined, x = W / 2, y = H / 2) =>
    pixels
      ? [...pixels.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)]
      : [NaN, NaN, NaN, NaN];
  const maxDiff = (a?: Float32Array, b?: Float32Array) => {
    let worst = a && b ? 0 : NaN;
    for (let i = 0; a && b && i < W * H * 4; i += 1) {
      worst = Math.max(worst, Math.abs(a[i] - b[i]));
    }
    return worst;
  };
  const close = (got: number[], want: number[], tolerance = 0.01) =>
    got.every((v, k) => Math.abs(v - want[k]) <= tolerance);

  // What meshes write to each target. viewDepth is not named depth, which three takes for the fragment depth.
  const planeOutputs = () => ({
    output,
    viewDepth: vec4(positionView.z.negate(), 0, 0, 1),
    aux: vec4(...AUX),
  });
  const NAMES = ["output", "viewDepth", "aux"];

  // Color, and the view depth blended as the color is
  const ewaDef = SplatProjection.get("ewa");
  SplatProjection.define(named("t_depth"), {
    extends: "ewa",
    varyings: { viewDepth: "float" },
    vertex: {
      placeCorner(ctx) {
        ewaDef.vertex.placeCorner(ctx);
        ctx.out.get("viewDepth").assign(ctx.out.get("position").w);
      },
    },
    fragment: {
      outputs: ({ varyings: v, alpha }) => ({
        viewDepth: SplatProjection.weighted(v.viewDepth, alpha),
      }),
    },
  });

  await check(
    "MRT: every built-in method draws inside a multiple-render-target pass as it does into one target, and leaves blending targets it does not name",
    async () => {
      for (const method of METHODS) {
        const s = await stage({ method });
        try {
          const single = await shoot(s.scene, ["output"]);
          const multi = await shoot(
            s.scene,
            NAMES,
            SplatRenderer.blendOutputs(mrt(planeOutputs())),
          );
          const diff = maxDiff(multi.textures.output, single.textures.output);
          const [depth, aux] = [
            at(multi.textures.viewDepth),
            at(multi.textures.aux),
          ];
          const problems = [...single.problems, ...multi.problems];
          if (
            problems.length > 0 ||
            !(diff < 2e-3) ||
            !(at(single.textures.output)[2] > 0.3) ||
            !close(depth, [PLANE_DEPTH, 0, 0, 1]) ||
            !close(aux, AUX)
          ) {
            return `${method}: color differs by ${diff.toFixed(4)}; viewDepth ${fmt(depth)}, aux ${fmt(aux)}; ${problems.join(" | ") || "no errors"}`;
          }
        } finally {
          s.dispose();
        }
      }
      return undefined;
    },
  );

  await check(
    "MRT named outputs: a weighted view depth is the mix of depths the color shows, for any order of the targets; one target and one renderer drawn both ways show ewa's image",
    async () => {
      const reference = await stage();
      const ewa = (await shoot(reference.scene, ["output"])).textures.output;
      reference.dispose();
      const s = await stage({ method: "t_depth" });
      try {
        // The plane is green, the back splat red and the front one blue, so the color holds each one's weight
        for (const names of [
          ["output", "viewDepth"],
          ["viewDepth", "aux", "output"],
          ["output"],
          NAMES,
        ]) {
          const shot = await shoot(
            s.scene,
            names,
            names.length > 1
              ? SplatRenderer.blendOutputs(mrt(planeOutputs()))
              : null,
          );
          const color = at(shot.textures.output);
          const diff = maxDiff(shot.textures.output, ewa);
          if (shot.problems.length > 0 || !(diff < 2e-3)) {
            return `targets ${names.join(",")}: color differs from ewa's by ${diff.toFixed(4)}; ${shot.problems.join(" | ") || "no errors"}`;
          }
          if (names.includes("viewDepth")) {
            const depth = at(shot.textures.viewDepth);
            const want = PLANE_DEPTH * color[1] + 6 * color[0] + 4 * color[2];
            if (
              Math.abs(depth[0] - want) > 0.02 * want ||
              Math.abs(depth[3] - 1) > 0.01 ||
              !close(at(shot.textures.viewDepth, 2, 2), [PLANE_DEPTH, 0, 0, 1])
            ) {
              return `targets ${names.join(",")}: viewDepth ${fmt(depth)} at the center, expected ${want.toFixed(3)}; ${fmt(at(shot.textures.viewDepth, 2, 2))} in the corner`;
            }
          }
          if (names.includes("aux") && !close(at(shot.textures.aux), AUX)) {
            return `targets ${names.join(",")}: aux ${fmt(at(shot.textures.aux))} under the splats`;
          }
        }
        return undefined;
      } finally {
        s.dispose();
      }
    },
  );

  await check(
    "MRT blending: an output left without a blend mode is overwritten under the splats, and blendOutputs keeps the modes already set",
    async () => {
      const s = await stage({ method: "t_depth" });
      try {
        // three's default: only output blends
        const plain = await shoot(s.scene, NAMES, mrt(planeOutputs()));
        const color = at(plain.textures.output);
        const [depth, aux, corner] = [
          at(plain.textures.viewDepth),
          at(plain.textures.aux),
          at(plain.textures.aux, 2, 2),
        ];
        // The front splat's premultiplied value alone, and zero where the projection names nothing
        if (
          plain.problems.length > 0 ||
          !close(
            depth,
            [4 * color[2], 4 * color[2], 4 * color[2], color[2]],
            0.02,
          ) ||
          !close(aux, [0, 0, 0, 0]) ||
          !close(corner, AUX)
        ) {
          return `without blend modes: viewDepth ${fmt(depth)}, aux ${fmt(aux)} (${fmt(corner)} in the corner); ${plain.problems.join(" | ") || "no errors"}`;
        }
        const additive = new BlendMode(THREE.AdditiveBlending);
        const node = SplatRenderer.blendOutputs(
          mrt(planeOutputs()).setBlendMode("aux", additive),
        );
        const modes = node.blendModes as Record<string, BlendMode>;
        return modes.aux === additive &&
          modes.viewDepth.blending === THREE.MaterialBlending &&
          modes.output.blending === THREE.MaterialBlending
          ? undefined
          : `blend modes ${Object.entries(modes)
              .map(([name, mode]) => `${name} ${mode.blending}`)
              .join(",")}`;
      } finally {
        s.dispose();
      }
    },
  );

  await check(
    "MRT color: it goes to the target named output wherever that is, encoded for that texture, and a pass without one is warned about once",
    async () => {
      // Mid gray, which differs between sRGB and linear
      const gray = GpuArrays.fromData(
        renderer,
        splatData([splat([0, 0, -4], 0.5, [0.5, 0.5, 0.5], 1)]),
      );
      const s = await stage({ collection: collectionOf(gray) });
      try {
        const single = at((await shoot(s.scene, ["output"])).textures.output);
        // The first texture is 8-bit, which alone would be drawn in sRGB
        const outputs = () => ({ aux: vec4(...AUX), output });
        const second = await shoot(
          s.scene,
          ["aux", "output"],
          SplatRenderer.blendOutputs(mrt(outputs())),
          { types: [THREE.UnsignedByteType, HALF] },
        );
        const color = at(second.textures.output);
        if (
          second.problems.length > 0 ||
          !close(color, single) ||
          !(single[0] > 0.15 && single[0] < 0.3)
        ) {
          return `output as the second texture: ${fmt(color)}, alone ${fmt(single)}; ${second.problems.join(" | ") || "no errors"}`;
        }

        const unnamed = () =>
          shoot(
            s.scene,
            ["color", "aux"],
            SplatRenderer.blendOutputs(
              mrt({ color: output, aux: vec4(...AUX) }),
            ),
          );
        const [first, again] = [await unnamed(), await unnamed()];
        const warned =
          first.problems.length === 1 &&
          first.problems[0].includes('no target named "output"');
        // Only the plane's green is there
        return warned &&
          again.problems.length === 0 &&
          close(at(first.textures.color), [0, 1, 0, 1], 0.02)
          ? undefined
          : `no output target: ${first.problems.join(" | ") || "no warning"}, then ${again.problems.join(" | ") || "none"}; color ${fmt(at(first.textures.color))}`;
      } finally {
        s.dispose();
        gray.dispose();
      }
    },
  );

  await check(
    "fragment alpha above 1 is drawn as 1, in the color and in what the outputs part gets; a whole fragment stage's too",
    async () => {
      SplatProjection.define(named("t_over"), {
        extends: "ewa",
        fragment: {
          alpha: ({ varyings: v }) =>
            select(dot(v.uv, v.uv).lessThan(1.0), float(3), float(0)),
          outputs: ({ alpha }) => ({
            aux: SplatProjection.weighted(float(1), alpha),
          }),
        },
      });
      SplatProjection.define(named("t_overWhole"), {
        extends: "ewa",
        fragment: ({ varyings: v }) =>
          SplatProjection.output(
            v.rgb,
            select(dot(v.uv, v.uv).lessThan(1.0), float(3), float(0)),
          ),
      });
      const white = GpuArrays.fromData(
        renderer,
        splatData([splat([0, 0, -4], 0.5, [1, 1, 1], 1)]),
      );
      try {
        for (const method of ["t_over", "t_overWhole"]) {
          const s = await stage({ method, collection: collectionOf(white) });
          // Unclamped, the plane's green would be taken away twice over
          const shot = await shoot(
            s.scene,
            ["output", "aux"],
            SplatRenderer.blendOutputs(mrt({ output, aux: vec4(...AUX) })),
          );
          s.dispose();
          const [color, aux] = [
            at(shot.textures.output),
            at(shot.textures.aux),
          ];
          if (
            shot.problems.length > 0 ||
            !close(color, [1, 1, 1, 1]) ||
            !close(aux, method === "t_over" ? [1, 1, 1, 1] : AUX)
          ) {
            return `${method}: color ${fmt(color)}, aux ${fmt(aux)}; ${shot.problems.join(" | ") || "no errors"}`;
          }
        }
        return undefined;
      } finally {
        white.dispose();
      }
    },
  );

  await check(
    "vertex stage: placeCorner may assign rgb and opacity itself, and a whole stage's negative color is clamped at 0",
    async () => {
      SplatProjection.define(named("t_cornerColor"), {
        extends: "ewa",
        vertex: {
          placeCorner(ctx) {
            ewaDef.vertex.placeCorner(ctx);
            ctx.out.get("rgb").assign(vec3(-0.5, 1, 0));
            ctx.out.get("opacity").assign(0.5);
          },
        },
        fragment: { alpha: ({ varyings: v }) => v.opacity },
      });
      SplatProjection.define(named("t_negative"), {
        ...discs,
        vertex(ctx) {
          (discs.vertex as (ctx: VertexContext) => void)(ctx);
          ctx.out.get("rgb").assign(vec3(-0.5, 1, 0));
        },
        fragment: ({ varyings: v }) =>
          SplatProjection.output(
            v.rgb,
            select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
          ),
      });
      const white = GpuArrays.fromData(
        renderer,
        splatData([splat([0, 0, -4], 0.5, [1, 1, 1], 1)]),
      );
      try {
        // Into a linear float target, where a negative color decodes to NaN or stays negative.
        // Half the opacity over nothing is premultiplied green and its alpha.
        for (const [method, expected] of [
          ["t_cornerColor", [0, 0.5, 0, 0.5]],
          ["t_negative", [0, 1, 0, 1]],
        ] as [string, number[]][]) {
          const s = await stage({ method, collection: collectionOf(white) });
          s.scene.remove(s.plane);
          const shot = await shoot(s.scene, ["output"]);
          s.dispose();
          const color = at(shot.textures.output);
          if (shot.problems.length > 0 || !close(color, expected, 0.02)) {
            return `${method}: ${fmt(color)}, expected ${fmt(expected)}; ${shot.problems.join(" | ") || "no errors"}`;
          }
        }
        return undefined;
      } finally {
        white.dispose();
      }
    },
  );

  await check(
    "varying names: keywords of WGSL (type, target) and of GLSL (sample, output) reach the fragment stage, from parts and from a whole vertex stage",
    async () => {
      const varyings = {
        type: "float",
        target: "float",
        sample: "float",
        output: "float",
      } as const;
      const assign = ({ out }: VertexContext) => {
        out.get("type").assign(0.25);
        out.get("target").assign(0.5);
        out.get("sample").assign(0.75);
        out.get("output").assign(1);
      };
      SplatProjection.define(named("t_keywords"), {
        extends: "ewa",
        varyings,
        vertex: {
          placeCorner(ctx) {
            ewaDef.vertex.placeCorner(ctx);
            assign(ctx);
          },
        },
        fragment: {
          color: ({ varyings: v, alpha }) => ({
            rgb: vec3(v.type, v.target, v.sample).mul(v.output),
            alpha,
          }),
        },
      });
      SplatProjection.define(named("t_keywordsWhole"), {
        ...discs,
        varyings: { ...discs.varyings, ...varyings },
        vertex(ctx) {
          (discs.vertex as (ctx: VertexContext) => void)(ctx);
          assign(ctx);
        },
        fragment: ({ varyings: v }) =>
          SplatProjection.output(
            vec3(v.type, v.target, v.sample).mul(v.output),
            select(dot(v.uv, v.uv).lessThan(1.0), v.opacity, float(0)),
          ),
      });

      const white = [splat([0, 0, -4], 0.5, [1, 1, 1], 1)];
      for (const method of ["t_keywords", "t_keywordsWhole"]) {
        const color = pixelAt(await draw(white, method), W / 2, H / 2);
        if (!close(Array.from(color), [64, 128, 191, 255], 2)) {
          return `${method}: center ${color.join(",")}, expected 64, 128, 191, 255`;
        }
      }

      const out = SplatProjectionProgram.of("t_keywords").vertexOutputs({
        get: (member: string) => member,
      } as unknown as TslNode);
      const unknown = thrown(() => out.get("typo"));
      return unknown?.includes('"typo" is not one of its vertex outputs')
        ? undefined
        : `an unknown name: ${unknown ?? "no error"}`;
    },
  );

  await check(
    "MRT: multisampled targets, with and without an MRT, show the single-sample image",
    async () => {
      const s = await stage({ method: "t_depth" });
      try {
        const plain = (await shoot(s.scene, ["output"])).textures.output;
        for (const names of [["output"], NAMES]) {
          const shot = await shoot(
            s.scene,
            names,
            names.length > 1
              ? SplatRenderer.blendOutputs(mrt(planeOutputs()))
              : null,
            { samples: 4 },
          );
          const [got, want] = [at(shot.textures.output), at(plain)];
          if (
            shot.problems.length > 0 ||
            !close(got, want, 0.02) ||
            (names.length > 1 && !close(at(shot.textures.aux), AUX))
          ) {
            return `${names.length} targets: center ${fmt(got)}, single-sample ${fmt(want)}; ${shot.problems.join(" | ") || "no errors"}`;
          }
        }
        return undefined;
      } finally {
        s.dispose();
      }
    },
  );

  await check(
    "MRT through pass() and RenderPipeline: the canvas shows ewa's image, and the pass's targets hold the weighted depth",
    async () => {
      const size = renderer.getSize(new THREE.Vector2());
      const ratio = renderer.getPixelRatio();
      renderer.setPixelRatio(1);
      renderer.setSize(W, H, false);
      const canvas = async (method: string, through: boolean) => {
        const s = await stage({ method });
        const scenePass = pass(s.scene, camera);
        scenePass.setMRT(SplatRenderer.blendOutputs(mrt(planeOutputs())));
        const pipeline = new RenderPipeline(renderer as never);
        pipeline.outputNode = scenePass
          .getTextureNode("output")
          .add(scenePass.getTextureNode("viewDepth").mul(0))
          .add(scenePass.getTextureNode("aux").mul(0));
        const { value, problems } = await watch(async () => {
          renderer.setRenderTarget(null);
          renderer.setClearColor(0x000000, 1);
          if (through) {
            pipeline.render();
          } else {
            renderer.render(s.scene, camera);
          }
          const copy = Object.assign(document.createElement("canvas"), {
            width: W,
            height: H,
          });
          const context = copy.getContext("2d")!;
          context.drawImage(renderer.domElement, 0, 0);
          const pixels = Float32Array.from(
            context.getImageData(0, 0, W, H).data,
            (v) => v / 255,
          );
          const target = scenePass.renderTarget as THREE.RenderTarget;
          const depth = through
            ? await read(
                target,
                target.textures.findIndex(
                  (texture) => texture.name === "viewDepth",
                ),
              )
            : undefined;
          const color = through
            ? await read(
                target,
                target.textures.findIndex(
                  (texture) => texture.name === "output",
                ),
              )
            : undefined;
          return { pixels, depth, color };
        });
        pipeline.dispose();
        s.dispose();
        return { ...value, problems };
      };
      try {
        const plain = await canvas("ewa", false);
        for (const method of ["ewa", "t_depth"]) {
          const direct = await canvas(method, false);
          const piped = await canvas(method, true);
          const problems = [...direct.problems, ...piped.problems];
          if (
            problems.length > 0 ||
            !(maxDiff(direct.pixels, plain.pixels) < 2e-3) ||
            !(at(direct.pixels)[2] > 0.3)
          ) {
            return `${method} on the canvas: differs from ewa's by ${maxDiff(direct.pixels, plain.pixels).toFixed(4)}; ${problems.join(" | ") || "no errors"}`;
          }
          const [color, depth] = [at(piped.color), at(piped.depth)];
          const want =
            method === "ewa"
              ? PLANE_DEPTH
              : PLANE_DEPTH * color[1] + 6 * color[0] + 4 * color[2];
          if (
            !(color[2] > 0.3) ||
            Math.abs(depth[0] - want) > 0.02 * want ||
            !(at(piped.pixels)[2] > 0.3)
          ) {
            return `${method} through a pass: color ${fmt(color)}, viewDepth ${fmt(depth)} (expected ${want.toFixed(3)}), canvas ${fmt(at(piped.pixels))}`;
          }
        }
        return undefined;
      } finally {
        renderer.setPixelRatio(ratio);
        renderer.setSize(size.x, size.y, false);
      }
    },
  );

  // Color, and each splat's NDC step since the last frame, blended as the color is.
  // previousClipFromHead is last frame's clip position of this frame's head-space
  // point, for the object being dispatched.
  const previousClipFromHead = uniform(new THREE.Matrix4());
  const previousProjection = new THREE.Matrix4();
  interface Motion {
    now: THREE.Matrix4;
    before: THREE.Matrix4;
  }
  SplatProjection.define(named("t_gbuffer"), {
    extends: "ewa",
    headWords: ewaDef.headWords + 1,
    varyings: { motion: "vec2" },
    bind(data: Motion | undefined, context: SplatBindContext) {
      data?.now.copy(context.objectToHead);
      (previousClipFromHead.value as THREE.Matrix4)
        .copy(previousProjection)
        .multiply(data?.before ?? context.objectToHead)
        .multiply(context.headToObject);
    },
    project(ctx) {
      const base = ewaDef.project(ctx);
      const before = previousClipFromHead.mul(vec4(ctx.head.center, 1)).toVar();
      const step = select(
        before.w.greaterThan(0),
        ctx.head.ndc.sub(before.xy.div(before.w)),
        vec2(0),
      );
      return { ...base, head: [...base.head, GpuEncoding.encodeHalf2(step)] };
    },
    vertex: {
      placeCorner(ctx) {
        ewaDef.vertex.placeCorner(ctx);
        ctx.out
          .get("motion")
          .assign(GpuEncoding.decodeHalf2(ctx.head[ewaDef.headWords]));
      },
    },
    fragment: {
      outputs: ({ varyings: v, alpha }) => ({
        velocity: SplatProjection.weighted(v.motion, alpha),
      }),
    },
  });

  // One white splat at a holder's place in front of a camera of its own, drawn alone
  const movingSplat = async (scale: number) => {
    const eye = makeCamera(renderer);
    const arrays = GpuArrays.fromData(
      renderer,
      splatData([splat([0, 0, 0], scale, [1, 1, 1], 1)]),
    );
    const holder = new THREE.Object3D();
    holder.position.set(0, 0, -4);
    holder.updateMatrixWorld();
    const motion: Motion = {
      now: new THREE.Matrix4(),
      before: new THREE.Matrix4(),
    };
    const collection = new SplatCollection([
      SplatCollection.arrays(arrays, {
        matrixWorld: holder.matrixWorld,
        projectionData: motion,
      }),
    ]);
    const s = await stage({ method: "t_gbuffer", collection }, eye);
    s.scene.remove(s.plane);
    // After a frame is drawn, it is the last frame
    const next = () => {
      motion.before.copy(motion.now);
      previousProjection.copy(eye.projectionMatrix);
    };
    return {
      eye,
      holder,
      s,
      next,
      dispose: () => (s.dispose(), arrays.dispose()),
    };
  };

  await check(
    "G-buffer velocity: a splat's NDC step since the last frame, zero at rest, for a moved object and a moved camera, equal to three's velocity for a mesh moved with it",
    async () => {
      const { eye, holder, s, next, dispose } = await movingSplat(0.4);
      // A mesh at the splat's place, in a scene of its own, writing three's velocity
      const quad = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new MeshBasicNodeMaterial({ color: 0xffffff }),
      );
      const meshScene = new THREE.Scene().add(quad);
      // Cleared to no coverage: three's WebGPU backend otherwise clears targets after the first to opaque black
      const splatMrt = SplatRenderer.blendOutputs(
        mrt({ output, velocity: vec4(0) }).setClearColor(
          "velocity",
          0x000000,
          0,
        ),
      );
      const meshMrt = mrt({
        output,
        velocity: vec4(velocity, 0, 1),
      }).setClearColor("velocity", 0x000000, 0);

      // One frame of both scenes: the step at the splat's center, from its weighted sum, and the mesh's
      const frame = async () => {
        holder.updateMatrixWorld();
        eye.updateMatrixWorld();
        quad.position.copy(holder.position);
        await s.sort();
        const splatShot = await shoot(
          s.scene,
          ["output", "velocity"],
          splatMrt,
          { eye },
        );
        const meshShot = await shoot(
          meshScene,
          ["output", "velocity"],
          meshMrt,
          { eye },
        );
        next();
        const ndc = holder.position.clone().project(eye);
        const [x, y] = [
          Math.floor((ndc.x * 0.5 + 0.5) * W),
          Math.floor((ndc.y * 0.5 + 0.5) * H),
        ];
        // Rows may run top down, so look in both
        const best = (pixels: Float32Array | undefined) =>
          [at(pixels, x, y), at(pixels, x, H - 1 - y)].sort(
            (a, b) => b[3] - a[3],
          )[0];
        const [sum, mesh] = [
          best(splatShot.textures.velocity),
          best(meshShot.textures.velocity),
        ];
        return {
          splat: [sum[0] / sum[3], sum[1] / sum[3]],
          mesh: [mesh[0], mesh[1]],
          coverage: sum[3],
          problems: [...splatShot.problems, ...meshShot.problems],
          ndc,
        };
      };
      try {
        await frame();
        const rest = await frame();
        // The mesh is compared where its step is the same all over it and three's camera history plays no part
        const steps: [string, () => void, boolean][] = [
          [
            "the object moved right and up",
            () => holder.position.add(new THREE.Vector3(0.4, 0.2, 0)),
            true,
          ],
          [
            "the camera moved right",
            () => eye.position.add(new THREE.Vector3(0.2, 0, 0)),
            false,
          ],
          [
            "the object moved away",
            () => holder.position.add(new THREE.Vector3(0, 0, -1)),
            false,
          ],
        ];
        if (
          rest.problems.length > 0 ||
          !close(rest.splat, [0, 0], 1e-4) ||
          !(rest.coverage > 0.5)
        ) {
          return `at rest: velocity ${fmt(rest.splat)}, coverage ${rest.coverage.toFixed(3)}; ${rest.problems.join(" | ") || "no errors"}`;
        }
        let last = rest.ndc;
        for (const [what, move, withMesh] of steps) {
          move();
          const moved = await frame();
          const want = [moved.ndc.x - last.x, moved.ndc.y - last.y];
          last = moved.ndc;
          if (
            moved.problems.length > 0 ||
            !close(moved.splat, want, 2e-3) ||
            (withMesh && !close(moved.mesh, want, 2e-3))
          ) {
            return `${what}: the splat's velocity ${fmt(moved.splat)}, the mesh's ${fmt(moved.mesh)}, the NDC step ${fmt(want)}; ${moved.problems.join(" | ") || "no errors"}`;
          }
        }
        return undefined;
      } finally {
        quad.geometry.dispose();
        quad.material.dispose();
        dispose();
      }
    },
  );

  await check(
    "G-buffer velocity through three's motionBlur: an NDC step times (0.5, -0.5) is the step in a pass's texture coordinates",
    async () => {
      const size = renderer.getSize(new THREE.Vector2());
      const ratio = renderer.getPixelRatio();
      renderer.setPixelRatio(1);
      renderer.setSize(W, H, false);
      // 6.9 px per standard deviation
      const { eye, holder, s, next, dispose } = await movingSplat(0.5);
      // The blurred image's correlation of x and y, rows running down: below 0 for
      // a smear up and to the right. A pass draws its scene once per frame of
      // three's, so each image has a pass of its own.
      const smear = (v: number) => {
        const scenePass = pass(s.scene, eye);
        scenePass.setMRT(
          SplatRenderer.blendOutputs(
            mrt({ output, velocity: vec4(0) }).setClearColor(
              "velocity",
              0x000000,
              0,
            ),
          ),
        );
        const moved = scenePass.getTextureNode("velocity");
        const pipeline = new RenderPipeline(renderer as never);
        pipeline.outputNode = motionBlur(
          scenePass.getTextureNode("output"),
          moved.xy.div(max(moved.a, 1e-3)).mul(vec2(0.5, v)).mul(2.0),
        );
        renderer.setRenderTarget(null);
        renderer.setClearColor(0x000000, 1);
        pipeline.render();
        const copy = Object.assign(document.createElement("canvas"), {
          width: W,
          height: H,
        });
        const context = copy.getContext("2d")!;
        context.drawImage(renderer.domElement, 0, 0);
        const { data } = context.getImageData(0, 0, W, H);
        pipeline.dispose();
        const sums = [0, 0, 0, 0, 0, 0];
        for (let y = 0; y < H; y += 1) {
          for (let x = 0; x < W; x += 1) {
            const w = data[(y * W + x) * 4] / 255;
            [w, w * x, w * y, w * x * x, w * y * y, w * x * y].forEach(
              (value, k) => (sums[k] += value),
            );
          }
        }
        const [n, mx, my] = [sums[0], sums[1] / sums[0], sums[2] / sums[0]];
        return (
          (sums[5] / n - mx * my) /
          Math.sqrt((sums[3] / n - mx * mx) * (sums[4] / n - my * my))
        );
      };
      try {
        smear(-0.5);
        next();
        // 8.3 px right and 4.2 px up
        holder.position.add(new THREE.Vector3(0.6, 0.3, 0));
        holder.updateMatrixWorld();
        const [down, up] = [smear(-0.5), smear(0.5)];
        return down < -0.05 && up > 0.05
          ? undefined
          : `correlation ${down.toFixed(3)} with v flipped, ${up.toFixed(3)} without`;
      } finally {
        dispose();
        renderer.setPixelRatio(ratio);
        renderer.setSize(size.x, size.y, false);
      }
    },
  );

  pair.dispose();
  for (const name of made.reverse()) {
    if (SplatProjection.names().includes(name)) {
      SplatProjection.remove(name);
    }
  }
}
