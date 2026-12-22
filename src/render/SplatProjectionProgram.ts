// One registered projection: its resolved definition, its words, the writer bodies and the draw's stages
import { defineBundle, type BundleDef } from "../core/bundles.js";
import type { ArrayFormat } from "../core/formats.js";
import { SortKeys } from "../core/sort.js";
import { GpuArrayReader } from "../gpu/GpuArrayReader.js";
import { GpuSortKeys } from "../gpu/sortKey.tsl.js";
import { GpuSplats } from "../gpu/splats.tsl.js";
import { TSL, type TslNode } from "../gpu/tsl.js";
import {
  centerInView,
  cullInvisible,
  drawnAlpha,
  eyeFrame,
  gaussianAlpha,
  gaussianQuadSize,
  headFrame,
  inSortGuard,
  premultiplied,
  prepareSplat,
  sortDistance,
  splatInView,
  type PreparedSplat,
  type SplatForm,
  type SplatInView,
  type SplatNodeOf,
  type SplatVaryings,
  type VertexOutputs,
} from "./projection.tsl.js";
import {
  BUILTIN_PROJECTIONS,
  type BuiltinProjection,
  type FragmentContext,
  type FragmentParts,
  type ProjectedWords,
  type ResolvedFragmentParts,
  type ResolvedSplatProjection,
  type SplatProjectionDef,
  type SplatVaryingType,
  type VertexContext,
  type VertexParts,
} from "./projections.tsl.js";
import { SplatCamera } from "./splatCamera.js";
import { SplatParams, type SplatParamNodes } from "./splatParams.js";

const {
  If,
  max,
  select,
  struct,
  uint,
  uniform,
  uvec2,
  uvec4,
  varyingProperty,
  vec3,
} = TSL;

// Set per dispatch. Without cullKeys, only invisible splats and those outside
// sortGuard get the invalid key.
const sortBits = uniform(32, "uint");
const cullKeys = uniform(1, "uint");
const sortRadial = uniform(1, "uint");
const sortDepthBias = uniform(1);

// 3 word channels beside the sort keys in the writers' 4
const MAX_WORDS = 12;
const BUILTIN: readonly BuiltinProjection[] = ["ewa", "3dgut", "htgs", "raygs"];
const STANDARD_VARYINGS = {
  rgb: "vec3",
  opacity: "float",
  cutoff: "float",
} as const;
const RESERVED_VARYINGS = ["position", ...Object.keys(STANDARD_VARYINGS)];
// A vertex output's name in the shaders, where the name alone could be a keyword of WGSL or GLSL
const shaderName = (name: string) => `vSplat_${name}`;
const VARYING_TYPES: readonly SplatVaryingType[] = [
  "float",
  "vec2",
  "vec3",
  "vec4",
  "uint",
  "uvec2",
  "uvec3",
  "uvec4",
  "int",
  "ivec2",
  "ivec3",
  "ivec4",
];
// three's own: materials take an MRT output named depth as their fragment depth
const RESERVED_OUTPUTS = ["output", "depth"];

export interface ProjectedSchema {
  [name: string]: BundleDef;
  projected: BundleDef;
  sortKeys: typeof SortKeys.KEYS;
}

export interface ProjectionOutputs {
  projected: Record<string, TslNode>;
  sortKeys: { key: TslNode };
}

export interface KeyOutputs {
  sortKeys: { key: TslNode };
}

export interface FragmentOutputs {
  // The premultiplied color
  output: TslNode;
  named: Record<string, TslNode>;
}

// 4 components per channel, 2 in the last when 1 or 2 words remain
function wordChannels(words: number): number[] {
  const channels: number[] = [];
  for (let left = words; left > 0; left -= 4) {
    channels.push(left > 2 ? 4 : 2);
  }
  return channels;
}

// Whether a splat is within sortGuard of an eye's view: always true when it is 0.
// One eye is the head. Two have lenses of their own, so each is asked.
const guarded = (
  prepared: PreparedSplat,
  head: SplatInView,
  eyes: number,
  params: SplatParamNodes,
) => {
  const views =
    eyes === 1
      ? [head]
      : Array.from({ length: eyes }, (_, v) =>
          centerInView(prepared, eyeFrame(v)),
        );
  return views.reduce(
    (any: TslNode, view) =>
      any.or(inSortGuard(prepared, view, params.sortGuard, params)),
    params.sortGuard.lessThanEqual(0.0),
  );
};

const sortContext = (head: SplatInView, params: SplatParamNodes) => ({
  head,
  params,
  sortRadial: sortRadial.equal(uint(1)),
  sortDepthBias,
});

