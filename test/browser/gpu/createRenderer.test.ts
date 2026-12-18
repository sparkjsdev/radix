import * as THREE from "three";
import { GpuProfiler, createRenderer, getGpuCaps } from "@sparkjsdev/radix";
import { expect, vi } from "vitest";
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
      await expect(
        createRenderer({
          backend: "webgpu",
          canvas: document.createElement("canvas"),
        }),
      ).rejects.toThrow("WebGPU unavailable");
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
