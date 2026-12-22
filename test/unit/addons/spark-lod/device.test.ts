import { afterEach, expect, test, vi } from "vitest";
import {
  CACHE_MEGABYTES,
  POOL_MEGABYTES,
  deviceKind,
  deviceSplats,
} from "../../../../addons/spark-lod/device.js";
import { LodChunkCache } from "../../../../addons/spark-lod/LodChunkCache.js";

afterEach(() => vi.unstubAllGlobals());

const APPLE = "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0";
const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko)";
const QUEST = `Mozilla/5.0 (X11; Linux x86_64; Quest 3) ${CHROME} OculusBrowser/35.0 Chrome/128.0 VR Safari/537.36`;

function on(userAgent: string, maxTouchPoints = 0, xr?: object) {
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints, xr });
  return deviceKind();
}

test("deviceKind: phones, tablets and standalone headsets by their agent, and a desktop otherwise", () => {
  expect(
    on(
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Chrome/131.0`,
    ),
  ).toBe("desktop");
  expect(on(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`, 10)).toBe(
    "desktop",
  );
  expect(
    on(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${APPLE}`),
  ).toBe("ios");
  // iPadOS reports a Mac, with touch
  expect(
    on(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${APPLE}`, 5),
  ).toBe("ios");
  expect(
    on(
      `Mozilla/5.0 (Linux; Android 14; Pixel 8) ${CHROME} Chrome/131.0 Mobile`,
    ),
  ).toBe("android");
  // A Quest's browser reports a desktop Linux, or Android in its mobile mode
  expect(on(QUEST)).toBe("headset");
  expect(
    on(
      `Mozilla/5.0 (Linux; Android 12; Quest 2) ${CHROME} OculusBrowser/35.0 Chrome/128.0 Mobile VR`,
    ),
  ).toBe("headset");
  expect(
    on(
      `Mozilla/5.0 (X11; Linux x86_64; PICO 4 OS5.8.4.0) ${CHROME} PicoBrowser/3.3 Chrome/105.0 VR`,
    ),
  ).toBe("headset");
  // Without a navigator, as in a worker of Node
  vi.stubGlobal("navigator", undefined);
  expect(deviceKind()).toBe("desktop");
});

test("deviceSplats: the budget by device is Spark's", () => {
  const mac = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${APPLE}`;
  // A desktop browser has WebXR too
  on(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`, 10, {});
  expect(deviceSplats()).toBe(2_500_000);
  on(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${APPLE}`, 5);
  expect(deviceSplats()).toBe(1_500_000);
  on(mac, 5);
  expect(deviceSplats()).toBe(1_500_000);
  // A Vision Pro reports what an iPad does, with WebXR
  on(mac, 5, {});
  expect(deviceSplats()).toBe(750_000);
  on(`Mozilla/5.0 (Linux; Android 14; Pixel 8) ${CHROME} Chrome/131.0 Mobile`);
  expect(deviceSplats()).toBe(1_000_000);
  on(QUEST, 0, {});
  expect(deviceSplats()).toBe(500_000);
  vi.stubGlobal("navigator", undefined);
  expect(deviceSplats()).toBe(2_500_000);
});

test("a headset gets a phone's memory by default, for a pool and for a cache", () => {
  expect(POOL_MEGABYTES).toEqual({
    ios: 256,
    android: 512,
    headset: 512,
    desktop: 1024,
  });
  expect(CACHE_MEGABYTES).toEqual({
    ios: 512,
    android: 512,
    headset: 512,
    desktop: 1024,
  });
  on(QUEST);
  expect(new LodChunkCache().megabytes).toBe(512);
});
