# Projection

This page explains how a `SplatRenderer` turns splats into what it draws: the four built-in methods, their costs, how an app defines a projection of its own with `SplatProjection`, and the code behind both. Apps choose a `method` and params on a renderer, its views, and its objects ([rendering.md](rendering.md), [params.md](params.md)).

Code: `src/render/SplatProjection.ts` (the public registry and helpers), `projections.tsl.ts` (the definition types and the four methods), `projection.tsl.ts` (their shared parts), `SplatProjectionProgram.ts` (one registered projection: its words, writer bodies, and draw stages), `splatCamera.ts` (the camera as uniforms), `splatTransform.tsl.ts` (each object's transforms), `splatParams.ts`, `SplatProjector.ts` (the programs and the dispatch), `splatDraw.ts` (the draw material), and `gpu/sortKey.tsl.ts` (`GpuSortKeys`, in `gpu/` because `wgpu/` reads the keys too). All of it is TSL, so it runs on both backends.

A projection turns each splat into a few uint32 **words**, holding what the draw needs to place and shade a quad for every eye, plus one **sort key**. It is a writer body like any other, so `GpuArrayWriter` (a fragment pass, both backends) and `WgpuArrayWriter` (compute, WebGPU) can both run it, with the same bits. `SplatProjector` builds one program per generator; the program generates each splat, transforms it to head space (applying the modifier), and projects it.

```ts
// A built-in method, or a projection the app registers under a name
const splatRenderer = new SplatRenderer({ renderer, method: "3dgut" });

const tint = uniform(new THREE.Color(1, 0.6, 0.3));
SplatProjection.define("tinted", {
  extends: "ewa",
  fragment: { color: ({ rgb, alpha }) => ({ rgb: rgb.mul(tint), alpha }) },
});
splatRenderer.method = "tinted";
```

## Generate and project in one pass

A generator is a splat reader or a TSL function that computes splat `index` in the shader ([generators.md](generators.md)). Generation and projection run in one kernel, with no intermediate splat arrays:

```ts
const ring: SplatGenerator = {
  generateSplat: (i) =>
    GpuSplats.Splat(
      centerOf(i),
      vec3(0.01),
      vec4(0, 0, 0, 1),
      colorOf(i),
      float(1),
      uint(i),
    ),
};

splatRenderer.collection = new SplatCollection([
  { generator: ring, count, matrixWorld: ringObject.matrixWorld },
]);
```

Each projection reads one splat form (its `input`, `"cov"` or `"splat"`): ewa reads a covariance, and the others read scales and a rotation. When the generator's form differs, the program converts (`GpuSplats.toCov` / `fromCov`), so a projection only sees one kind of splat node.

## Methods

| Method | How it rasterizes a splat | Cost | Choose it for |
|---|---|---|---|
| `ewa` (default) | classic 3DGS / EWA splatting: each eye gets a 2D Gaussian from the projection's Jacobian at the splat's center | the cheapest | most scenes; the look 3DGS captures were trained for |
| `3dgut` | a 2D bound from the unscented transform of 7 sigma points, then the 3D Gaussian evaluated at its maximum along each pixel's ray | within 25% of ewa from outside an object; 4-25x slower inside a scene | large or close splats and wide fields of view, where ewa's linearization at the center is inaccurate |
| `htgs` | the exact outline of the ellipsoid (a dual quadric), then the same ray evaluation | like 3dgut, slower inside scenes | the tightest exact bounds |
| `raygs` | a 3D quad facing the eye in the splat's whitened frame, with the density interpolated across it | within 10% of ewa | ray-evaluated look at nearly ewa's cost |

- The ray methods (3dgut, htgs, raygs) use their outline only to place the quad. Each pixel then finds where its ray passes closest to the splat's center in 3D, so the shading stays exact even where the outline is approximate.
- In the splat's whitened frame the ray is `o + t d`, and the density uses `|o × d|² / |d|²`, with `o × d` interpolated across the quad. The mathematically equal `|o|² - (o·d)² / |d|²` loses all precision to float32 rounding once a splat is thousands of times its own size away.
- Inside a scene, a ray-method splat whose ellipsoid contains or crosses the camera correctly covers the whole screen. In the benchmarks that meant 800 to 4,500 fragments per pixel, against ewa's 30 to 250.

The methods share the LoD opacity stretch, depth of field, culling, `boundFromCov`, the anti-aliasing filter, and screen clipping. ewa projects covariances directly; the ray methods need a rotation and scales, so they diagonalize each cov splat once. All four are in the same registry as an app's projections, registered without `define`'s checks, and `SplatProjection.get` returns their definitions.

## Writing a projection

A projection has three stages, and an app sets only what differs from the projection it extends.

| Stage | Runs | Does |
|---|---|---|
| `project` | once per splat, in the projection program | makes the splat's words, and with `sortDistance` its sort key |
| `vertex` | once per quad corner, in the draw | reads the words and places the corner |
| `fragment` | once per fragment, in the draw | gives the fragment's premultiplied color |

The `vertex` and `fragment` stages are each a function (the whole stage's TSL) or an object of **parts**, where an unset part keeps the base's part or its default. Uniforms, textures, and readers reach every stage by closure, so changing their values compiles nothing.

```ts
// A splat texture: ewa's placement on a quad that never shrinks, and a whole fragment stage
const image = texture(map);

SplatProjection.define("textured", {
  extends: "ewa",
  vertex: { quadSize: SplatProjection.fixedQuadSize },
  fragment({ varyings: v }) {
    const texel = image.sample(v.uv.div(v.cutoff).mul(0.5).add(0.5));
    return SplatProjection.output(v.rgb.mul(texel.rgb), v.opacity.mul(texel.a));
  },
});
```

The scenes `projection` and `gbuffer` of `/build/examples/scenes/index.html` (`examples/scenes/projections.ts`) define four projections, and the Spark ports `splat-texture` and `portal` one each. The page `/build/examples/projection-primer/index.html` teaches this API in eight short lessons that show every field of a definition with an example and a control, a step at a time; `examples/projection-primer/projections.ts` defines eleven projections, among them the one that draws the page's own text and `fixed`, which writes raygs's eye words again so that a quad keeps to its splat's axes, and `remixes/kept.ts` 71 short ones over ewa, each shown as the source it runs.

### Names: define, get, names, remove

| Member | What it does |
|---|---|
| `SplatProjection.define(name, def)` | registers a projection and returns its resolved definition. A built-in name throws. A name already registered is replaced: renderers using it rebuild at their next render, and the replaced definition's programs are freed unless another registered projection shares them |
| `SplatProjection.get(name)` | the resolved definition (`ResolvedSplatProjection`): after `extends`, frozen, with its `name` and every default part set. An unknown name throws, listing the registered ones |
| `SplatProjection.names()` | every registered name, the built-in methods first |
| `SplatProjection.remove(name)` | unregisters a projection and frees its programs, unless another registered projection shares them. A built-in or unknown name throws. A renderer still set to the name throws at its next render |
| `SplatProjection.METHODS` | the four built-in names |

`splatRenderer.method` takes any registered name, and assigning an unregistered one throws at the assignment. `ProjectionMethod` is the four built-in names or any string.

`extends: "<name>"` takes every unset member from a registered projection. Three members merge with the base's: `varyings` (the projection's are added), and `vertex` or `fragment` when given as parts (part by part; a function replaces the stage). To wrap a base's part, call it: `SplatProjection.get("ewa").vertex.placeCorner(ctx)`. A base's words are uint nodes that may be expressions, so a `project` that changes one copies it to a var of its own (`word.toVar()`) and returns that.

### The definition's members

| Member | Default | What it is |
|---|---|---|
| `extends` | none | the registered projection that unset members come from |
| `input` | the base's | `"splat"` (scales and a quaternion) or `"cov"` (a covariance): the form `project` gets |
| `headWords` | the base's | uint32 words per splat that every eye shares |
| `eyeWords` | the base's | uint32 words per splat for each eye |
| `varyings` | the base's, plus these | name to type: what the vertex stage writes and the fragment stage reads. A name is letters, digits, and `_`, starts with a letter, and has no `__` |
| `project(ctx)` | the base's | makes one splat's words |
| `sortDistance(ctx)` | the base's, else `SplatProjection.sortDistance` | the value the sort key is made from |
| `bind(data, context)` | the base's | called before each object's dispatch, to set the uniforms `project` reads |
| `vertex` | the base's | a function, or the parts `decode`, `quadSize`, `center`, `placeCorner` |
| `fragment` | the base's | a function, or the parts `distanceSquared`, `alpha`, `color`, `outputs` |
| `material(material)` | the base's | sets the draw material's state, once each time a renderer starts drawing with the projection |

- `headWords + eyeWords × eyes` is at most 12 (`SplatProjection.MAX_WORDS`) for the eye count in use: 3 word channels beside the sort keys in the writers' 4. `define` checks one eye, and a stereo render throws when two eyes pass the limit.
- Varying types: `float`, `vec2`, `vec3`, `vec4` are interpolated, and `uint`, `int`, `uvec2` to `uvec4`, `ivec2` to `ivec4` are flat. Every projection also has `rgb` (vec3), `opacity` (float), and `cutoff` (float), so those names and `position` cannot be declared.

### project: one splat's words

`project(ctx)` gets:

| Field | What it is |
|---|---|
| `splat` | the head-space splat (`PreparedSplat`): `form`, the `splat` struct var, `opacity` after the LoD stretch (0 to 5), and `stdDev`, the cutoff that opacity implies |
| `head` | the splat in the head's view (`SplatInView`): `frame`, and the `center` in view space, `clip`, `ndc`, and the depth of field `blur` |
| `eyes` | a JavaScript number, 1 or 2, so the loop over the eyes unrolls when the program is built |
| `params` | the param uniforms (`SplatParamNodes`) |

It returns `{ head, eyes, visible }`: `head` is `headWords` uint nodes, `eyes` one list of `eyeWords` uint nodes per eye, and `visible` a bool node that is true when any eye shows the splat (the GPU sort drops the rest). `SplatProjection.splatInView(splat, SplatProjection.eyeFrame(v), params)` gives the splat in eye `v`.

A projection that extends another appends its words after the base's (head words after the base's head words, each eye's after the base's eye words), so the base's parts keep reading the indices they know.

