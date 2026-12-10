import * as THREE from "three";
import { GpuProfiler, createRenderer, getGpuCaps } from "@sparkjsdev/radix";
import { expect } from "vitest";
import { test } from "../fixtures.js";

test("createRenderer with profile, hdr and directCanvas", async ({
  renderer,
  backend,
}) => {
  const other = await createRenderer({
    backend,
    canvas: document.createElement("canvas"),
    profile: true,
    hdr: false,
    directCanvas: false,
  });
  try {
    const caps = getGpuCaps(other);
    expect(other.inspector).toBeInstanceOf(GpuProfiler);
    expect(other.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(caps.hdr).toBe(false);
    expect(caps.backend).toBe(backend);
    expect(
      renderer.outputColorSpace,
      "the default renderer draws straight to the canvas",
    ).toBe(THREE.LinearSRGBColorSpace);
  } finally {
    other.dispose();
  }
});
