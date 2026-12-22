// The panel's live part: what each view, pager and tree is doing now, and a
// log of what happened each second
import type { LodChunkCache } from "@sparkjsdev/radix/addons/spark-lod";
import { SIDE_COLORS } from "./cameras.js";
import {
  card,
  count,
  el,
  log,
  meter,
  put,
  rich,
  section,
  spark,
  stats,
} from "./panel.js";
import type { LodDemo, LodSettings, LodViewStatus } from "./scenarios.js";
import { PART_COLORS, type LodParts } from "./setup.js";

const STATES: Record<LodViewStatus["state"], [string, string, string]> = {
  cutting: [
    "cutting",
    "#7d7",
    "Requests are going to the selector's worker, and each cut that comes back replaces the objects drawn.",
  ],
  waiting: [
    "waiting for the sort",
    "#fb6",
    "A cut is due, but the last one is not on screen yet: the worker sort of its collection has not landed, and `shownBy` holds the next request back.",
  ],
  idle: [
    "up to date",
    "#999",
    "The camera, the settings and the pool's pages are as they were at the last request, so `isDirty` is false and nothing is requested.",
  ],
  frozen: [
    "frozen",
    "#f77",
    "The page requests no cuts. What is drawn is the last cut, whatever the cameras do.",
  ],
  stopped: [
    "stopped",
    "#f77",
    "The selector stopped on an error, which the page shows. What is drawn is its last cut.",
  ],
};