### sortDistance, sortRadial, and sortDepthBias

`sortDistance(ctx)` returns a float of 0 or more, where larger draws first; a non-finite value gives the invalid key. It gets `head`, `params`, and the nodes `sortRadial` and `sortDepthBias`, which are the renderer's or view's settings of those names. It does not get the splat struct, so the CPU sort's keys program keeps reading each generator in its cheapest form.

| Sort distance | The value |
|---|---|
| `SplatProjection.sortDistance` (default) | the radial one when `sortRadial` is true, else the depth one, switched without compiling |
| `SplatProjection.radialSortDistance` | the distance from the head, `length(head.center)` |
| `SplatProjection.depthSortDistance` | the depth along the head's viewing direction plus the bias, `-head.center.z + sortDepthBias` |

Every projection with the default shares one keys program per generator. More: [sorting.md](sorting.md#radial-and-depth-sorting).

### bind: values per object

`bind(data, context)` is plain JavaScript. It runs before each object's dispatch, in the projection program and in the keys program, with that object's `projectionData` (a field of `SplatObject`, read every render; `undefined` when the object has none) and the object's `SplatBindContext` (its matrices to world and head, and the view origin and direction), as a generator's `bind` gets. It sets the projection's own uniforms and readers, which `project` and `sortDistance` read.

The draw is one call for every object, so a per-object value reaches the vertex and fragment stages through a word:

```ts
const ewa = SplatProjection.get("ewa");
const layer = uniform(0, "uint");
const images = texture(arrayMap);

SplatProjection.define("decals", {
  extends: "ewa",
  headWords: ewa.headWords + 1,
  varyings: { layer: "uint" },
  bind: (data?: { layer: number }) => {
    layer.value = data?.layer ?? 0;
  },
  project(ctx) {
    const base = ewa.project(ctx);
    return { ...base, head: [...base.head, layer] };
  },
  vertex: {
    quadSize: SplatProjection.fixedQuadSize,
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      ctx.out.get("layer").assign(ctx.head[ewa.headWords]);
    },
  },
  fragment({ varyings: v }) {
    const texel = images.sample(v.uv.div(v.cutoff).mul(0.5).add(0.5)).depth(v.layer);
    return SplatProjection.output(v.rgb.mul(texel.rgb), v.opacity.mul(texel.a));
  },
});

new SplatCollection([
  { generator, data: a, count: a.splats.count, projectionData: { layer: 0 } },
  { generator, data: b, count: b.splats.count, projectionData: { layer: 3 } },
]);
```

### The vertex stage

A whole stage is `vertex(ctx)`, called for one corner of a splat's quad with `head` and `eye` (the splat's head words and the drawn eye's words), `view` (the eye, `EyeNodes`: `fromHead`, `fromHeadQuat`, `projection`, `isOrtho`, `renderSize`, `ndcZMin`), `corner` (a vec2 in [-1, 1]²), `params`, and `out` (`VertexOutputs`), whose `get(name)` returns the node of one output to assign or read. It assigns `out.get("position")` in clip space and the varyings the fragment stage reads, `rgb`, `opacity`, and `cutoff` included. A splat that assigns no position is not drawn. `get` throws for any other name. A varying may have any name, also a keyword of WGSL or GLSL such as `type` or `sample`: the shaders hold it as `vSplat_<name>`. After either kind of stage, Radix clamps `rgb` to 0 or more.

As parts, the stage runs in this order:

| Part | Gets | Returns | Default |
|---|---|---|---|
| `decode` | `{ head, eye }` | `{ visible, rgb, opacity }`: whether this eye draws the splat, its color and its stored opacity | required |
| `quadSize` | `{ opacity, params }` | `{ opacity, boundStdDev, cutoffStdDev }`: the opacity to draw with, the standard deviations the projected bound covers, and how many the quad should cover | `SplatProjection.gaussianQuadSize` |
| `center` | `{ head, eye, view }` | the splat's center in the eye's view space, a vec3 | none: the built-in methods have it |
| `placeCorner` | the whole stage's context, `boundStdDev`, `cutoffStdDev` | nothing: it assigns `position` and the declared varyings on `out` | required |

Before `placeCorner` runs, Radix writes `rgb`, `opacity`, and `cutoff` from what `decode` and `quadSize` returned, so `placeCorner` may assign any of them again, such as a color per corner. `gaussianQuadSize` undoes the LoD stretch and shrinks the quad to where a Gaussian of that opacity falls below `minAlpha`; `SplatProjection.fixedQuadSize` undoes the stretch and never shrinks, for fragments that are not Gaussians.

The stage does not call `center`. It is for a `placeCorner` that moves the base's quad by where its splat is, or makes a quad of its own about the splat:

```ts
const ewa = SplatProjection.get("ewa").vertex;
const size = uniform(0.02);

// Every splat as a round Gaussian of one size in view space
SplatProjection.define("beads", {
  extends: "ewa",
  vertex: {
    placeCorner(ctx) {
      // The base's varyings: uv is the corner in standard deviations
      ewa.placeCorner(ctx);
      const corner = ewa.center(ctx).add(vec3(ctx.corner.mul(size), 0));
      ctx.out.get("position").assign(ctx.view.projection.mul(vec4(corner, 1)));
    },
  },
});
```

### The fragment stage

Every fragment context has `varyings` (the declared ones and `rgb`, `opacity`, `cutoff`), `params`, and `view` (the eye being drawn). A whole stage is `fragment(ctx)`, which returns the premultiplied color as a vec4, or `{ output, ...named }` with that color as `output` beside named values. `SplatProjection.output(rgb, alpha)` is the usual tail: the `minAlpha` discard, the linear encoding where the target stores linear color, and the premultiply. It draws an alpha above 1 as 1, so a stage may multiply `opacity`, which is above 1 for a LoD-stretched splat, by a texel or a shape.

As parts, the stage runs in this order:

| Part | Gets, beside the context | Returns | Default |
|---|---|---|---|
| `distanceSquared` | | the fragment's squared Mahalanobis distance from the splat's center | none: the default `alpha` needs it |
| `alpha` | `distanceSquared` | the fragment's alpha; it may discard | `SplatProjection.gaussianAlpha`: discards past `cutoff`, then the Gaussian falloff with the LoD shaping |
| `color` | `rgb`, `alpha` | `{ rgb, alpha }`, the final sRGB color and alpha | unchanged |
| `outputs` | the final `rgb`, `alpha` | named values for a multiple-render-target pass | none |

Radix applies `SplatProjection.output` between `color` and `outputs`, and `outputs` gets the alpha it drew with, at most 1.

### Named outputs and multiple render targets

A render to the canvas or to one target writes only the color. Inside a three `pass()` with an MRT, the color goes to the texture named `output` and each named value to the texture of its name, so splats write a G-buffer in the same draw:

```ts
const ewa = SplatProjection.get("ewa");

SplatProjection.define("depthOut", {
  extends: "ewa",
  varyings: { viewDepth: "float" },
  vertex: {
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      // A quad's corners share one w, the splat's view depth
      ctx.out.get("viewDepth").assign(ctx.out.get("position").w);
    },
  },
  fragment: {
    outputs: ({ varyings: v, alpha }) => ({ viewDepth: SplatProjection.weighted(v.viewDepth, alpha) }),
  },
});

const scenePass = pass(scene, camera);
// What meshes write to each target, every target blending as its material does,
// and the weighted one cleared to no coverage
scenePass.setMRT(
  SplatRenderer.blendOutputs(mrt({ output, viewDepth: vec4(positionView.z.negate(), 0, 0, 1) }))
    .setClearColor("viewDepth", 0x000000, 0),
);
const depth = scenePass.getTextureNode("viewDepth");  // .r / .a is the expected view depth
```

- Names the pass lacks are dropped. Targets the projection does not name get zero. An MRT with no texture named `output` gets no color from splats, and Radix warns once.
- The color is encoded for the texture named `output` (linear, or sRGB for an 8-bit texture without an sRGB color space), wherever it is among the targets.
- Every built-in method draws inside an MRT pass too; without named outputs it writes its color and zeros.
- **Blend modes.** three blends only `output` by default, and a target that does not blend is overwritten by each splat fragment: a named target keeps only the frontmost splat's premultiplied value, and a target the projection does not name is zeroed under every splat. `SplatRenderer.blendOutputs(mrtNode)` sets every output without a blend mode to blend as each material does (`new BlendMode(MaterialBlending)`), under which a zero leaves a target as it was. Opaque materials do not blend either way.
- **Weighted values.** Splats blend, so a target holds what its blend makes of them. With the draw's premultiplied "over" blend, `SplatProjection.weighted(value, alpha)` (`vec4(value × alpha, alpha)`; a float fills r, g, and b) makes a float target hold the alpha-weighted sum and the coverage, and the reader divides by alpha. Writing alpha as 0 or 1 by a threshold keeps the frontmost splat past it. A per-pixel median needs front-to-back accumulation, which this draw does not do.
- **Clear colors.** On both backends three clears every target after the first to opaque black, and the first to the renderer's clear color. For a weighted target whose coverage matters, set `mrtNode.setClearColor(name, 0x000000, 0)`.
- **The name `depth`** is three's: every standard material takes an MRT output of that name as its fragment depth, and a pass's `depth` texture is its depth buffer. `define` rejects it, and `output`, as an output name.
- Splats blend into half-float and 8-bit targets. A format that cannot blend (an integer format, or 32-bit float without the device's `float32-blendable` feature) can take no blend mode, so such a target is overwritten under every splat fragment like any target without one.
- On WebGPU, three reuses a pipeline when only an MRT's blend modes differ, so set them before the first render. On WebGL2 without `OES_draw_buffers_indexed`, every target takes the material's blend.
- A pass draws its scene once per frame of three's: a second `pipeline.render()` in the same frame reuses the pass's textures.

The `gbuffer` scene writes view depth and velocity this way and feeds a motion blur and a depth of field ([recipes.md](recipes.md#depth-of-field-and-motion-blur-from-a-g-buffer)).

### material: blend and depth state

`material(material)` sets the state of the renderer's `NodeMaterial`. Radix calls it once each time a renderer starts drawing with the projection: when the renderer is made with it, and at the next render after its `method` changes or the name is defined again. Before the call, Radix sets the material back to a new `NodeMaterial`'s state and then to its own blend, depth, and side, so nothing set under one projection reaches the next. The callback is for the blend factors, `depthTest`, `depthWrite`, `depthNode`, `alphaToCoverage`, and `side`. Radix builds `vertexNode` and `fragmentNode` from the stages, and a callback that replaces either throws: a change to the position or the color goes in the vertex or fragment stage. three ignores `mrtNode` and `alphaHash` on a material with its own `fragmentNode`: several targets go through named outputs, and hashed alpha is a discard in the fragment stage.

```ts
SplatProjection.define("glow", {
  extends: "ewa",
  material(material) {
    material.blendDst = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneFactor;
  },
});
```

An app may also set properties of `splatRenderer.material` itself, such as `depthTest = false`. They last until the renderer's projection changes, which resets the material as above.

### What define checks

`define` throws for an empty name, an unknown base, a built-in name, a missing `input`, word counts, `project`, or stage, a varying with a reserved name, a name that is not allowed, or an unknown type, parts without `decode` or `placeCorner`, a `center` that is not a function, and fragment parts with neither `distanceSquared` nor an `alpha` of their own. It also calls `project` (for 1 and 2 eyes) and the fragment stage once on placeholder nodes, so a `project` that returns the wrong number of words, a fragment stage that returns no color, and a reserved output name throw where the projection is defined. Those functions should only build nodes. The vertex stage first runs when a renderer draws with the projection, and `material` when a renderer is made with it or changes to it, so a mistake in them throws there.

### Helpers

The statics of `SplatProjection` are what the built-in methods are made of. The word codecs follow the built-in methods' word layouts, which may change between versions.

| Group | Statics |
|---|---|
| default parts | `gaussianQuadSize`, `fixedQuadSize`, `gaussianAlpha`, `output(rgb, alpha)`, `weighted(value, alpha)` |
| sort distances | `sortDistance`, `radialSortDistance`, `depthSortDistance` |
| frames | `eyeFrame(v)` (an eye's matrix from head space and its lens, `ViewFrame`), `splatInView(splat, frame, params)`, `frameQuat(frame, quaternion)` |
| culls (bool nodes, true to cull) | `cullInvisible(splat, params)`, `cullDepth(inView)`, `cullClipXY(inView, params)` |
| splat shape in a frame | `viewCov(splat, frame)`, `viewBasis(splat, frame)`, `mipInflate(inView, quat, scales, opacity, params)` |
| 2D bounds (`Bound`: `ndc`, `angle`, `scales` in pixels) | `makeBound()`, `boundFromCov(a, b, d, stdDev, params, bound)`, `screenBound(frame, params, bound)`, `clipBoundToScreen(renderSize, bound)`, `boundCorner(bound, center, corner, projection, renderSize, out)` |
| word codecs | `encodeNdc` / `decodeNdc`, `encodeDepth20` / `decodeDepth20`, `encodeAngle12` / `decodeAngle12`, `encodeLogScale` / `decodeLogScale`, `encodeOpacity` / `decodeOpacity`, `storedOpacity`, `encodeCenter` / `decodeCenter`, `encodeBound` / `decodeBound` |
| rays | `rayVertex`, `rayDensity(varyings)`, `mahalanobis2(center, quat, scales)`, `unproject(ndc, viewZ, projection)` |
| falloff | `fragmentAlpha(distanceSquared, opacity, falloff)` |

`GpuEncoding` and `GpuSplatMath` hold the general codecs and quaternion math ([encoding.md](encoding.md)).

### Types

| Type | What it is |
|---|---|
| `SplatProjectionDef` | what `define` takes |
| `ResolvedSplatProjection`, `BuiltinSplatProjection` | what `define` and `get` return; a built-in's stages are parts |
| `BuiltinProjection`, `ProjectionMethod`, `ProjectionInputs` | the four names; those or any registered name; the splat form each of the four reads |
| `SplatForm`, `SplatNodeOf`, `PreparedSplat`, `SplatInView`, `ViewFrame`, `Bound` | `"splat"` or `"cov"`; the struct node of a form; the splat `project` gets; a splat in a frame; a head or eye frame; a 2D bound |
| `ProjectContext`, `ProjectedWords`, `SortDistanceContext` | what `project` gets and returns; what `sortDistance` gets |
| `VertexContext`, `VertexOutputs`, `VertexParts`, `ResolvedVertexParts`, `SplatLook`, `QuadSizeContext`, `QuadSize`, `PlaceCornerContext` | the vertex stage's context, its `out`, and its parts (with defaults set), and what `decode`, `quadSize`, and `placeCorner` get or return |
| `FragmentContext`, `FragmentParts`, `ResolvedFragmentParts`, `AlphaContext`, `ShadeContext`, `FragmentResult` | the fragment stage's context and parts (with defaults set), what `alpha` gets, what `color` and `outputs` get, and what a whole stage returns |
| `SplatVaryings`, `SplatVaryingType` | the varying nodes by name; a varying's type |
| `EyeNodes`, `SplatParamNodes` | an eye's uniforms; the param uniforms |

### Gotchas

- **Opacity above 1 is a LoD stretch.** `project` gets it stretched (1 to 5), `storedOpacity` squashes it to 1 to 2 for `encodeOpacity`, and `quadSize` gets the stored value back and undoes the squash, so the `opacity` varying is above 1 for such a splat. `gaussianAlpha` shapes it, and `SplatProjection.output` draws an alpha above 1 as 1. With `lodInflate` the splat is grown instead and the opacity is 1.
- **A culled eye.** `decode`'s `visible` is how an eye skips a splat. The built-ins mark it with a zero word, which `encodeOpacity` and `encodeBound` never write for a drawn splat.
- **Stereo.** `project` runs once for both eyes and writes each eye's words. `ewa`'s uv follows the screen-space ellipse, whose angle is on [0, π), so an image on it may turn by half a turn. The fragment stage's `view` is checked with three's sub-camera stereo, and is untested with WebXR multiview.
- **Programs.** A projection's program is keyed on its `project` and `sortDistance` functions, its `input`, and its word counts, so projections that differ only in the draw share programs and switching between them compiles only the draw. Defining a projection again with new functions compiles again.
- **`extends` reads the base when the projection is defined.** Redefining a base does not change projections already made from it.

## The camera: head and eyes

Every splat is read once and projected for all eyes; the loop over the eyes unrolls in JavaScript when the shader is built.

- The **head** is the camera, or in an XR session the middle of the two eyes ([xr.md](xr.md#head-and-eyes)). Splats reach the projection in head space. Words the eyes share are computed once, in head space: the center, color, opacity, rotation and scales, and the filter inflation.
- Each **eye** computes only what differs, through `fromHead` (a uniform per eye; the identity in mono): its 2D bound or, for raygs, its quad frame.
- The draw rebuilds eye-space data from the head words with the same `fromHead`. In the draw's shaders, `SplatCamera.viewIndex` is the eye being drawn.
- `SplatCamera.set(renderer, camera)` (or `setViews({ head, eyes, size, ndcZMin })`) sets the uniforms. The size comes from an `ArrayCamera`'s viewport, the render target, or the canvas. It never modifies the camera: when an eye's projection uses the other clip-space convention (a camera made for WebGL used on WebGPU), the uniforms hold a converted projection.
- The ray methods inflate splats by the head's pixel footprint, exact in mono and nearly exact for each eye in stereo.

## Words

The words of one splat (the head words, then each eye's) fill the `uint32x4` channels `w0`, `w1`, and `w2` of the bundle `projected`; the last channel is `uint32x2` when only 1 or 2 words remain. In the table, semicolons separate words:

| Method | Head words | Words per eye | Mono | Stereo |
|---|---|---|---|---|
| ewa | none | ndc 2x16; depth20 and angle12; rgb; opacity8 and 2x12 log2 scales | 4 words, 16 B | 8 words, 32 B |
| 3dgut, htgs | center direction; center distance; rgb; quat; 2 half log scales; 1 half log scale, opacity8 and the center direction's low bits | bound ndc 2x16; angle10 and 2x11 log2 scales | 8 words, 32 B | 10 words, 40 B |
| raygs | center direction; center distance; rgb; opacity8 and the center direction's low bits | frame quat; float32 c²; 2 half log axis lengths | 7 words, 32 B | 10 words, 40 B |

- `center` is an octahedral direction of 20 + 20 bits (the top 16 + 16 in the first head word, the low 4 + 4 in bits 24 to 31 of the last head word) and a float32 distance from the head. The direction is within 4e-6 rad, 0.3 px at 4K through a 0.5° lens. The distance is the only depth value, and it is precise enough for ray evaluation and the sort.
- ewa's `depth20` is the view depth's float32 bits above 2^-14, rounded to 20: 5 exponent bits (2^-14 to 2^18 units) and 15 mantissa bits, so steps of 1.5e-5 to 3e-5 of the distance (1.5 to 3 cm at 1 km). Its `angle12` is the bound's angle on [0, π) in steps of π / 4096. The depth only places the quad for the depth test: the sort keys come from the unquantized distance.
- Quaternions in words are `QuatOct32` codes.
- The ray methods' bounds are rounded outward, since their quads only need to cover the splat.
- An eye is culled when its opacity byte (ewa) or its second word (the others) is zero.
- The sort key adds 4 B per splat: 20 / 36 B (mono / stereo) for ewa and 36 / 44 B for the ray methods. Every layout fits both writers' limits of 4 channels and 64 B.

## Sort keys

The bundle `sortKeys` (`SortKeys.KEYS`) holds one RGBA8 texel per splat: a back-to-front key from the projection's sort distance, by default the splat's distance to the head (`GpuSortKeys.compute`, then `pack`). The width (16, 24, or 32 bits), `sortRadial`, and `sortDepthBias` are uniforms. `cullKeys` (a uniform) chooses which splats get the invalid key. For the GPU sort, which compacts invalid keys away, these are the splats culled in every eye. For the CPU sort, whose order arrives late, they are only invisible splats and splats outside `sortGuard`, and the draw culls per eye. More: [sorting.md](sorting.md#sort-keys).

## The draw

- The draw has no vertex attributes, only an index buffer of 1024 quads (`quadIndices`: `4q + [0, 1, 2, 2, 1, 3]`). It is a single draw call, and each instance draws 1024 splats (`WgpuSplatSorter.QUADS_PER_INSTANCE`): splat `instanceIndex × 1024 + vertexIndex / 4`, with the corner in bits 0 and 1 of `vertexIndex`. GPUs run vertex shaders in batches, and an instance per quad left most of each batch idle (10-15% of the draw).
- Because the draw is indexed, each quad's 2 shared corners are shaded once: 4 vertex shader invocations per splat, not 6.
- The order comes from the GPU sorter's values (an indirect draw) or from the applied CPU order's index list. The vertex stage loads the splat's words, rebuilds its eye-space data, and places the corner; the varyings a projection declares are written explicitly, so the fragment stage repeats none of the vertex work.
- There is one material, built against real (empty) projected arrays from the start, and rebuilt in place when the method, its definition, the eye count, or the order source changes.
- The material's `fragmentNode` is an output struct made for each render context: the color alone, or one member per texture of an MRT pass's target. A draw with fewer outputs than its pass has targets is rejected by WebGPU and by WebGL2.
- Splats blend premultiplied "over" (one, one minus source alpha), back to front, in sRGB-encoded color as they were trained; they test depth but do not write it, so opaque meshes drawn first hide them. A projection's `material` callback may change this.

## Params

`SplatParams` holds the defaults and the uniform nodes every program and draw reads (`SplatParams.nodes`, set before each dispatch and draw). `SplatViewParams` (`maxStdDev`, `minAlpha`, `falloff`) are read by the draw too, so there is one set per render. `SplatObjectParams` (`lodInflate`, `blurAmount`, `preBlurAmount`, `clipXY`, `minPixelRadius`, `maxPixelRadius`, `minContribution`, `focalDistance`, `apertureTan`, and `sortGuard`) are set per object. Renderers, views, and objects hold plain values. Every param and its default: [params.md](params.md).

With `lodInflate`, the projection grows a stretched splat (an opacity above 1) and stores opacity 1; without it, the stretched opacity is stored as is, and the draw treats any stored opacity above 1 as a stretch.

## Inside: SplatProjectionProgram and the dispatch

These are internal to `render/`; the tests import them by path.

```ts
// What SplatRenderer does on each render

// Its settings, with the render's view's over them
const settings = splatRenderer.settingsOf(view);

// The head plus 1 eye, or 2 eyes from an XR ArrayCamera
SplatCamera.set(renderer, camera);

const projection = SplatProjectionProgram.of(settings.method);
const arrays = new GpuArrays({
  renderer,
  bundles: projection.outputs(SplatCamera.eyes),
  storage: true,
});

projectCollection({
  renderer,
  settings,
  collection: settings.collection,
  arrays,
  pass: "full",
  cullKeys: true,
});
```

`SplatProjectionProgram.of(name)` returns the object of a registered projection:

- `def` (the resolved definition), `input`, `headWords`, `eyeWords`, and `words(eyes)`.
- `programId` and `keysId`: projections with the same one share their projection programs or their keys programs.
- `bundle(eyes)` / `outputs(eyes)`: the `projected` bundle (`w0`, `w1`, ...) and a projection writer's outputs (`projected` and `sortKeys`).
- `project(splatNode, eyes)`: the TSL that projects one head-space splat; returns its words, whether any eye shows it, whether it is invisible regardless of the view (zero opacity or size), and its sort distance.
- `write(splat, eyes)`: the writer body that projects `splat(index)` and writes its sort key. `writeKeys(splat, form, eyes)`: a body that writes only the sort key (the CPU sort's pass). `SplatProjectionProgram.setKeys(bits, cull, radial, depthBias)`: the key and sort uniforms.
- For the draw: `reader(eyes)`, `loadWords(reader, eyes, index)`, `vertexFields()`, `vertexStruct()`, `vertexOutputs(vertex)`, `varyingNodes()`, `vertexStage(ctx)`, and `fragmentStage(ctx)`.
