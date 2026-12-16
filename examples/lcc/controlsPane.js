// Tweakpane folder for Radix's CameraControls: every setting, plus a button
// to reset them.
                                           
                                                                                

export function addControlsFolder(
  parent                              ,
  controls                ,
) {
  const folder = parent.addFolder({ title: "Controls", expanded: false });
  // Bindings edit a copy; set() applies each change (not the changes
  // refresh() makes while following the controls)
  const state = structuredClone(controls.settings);
  let syncing = false;
  const apply = (settings                                 ) => {
    if (!syncing) {
      controls.set(settings);
    }
  };
  const bind =                                         (
    key   ,
    options                          = {},
  ) =>
    folder
      .addBinding(state, key, options)
      .on("change", () => apply({ [key]: structuredClone(state[key]) }));

  bind("mode", { options: { fly: "fly", orbit: "orbit" } });
  bind("pointerLock", { label: "lock pointer (fly)" });
  bind("moveSpeed", { label: "move speed", min: 0.05, max: 20 });
  bind("capsMultiplier", { label: "caps lock x", min: 1, max: 100 });
  bind("lookSpeed", { label: "turn speed", min: 0.1, max: 6 });
  bind("pointerLookSpeed", {
    label: "drag look",
    min: 0.0005,
    max: 0.01,
    step: 0.0005,
  });
  bind("pointerPanSpeed", {
    label: "drag pan",
    min: 0.0002,
    max: 0.01,
    step: 0.0002,
  });
  bind("zoomSpeed", { label: "zoom", min: 0.0002, max: 0.01, step: 0.0001 });
  bind("doublePress", { label: "double press ms", min: 0, max: 600, step: 10 });

  const invert = folder.addFolder({ title: "invert", expanded: false });
  for (const [key, label] of [
    ["invertLookX", "look x"],
    ["invertLookY", "look y"],
    ["invertPan", "pan"],
    ["invertZoom", "zoom"],
    ["invertStickY", "stick y"],
  ]         ) {
    invert
      .addBinding(state, key, { label })
      .on("change", () => apply({ [key]: state[key] }));
  }

  const inertia = folder.addFolder({ title: "inertia (s)", expanded: false });
  for (const [key, label] of [
    ["pointerLook", "drag look"],
    ["pointerMove", "drag pan"],
    ["look", "key turn"],
    ["move", "key move"],
  ]         ) {
    inertia
      .addBinding(state.inertia, key, { label, min: 0, max: 1 })
      .on("change", () => apply({ inertia: { ...state.inertia } }));
  }

  folder.addButton({ title: "reset" }).on("click", () => controls.reset());

  // Follow changes made elsewhere (the mode key, the quick bar, reset, code)
  controls.onChange = (settings) => {
    const { inertia: inertiaValues, ...rest } = structuredClone(settings);
    Object.assign(state, rest);
    Object.assign(state.inertia, inertiaValues);
    syncing = true;
    folder.refresh();
    syncing = false;
  };
}


//# sourceURL=examples/lcc/controlsPane.ts