const megabytes = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MB`;
const ms = (value: number) => `${value.toFixed(1)} ms`;

export interface LivePage {
  fps(): number;
  backend: string;
  sortMode(): string;
  settings: LodSettings;
  cache: LodChunkCache;
}

export class Live {
  // Adds a line to the log
  readonly note: (words: string) => void;
  private readonly updates: ((seconds: number) => void)[] = [];
  private readonly reports: (() => void)[] = [];
  private last = performance.now();
  private ticks = 0;

  constructor(
    panel: HTMLElement,
    parts: LodParts,
    demo: LodDemo,
    page: LivePage,
  ) {
    const body = section(panel, "Now: what is happening");
    const top = stats(body, {
      fps: "Frames per second of the page.",
      backend: "The three.js backend the page runs on.",
      sort: "Where the splats are sorted: on the GPU every frame, or on a worker, where a new collection is drawn once its order lands.",
    });
    this.updates.push(() =>
      top({
        fps: page.fps().toFixed(0),
        backend: page.backend,
        sort: page.sortMode(),
      }),
    );
    const scene = body.appendChild(el("p", "note"));
    this.updates.push(() => put(scene, demo.status?.().join(" ") ?? ""));

    for (const view of demo.views) {
      this.view(body, view);
    }
    for (const part of parts.pagers) {
      this.pager(body, part, parts);
    }
    for (const part of parts.selectors) {
      this.reports.push(() => {
        const calls = [...part.invalidations];
        if (calls.length > 0) {
          this.note(
            `\`${part.name}\`: \`onInvalidate\` for ${calls.map(([tree, times]) => `${tree} x${times}`).join(", ")}`,
          );
          part.invalidations.clear();
        }
      });
    }
    const fetched = parts.trees.filter((tree) => tree.requests);
    if (fetched.length > 0) {
      const network = card(body, "Network");
      for (const tree of fetched) {
        const row = stats(network, {
          [tree.name]:
            "Range requests this tree's RadSource has made, one per chunk, and the header's.",
          fetched:
            "Bytes received for this tree, compressed as the file stores them.",
          failed: "Fetches that failed. The pager tries such a chunk again.",
        });
        this.updates.push(() => {
          const { ranges, files, failed, bytes } = tree.requests!();
          row({
            [tree.name]: `${ranges + files} requests`,
            fetched: megabytes(bytes),
            failed,
          });
        });
      }
      const cache = stats(network, {
        cache:
          "The page's LodChunkCache: fetched chunks, still compressed, kept in CPU memory so that a chunk retired from the pool is not fetched again.",
        chunks: "Chunks in the cache.",
      });
      this.updates.push(() =>
        cache({ cache: megabytes(page.cache.bytes), chunks: page.cache.size }),
      );
    }

    this.note = log(section(panel, "Log: what happened, by the second"));
    let settings = JSON.stringify(page.settings);
    this.reports.push(() => {
      const next = JSON.stringify(page.settings);
      if (next !== settings) {
        const before = JSON.parse(settings) as Record<string, unknown>;
        const changes = Object.entries(page.settings)
          .filter(
            ([name, value]) =>
              JSON.stringify(value) !== JSON.stringify(before[name]),
          )
          .map(
            ([name, value]) =>
              `${name} ${typeof value === "object" ? JSON.stringify(value) : String(value)}`,
          );
        this.note(`Settings: ${changes.join(", ")}`);
        settings = next;
      }
    });
  }

  // Every frame: redraws the values four times a second, and logs once a second
  frame() {
    const now = performance.now();
    if (now - this.last < 250) {
      return;
    }
    const seconds = (now - this.last) / 1000;
    this.last = now;
    this.updates.forEach((update) => update(seconds));
    this.ticks += 1;
    if (this.ticks % 4 === 0) {
      this.reports.forEach((report) => report());
    }
  }

  private view(body: HTMLElement, view: LodViewStatus) {
    const box = card(
      body,
      `View ${view.side}: ${view.key}`,
      SIDE_COLORS[view.side],
    );
    const badge = box.querySelector("h4")!.appendChild(el("span", "badge"));
    const meaning = box.appendChild(el("p", "help"));
    const bar = meter(box, [SIDE_COLORS[view.side]]);
    const cut = stats(box, {
      splats: "Splats the latest cut selected, over all of its instances.",
      of: "The budget of the latest request: the most splats its instances may draw together.",
      "for a view of":
        "The height of this camera's view, which the latest cut was made for. Min pixels is a size in that view's pixels, so a lower view gets a coarser cut of the same scene.",
      objects:
        "SplatObjects the latest cut returned, one per instance that draws.",
      "ended by":
        "What ended the latest cut: the budget, or min pixels, when every node left is smaller on screen than that.",
    });
    const times = stats(box, {
      visited: "Tree nodes the latest cut looked at.",
      worker: "The latest cut's time on the selector's worker.",
      wait: "From the traverse call to its objects: the queue, the worker and the reply.",
      main: "Main-thread time of the latest cut: uploading the index lists and making the objects.",
      "cuts/s": "Cuts of this view that landed, per second.",
    });
    const shares = box.appendChild(el("p", "note"));
    shares.title =
      "How the latest cut's splats are spread over the trees it cut.";
    const why = box.appendChild(el("p", "note"));
    const history = spark(
      box,
      SIDE_COLORS[view.side],
      "Splats selected over the last minute, against the budget",
    );

    let requests = 0;
    let cuts = 0;
    let rate = 0;
    let shown = "";
    this.updates.push((seconds) => {
      // A view that was cut since the last look is cutting, whatever this frame did
      const state = view.requests > requests ? "cutting" : view.state;
      requests = view.requests;
      if (state !== shown) {
        const [label, color, words] = STATES[state];
        badge.textContent = label;
        badge.style.background = color;
        meaning.replaceChildren(...rich(words));
        shown = state;
      }
      rate += ((view.cuts - cuts) / seconds - rate) * 0.5;
      cuts = view.cuts;
      bar([view.splats], view.budget);
      cut({
        splats: view.splats,
        of: view.budget,
        "for a view of": `${view.height} px`,
        objects: view.objects,
        "ended by":
          view.cuts === 0 ? "-" : view.bound ? "the budget" : "min pixels",
      });
      times({
        visited: view.visited,
        worker: ms(view.cutMs),
        wait: ms(view.waitMs),
        main: ms(view.landMs),
        "cuts/s": rate.toFixed(rate < 10 ? 1 : 0),
      });
      put(
        shares,
        view.shares.length > 1
          ? `Of them ${view.shares.map(([tree, splats]) => `${count(splats)} of ${tree}`).join(", ")}.`
          : "",
      );
      put(
        why,
        view.reason
          ? `The latest request was made because ${view.reason}.`
          : "",
      );
      history(view.splats, view.budget);
    });

    let landed = 0;
    this.reports.push(() => {
      if (view.reasons.size > 0) {
        const reasons = [...view.reasons].map(([reason, times]) =>
          times > 1 ? `${reason} x${times}` : reason,
        );
        this.note(
          `View ${view.side}: ${view.cuts - landed} cuts (${reasons.join(", ")}), now ${count(view.splats)} splats`,
        );
        view.reasons.clear();
      }
      landed = view.cuts;
    });
  }

  private pager(
    body: HTMLElement,
    { name, pager }: LodParts["pagers"][number],
    parts: LodParts,
  ) {
    const streams = parts.trees
      .filter((tree) => tree.handle.pager === pager)
      .map((tree) => tree.name);
    const box = card(
      body,
      `Pager \`${name}\`: ${pager.pages} pages for ${streams.join(", ")}`,
      PART_COLORS.pager,
    );
    const bar = meter(box, [PART_COLORS.pager, "#fb6", "#333"]);
    const slots = stats(box, {
      resident:
        "Chunks uploaded to a slot and known to the selector's worker: cuts read them.",
      retiring:
        "Chunks taken out of the pool's wanted set that live index lists still read. A slot is free once those objects are released and the worker has answered.",
      free: "Slots that hold nothing. The pager keeps `reserve` of them free or coming free, so a loaded chunk is placed at once.",
    });
    const loads = stats(box, {
      wanted:
        "Chunks that cuts want and that are not in the pool yet. A cut draws their parents meanwhile.",
      loading:
        "Chunks being fetched and decoded. With the staged ones, at most `window`.",
      staged: "Chunks decoded and waiting for a free slot.",
      failing:
        "Wanted chunks whose latest load failed. They are tried again after 1, 2, 4 and then 8 seconds.",
    });
    const totals = stats(box, {
      loaded: "Loads started so far.",
      retired: "Chunks retired so far to make room for others.",
      claims:
        "Live objects of cuts. Each claims the chunks its cut read or wanted until its release, and a chunk's priority is the highest of its claims.",
      rootless:
        "Streamed trees whose first chunk has no slot to come to. They draw nothing.",
    });
    const history = spark(
      box,
      PART_COLORS.pager,
      "Resident chunks over the last minute, against the pool's pages",
    );
    this.updates.push(() => {
      const s = pager.stats();
      bar([s.resident, s.retiring, s.free], s.slots);
      slots({ resident: s.resident, retiring: s.retiring, free: s.free });
      loads({
        wanted: s.wanted,
        loading: s.loading,
        staged: s.staged,
        failing: s.failing,
      });
      totals({
        loaded: s.loads,
        retired: s.retired,
        claims: s.claims,
        rootless: s.rootless,
      });
      history(s.resident, s.slots);
    });

    let before = pager.stats();
    this.reports.push(() => {
      const s = pager.stats();
      const changes = [
        [s.loads - before.loads, "chunks requested"],
        [s.placed - before.placed, "placed in the pool"],
        [s.retired - before.retired, "retired"],
        [s.failures - before.failures, "loads failed"],
      ].filter(([times]) => (times as number) > 0);
      if (changes.length > 0) {
        this.note(
          `\`${name}\`: ${changes.map(([times, what]) => `${times} ${what}`).join(", ")}, now ${s.resident} resident, ${s.free} free`,
        );
      }
      before = s;
    });
  }
}
