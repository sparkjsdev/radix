// The spark-lod ports' common parts: Spark's splat budget per device, the
// ports' query parameters, a cut when a selector says one is due, and the
// radixSparkLod console handle that test/e2e/examples.spec.ts drives
import type * as THREE from "three";
import type { AnySplatObject } from "@sparkjsdev/radix";
import {
  LodSelector,
  type LodDirtyOptions,
  type LodInstances,
  type LodPager,
  type LodPagerOptions,
  type RadSource,
} from "@sparkjsdev/radix/addons/spark-lod";
import { checkPaging } from "./lodCheck.js";

declare global {
  interface Window {
    radixSparkLod?: SparkLodHandle;
  }
}

export interface SparkLodHandle {
  // Whether the first cut with every root in the pool, or the pool full, has drawn
  ready: boolean;
  stats(): SparkLodStats;
  // Resolves once the page's view is at rest: its cut is shown, no cut is due and nothing loads
  settled(timeoutMs?: number): Promise<SparkLodStats>;
  // Moves the camera to one of the page's poses
  goTo(i: number): void;
  // The check npm run test:e2e runs (lodCheck.ts)
  checkPaging(): Promise<{ ok: boolean; reason: string }>;
}

export interface SparkLodStats {
  pages?: ReturnType<LodPager["stats"]>;
  requests: { ranges: number; failed: number; bytes: number };
  selected: number;
  budget: number;
  cuts: number;
  // The latest cut's time on the worker, and its objects' on the main thread
  cutMs: number;
  landMs: number;
  // The main-thread time of every cut's objects so far
  totalLandMs: number;
  frameMs: number;
}

const params = new URLSearchParams(location.search);

// Spark's isMobile
export const mobile =
  !navigator.platform.toLowerCase().startsWith("win") &&
  (navigator.maxTouchPoints > 0 ||
    /Mobi|Android|iPhone|iPad|iPod|Opera Mini|IEMobile/.test(
      navigator.userAgent,
    ));

// ?debug=1: the pagers and selectors check their invariants, as in the e2e run
export const debug = params.get("debug") === "1";

// ?budget= in place of a port's splat budget, which is by default the
// add-on's for the device, the same as Spark's
export const budgetOf = (budget = LodSelector.deviceBudget()) =>
  Number(params.get("budget")) || budget;

type PoolOptions = Pick<
  LodPagerOptions,
  "pages" | "megabytes" | "reserve" | "window" | "placeLimit"
>;

// ?pages= or ?megabytes= in place of a port's pool size, and ?reserve=,
// ?window= and ?placeLimit= for the benchmark's tuning runs
export function poolOf(size: PoolOptions): PoolOptions {
  // A value that is no such number leaves the port's own
  const whole = (name: string, least: number) => {
    const value = Number(params.get(name) ?? NaN);
    return Number.isInteger(value) && value >= least ? value : undefined;
  };
  const megabytes = Number(params.get("megabytes") ?? NaN);
  const tuning = {
    reserve: whole("reserve", 0),
    window: whole("window", 1),
    placeLimit: whole("placeLimit", 1),
  };
  const pages = whole("pages", 1);
  if (pages !== undefined) {
    return { pages, ...tuning };
  }
  if (megabytes > 0 && Number.isFinite(megabytes)) {
    return { megabytes, ...tuning };
  }
  return { ...size, ...tuning };
}

// A pager's onLoadError. A chunk that failed for good is told on the page,
// where it leaves a gap, and one that is tried again in the console.
export const loadErrors =
  (
    fail: (error: unknown) => void,
  ): NonNullable<LodPagerOptions["onLoadError"]> =>
  (error, { chunk, final }) => {
    const text = `chunk ${chunk}: ${error instanceof Error ? error.message : String(error)}`;
    if (final) {
      fail(new Error(text, { cause: error }));
    } else {
      console.warn(`${text} (tried again)`);
    }
  };

// Cuts when the selector says a cut is due, and gives show the objects it
// returned. fail is the page's, for a cut whose objects could not be made.
export function cutWhenDirty(
  selector: LodSelector,
  camera: THREE.Camera,
  instances: LodInstances,
  options: LodDirtyOptions,
  show: (objects: AnySplatObject[]) => void,
  fail: (error: unknown) => void,
) {
  if (!selector.isDirty(camera, instances, options)) {
    return;
  }
  selector
    .traverse(camera, instances, options)
    ?.then((objects) =>
      show(
        (Array.isArray(objects) ? objects : Object.values(objects)).filter(
          (object): object is AnySplatObject => object !== undefined,
        ),
      ),
    )
    .catch(fail);
}

// request is what the page would cut now, and onPose follows goTo, for pages
// that render on demand
export function sparkLodHandle({
  selector,
  pager,
  sources,
  camera,
  request,
  poses,
  onPose,
}: {
  selector: LodSelector;
  pager?: LodPager;
  sources?: () => RadSource[];
  camera: THREE.Camera;
  request: () => { instances: LodInstances; options: LodDirtyOptions };
  poses: { position: THREE.Vector3Tuple; quaternion: THREE.Vector4Tuple }[];
  onPose?: () => void;
}) {
  const frames: number[] = [];
  let last = performance.now();
  let markDrawn!: () => void;
  const drawn = new Promise<void>((resolve) => (markDrawn = resolve));

  const stats = (): SparkLodStats => {
    const requests = { ranges: 0, failed: 0, bytes: 0 };
    for (const source of sources?.() ?? []) {
      requests.ranges += source.requests.ranges + source.requests.files;
      requests.failed += source.requests.failed;
      requests.bytes += source.requests.bytes;
    }
    const { selected, cuts, cutMs, landMs, totalLandMs } = selector.stats();
    return {
      pages: pager?.stats(),
      requests,
      selected,
      budget: request().options.budget ?? selector.budget,
      cuts,
      cutMs,
      landMs,
      totalLandMs,
      frameMs: frames.length
        ? frames.reduce((a, b) => a + b, 0) / frames.length
        : 0,
    };
  };

  const handle: SparkLodHandle = {
    ready: false,
    stats,
    async settled(timeoutMs = 120_000) {
      const signal = AbortSignal.timeout(timeoutMs);
      const { instances, options } = request();
      try {
        await selector.settled(camera, instances, { ...options, signal });
      } catch (error) {
        throw signal.aborted
          ? new Error(
              `not settled after ${timeoutMs} ms: ${JSON.stringify(stats())}`,
            )
          : error;
      }
      return stats();
    },
    goTo(i) {
      const pose = poses[i % poses.length];
      camera.position.set(...pose.position);
      camera.quaternion.set(...pose.quaternion).normalize();
      camera.updateMatrixWorld();
      onPose?.();
    },
    checkPaging: () => drawn.then(() => checkPaging(handle)),
  };
  window.radixSparkLod = handle;

  return {
    handle,
    // After each render
    frame() {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      if (frames.length > 60) {
        frames.shift();
      }
      if (handle.ready || selector.stats().selected === 0) {
        return;
      }
      const pages = pager?.stats();
      if (
        !pages ||
        pages.rootless === 0 ||
        (pages.free <= pager!.reserve && pages.loading === 0)
      ) {
        handle.ready = true;
        markDrawn();
      }
    },
  };
}