// Programs are shared by the functions that make them, so each function gets a number
const functionIds = new WeakMap<object, number>();
let nextFunctionId = 0;

function idOf(fn: object) {
  let id = functionIds.get(fn);
  if (id === undefined) {
    id = nextFunctionId++;
    functionIds.set(fn, id);
  }
  return id;
}

const registry = new Map<string, SplatProjectionProgram>();
// How many registered projections use each program id
const uses = new Map<string, number>();
const releaseListeners = new Set<(id: string) => void>();

// Runs TSL that needs a stack outside a shader build, to check what it returns
function dryRun<T>(run: () => T): T {
  const previous = TSL.getCurrentStack();
  TSL.setCurrentStack(TSL.stack());
  try {
    return run();
  } finally {
    TSL.setCurrentStack(previous);
  }
}

// A function replaces the stage, and parts merge with the base's parts
function mergeStage<P extends object, S>(
  own: P | S | undefined,
  base: P | S | undefined,
): P | S | undefined {
  if (own === undefined || typeof own === "function") {
    return own ?? base;
  }
  const defined = Object.fromEntries(
    Object.entries(own as object).filter(([, part]) => part !== undefined),
  ) as P;
  return base !== undefined && typeof base !== "function"
    ? { ...(base as P), ...defined }
    : defined;
}

function resolve(
  name: string,
  def: SplatProjectionDef,
): ResolvedSplatProjection {
  const fail = (what: string): never => {
    throw new Error(`SplatProjection.define("${name}"): ${what}`);
  };
  const base =
    def.extends === undefined
      ? undefined
      : SplatProjectionProgram.of(def.extends).def;
  const need = <T>(value: T | undefined, what: string): T =>
    value ?? fail(`it needs ${what}`);

  const input = need(def.input ?? base?.input, 'an input, "splat" or "cov"');
  if (input !== "splat" && input !== "cov") {
    fail(`input is "${String(input)}", not "splat" or "cov"`);
  }
  const headWords = need(def.headWords ?? base?.headWords, "headWords");
  const eyeWords = need(def.eyeWords ?? base?.eyeWords, "eyeWords");
  for (const [key, count] of [
    ["headWords", headWords],
    ["eyeWords", eyeWords],
  ] as const) {
    if (!Number.isInteger(count) || count < 0) {
      fail(`${key} is ${count}, not a whole number of 0 or more`);
    }
  }
  if (headWords + eyeWords < 1 || headWords + eyeWords > MAX_WORDS) {
    fail(
      `${headWords} head words and ${eyeWords} eye words make ${headWords + eyeWords} words for one eye (1 to ${MAX_WORDS})`,
    );
  }

  const varyings = { ...base?.varyings, ...def.varyings };
  for (const [varying, type] of Object.entries(varyings)) {
    if (RESERVED_VARYINGS.includes(varying)) {
      fail(`the varying "${varying}" is one every projection has`);
    }
    // GLSL reserves names with __
    if (!/^[A-Za-z]\w*$/.test(varying) || varying.includes("__")) {
      fail(
        `"${varying}" is not a varying name (letters, digits and _, starting with a letter, without __)`,
      );
    }
    if (!VARYING_TYPES.includes(type)) {
      fail(
        `the varying "${varying}" has the type "${String(type)}" (one of ${VARYING_TYPES.join(", ")})`,
      );
    }
  }

  const functions = {
    project: need(def.project ?? base?.project, "project"),
    sortDistance: def.sortDistance ?? base?.sortDistance ?? sortDistance,
    bind: def.bind ?? base?.bind,
    material: def.material ?? base?.material,
  };
  for (const [key, value] of Object.entries(functions)) {
    if (value !== undefined && typeof value !== "function") {
      fail(`${key} is not a function`);
    }
  }

  let vertex = need(
    mergeStage<Partial<VertexParts>, (ctx: VertexContext) => void>(
      def.vertex,
      base?.vertex,
    ),
    "a vertex stage",
  );
  if (typeof vertex !== "function") {
    vertex = Object.freeze({ quadSize: gaussianQuadSize, ...vertex });
    for (const part of ["decode", "quadSize", "placeCorner"] as const) {
      if (typeof vertex[part] !== "function") {
        fail(`the vertex parts need ${part}`);
      }
    }
    if (vertex.center !== undefined && typeof vertex.center !== "function") {
      fail("the vertex part center is not a function");
    }
  }

  let fragment = need(
    mergeStage<FragmentParts, ResolvedSplatProjection["fragment"]>(
      def.fragment,
      base?.fragment,
    ),
    "a fragment stage",
  );
  if (typeof fragment !== "function") {
    const parts: ResolvedFragmentParts = {
      alpha: gaussianAlpha,
      color: ({ rgb, alpha }) => ({ rgb, alpha }),
      outputs: () => ({}),
      ...fragment,
    };
    for (const part of ["alpha", "color", "outputs"] as const) {
      if (typeof parts[part] !== "function") {
        fail(`the fragment part ${part} is not a function`);
      }
    }
    if (
      parts.alpha === gaussianAlpha &&
      typeof parts.distanceSquared !== "function"
    ) {
      fail("the fragment parts need distanceSquared, or an alpha of their own");
    }
    fragment = Object.freeze(parts);
  }

  return Object.freeze({
    name,
    input,
    headWords,
    eyeWords,
    varyings: Object.freeze(varyings),
    ...functions,
    vertex: vertex as ResolvedSplatProjection["vertex"],
    fragment: fragment as ResolvedSplatProjection["fragment"],
  });
}

