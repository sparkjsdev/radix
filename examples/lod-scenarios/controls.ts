// The panel's controls: the settings of the cuts, where the two views are
// drawn, what is drawn, a scenario's own sliders, and the pools' settings, which
// reload the page
import type { Cameras, Side } from "./cameras.js";
import {
  action,
  choice,
  count,
  el,
  field,
  range,
  rich,
  section,
  toggle,
  type RangeOptions,
} from "./panel.js";
import type { LodSettings } from "./scenarios.js";
import { TINTS, type Tint } from "./tints.js";

export const LAYOUTS = ["inset", "side by side"] as const;

// Where the two views are drawn: one small over the other, or side by side
export interface ViewLayout {
  mode: (typeof LAYOUTS)[number];
  // The small view, and its height as a fraction of the window's
  small: Side;
  size: number;
}

// What the page does after a control changed
export interface ControlEvents {
  // A setting that a cut depends on
  changed(): void;
  tinted(): void;
  // The layout of the views
  placed(): void;
  // The pools' settings, as query parameters
  reload(query: Record<string, string>): void;
}

const LEGENDS: Record<Tint, string> = {
  off: "Splats have their own colors.",
  pages:
    "Each hue is one page of a pool, which holds one chunk of 65,536 splats of a streamed tree. A whole tree has one color, and in `independent` each selector has one.",
  size: "A splat's longest scale in its tree's units: blue at 8 mm and below, green at 4 cm, red at 25 cm and above. The coarse nodes of a tree are large splats.",
};

export class Controls {
  // The section, which the page places among the others
  readonly element: HTMLElement;
  // Sets the "B circles" box, when the orbit changed elsewhere
  readonly setOrbiting: (on: boolean) => void;
  private readonly settings: LodSettings;
  private readonly changed: () => void;
  private readonly ownSliders: HTMLElement;
  // Makes the other view the small one
  readonly swapViews: () => void;
  private readonly setFrozen: (on: boolean) => void;
  private readonly once: HTMLButtonElement;
  private readonly setTint: (tint: Tint) => void;
  private readonly setSmall: (side: Side) => void;

