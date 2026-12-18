import { createRenderer } from "@sparkjsdev/radix";
import { inject, test as base } from "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    backend: "webgpu" | "webgpu-gl";
  }
}

export const backend = inject("backend");
export const onWebGPU = backend === "webgpu";

export const test = base
  .extend("backend", { scope: "worker" }, backend)
  .extend("renderer", { scope: "file" }, async ({ backend }, { onCleanup }) => {
    const renderer = await createRenderer({ backend });
    onCleanup(() => renderer.dispose());
    return renderer;
  });