export class SplatProjectionProgram<F extends SplatForm = SplatForm> {
  static readonly BUILTIN = BUILTIN;
  static readonly MAX_WORDS = MAX_WORDS;

  readonly def: ResolvedSplatProjection<F>;
  // Projections with one programId share their projection programs, and with
  // one keysId their key programs
  readonly programId: string;
  readonly keysId: string;

  private constructor(def: ResolvedSplatProjection<F>) {
    this.def = def;
    const sort =
      def.sortDistance === sortDistance ? "" : `${idOf(def.sortDistance)}`;
    this.programId = `project${idOf(def.project)}_${sort}_${def.input}_${def.headWords}_${def.eyeWords}`;
    this.keysId = `keys${sort}`;
  }

  get name(): string {
    return this.def.name;
  }

  get input(): F {
    return this.def.input;
  }

  get headWords(): number {
    return this.def.headWords;
  }

  get eyeWords(): number {
    return this.def.eyeWords;
  }

  // The default sort distance is radial or by depth, as the sort settings say
  get hasDefaultSort(): boolean {
    return this.def.sortDistance === sortDistance;
  }

  static of(name: string): SplatProjectionProgram {
    const program = registry.get(name);
    if (!program) {
      throw new Error(
        `SplatProjection: no projection named "${String(name)}" (registered: ${[...registry.keys()].join(", ")})`,
      );
    }
    return program;
  }

  static names(): string[] {
    return [...registry.keys()];
  }

  // A projection of the name already registered is replaced, and its programs
  // freed unless another registered projection shares them
  static define(
    name: string,
    def: SplatProjectionDef,
    builtin = false,
  ): SplatProjectionProgram {
    if (typeof name !== "string" || name === "") {
      throw new Error("SplatProjection.define: a projection needs a name");
    }
    if (!builtin && BUILTIN.includes(name as BuiltinProjection)) {
      throw new Error(
        `SplatProjection.define: "${name}" is a built-in projection`,
      );
    }
    const program = new SplatProjectionProgram(resolve(name, def));
    if (!builtin) {
      program.check();
    }
    const previous = registry.get(name);
    registry.set(name, program);
    program.retain();
    previous?.release();
    return program;
  }

  static remove(name: string) {
    if (BUILTIN.includes(name as BuiltinProjection)) {
      throw new Error(
        `SplatProjection.remove: "${name}" is a built-in projection`,
      );
    }
    const program = SplatProjectionProgram.of(name);
    registry.delete(name);
    program.release();
  }

  // Called with a programId or keysId no registered projection uses any more
  static onRelease(listener: (id: string) => void) {
    releaseListeners.add(listener);
  }

  static setKeys(bits: number, cull: boolean, radial = true, depthBias = 1) {
    sortBits.value = bits;
    cullKeys.value = cull ? 1 : 0;
    sortRadial.value = radial ? 1 : 0;
    sortDepthBias.value = depthBias;
  }

  words(eyes: number) {
    const words = this.headWords + this.eyeWords * eyes;
    if (words > MAX_WORDS) {
      throw new Error(
        `SplatProjection "${this.name}": ${words} words for ${eyes} eyes (at most ${MAX_WORDS})`,
      );
    }
    return words;
  }

  bundle(eyes: number): BundleDef {
    const channels: Record<string, ArrayFormat> = {};
    wordChannels(this.words(eyes)).forEach((components, c) => {
      channels[`w${c}`] = components === 4 ? "uint32x4" : "uint32x2";
    });
    return defineBundle(channels, { serialize: false });
  }

  outputs(eyes: number): ProjectedSchema {
    return { projected: this.bundle(eyes), sortKeys: SortKeys.KEYS };
  }

