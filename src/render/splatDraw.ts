import * as THREE from "three/webgpu";
import {
  NodeMaterial,
  OutputStructNode,
  type NodeBuilder,
  type WebGPURenderer,
} from "three/webgpu";
import type { GpuArrayReader } from "../gpu/GpuArrayReader.js";
import { hdrToneMappingActive } from "../gpu/hdr.js";
import { TSL, type TslNode } from "../gpu/tsl.js";
import { SplatCamera } from "./splatCamera.js";
import { SplatParams } from "./splatParams.js";
import type {
  FragmentOutputs,
  SplatProjectionProgram,
} from "./SplatProjectionProgram.js";
import { splatViewIndex } from "./viewIndex.js";

const { Fn, If, instanceIndex, select, uint, vec2, vec4, vertexIndex } = TSL;

// x and y in {-1, 1} from bits 0 and 1. An indexed draw passes the index value
// as vertexIndex, so the 2 shared corners shade once.
export const quadCorner = (v: TslNode) =>
  vec2(v.bitAnd(uint(1)), v.shiftRight(uint(1)).bitAnd(uint(1)))
    .mul(2.0)
    .sub(1.0);

// One instance draws every quad, since GPUs run an instance's vertices together
export function quadIndices(quads: number) {
  const indices = new Uint16Array(quads * 6);
  for (let q = 0; q < quads; q += 1) {
    indices.set(
      [0, 1, 2, 2, 1, 3].map((corner) => q * 4 + corner),
      q * 6,
    );
  }
  return indices;
}

export interface DrawOptions {
  projection: SplatProjectionProgram;
  eyes: number;
  // Its count bounds the indices drawn
  projected: GpuArrayReader;
  // The splat index of draw i
  order: (i: TslNode) => TslNode;
  count: TslNode;
  quads: number;
}

export function makeDrawMaterial(options: DrawOptions): NodeMaterial {
  const material = new NodeMaterial();
  setDrawNodes(material, options, true);
  return material;
}

// A material as three makes one, which every projection starts from
let fresh: NodeMaterial | undefined;

// Every projection starts from this state, which its material callback and
// the app may change. The copy takes back whatever was set under the last one.
function setDrawState(material: NodeMaterial) {
  material.copy((fresh ??= new NodeMaterial()));
  material.name = "radix_splatDraw";

  material.transparent = true;
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  material.depthWrite = false;

  // Transparent DoubleSide is otherwise drawn as back then front faces,
  // which reorders the sorted splats
  material.side = THREE.DoubleSide;
  material.forceSinglePass = true;
  material.fog = false;
}

// three rebuilds the pipeline on the next draw. The key tells old and new shaders apart.
// With reset, for another projection, the material starts over and the
// projection's callback sets its state. Without, it keeps its state.
export function setDrawNodes(
  material: NodeMaterial,
  options: DrawOptions,
  reset: boolean,
) {
  const { vertexNode, fragmentNode } = drawNodes(options);
  if (reset) {
    setDrawState(material);
  }
  material.vertexNode = vertexNode;
  material.fragmentNode = fragmentNode;
  if (reset) {
    const { name, material: callback } = options.projection.def;
    callback?.(material);
    // A fragmentNode that is not this output struct does not compile
    if (
      material.vertexNode !== vertexNode ||
      material.fragmentNode !== fragmentNode
    ) {
      throw new Error(
        `SplatProjection "${name}": its material callback replaced vertexNode or fragmentNode, which come from the vertex and fragment stages`,
      );
    }
  }
  const key = `splatDraw:${nextDrawKey++}`;
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
}

let nextDrawKey = 0;
let warnedNoOutput = false;

interface OutputBuilder {
  renderer: {
    getRenderTarget(): { textures: { name: string }[] } | null;
    getMRT(): object | null;
  };
  addStack(): TslNode;
  removeStack(): TslNode;
  getNodeProperties(node: object): Record<string, TslNode>;
  getOutputType(index: number): string;
}

// The fragment stage as the material's output: the color alone, or inside a
// multiple-render-target pass one member per texture of its target, by name.
// three takes a fragmentNode that is an output struct as it is, and a draw
// with fewer outputs than its pass has targets is rejected. A target the
// projection does not name gets zero, which leaves a blending target as it was.
class SplatOutputNode extends OutputStructNode {
  static get type() {
    return "RadixSplatOutputNode";
  }

  private readonly fragment: () => FragmentOutputs;

  constructor(fragment: () => FragmentOutputs) {
    super();
    this.fragment = fragment;
  }

