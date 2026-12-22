// Splat files on the GPU for the ports, with their spherical harmonics
import type * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
  GpuArrays,
  GpuShPalette,
  SplatCollection,
  SplatGenerator,
  loadSplatFile as readSplatFile,
  type AnySplatObject,
  type ArrayData,
  type ShPalette,
  type ShTarget,
  type SplatLayout,
  type SplatModifier,
  type SplatTarget,
} from "@sparkjsdev/radix";

export interface LoadedFile {
  data: ArrayData;
  arrays: GpuArrays;
  // A LoD file's leaves, for the ports that draw such a file without a cut
  // (lodFiles.ts): drawing every node would stack merged parents over their
  // children
  indices?: GpuArrays;
  // The palette of the splats' shLabel bundle
  shPalette?: GpuArrays;
}

export interface LoadOptions {
  layout?: SplatLayout;
  encoding?: SplatTarget["encoding"];
  onProgress?: (fraction: number, stage: string) => void;
  // Spherical harmonics: a codec (default "ext"), or false to skip them
  sh?: ShTarget;
  // The name whose extension tells formats apart
  name?: string;
}

export async function loadSplatFile(
  renderer: WebGPURenderer,
  url: string,
  { layout, encoding, onProgress, sh, name }: LoadOptions = {},
): Promise<LoadedFile> {
  const { splats, shPalette } = await readSplatFile(url, {
    layout,
    encoding,
    onProgress,
    sh,
    name,
  });
  return fileOf(renderer, splats, shPalette);
}

// A table on the GPU, with a LoD tree's leaves as indices when given
export function fileOf(
  renderer: WebGPURenderer,
  data: ArrayData,
  shPalette?: ShPalette,
  leaves?: Uint32Array,
): LoadedFile {
  return {
    data,
    arrays: GpuArrays.fromData(renderer, data),
    indices: leaves && SplatGenerator.indices(renderer, leaves),
    shPalette: shPalette && GpuShPalette.upload(renderer, shPalette),
  };
}

export function releaseFile({ arrays, indices, shPalette }: LoadedFile) {
  [arrays, indices, shPalette].forEach((each) => each?.dispose());
}

// modifiers run in object space
export function fileObject(
  file: LoadedFile,
  {
    matrixWorld,
    modifiers,
  }: {
    matrixWorld?: THREE.Matrix4;
    modifiers?: SplatModifier[];
  } = {},
): AnySplatObject {
  const { arrays, indices, shPalette } = file;
  if (!indices && !modifiers) {
    return SplatCollection.arrays(arrays, { matrixWorld, shPalette });
  }
  const generator = SplatGenerator.forArrays(arrays, {
    remap: indices ? "indices" : undefined,
    modifiers,
    shPalette,
  });
  return {
    generator,
    data: { splats: arrays, indices, shPalette },
    count: indices ? indices.count : arrays.count,
    matrixWorld,
  };
}