  reader(eyes: number): GpuArrayReader {
    return new GpuArrayReader(this.bundle(eyes));
  }

  loadWords(reader: GpuArrayReader, eyes: number, index: TslNode): TslNode[] {
    const words: TslNode[] = [];
    wordChannels(this.words(eyes)).forEach((components, c) => {
      const texel = reader.load(`w${c}`, index).toVar();
      words.push(
        ...["x", "y", "z", "w"].slice(0, components).map((k) => texel[k]),
      );
    });
    return words.slice(0, this.words(eyes));
  }

  project(splat: SplatNodeOf<F>, eyes: number) {
    const params = SplatParams.nodes;
    const prepared = prepareSplat(splat, this.input, params);
    const head = splatInView(prepared, headFrame(), params);
    const projected = this.def.project({ splat: prepared, head, eyes, params });
    return {
      words: this.flatten(projected, eyes),
      visible: projected.visible,
      invisible: cullInvisible(prepared, params),
      guarded: guarded(prepared, head, eyes, params),
      distance: this.def.sortDistance(sortContext(head, params)),
    };
  }

  write(splat: (index: TslNode) => SplatNodeOf<F>, eyes: number) {
    return (index: TslNode, out: ProjectionOutputs) => {
      const { words, visible, invisible, guarded, distance } = this.project(
        splat(index),
        eyes,
      );

      wordChannels(words.length).forEach((components, c) => {
        const w = (i: number) => words[c * 4 + i] ?? uint(0);
        out.projected[`w${c}`].assign(
          components === 4 ? uvec4(w(0), w(1), w(2), w(3)) : uvec2(w(0), w(1)),
        );
      });

      const keyed = select(
        cullKeys.equal(uint(1)),
        visible,
        invisible.not().and(guarded),
      );
      out.sortKeys.key.assign(
        GpuSortKeys.pack(
          select(
            keyed,
            GpuSortKeys.compute(distance, sortBits),
            GpuSortKeys.invalid(sortBits),
          ),
        ),
      );
    };
  }

  // A key-only writer body, for a splat in either form. Invisible splats and
  // those outside sortGuard get the invalid key.
  writeKeys<K extends SplatForm>(
    splat: (index: TslNode) => SplatNodeOf<K>,
    form: K,
    eyes: number,
  ) {
    return (index: TslNode, out: KeyOutputs) => {
      const params = SplatParams.nodes;
      const prepared = prepareSplat(splat(index), form, params);
      const head = splatInView(prepared, headFrame(), params);
      const keyed = cullInvisible(prepared, params)
        .not()
        .and(guarded(prepared, head, eyes, params));
      const distance = this.def.sortDistance(sortContext(head, params));
      out.sortKeys.key.assign(
        GpuSortKeys.pack(
          select(
            keyed,
            GpuSortKeys.compute(distance, sortBits),
            GpuSortKeys.invalid(sortBits),
          ),
        ),
      );
    };
  }

  // What a vertex stage assigns: the position, the declared varyings, then the standard ones
  vertexFields(): Record<string, string> {
    return { position: "vec4", ...this.def.varyings, ...STANDARD_VARYINGS };
  }

  // The draw's vertex struct, a member per field
  vertexStruct(): () => TslNode {
    const members = Object.entries(this.vertexFields()).map(([name, type]) => [
      shaderName(name),
      type,
    ]);
    return struct(Object.fromEntries(members), "SplatDrawVertex");
  }

  // A vertex stage's out, over a var of the draw's vertex struct
  vertexOutputs(vertex: TslNode): VertexOutputs {
    const fields = this.vertexFields();
    return {
      get: (name) => {
        if (!Object.hasOwn(fields, name)) {
          throw new Error(
            `SplatProjection "${this.name}": "${name}" is not one of its vertex outputs (${Object.keys(fields).join(", ")})`,
          );
        }
        return vertex.get(shaderName(name));
      },
    };
  }

  // One varyingProperty per varying, for both stages of a draw
  varyingNodes(): SplatVaryings {
    const types = { ...this.def.varyings, ...STANDARD_VARYINGS };
    return Object.fromEntries(
      Object.entries(types).map(([name, type]) => [
        name,
        varyingProperty(type, shaderName(name)),
      ]),
    );
  }

