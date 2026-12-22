import type {
  CameraControls,
  CameraControlsMode,
  ProjectionMethod,
  SortKeyBits,
  SplatRenderer,
} from "@sparkjsdev/radix";
import { ASSETS, GROUPS, type Asset } from "./catalog.js";
import type { ViewerState } from "./main.js";
import { TINTS, type Tint } from "./tint.js";

export function makeQuickBar(
  bar: HTMLElement,
  {
    state,
    webgpu,
    splats,
    controls,
    asset,
    shDegree,
    actions,
  }: {
    state: ViewerState;
    webgpu: boolean;
    splats: SplatRenderer;
    controls: CameraControls;
    asset(): Asset | undefined;
    // The SH degree the pool keeps, 0 without
    shDegree(): number;
    actions: {
      pickFile(): void;
      openUrl(url: string): void;
      openAsset(name: string): void;
    };
  },
) {
  const refreshers: (() => void)[] = [];

  const group = (label = "") => {
    const element = Object.assign(document.createElement("div"), {
      className: "bar-group",
    });
    if (label) {
      element.append(
        Object.assign(document.createElement("span"), {
          className: "bar-label",
          textContent: label,
        }),
      );
    }
    bar.append(element);
    return element;
  };

  const segmented = <T>(
    label: string,
    choices: [T, string][],
    get: () => T,
    set: (value: T) => void,
    {
      disabled = false,
      enabled = () => true,
      title = "",
    }: {
      disabled?: boolean;
      enabled?: (value: T) => boolean;
      title?: string;
    } = {},
  ) => {
    const element = group(label);
    element.title = title;
    const buttons = choices.map(([value, textContent]) => {
      const button = Object.assign(document.createElement("button"), {
        textContent,
        disabled,
        onclick: () => set(value),
      });
      element.append(button);
      return { button, value };
    });
    refreshers.push(() =>
      buttons.forEach(({ button, value }) => {
        button.classList.toggle("active", value === get());
        button.disabled = disabled || !enabled(value);
      }),
    );
  };

  const openButton = Object.assign(document.createElement("button"), {
    textContent: "Open...",
    title:
      "Open a .rad file with a LoD tree, or a .ply, .spz or .rdx file, which gets a tree built (or drop one anywhere)",
    onclick: () => actions.pickFile(),
  });
  const url = Object.assign(document.createElement("input"), {
    type: "url",
    placeholder: "URL + Enter",
    title: "A .rad file with a LoD tree is streamed by range requests",
  });
  url.onkeydown = (event) => {
    if (event.key === "Enter" && url.value.trim()) {
      actions.openUrl(url.value.trim());
      url.value = "";
      url.blur();
    }
  };
  group().append(openButton, url);

  // Blank while the file shown is not one of the assets
  const select = Object.assign(document.createElement("select"), {
    title: "LoD assets (hosted RAD files, streamed)",
  });
  const names = Object.keys(ASSETS);
  select.append(
    ...GROUPS.map((label) => {
      const options = Object.assign(document.createElement("optgroup"), {
        label,
      });
      options.append(
        ...names
          .filter((name) => ASSETS[name].group === label)
          .map((name) => new Option(ASSETS[name].label, name)),
      );
      return options;
    }),
  );
  select.onchange = () => {
    actions.openAsset(select.value);
    select.blur();
  };
  group("asset").append(select);
  refreshers.push(() => {
    const shown = asset();
    const value = names.find((name) => ASSETS[name] === shown) ?? "";
    if (select.value !== value) {
      select.value = value;
    }
  });

  segmented(
    "budget",
    [
      [500_000, "0.5M"],
      [1_000_000, "1M"],
      [1_500_000, "1.5M"],
      [2_500_000, "2.5M"],
      [5_000_000, "5M"],
      [10_000_000, "10M"],
    ],
    () => state.budget,
    (v) => (state.budget = v),
    { title: "The most splats a cut draws (the panel has a slider)" },
  );
  segmented<Tint>(
    "tint",
    TINTS.map((tint) => [tint, tint]),
    () => state.tint,
    (v) => (state.tint = v),
    {
      title:
        "pages: a hue per pool page, which holds one chunk of 65,536 splats\nsize: a splat's longest scale, blue at 8 mm and below, green at 4 cm, red at 25 cm and above",
    },
  );

  const methods: ProjectionMethod[] = ["ewa", "3dgut", "htgs", "raygs"];
  segmented(
    "method",
    methods.map((m) => [m, m]),
    () => splats.method,
    (v) => (splats.method = v),
  );
  segmented<"gpu" | "cpu">(
    "sort",
    [
      ["gpu", "gpu"],
      ["cpu", "cpu"],
    ],
    () => splats.sortMode,
    (v) => (splats.sortMode = v),
    {
      disabled: !webgpu,
      title: webgpu
        ? "gpu: WgpuSplatSorter; cpu: the WebGL2 fallback's worker sort"
        : "The GPU sort needs WebGPU",
    },
  );
  segmented<SortKeyBits>(
    "bits",
    [
      [16, "16"],
      [24, "24"],
      [32, "32"],
    ],
    () => splats.sortBits,
    (v) => (splats.sortBits = v),
  );
  // Lit: the degree drawn, the highest allowed up to the pool's
  segmented(
    "SH",
    [
      [0, "0"],
      [1, "1"],
      [2, "2"],
      [3, "3"],
      [4, "4"],
    ],
    () => Math.min(splats.objectParams.maxShDegree, shDegree()),
    (v) => (splats.objectParams.maxShDegree = v),
    {
      enabled: (v) => v <= shDegree(),
      title:
        "Highest spherical-harmonics degree drawn, up to the degree the pool keeps (the panel's Pool folder)",
    },
  );
  segmented<CameraControlsMode>(
    "camera",
    [
      ["orbit", "orbit"],
      ["fly", "fly"],
    ],
    () => controls.mode,
    (v) => (controls.mode = v),
    { title: "F switches" },
  );
  segmented(
    "px",
    [
      [false, "1x"],
      [true, "device"],
    ],
    () => state.devicePixels,
    (v) => (state.devicePixels = v),
    { title: `Pixel ratio: 1 or the device's (${devicePixelRatio})` },
  );

  const stats = Object.assign(document.createElement("span"), {
    className: "bar-stats",
  });
  const help = Object.assign(document.createElement("span"), {
    className: "bar-label",
    textContent: "?",
    title: [
      "drag: look (fly) or orbit (orbit); F switches",
      "double press, then drag: slide",
      "right drag / two fingers: pan",
      "wheel / middle drag / pinch: forward and back (fly) or zoom (orbit)",
      "WASD / arrows: move, Q E: down / up, Shift fast, Ctrl slow, Caps Lock on: 10x",
      "1 2 3: gizmo move / rotate / scale, Esc: gizmo off",
      "Space: freeze the cuts, C: cut once while frozen, T: step the tint",
    ].join("\n"),
  });
  group().append(stats, help);

  return {
    refresh: () => refreshers.forEach((refresh) => refresh()),
    // The splats of the latest cut, of the tree's nodes
    monitor(fps: number, selected: number, nodes: number) {
      stats.textContent = `${Math.round(fps)} fps · ${formatCount(selected)} of ${formatCount(nodes)}`;
    },
  };
}

export function formatCount(v: number) {
  return v >= 1e6
    ? `${(v / 1e6).toFixed(2)} M`
    : v >= 1e4
      ? `${(v / 1e3).toFixed(1)} k`
      : v.toFixed(0);
}
