// The kind of device, for the defaults below
export type DeviceKind = "ios" | "android" | "headset" | "desktop";

export function deviceKind(): DeviceKind {
  if (typeof navigator === "undefined") {
    return "desktop";
  }
  const agent = navigator.userAgent;
  // iPadOS reports a Mac, with touch
  if (
    /iPhone|iPad|iPod/.test(agent) ||
    (/Macintosh/.test(agent) &&
      ((navigator as { maxTouchPoints?: number }).maxTouchPoints ?? 0) > 1)
  ) {
    return "ios";
  }
  // A standalone headset's browser reports a desktop Linux, or Android
  if (/OculusBrowser|Quest|Pico/i.test(agent)) {
    return "headset";
  }
  return /Android/.test(agent) ? "android" : "desktop";
}

// The most splats a cut draws by default: Spark's budgets
export const SPLATS: Record<DeviceKind, number> = {
  ios: 1_500_000,
  android: 1_000_000,
  headset: 500_000,
  desktop: 2_500_000,
};
const VISION_PRO_SPLATS = 750_000;

export function deviceSplats(): number {
  const kind = deviceKind();
  // Spark's test of a Vision Pro: an iOS browser that has WebXR
  return kind === "ios" && (navigator as { xr?: unknown }).xr
    ? VISION_PRO_SPLATS
    : SPLATS[kind];
}

// A pager's default pool, in megabytes of GPU memory
export const POOL_MEGABYTES: Record<DeviceKind, number> = {
  ios: 256,
  android: 512,
  headset: 512,
  desktop: 1024,
};

// A chunk cache's default budget, in megabytes
export const CACHE_MEGABYTES: Record<DeviceKind, number> = {
  ios: 512,
  android: 512,
  headset: 512,
  desktop: 1024,
};
