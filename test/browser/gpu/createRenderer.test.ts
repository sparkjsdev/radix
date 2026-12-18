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

const UNAVAILABLE = [
  {
    without: "navigator.gpu",
    stub: () =>
      vi
        .spyOn(Navigator.prototype, "gpu", "get")
        .mockReturnValue(undefined as unknown as GPU),
  },
  {
    without: "a WebGPU adapter",
    stub: () =>
      vi.spyOn(GPU.prototype, "requestAdapter").mockResolvedValue(null),
  },
];

test.for(UNAVAILABLE)(
  "createRenderer without $without: webgpu rejects and auto uses WebGL2",
  async ({ stub }) => {
    const spy = stub();
    try {
      const canvas = document.createElement("canvas");
      await expect(
        createRenderer({ backend: "webgpu", canvas }),
      ).rejects.toThrow("WebGPU unavailable");
      expect(
        canvas.getContext("webgpu"),
        "the canvas after the rejection",
      ).not.toBeNull();
      const fallback = await createRenderer({
        canvas: document.createElement("canvas"),
      });
      try {
        expect(getGpuCaps(fallback).backend).toBe("webgpu-gl");
      } finally {
        fallback.dispose();
      }
    } finally {
      spy.mockRestore();
    }
  },
);