  constructor(
    panel: HTMLElement,
    settings: LodSettings,
    layout: ViewLayout,
    cameras: Cameras,
    pools: Record<"megabytes" | "reserve" | "window" | "placeLimit", number>,
    { changed, tinted, placed, reload }: ControlEvents,
  ) {
    const body = section(panel, "Controls");
    this.element = body.parentElement!;
    this.settings = settings;
    this.changed = changed;
    const { foveation } = settings;

    body.append(el("h4", "", "The cut"));
    range(
      body,
      "Budget",
      {
        min: 10_000,
        max: 5_000_000,
        value: settings.budget,
        step: 1000,
        log: true,
        format: count,
        help: "The most splats one cut may select, over all of its instances. A cut first refines every node larger than min pixels. If that would pass the budget, it refines the largest nodes on screen first and stops at the budget.",
      },
      (value) => {
        settings.budget = value;
        changed();
      },
    );
    range(
      body,
      "Min pixels",
      {
        min: 0.25,
        max: 64,
        value: settings.minPixels,
        log: true,
        format: (value) => `${Number(value.toPrecision(2))} px`,
        help: "A node is replaced by its children while it is larger on screen than this. Raise it and the cut ends before the budget does. The add-on's default is 1. This page starts at 3, so that the small view's cut is ended by min pixels and its height shows.",
      },
      (value) => {
        settings.minPixels = Number(value.toPrecision(2));
        changed();
      },
    );
    // The factor that turning foveation on goes back to
    let foveate = foveation.coneFoveate < 1 ? foveation.coneFoveate : 0.4;
    const setFoveated = toggle(
      body,
      "Foveation",
      {
        value: foveation.coneFoveate < 1,
        help: "Nodes off the camera's view direction count as smaller, so detail goes where the camera faces. In the other camera's view, the white ring on a camera's marker is `coneFov0` and the grey one `coneFov`.",
      },
      (on) => {
        foveation.coneFoveate = on ? foveate : 1;
        setFoveate(foveation.coneFoveate);
        changed();
      },
    );
    const degrees = {
      min: 0,
      max: 360,
      step: 5,
      format: (v: number) => `${v}°`,
    };
    const setFov0 = range(
      body,
      "coneFov0",
      {
        ...degrees,
        value: foveation.coneFov0,
        help: "The full width of the cone around the view direction inside which nodes count at their full size.",
      },
      (value) => {
        foveation.coneFov0 = value;
        foveation.coneFov = Math.max(foveation.coneFov, value);
        setFov(foveation.coneFov);
        changed();
      },
    );
    const setFov = range(
      body,
      "coneFov",
      {
        ...degrees,
        value: foveation.coneFov,
        help: "The full width of the cone at whose edge a node's size is down to `coneFoveate` times its own. It stays there outside, behind the camera included.",
      },
      (value) => {
        foveation.coneFov = value;
        foveation.coneFov0 = Math.min(foveation.coneFov0, value);
        setFov0(foveation.coneFov0);
        changed();
      },
    );
    const setFoveate = range(
      body,
      "coneFoveate",
      {
        min: 0.05,
        max: 1,
        value: foveation.coneFoveate,
        step: 0.05,
        help: "The factor on a node's size at `coneFov` and outside it. 1 is no foveation.",
      },
      (value) => {
        foveation.coneFoveate = value;
        foveate = value < 1 ? value : foveate;
        setFoveated(value < 1);
        changed();
      },
    );
    this.setFrozen = toggle(
      body,
      "Freeze the cuts (Space)",
      {
        value: settings.frozen,
        help: "The page stops calling `traverse`. Move A and look from B: the cut stays as it was. Chunks already asked for still arrive, and the objects drawn turn stale without being replaced. The button below then makes one cut of each view.",
      },
      (on) => {
        settings.frozen = on;
        this.once.disabled = !on;
      },
    );
    this.once = action(
      body,
      "Cut once (C)",
      () => this.cutOnce(),
      "while frozen: one cut of each view from where its camera is now",
    );
    this.once.disabled = !settings.frozen;
    toggle(
      body,
      "Wait for the sort (shownBy)",
      {
        value: settings.paced,
        help: "The page passes `shownBy` to `isDirty`. On the cpu sort a cut is drawn once its order lands, and `isDirty` then waits for that before the next cut. Without it cuts are made faster than they are shown, which is safe and wasted work. On the gpu sort it changes nothing.",
      },
      (on) => (settings.paced = on),
    );

    this.ownSliders = body.appendChild(el("div"));
    this.ownSliders.hidden = true;
    this.ownSliders.append(el("h4", "", "This scenario's own"));

    body.append(el("h4", "", "The two views"));
    choice(
      body,
      "Layout",
      LAYOUTS,
      {
        value: layout.mode,
        help: "One view small over the other, or both side by side at the window's height. A camera that is cut from gets a cut for the height of its own view, since min pixels is a size in that view's pixels: a lower view needs fewer splats of the same scene.",
      },
      (mode) => {
        layout.mode = mode;
        placed();
      },
    );
    const setSmall = choice(
      body,
      "Small view (X)",
      ["A", "B"] as const,
      { value: layout.small },
      (side) => this.setSmall(side),
    );
    this.setSmall = (side) => {
      layout.small = side;
      setSmall(side);
      placed();
    };
    range(
      body,
      "Small view's height",
      {
        min: 0.1,
        max: 0.7,
        value: layout.size,
        step: 0.01,
        format: (value) => `${Math.round(value * 100)}%`,
        help: "As a part of the window's height. Lower it and watch the splats of that camera's cut go down, and the other view show the coarser cut where it draws the same one.",
      },
      (value) => {
        layout.size = value;
        placed();
      },
    );
    this.swapViews = () => this.setSmall(layout.small === "A" ? "B" : "A");

    body.append(el("h4", "", "What is drawn"));
    const legend = el("p", "help", ...rich(LEGENDS[settings.tint]));
    const setTint = choice(
      body,
      "Tint (T)",
      TINTS,
      { value: settings.tint },
      (tint) => this.setTint(tint),
    );
    this.setTint = (tint) => {
      settings.tint = tint;
      setTint(tint);
      legend.replaceChildren(...rich(LEGENDS[tint]));
      tinted();
    };
    body.append(legend);
    toggle(
      body,
      "Camera markers",
      {
        value: true,
        help: "Each camera is drawn in the other's view as its frustum, with the two cones of its foveation when it is cut from.",
      },
      (on) => (cameras.markersVisible = on),
    );
    this.setOrbiting = toggle(
      body,
      "B circles the scene (O)",
      {
        value: cameras.orbiting,
        help: "Until you steer B: a press, the wheel or a move key in its view stops it. Turned on again, it goes on from where B is.",
      },
      (on) => cameras.setOrbiting(on),
    );
    range(
      body,
      "Circling speed",
      {
        min: 0,
        max: 1,
        value: cameras.orbitSpeed,
        step: 0.025,
        format: (value) => `${value.toFixed(3)} rad/s`,
      },
      (value) => (cameras.orbitSpeed = value),
    );
    action(
      body,
      "Reset the cameras (R)",
      () => cameras.reset(),
      "puts both cameras back where the scenario starts them",
    );

    const pool = el("div", "body");
    body.append(
      el(
        "details",
        "inner",
        el("summary", "", "The pools (these reload the page)"),
        pool,
      ),
    );
    const fields = {
      megabytes: field(pool, "megabytes", {
        value: pools.megabytes,
        min: 8,
        help: "The GPU memory of a pool. A scenario may give a second pool a part of it.",
      }),
      reserve: field(pool, "reserve", {
        value: pools.reserve,
        min: 0,
        help: "Slots a pager keeps free or coming free, so that a chunk that lands is placed at once.",
      }),
      window: field(pool, "window", {
        value: pools.window,
        min: 1,
        help: "The most chunks loading or decoded at once.",
      }),
      placeLimit: field(pool, "placeLimit", {
        value: pools.placeLimit,
        min: 1,
        help: "The most chunks uploaded in one step of the pager.",
      }),
    };
    // Only what was changed, so the rest stays the add-on's
    action(pool, "Apply and reload", () =>
      reload(
        Object.fromEntries(
          Object.entries(fields)
            .map(([key, read]) => [key, read()] as const)
            .filter(
              ([key, value]) => value !== pools[key as keyof typeof pools],
            )
            .map(([key, value]) => [key, String(value)]),
        ),
      ),
    );
  }

  // A slider of the scenario's own, as a function that reads it
  own(label: string, options: RangeOptions): () => number {
    let value = options.value;
    this.ownSliders.hidden = false;
    range(this.ownSliders, label, options, (next) => {
      value = next;
      this.changed();
    });
    return () => value;
  }

  toggleFrozen() {
    this.settings.frozen = !this.settings.frozen;
    this.setFrozen(this.settings.frozen);
    this.once.disabled = !this.settings.frozen;
  }

  cutOnce() {
    this.settings.step += this.settings.frozen ? 1 : 0;
  }

  stepTint() {
    const next = TINTS.indexOf(this.settings.tint) + 1;
    this.setTint(TINTS[next % TINTS.length]);
  }
}