  // The stage's statements go on a stack of their own, generated before the members that read it
  setup(builder: NodeBuilder) {
    const b = builder as unknown as OutputBuilder;
    const stack = b.addStack();
    let outputs: FragmentOutputs;
    try {
      outputs = this.fragment();
    } finally {
      b.removeStack();
    }

    const target = b.renderer.getRenderTarget();
    const names =
      target !== null && b.renderer.getMRT() !== null
        ? target.textures.map((texture) => texture.name)
        : ["output"];
    if (!names.includes("output") && !warnedNoOutput) {
      warnedNoOutput = true;
      console.warn(
        `SplatRenderer: the pass has no target named "output" (${names.join(", ")}), so the splats' color is not drawn`,
      );
    }
    this.members = names.map((name, i) =>
      TSL.nodeObject(
        name === "output" ? outputs.output : (outputs.named[name] ?? vec4(0.0)),
      ).convert(b.getOutputType(i)),
    );
    b.getNodeProperties(this).fragmentStack = stack;
    return super.setup(builder);
  }

  generate(builder: NodeBuilder) {
    (builder as unknown as OutputBuilder)
      .getNodeProperties(this)
      .fragmentStack.build(builder, "void");
    return (super.generate as (builder: NodeBuilder) => string)(builder);
  }
}

function drawNodes({
  projection,
  eyes,
  projected,
  order,
  count,
  quads,
}: DrawOptions) {
  const params = SplatParams.nodes;
  const v = eyes === 1 ? uint(0) : splatViewIndex;

  const Vertex = projection.vertexStruct();
  const varyings = projection.varyingNodes();

  const vertex = Fn(() => {
    const out = projection.vertexOutputs(Vertex().toVar());
    // A splat that is not drawn keeps this position, which is clipped
    for (const [name, type] of Object.entries(projection.vertexFields())) {
      out
        .get(name)
        .assign(
          name === "position"
            ? vec4(0.0, 0.0, 2.0, 1.0)
            : (TSL as Record<string, TslNode>)[type](0),
        );
    }

    const i = instanceIndex
      .mul(uint(quads))
      .add(vertexIndex.shiftRight(uint(2)))
      .toVar();
    const index = select(i.lessThan(count), order(i), projected.count).toVar();
    If(index.lessThan(projected.count), () => {
      // In stereo the view index picks the eye's words
      const words = projection.loadWords(projected, eyes, index);
      const head = words.slice(0, projection.headWords);
      const eye = words
        .slice(head.length, head.length + projection.eyeWords)
        .map((word, k) =>
          eyes === 1
            ? word
            : select(
                v.equal(uint(0)),
                word,
                words[head.length + projection.eyeWords + k],
              ).toVar(),
        );
      projection.vertexStage({
        head,
        eye,
        view: SplatCamera.eye(v),
        corner: quadCorner(vertexIndex),
        params,
        out,
      });
    });

    for (const name of Object.keys(varyings)) {
      varyings[name].assign(out.get(name));
    }
    return out.get("position");
  });

  const fragment = new SplatOutputNode(() =>
    projection.fragmentStage({ varyings, params, view: SplatCamera.eye(v) }),
  );
  return { vertexNode: vertex(), fragmentNode: TSL.nodeObject(fragment) };
}

// Splats are sRGB, drawn as is where the output keeps sRGB: the canvas without
// three's linear framebuffer target, that target under Hdr.useToneMapping, and
// 8-bit targets
export function outputIsLinear(renderer: WebGPURenderer) {
  const target = renderer.getRenderTarget();
  if (target === null) {
    if (
      renderer.xr.isPresenting &&
      (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend
    ) {
      const binding = (
        renderer.xr as unknown as {
          getWebGPUBinding?: () => { getPreferredColorFormat(): string } | null;
        }
      ).getWebGPUBinding?.();
      return binding?.getPreferredColorFormat().endsWith("-srgb") === true;
    }
    return (
      (renderer as unknown as { needsFrameBufferTarget?: boolean })
        .needsFrameBufferTarget === true && !hdrToneMappingActive(renderer)
    );
  }
  // Inside a render, three's framebuffer target is the current one
  if (
    (target as { isPostProcessingRenderTarget?: boolean })
      .isPostProcessingRenderTarget &&
    hdrToneMappingActive(renderer)
  ) {
    return false;
  }
  // In a multiple-render-target pass the color goes to the texture named output
  const texture =
    (renderer.getMRT() !== null &&
      target.textures.find(({ name }) => name === "output")) ||
    target.texture;
  return (
    texture.colorSpace === THREE.SRGBColorSpace ||
    texture.type !== THREE.UnsignedByteType
  );
}