  // Fills ctx.out for one corner. A splat this eye does not draw keeps the
  // position the draw set, which is clipped.
  vertexStage(ctx: VertexContext) {
    const vertex = this.def.vertex;
    const { head, eye, params, out } = ctx;
    if (typeof vertex === "function") {
      vertex(ctx);
    } else {
      const look = vertex.decode({ head, eye });
      If(look.visible, () => {
        const size = vertex.quadSize({ opacity: look.opacity, params });
        // Before placeCorner, which may assign them itself
        out.get("rgb").assign(look.rgb);
        out.get("opacity").assign(size.opacity);
        out.get("cutoff").assign(size.cutoffStdDev);
        vertex.placeCorner({
          ...ctx,
          boundStdDev: size.boundStdDev,
          cutoffStdDev: size.cutoffStdDev,
        });
      });
    }
    // LoD merges and SH leave negative colors, which give NaN in the sRGB
    // decode and darken float targets
    out.get("rgb").assign(max(out.get("rgb"), vec3(0.0)));
  }

  fragmentStage(ctx: FragmentContext): FragmentOutputs {
    const fragment = this.def.fragment;
    let outputs: FragmentOutputs;
    if (typeof fragment === "function") {
      const result = fragment(ctx);
      if (result?.isNode === true) {
        outputs = { output: result, named: {} };
      } else {
        const { output: color, ...named } = (result ?? {}) as {
          output: TslNode;
        } & Record<string, TslNode>;
        outputs = { output: color, named };
      }
    } else {
      const distanceSquared = fragment.distanceSquared?.(ctx);
      const alpha = fragment.alpha({ ...ctx, distanceSquared });
      const shaded = fragment.color({ ...ctx, rgb: ctx.varyings.rgb, alpha });
      // Named outputs weigh by the alpha the color is drawn with
      const drawn = drawnAlpha(shaded.alpha);
      outputs = {
        output: premultiplied(shaded.rgb, drawn),
        named: fragment.outputs({ ...ctx, rgb: shaded.rgb, alpha: drawn }),
      };
    }
    if (outputs.output?.isNode !== true) {
      throw new Error(
        `SplatProjection "${this.name}": the fragment stage returned no color`,
      );
    }
    for (const reserved of RESERVED_OUTPUTS) {
      if (reserved in outputs.named) {
        throw new Error(
          `SplatProjection "${this.name}": "${reserved}" cannot name an output (three uses it for ${reserved === "depth" ? "the fragment depth" : "the color"})`,
        );
      }
    }
    return outputs;
  }

  private flatten(
    { head, eyes: perEye, visible }: ProjectedWords,
    eyes: number,
  ): TslNode[] {
    const fail = (what: string): never => {
      throw new Error(
        `SplatProjection "${this.name}": project returned ${what}`,
      );
    };
    if (!Array.isArray(head) || head.length !== this.headWords) {
      fail(
        `${Array.isArray(head) ? head.length : "no"} head words (headWords is ${this.headWords})`,
      );
    }
    if (!Array.isArray(perEye) || perEye.length !== eyes) {
      fail(
        `words for ${Array.isArray(perEye) ? perEye.length : "no"} eyes (${eyes} asked)`,
      );
    }
    perEye.forEach((words, v) => {
      if (!Array.isArray(words) || words.length !== this.eyeWords) {
        fail(
          `${Array.isArray(words) ? words.length : "no"} words for eye ${v} (eyeWords is ${this.eyeWords})`,
        );
      }
    });
    if (visible?.isNode !== true) {
      fail("no visible node");
    }
    this.words(eyes);
    return [...head, ...perEye.flat()];
  }

  // Runs project and the fragment stage on placeholder nodes, so that a
  // definition that returns the wrong things throws where it is defined
  private check() {
    const splat = (
      this.input === "cov" ? GpuSplats.CovSplat() : GpuSplats.Splat()
    ) as SplatNodeOf<F>;
    for (const eyes of [1, 2]) {
      if (this.headWords + this.eyeWords * eyes <= MAX_WORDS) {
        dryRun(() => this.project(splat, eyes));
      }
    }
    dryRun(() =>
      this.fragmentStage({
        varyings: this.varyingNodes(),
        params: SplatParams.nodes,
        view: SplatCamera.eye(0),
      }),
    );
  }

  private retain() {
    for (const id of [this.programId, this.keysId]) {
      uses.set(id, (uses.get(id) ?? 0) + 1);
    }
  }

  private release() {
    for (const id of [this.programId, this.keysId]) {
      const left = (uses.get(id) ?? 1) - 1;
      if (left > 0) {
        uses.set(id, left);
      } else {
        uses.delete(id);
        releaseListeners.forEach((listener) => listener(id));
      }
    }
  }
}

for (const name of BUILTIN) {
  SplatProjectionProgram.define(
    name,
    BUILTIN_PROJECTIONS[name] as SplatProjectionDef,
    true,
  );
}
