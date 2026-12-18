import * as THREE from "three";
import { GpuProfiler, createRenderer, getGpuCaps } from "@sparkjsdev/radix";
import { expect, vi } from "vitest";
import { onWebGPU, test } from "../fixtures.js";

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

test.skipIf(!onWebGPU)(
  "getGpuCaps reports subgroups only with the subgroup_id WGSL feature",
  ({ renderer }) => {
    const features = vi.spyOn(GPU.prototype, "wgslLanguageFeatures", "get");
    try {
      features.mockReturnValue(new Set());
      expect(getGpuCaps(renderer).subgroups, "without subgroup_id").toBe(false);
      features.mockReturnValue(new Set(["subgroup_id"]));
      expect(getGpuCaps(renderer).subgroups, "with subgroup_id").toBe(
        renderer.hasFeature("subgroups"),
      );
    } finally {
      features.mockRestore();
    }
  },
);
