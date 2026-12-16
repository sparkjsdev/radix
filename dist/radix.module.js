// src/controls/CameraControls.ts
import * as THREE from "three/webgpu";
var MOVE_KEYS = {
  KeyW: [0, 0, -1],
  KeyS: [0, 0, 1],
  KeyA: [-1, 0, 0],
  KeyD: [1, 0, 0],
  KeyE: [0, 1, 0],
  KeyQ: [0, -1, 0],
  ArrowUp: [0, 0, -1],
  ArrowDown: [0, 0, 1],
  ArrowLeft: [-1, 0, 0],
  ArrowRight: [1, 0, 0],
  PageUp: [0, 1, 0],
  PageDown: [0, -1, 0]
};
var LOOK_KEYS = {
  Insert: [-1, 0],
  Delete: [1, 0],
  Home: [0, 1],
  End: [0, -1]
};
var Y = new THREE.Vector3(0, 1, 0);
var FORWARD = new THREE.Vector3(0, 0, -1);
var MAX_PITCH = Math.PI / 2 - 1e-4;
var RELEASE_WINDOW = 100;
var GLIDE_STOP = 0.5;
var CameraControls = class _CameraControls {
  static DEFAULTS = {
    mode: "fly",
    moveSpeed: 1,
    lookSpeed: 2,
    pointerLookSpeed: 3e-3,
    pointerPanSpeed: 2e-3,
    zoomSpeed: 15e-4,
    minDistance: 0.05,
    maxDistance: 1e3,
    fastMultiplier: 5,
    slowMultiplier: 0.2,
    capsMultiplier: 10,
    // Touch screens drag the scene
    invertLookX: isMobile(),
    invertLookY: isMobile(),
    invertPan: false,
    invertZoom: false,
    invertStickY: false,
    pointerLock: false,
    inertia: { look: 0.15, move: 0.15, pointerLook: 0.15, pointerMove: 0.15 },
    modeKey: "KeyF",
    doublePress: 300,
    stickDeadZone: 0.1,
    xrMoveSpeed: 1,
    xrTurnSpeed: 4
  };
  canvas;
  /** The camera, or an object carrying it. */
  object;
  /**
   * The current settings. Assigning them skips onChange.
   */
  settings;
  /**
   * The orbit radius, in meters.
   *
   * @default 2
   */
  distance = 2;
  /**
   * Whether input moves the object.
   *
   * @default true
   */
  enabled = true;
  /** Called after set, reset or the mode key change the settings. */
  onChange;
  /** The XR manager whose controllers move the rig while presenting. */
  xr;
  /**
   * What the XR sticks move. Its parent must be the scene.
   *
   * @default the object's parent
   */
  rig;
  /**
   * The point under a canvas position in CSS pixels, in the parent frame, which
   * a fly-mode right drag orbits.
   */
  pick;
  pageDefaults;
  // The right drag's pivot, its look delta in pixels, and the drag a pick is for
  pivot;
  pivotLook = new THREE.Vector2();
  pivotDrag = 0;
  pointers = /* @__PURE__ */ new Map();
  lastPress = -Infinity;
  keys = /* @__PURE__ */ new Set();
  capsLock = false;
  // Since the last update: look, pan and slide (z) in pixels, zoom in wheel units
  look = new THREE.Vector2();
  pan = new THREE.Vector3();
  zoom = 0;
  keyLookVelocity = new THREE.Vector2();
  keyMoveVelocity = new THREE.Vector3();
  // Pixels per second
  pointerLookVelocity = new THREE.Vector2();
  pointerPanVelocity = new THREE.Vector3();
  // In event time, so frames without an event do not stop the glide
  dragStart = 0;
  dragMoves = [];
  lastTime;
  abort = new AbortController();
  /**
   * Starts reading input from the canvas and the document.
   *
   * @param options.object The camera, or an object carrying it.
   * @param [options.settings] The page's defaults over CameraControls.DEFAULTS.
   * @param [options.xr] renderer.xr, for moving the rig with XR controllers.
   * @param [options.rig=object.parent] What the XR sticks move. Its parent must
   *   be the scene.
   */
  constructor({
    canvas,
    object,
    settings,
    xr,
    rig
  }) {
    this.canvas = canvas;
    this.object = object;
    this.xr = xr;
    this.rig = rig;
    this.pageDefaults = mergeSettings(_CameraControls.DEFAULTS, settings ?? {});
    this.settings = mergeSettings(this.pageDefaults, {});
    const signal = this.abort.signal;
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", (event) => this.pointerDown(event), {
      signal
    });
    canvas.addEventListener("pointermove", (event) => this.pointerMove(event), {
      signal
    });
    canvas.addEventListener("pointerup", (event) => this.pointerUp(event), {
      signal
    });
    canvas.addEventListener("pointercancel", (event) => this.pointerUp(event), {
      signal
    });
    canvas.addEventListener("contextmenu", (event) => event.preventDefault(), {
      signal
    });
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.zoom += event.deltaY * (event.deltaMode === 1 ? 33 : 1);
        this.pan.x -= event.deltaX;
      },
      { passive: false, signal }
    );
    document.addEventListener("keydown", (event) => this.keyDown(event), {
      signal
    });
    document.addEventListener(
      "keyup",
      (event) => {
        this.keys.delete(event.code);
        this.capsLock = event.getModifierState("CapsLock");
      },
      { signal }
    );
    window.addEventListener("blur", () => this.keys.clear(), { signal });
  }
  dispose() {
    this.abort.abort();
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
  }
  /**
   * The current mode. Switching keeps the view.
   */
  get mode() {
    return this.settings.mode;
  }
  set mode(mode) {
    this.set({ mode });
  }
  /** Changes some settings and calls onChange. */
  set(settings) {
    this.settings = mergeSettings(this.settings, settings);
    if (this.settings.mode !== "fly" && document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
    this.onChange?.(this.settings);
  }
  /** Goes back to the settings the page passed, and calls onChange. */
  reset() {
    this.settings = mergeSettings(this.pageDefaults, {});
    this.onChange?.(this.settings);
  }
  /** Returns the orbit target, in the parent frame. */
  getTarget(out = new THREE.Vector3()) {
    return out.copy(FORWARD).applyQuaternion(this.object.quaternion).multiplyScalar(this.distance).add(this.object.position);
  }
  /**
   * Faces a point and orbits it.
   *
   * @param target The point to face, in the parent frame.
   */
  lookAt(target) {
    const position = this.object.position;
    this.distance = THREE.MathUtils.clamp(
      position.distanceTo(target),
      this.settings.minDistance,
      this.settings.maxDistance
    );
    const up = upFrame(this.object);
    const d = target.clone().sub(position).normalize().applyQuaternion(up.clone().invert());
    const e = new THREE.Euler(
      Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)),
      Math.atan2(-d.x, -d.z),
      0,
      "YXZ"
    );
    this.object.quaternion.setFromEuler(e).premultiply(up);
  }
  /**
   * Applies the input since the last call. Call it once per frame.
   *
   * @return Whether the object moved.
   */
  update() {
    const now = performance.now();
    const dt = (now - (this.lastTime ?? now)) / 1e3;
    if (!(dt > 0)) {
      this.lastTime ??= now;
      return false;
    }
    this.lastTime = now;
    if (!this.enabled) {
      this.clearInput();
      return false;
    }
    if (this.xr?.isPresenting) {
      this.clearInput();
      return this.updateXr(dt);
    }
    const s = this.settings;
    const orbit = s.mode === "orbit";
    const moveInput = new THREE.Vector3();
    const lookInput = new THREE.Vector2();
    for (const code of this.keys) {
      const move2 = MOVE_KEYS[code];
      if (move2) {
        moveInput.add(new THREE.Vector3(...move2));
      }
      const look = LOOK_KEYS[code];
      if (look) {
        lookInput.add(new THREE.Vector2(...look));
      }
    }
    let speed = 1;
    if (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")) {
      speed *= s.fastMultiplier;
    }
    if (this.keys.has("ControlLeft") || this.keys.has("ControlRight")) {
      speed *= s.slowMultiplier;
    }
    if (this.capsLock) {
      speed *= s.capsMultiplier;
    }
    const gamepad = navigator.getGamepads?.().find((pad) => pad?.connected);
    if (gamepad) {
      const dead = (value = 0) => Math.abs(value) >= s.stickDeadZone ? value : 0;
      moveInput.x += dead(gamepad.axes[0]);
      moveInput.z += dead(gamepad.axes[1]);
      moveInput.y += (gamepad.buttons[5]?.value ?? 0) - (gamepad.buttons[4]?.value ?? 0);
      lookInput.x += dead(gamepad.axes[2]);
      lookInput.y -= dead(gamepad.axes[3]) * (s.invertStickY ? -1 : 1);
      speed *= THREE.MathUtils.lerp(
        1,
        s.slowMultiplier,
        gamepad.buttons[6]?.value ?? 0
      );
      speed *= THREE.MathUtils.lerp(
        1,
        s.fastMultiplier,
        gamepad.buttons[7]?.value ?? 0
      );
    }
    const scale = orbit ? this.distance : 1;
    ease(
      this.keyMoveVelocity,
      moveInput.multiplyScalar(s.moveSpeed * speed),
      s.inertia.move,
      dt
    );
    ease(
      this.keyLookVelocity,
      lookInput.multiplyScalar(s.lookSpeed),
      s.inertia.look,
      dt
    );
    if (this.pointers.size > 0 || this.locked()) {
      this.pointerLookVelocity.set(0, 0);
      this.pointerPanVelocity.set(0, 0, 0);
    } else {
      this.pointerLookVelocity.multiplyScalar(decay(s.inertia.pointerLook, dt));
      this.pointerPanVelocity.multiplyScalar(decay(s.inertia.pointerMove, dt));
      if (this.pointerLookVelocity.lengthSq() < GLIDE_STOP * GLIDE_STOP) {
        this.pointerLookVelocity.set(0, 0);
      }
      if (this.pointerPanVelocity.lengthSq() < GLIDE_STOP * GLIDE_STOP) {
        this.pointerPanVelocity.set(0, 0, 0);
      }
    }
    const lookDelta = this.look.clone().addScaledVector(this.pointerLookVelocity, dt).multiply(
      new THREE.Vector2(s.invertLookX ? -1 : 1, s.invertLookY ? -1 : 1)
    ).multiplyScalar(s.pointerLookSpeed);
    const panDelta = this.pan.clone().addScaledVector(this.pointerPanVelocity, dt).multiplyScalar(s.pointerPanSpeed * scale * (s.invertPan ? -1 : 1));
    const zoom = this.zoom * s.zoomSpeed * (s.invertZoom ? -1 : 1);
    this.look.set(0, 0);
    this.pan.set(0, 0, 0);
    this.zoom = 0;
    const yaw = lookDelta.x + this.keyLookVelocity.x * dt;
    const pitch = -lookDelta.y + this.keyLookVelocity.y * dt;
    const move = this.keyMoveVelocity.clone().multiplyScalar(dt);
    move.x -= panDelta.x;
    move.y += panDelta.y;
    move.z += panDelta.z;
    const object = this.object;
    const before = object.position.clone();
    const beforeQuaternion = object.quaternion.clone();
    const target = this.getTarget();
    if (orbit) {
      this.distance = THREE.MathUtils.clamp(
        this.distance * Math.exp(zoom),
        s.minDistance,
        s.maxDistance
      );
    } else {
      move.z += zoom;
    }
    if (yaw !== 0 || pitch !== 0) {
      turn(object, yaw, pitch);
    }
    if (orbit) {
      object.position.copy(target).addScaledVector(
        FORWARD.clone().applyQuaternion(object.quaternion),
        -this.distance
      );
    }
    object.position.add(move.applyQuaternion(object.quaternion));
    if (this.pivot && this.pivotLook.lengthSq() > 0) {
      const look = new THREE.Vector2(
        this.pivotLook.x * (s.invertLookX ? -1 : 1),
        this.pivotLook.y * (s.invertLookY ? -1 : 1)
      ).multiplyScalar(s.pointerLookSpeed);
      this.pivotLook.set(0, 0);
      const from = object.quaternion.clone().invert();
      turn(object, look.x, -look.y);
      object.position.sub(this.pivot).applyQuaternion(object.quaternion.clone().multiply(from)).add(this.pivot);
    }
    const moved = object.position.distanceToSquared(before) > 1e-12 || object.quaternion.angleTo(beforeQuaternion) > 1e-7;
    return moved || this.pointerLookVelocity.lengthSq() > 0 || this.pointerPanVelocity.lengthSq() > 0;
  }
  clearInput() {
    this.look.set(0, 0);
    this.pan.set(0, 0, 0);
    this.zoom = 0;
    this.keyLookVelocity.set(0, 0);
    this.keyMoveVelocity.set(0, 0, 0);
    this.pointerLookVelocity.set(0, 0);
    this.pointerPanVelocity.set(0, 0, 0);
    this.pivotLook.set(0, 0);
  }
  locked() {
    return document.pointerLockElement === this.canvas;
  }
  pointerDown(event) {
    this.capsLock = event.getModifierState("CapsLock");
    if (!this.enabled) {
      return;
    }
    if (this.locked() && event.button === 0) {
      document.exitPointerLock();
      return;
    }
    if (this.settings.pointerLock && this.settings.mode === "fly" && event.pointerType === "mouse" && event.button === 0 && !this.locked()) {
      void Promise.resolve(this.canvas.requestPointerLock()).catch(() => {
      });
    }
    const s = this.settings;
    const pivots = event.button === 2 && event.pointerType === "mouse" && !event.shiftKey && s.mode === "fly" && !this.locked() && this.pick !== void 0;
    const now = performance.now();
    const primary = event.button === 0 && this.pointers.size === 0;
    const slides = primary && now - this.lastPress < s.doublePress;
    if (primary) {
      this.lastPress = slides ? -Infinity : now;
    }
    if (this.pointers.size === 0) {
      this.dragStart = event.timeStamp;
      this.dragMoves.length = 0;
    }
    this.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      button: event.button,
      touch: event.pointerType !== "mouse",
      pivots,
      slides
    });
    if (pivots) {
      const drag = ++this.pivotDrag;
      const rect = this.canvas.getBoundingClientRect();
      const [x, y] = [event.clientX - rect.left, event.clientY - rect.top];
      this.pivot = void 0;
      this.pivotLook.set(0, 0);
      const settle = (point) => {
        if (this.pivotDrag === drag) {
          this.pivot = point ?? this.getTarget();
        }
      };
      this.pick(x, y).then(settle, () => settle());
    }
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
    }
  }
  // Keeps the look and pan this move adds, for the glide
  pointerMove(event) {
    const [look, pan] = [this.look.clone(), this.pan.clone()];
    this.applyMove(event);
    if (this.locked()) {
      return;
    }
    look.subVectors(this.look, look);
    pan.subVectors(this.pan, pan);
    if (look.lengthSq() > 0 || pan.lengthSq() > 0) {
      const time = event.timeStamp;
      this.dragMoves.push({ time, look, pan });
      while (this.dragMoves[0].time < time - RELEASE_WINDOW) {
        this.dragMoves.shift();
      }
    }
  }
  applyMove(event) {
    if (this.locked()) {
      const pointer2 = this.pointers.get(event.pointerId);
      if (pointer2?.pivots) {
        this.pivotLook.x += event.movementX;
        this.pivotLook.y += event.movementY;
        return;
      }
      const button = pointer2 && !pointer2.touch ? pointer2.button : 0;
      this.drag(button, event.movementX, event.movementY);
      return;
    }
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) {
      return;
    }
    const touches = [...this.pointers.values()].filter((p) => p.touch);
    if (pointer.touch && touches.length >= 2) {
      const [a, b] = touches;
      const midBefore = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const spreadBefore = Math.hypot(a.x - b.x, a.y - b.y);
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      this.pan.x += (a.x + b.x) / 2 - midBefore.x;
      this.pan.y += (a.y + b.y) / 2 - midBefore.y;
      this.zoom -= (Math.hypot(a.x - b.x, a.y - b.y) - spreadBefore) * 2;
      return;
    }
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (pointer.pivots) {
      this.pivotLook.x += dx;
      this.pivotLook.y += dy;
      return;
    }
    if (pointer.slides) {
      this.pan.x -= dx;
      this.pan.z += dy;
      return;
    }
    this.drag(pointer.touch ? 0 : pointer.button, dx, dy);
  }
  drag(button, dx, dy) {
    if (button === 2) {
      this.pan.x += dx;
      this.pan.y += dy;
    } else if (button === 1) {
      this.zoom += dy * 2;
    } else {
      this.look.x += dx;
      this.look.y += dy;
    }
  }
  pointerUp(event) {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) {
      return;
    }
    this.pointers.delete(event.pointerId);
    if (this.pointers.size === 0 && !this.locked()) {
      const end = event.timeStamp;
      const start = Math.max(end - RELEASE_WINDOW, this.dragStart);
      const look = new THREE.Vector2();
      const pan = new THREE.Vector3();
      for (const move of this.dragMoves) {
        if (move.time > start) {
          look.add(move.look);
          pan.add(move.pan);
        }
      }
      const seconds = Math.max(end - start, 16) / 1e3;
      this.pointerLookVelocity.copy(look).divideScalar(seconds);
      this.pointerPanVelocity.copy(pan).divideScalar(seconds);
      this.dragMoves.length = 0;
    }
    if (pointer.pivots) {
      this.pivotDrag += 1;
      this.pivot = void 0;
      this.pivotLook.set(0, 0);
    }
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
    }
  }
  keyDown(event) {
    const target = event.target;
    if (target?.isContentEditable || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.tagName === "SELECT") {
      return;
    }
    if (event.code === this.settings.modeKey && !event.repeat && this.enabled) {
      this.mode = this.mode === "fly" ? "orbit" : "fly";
    }
    this.keys.add(event.code);
    this.capsLock = event.getModifierState("CapsLock");
  }
  // xr-standard mapping: axes 2 and 3 thumbstick, button 0 trigger, 1 grip
  updateXr(dt) {
    const session = this.xr?.getSession();
    if (!session) {
      return false;
    }
    let left;
    let right;
    for (const source of session.inputSources) {
      if (source.gamepad && !source.hand) {
        if (source.handedness === "left") {
          left = source.gamepad;
        } else if (source.handedness === "right") {
          right = source.gamepad;
        }
      }
    }
    const s = this.settings;
    const dead = (value = 0) => Math.abs(value) >= s.stickDeadZone ? value : 0;
    const move = new THREE.Vector3(
      dead(left?.axes[2]),
      (left?.buttons[0]?.value ?? 0) - (left?.buttons[1]?.value ?? 0),
      dead(left?.axes[3])
    );
    const turn2 = dead(right?.axes[2]);
    let speed = s.xrMoveSpeed;
    if (right?.buttons[0]?.pressed) {
      speed *= s.fastMultiplier;
    }
    if (right?.buttons[1]?.pressed) {
      speed *= s.slowMultiplier;
    }
    if (move.lengthSq() === 0 && turn2 === 0) {
      return false;
    }
    const rig = this.rig ?? this.object.parent ?? this.object;
    const head = this.object.getWorldPosition(new THREE.Vector3());
    const facing = this.object.getWorldDirection(new THREE.Vector3());
    if (turn2 !== 0) {
      const yaw = new THREE.Quaternion().setFromAxisAngle(
        Y,
        -turn2 * s.xrTurnSpeed * dt
      );
      rig.quaternion.premultiply(yaw);
      rig.position.sub(head).applyQuaternion(yaw).add(head);
    }
    facing.y = 0;
    if (facing.lengthSq() < 1e-6) {
      facing.set(0, 0, -1).applyQuaternion(rig.quaternion);
      facing.y = 0;
    }
    facing.normalize();
    const rightward = new THREE.Vector3().crossVectors(facing, Y);
    const step = new THREE.Vector3().addScaledVector(rightward, move.x).addScaledVector(Y, move.y).addScaledVector(facing, -move.z);
    rig.position.addScaledVector(step, speed * dt);
    return true;
  }
};
function turn(object, yaw, pitch) {
  const up = upFrame(object);
  const e = new THREE.Euler().setFromQuaternion(
    object.quaternion.clone().premultiply(up.clone().invert()),
    "YXZ"
  );
  e.y -= yaw;
  e.x = THREE.MathUtils.clamp(e.x + pitch, -MAX_PITCH, MAX_PITCH);
  object.quaternion.setFromEuler(e).premultiply(up);
}
function upFrame(object) {
  const up = object.up.clone().normalize();
  if (object.parent) {
    up.applyQuaternion(
      object.parent.getWorldQuaternion(new THREE.Quaternion()).invert()
    ).normalize();
  }
  return new THREE.Quaternion().setFromUnitVectors(Y, up);
}
function ease(value, target, tau, dt) {
  value.lerp(target, 1 - decay(tau, dt));
}
function decay(tau, dt) {
  return tau > 0 ? Math.exp(-dt / tau) : 0;
}
function mergeSettings(base, over2) {
  const merged = {
    ...base,
    inertia: { ...base.inertia }
  };
  for (const [key, value] of Object.entries(over2)) {
    const current = base[key];
    if (key === "inertia" && value && typeof value === "object") {
      for (const [name, tau] of Object.entries(value)) {
        if (name in merged.inertia && typeof tau === "number") {
          merged.inertia[name] = tau;
        }
      }
    } else if (current !== void 0 && typeof value === typeof current && key !== "inertia") {
      merged[key] = value;
    }
  }
  if (merged.mode !== "fly" && merged.mode !== "orbit") {
    merged.mode = base.mode;
  }
  return merged;
}
function isMobile() {
  return typeof navigator !== "undefined" && /Mobi|Android|iPhone|iPad|iPod|Opera Mini|IEMobile/.test(
    navigator.userAgent
  );
}

// src/core/formats.ts
var SCALARS = {
  uint8: { bytes: 1, array: Uint8Array },
  sint8: { bytes: 1, array: Int8Array },
  unorm8: { bytes: 1, array: Uint8Array },
  snorm8: { bytes: 1, array: Int8Array },
  uint16: { bytes: 2, array: Uint16Array },
  sint16: { bytes: 2, array: Int16Array },
  float16: { bytes: 2, array: Uint16Array },
  uint32: { bytes: 4, array: Uint32Array },
  sint32: { bytes: 4, array: Int32Array },
  float32: { bytes: 4, array: Float32Array }
};
var cache = /* @__PURE__ */ new Map();
var ArrayFormats = class {
  /** Returns the parts and sizes of a format, throwing for an invalid one. */
  static info(format) {
    let info = cache.get(format);
    if (!info) {
      const [scalar, count] = format.split("x");
      const spec = SCALARS[scalar];
      const components = count === void 0 ? 1 : Number(count);
      if (!spec || !Number.isInteger(components) || components < 1) {
        throw new Error(`Invalid array format "${format}"`);
      }
      info = {
        format,
        scalar,
        components,
        scalarBytes: spec.bytes,
        bytes: spec.bytes * components,
        array: spec.array,
        gpu: components === 1 || components === 2 || components === 4
      };
      cache.set(format, info);
    }
    return info;
  }
  /** Builds a format from a scalar type and a component count. */
  static make(scalar, components) {
    return components === 1 ? scalar : `${scalar}x${components}`;
  }
};

// src/core/bundles.ts
function defineBundle(channels, {
  packing = 1,
  serialize = true
} = {}) {
  for (const format of Object.values(channels)) {
    const texelComponents = ArrayFormats.info(format).components * packing;
    if (packing > 1 && ![1, 2, 4].includes(texelComponents)) {
      throw new Error(`Format ${format} cannot be packed ${packing} per texel`);
    }
  }
  return { channels, packing, serialize };
}

// src/core/layout.ts
var TextureLayout = class _TextureLayout {
  /** Texels per row. */
  static WIDTH = 1024;
  /** The most elements per texel. */
  static MAX_PACKING = 4;
  /** Elements that fill whole rows at every packing. */
  static ROW_ELEMENTS = _TextureLayout.WIDTH * _TextureLayout.MAX_PACKING;
  // Every WebGL2 device's MAX_TEXTURE_SIZE allows this
  /** The largest height, in rows. */
  static MAX_HEIGHT = 4096;
  /**
   * Every WebGL2 device allows this many. createRenderer raises WebGPU's
   * default of 256.
   */
  static MAX_LAYERS = 512;
  /** Texels per row. */
  width;
  /** Rows per layer. */
  height;
  layers;
  /** The base-2 log of width. */
  xBits;
  /** The base-2 log of height. */
  yBits;
  texels;
  constructor(height, layers) {
    this.width = _TextureLayout.WIDTH;
    this.height = height;
    this.layers = layers;
    this.xBits = Math.log2(this.width);
    this.yBits = Math.log2(height);
    this.texels = this.width * height * layers;
  }
  /** Returns the layout for a number of texels, throwing when they do not fit. */
  static for(texels) {
    const rows = Math.max(1, Math.ceil(texels / _TextureLayout.WIDTH));
    const height = Math.min(
      _TextureLayout.MAX_HEIGHT,
      2 ** Math.max(0, Math.floor(Math.log2(rows / 2)))
    );
    const layers = Math.max(2, Math.ceil(rows / height));
    if (layers > _TextureLayout.MAX_LAYERS) {
      throw new Error(`${texels} texels do not fit in an array texture`);
    }
    return new _TextureLayout(height, layers);
  }
  /** Rounds a capacity up to whole rows at every packing, a multiple of 4096. */
  static alignCapacity(count) {
    return Math.max(1, Math.ceil(count / _TextureLayout.ROW_ELEMENTS)) * _TextureLayout.ROW_ELEMENTS;
  }
  /** Covers a range of texels with the fewest rectangles. */
  spans(start, count) {
    const { width, height } = this;
    const layerSize = width * height;
    const spans = [];
    const end = start + count;
    let t = start;
    while (t < end) {
      const layer = Math.floor(t / layerSize);
      const inLayer = t - layer * layerSize;
      const y = Math.floor(inLayer / width);
      const x = inLayer - y * width;
      if (x > 0 || end - t < width) {
        const n = Math.min(width - x, end - t);
        spans.push({ x, y, layer, width: n, rows: 1, offset: t - start });
        t += n;
      } else {
        const rows = Math.min(Math.floor((end - t) / width), height - y);
        spans.push({ x: 0, y, layer, width, rows, offset: t - start });
        t += rows * width;
      }
    }
    return spans;
  }
  /** Splits a copy between two layouts into rectangles. */
  static copySpans(src, srcStart, dst, dstStart, count) {
    const width = _TextureLayout.WIDTH;
    const position = (layout, t) => {
      const layerSize = width * layout.height;
      const layer = Math.floor(t / layerSize);
      const y = Math.floor((t - layer * layerSize) / width);
      return { x: t % width, y, layer };
    };
    const spans = [];
    let done = 0;
    while (done < count) {
      const s = position(src, srcStart + done);
      const d = position(dst, dstStart + done);
      const left = count - done;
      let span2;
      if (s.x === 0 && d.x === 0 && left >= width) {
        const rows = Math.min(
          Math.floor(left / width),
          src.height - s.y,
          dst.height - d.y
        );
        span2 = { src: s, dst: d, width, rows };
      } else {
        span2 = {
          src: s,
          dst: d,
          width: Math.min(left, width - s.x, width - d.x),
          rows: 1
        };
      }
      spans.push(span2);
      done += span2.width * span2.rows;
    }
    return spans;
  }
};

// src/core/ArrayData.ts
var ArrayData = class _ArrayData {
  /** The bundle of element index lists, such as draw orders and subsets. */
  static INDICES = defineBundle({ index: "uint32" }, { packing: 4 });
  /** The number of valid rows. */
  count;
  /** The number of allocated rows. */
  capacity;
  bundles;
  /** The table's own metadata, which RDX files save. */
  meta;
  /**
   * Makes a table.
   *
   * @param [options.count=0] The number of valid rows.
   * @param [options.capacity=TextureLayout.alignCapacity(count)] The number of
   *   allocated rows.
   * @param [options.meta={}] The table's metadata.
   */
  constructor({
    bundles,
    count = 0,
    capacity,
    meta = {}
  } = {}) {
    this.count = count;
    this.capacity = capacity ?? TextureLayout.alignCapacity(count);
    if (this.capacity < count) {
      throw new Error(`Capacity ${this.capacity} is below count ${count}`);
    }
    this.bundles = {};
    this.meta = meta;
    for (const [name, def] of Object.entries(bundles ?? {})) {
      this.addBundle(name, def);
    }
  }
  /**
   * Adds a bundle.
   *
   * @param [init.data] Arrays by channel name. Arrays that hold capacity
   *   elements are used as given, and shorter ones are copied.
   * @return This table, typed with the new bundle.
   */
  addBundle(name, def, init = {}) {
    const channels = {};
    for (const [label, format] of Object.entries(def.channels)) {
      const info = ArrayFormats.info(format);
      const length5 = this.capacity * info.components;
      let data = init.data?.[label];
      if (data && data.constructor !== info.array) {
        throw new Error(
          `Channel ${name}.${label}: ${data.constructor.name} does not hold ${format}`
        );
      }
      if (!data || data.length < length5) {
        const sized = new info.array(length5);
        if (data) {
          sized.set(data);
        }
        data = sized;
      }
      channels[label] = { format, data };
    }
    this.anyBundles[name] = { def, channels, meta: { ...init.meta } };
    return this;
  }
  /**
   * Removes a bundle.
   *
   * @return Whether the bundle was there.
   */
  removeBundle(name) {
    if (!(name in this.bundles)) {
      return false;
    }
    delete this.anyBundles[name];
    return true;
  }
  /**
   * Resizes every channel, keeping its contents, and clamps count.
   *
   * @return Whether the capacity changed.
   */
  setCapacity(capacity) {
    if (capacity === this.capacity) {
      return false;
    }
    for (const bundle of Object.values(this.anyBundles)) {
      for (const channel of Object.values(bundle.channels)) {
        const info = ArrayFormats.info(channel.format);
        const data = new info.array(capacity * info.components);
        data.set(channel.data.subarray(0, data.length));
        channel.data = data;
      }
    }
    this.capacity = capacity;
    this.count = Math.min(this.count, capacity);
    return true;
  }
  /**
   * Grows every channel to hold a number of rows, at least doubling.
   *
   * @return Whether it grew.
   */
  ensureCapacity(capacity) {
    if (capacity <= this.capacity) {
      return false;
    }
    return this.setCapacity(
      TextureLayout.alignCapacity(Math.max(capacity, this.capacity * 2))
    );
  }
  /**
   * Copies rows of another table, growing this one as needed.
   *
   * @param [options.bundles] The bundles to copy. By default every bundle both
   *   tables have.
   * @param [options.srcStart=0] The first row to copy.
   * @param [options.dstStart=0] The row to copy to.
   * @param [options.count=src.count - srcStart] The number of rows.
   */
  copyFrom(src, {
    bundles,
    srcStart = 0,
    dstStart = 0,
    count = src.count - srcStart
  } = {}) {
    if (srcStart < 0 || count < 0 || srcStart + count > src.capacity) {
      throw new Error(
        `Copy of ${count} elements from ${srcStart} exceeds the source capacity ${src.capacity}`
      );
    }
    this.ensureCapacity(dstStart + count);
    const names = bundles ?? Object.keys(this.bundles).filter((name) => name in src.bundles);
    for (const name of names) {
      const from = src.anyBundles[name];
      const to = this.anyBundles[name];
      if (!from || !to) {
        throw new Error(`Bundle ${name} missing`);
      }
      for (const [label, channel] of Object.entries(to.channels)) {
        const source = from.channels[label];
        if (source?.format !== channel.format) {
          throw new Error(
            `Channel ${name}.${label} missing or of another format`
          );
        }
        const components = ArrayFormats.info(channel.format).components;
        const values = source.data.subarray(
          srcStart * components,
          (srcStart + count) * components
        );
        channel.data.set(values, dstStart * components);
      }
    }
    this.count = Math.max(this.count, dstStart + count);
  }
  /** Makes a deep copy. */
  clone() {
    const copy = new _ArrayData({
      count: this.count,
      capacity: this.capacity,
      meta: structuredClone(this.meta)
    });
    for (const [name, bundle] of Object.entries(this.anyBundles)) {
      const data = Object.fromEntries(
        Object.entries(bundle.channels).map(([label, channel]) => [
          label,
          channel.data.slice()
        ])
      );
      copy.addBundle(name, bundle.def, {
        data,
        meta: structuredClone(bundle.meta)
      });
    }
    return copy;
  }
  /** Swaps contents with another table, for double buffering. */
  swap(other) {
    [this.count, other.count] = [other.count, this.count];
    [this.capacity, other.capacity] = [other.capacity, this.capacity];
    [this.bundles, other.bundles] = [other.bundles, this.bundles];
    [this.meta, other.meta] = [other.meta, this.meta];
  }
  /**
   * Returns the table as a plain object holding the same arrays. Once
   * postMessage transfers them, this table is unusable until
   * setFromTransferable.
   */
  toTransferable() {
    const bundles = {};
    for (const [name, bundle] of Object.entries(this.anyBundles)) {
      const channels = Object.fromEntries(
        Object.entries(bundle.channels).map(([label, channel]) => [
          label,
          channel.data
        ])
      );
      bundles[name] = { def: bundle.def, meta: bundle.meta, channels };
    }
    return {
      count: this.count,
      capacity: this.capacity,
      meta: this.meta,
      bundles
    };
  }
  /**
   * Takes over a plain object in place, keeping the bundle and channel objects
   * whose names and formats match.
   */
  setFromTransferable(t) {
    this.count = t.count;
    this.capacity = t.capacity;
    this.meta = t.meta;
    const bundles = {};
    for (const [name, value] of Object.entries(t.bundles)) {
      const existing = this.anyBundles[name];
      const labels = Object.keys(value.def.channels);
      const same = existing && existing.def.packing === value.def.packing && labels.length === Object.keys(existing.channels).length && labels.every(
        (label) => existing.channels[label]?.format === value.def.channels[label]
      );
      if (same) {
        for (const label of labels) {
          existing.channels[label].data = value.channels[label];
        }
        existing.def = value.def;
        existing.meta = value.meta;
        bundles[name] = existing;
      } else {
        const channels = Object.fromEntries(
          labels.map((label) => [
            label,
            {
              format: value.def.channels[label],
              data: value.channels[label]
            }
          ])
        );
        bundles[name] = { def: value.def, channels, meta: value.meta };
      }
    }
    this.bundles = bundles;
    return this;
  }
  /** Makes a table from a plain object. */
  static fromTransferable(t) {
    return new _ArrayData().setFromTransferable(t);
  }
  /** Collects the ArrayBuffers inside any value, for postMessage's transfer list. */
  static transferables(value) {
    const buffers = /* @__PURE__ */ new Set();
    const seen = /* @__PURE__ */ new Set();
    const visit = (item) => {
      if (!item || typeof item !== "object" || seen.has(item)) {
        return;
      }
      seen.add(item);
      if (item instanceof ArrayBuffer) {
        buffers.add(item);
      } else if (ArrayBuffer.isView(item)) {
        if (item.buffer instanceof ArrayBuffer) {
          buffers.add(item.buffer);
        }
      } else {
        Object.values(item).forEach(visit);
      }
    };
    visit(value);
    return [...buffers];
  }
  get anyBundles() {
    return this.bundles;
  }
};

// src/core/progress.ts
function span(progress, from, to) {
  return progress && ((fraction, stage) => progress(from + (to - from) * Math.min(1, Math.max(0, fraction)), stage));
}
function counter(progress, total, stage) {
  return progress ? (i) => (i & 65535) === 0 && progress(i / Math.max(1, total), stage) : () => {
  };
}
async function readResponse(response, progress) {
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!progress || !response.body || !(total > 0)) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const chunks = [];
  let read = 0;
  const reader = response.body.getReader();
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    read += value.byteLength;
    progress(Math.min(1, read / total), "downloading");
  }
  const bytes2 = new Uint8Array(read);
  let at = 0;
  for (const chunk of chunks) {
    bytes2.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes2;
}

// src/core/encoding.ts
var floatViews = /* @__PURE__ */ new WeakMap();
var f32 = new Float32Array(1);
var u32 = new Uint32Array(f32.buffer);
var Float16 = globalThis.Float16Array;
var f16 = Float16 ? new Float16(1) : void 0;
var u16 = f16 ? new Uint16Array(f16.buffer) : void 0;
function makeOctCodec(bits) {
  if (bits < 1 || bits > 16) {
    throw new Error(`Octahedral codes take 1 to 16 bits per axis, not ${bits}`);
  }
  const max11 = 2 ** bits - 1;
  const allOnes = (max11 | max11 << bits) >>> 0;
  return {
    encode(v) {
      const l1 = Math.abs(v.x) + Math.abs(v.y) + Math.abs(v.z);
      if (!(l1 > 0)) {
        return 0;
      }
      let px = v.x / l1;
      let py = v.y / l1;
      if (v.z < 0) {
        const ax = Math.abs(px);
        px = (1 - Math.abs(py)) * (px >= 0 ? 1 : -1);
        py = (1 - ax) * (py >= 0 ? 1 : -1);
      }
      const code = (Math.round((px * 0.5 + 0.5) * max11) | Math.round((py * 0.5 + 0.5) * max11) << bits) >>> 0;
      return code === 0 ? allOnes : code;
    },
    decode(code, out) {
      if (code === 0) {
        out.x = 0;
        out.y = 0;
        out.z = 0;
        return out;
      }
      let x = (code & max11) / max11 * 2 - 1;
      let y = (code >>> bits & max11) / max11 * 2 - 1;
      const z = 1 - Math.abs(x) - Math.abs(y);
      const t = Math.max(-z, 0);
      x += x >= 0 ? -t : t;
      y += y >= 0 ? -t : t;
      const length5 = Math.sqrt(x * x + y * y + z * z);
      out.x = x / length5;
      out.y = y / length5;
      out.z = z / length5;
      return out;
    }
  };
}
function makeQuatCodec(axisBits, angleBits) {
  const axisCodeBits = 2 * axisBits;
  if (axisCodeBits + angleBits > 32) {
    throw new Error(
      `Quaternion codes hold at most 32 bits, not ${axisCodeBits + angleBits}`
    );
  }
  const oct = makeOctCodec(axisBits);
  const axisMask = 2 ** axisCodeBits - 1;
  const angleMax = 2 ** angleBits - 1;
  const axis = { x: 0, y: 0, z: 0 };
  return {
    encode(q) {
      const length5 = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
      if (!(length5 > 0)) {
        return 0;
      }
      const s = (q.w < 0 ? -1 : 1) / length5;
      axis.x = q.x * s;
      axis.y = q.y * s;
      axis.z = q.z * s;
      const angle = 2 * Math.acos(Math.min(1, q.w * s));
      const angleCode = Math.round(angle / Math.PI * angleMax);
      return (oct.encode(axis) | angleCode << axisCodeBits) >>> 0;
    },
    decode(code, out) {
      oct.decode(code & axisMask, out);
      const angle = (code >>> axisCodeBits & angleMax) / angleMax * Math.PI;
      const s = Math.sin(angle / 2);
      out.x *= s;
      out.y *= s;
      out.z *= s;
      out.w = Math.cos(angle / 2);
      return out;
    }
  };
}
var octCodecs = /* @__PURE__ */ new Map();
var quatCodecs = /* @__PURE__ */ new Map();
function octCodec(bits) {
  let codec = octCodecs.get(bits);
  if (!codec) {
    codec = makeOctCodec(bits);
    octCodecs.set(bits, codec);
  }
  return codec;
}
function quatCodec(axisBits, angleBits) {
  const key = `${axisBits}:${angleBits}`;
  let codec = quatCodecs.get(key);
  if (!codec) {
    codec = makeQuatCodec(axisBits, angleBits);
    quatCodecs.set(key, codec);
  }
  return codec;
}
var oct24 = octCodec(12);
var quatOct32 = quatCodec(10, 12);
var quatOct24 = quatCodec(8, 8);
var Encoding = class {
  /** Returns a Float32Array over the same memory, cached per array. */
  static floatView(u324) {
    let view = floatViews.get(u324);
    if (!view) {
      view = new Float32Array(u324.buffer, u324.byteOffset, u324.length);
      floatViews.set(u324, view);
    }
    return view;
  }
  /**
   * Encodes a half float, rounding to nearest even as the GPU does.
   *
   * @return The half-float bits.
   */
  static encodeHalf(f) {
    if (f16 && u16) {
      f16[0] = f;
      return u16[0];
    }
    f32[0] = f;
    const bits = u32[0];
    const sign2 = bits >>> 16 & 32768;
    const exponent = bits >>> 23 & 255;
    const mantissa = bits & 8388607;
    if (exponent === 255) {
      return sign2 | 31744 | (mantissa ? 512 : 0);
    }
    const e = exponent - 127 + 15;
    if (e >= 31) {
      return sign2 | 31744;
    }
    if (e <= 0) {
      const m = Math.abs(f32[0]) * 2 ** 24;
      let rounded = Math.floor(m);
      const fraction = m - rounded;
      if (fraction > 0.5 || fraction === 0.5 && rounded & 1) {
        rounded += 1;
      }
      return sign2 | rounded;
    }
    const half = sign2 | e << 10 | mantissa >> 13;
    const rest = mantissa & 8191;
    return rest > 4096 || rest === 4096 && half & 1 ? half + 1 : half;
  }
  /** Decodes a half float. */
  static decodeHalf(h) {
    const sign2 = h & 32768 ? -1 : 1;
    const exponent = h >> 10 & 31;
    const mantissa = h & 1023;
    if (exponent === 0) {
      return sign2 * mantissa * 2 ** -24;
    }
    if (exponent === 31) {
      return mantissa ? Number.NaN : sign2 * Number.POSITIVE_INFINITY;
    }
    return sign2 * (1 + mantissa / 1024) * 2 ** (exponent - 15);
  }
  /** Encodes a value from 0 to 1 as a byte, clamped. */
  static encodeUnorm8(v) {
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  }
  /** Encodes an opacity as a byte where 128 is 1, so merged LoD nodes keep up to 255 / 128. */
  static encodeLodOpacity(opacity) {
    return Math.max(0, Math.min(255, Math.round(opacity * 128)));
  }
  /** Decodes an opacity byte where 128 is 1. */
  static decodeLodOpacity(byte) {
    return byte / 128;
  }
  /**
   * Encodes a color as 8-bit magnitudes and signs with a shared 5-bit exponent,
   * keeping negatives and values above 1.
   */
  static encodeExtRgb({ r, g, b }) {
    const maxAbs = Math.max(Math.abs(r), Math.abs(g), Math.abs(b));
    const base = Math.max(
      0,
      Math.min(31, (maxAbs > 0 ? Math.ceil(Math.log2(maxAbs)) : 0) + 15)
    );
    const scale = 255 * 2 ** (15 - base);
    const mr = Math.min(255, Math.round(Math.abs(r) * scale));
    const mg = Math.min(255, Math.round(Math.abs(g) * scale));
    const mb = Math.min(255, Math.round(Math.abs(b) * scale));
    const signs = (r < 0 ? 1 : 0) | (g < 0 ? 2 : 0) | (b < 0 ? 4 : 0);
    return (mr | mg << 8 | mb << 16 | (base << 3 | signs) << 24) >>> 0;
  }
  /**
   * Decodes a shared-exponent color.
   *
   * @return out.
   */
  static decodeExtRgb(encoded, out) {
    const unit = 2 ** ((encoded >>> 27 & 31) - 15) / 255;
    out.r = (encoded & 255) * unit * (encoded & 16777216 ? -1 : 1);
    out.g = (encoded >>> 8 & 255) * unit * (encoded & 33554432 ? -1 : 1);
    out.b = (encoded >>> 16 & 255) * unit * (encoded & 67108864 ? -1 : 1);
    return out;
  }
  /**
   * Encodes a direction as an octahedral code, where 0 means no vector.
   *
   * @param bits Bits per axis, from 1 to 16.
   */
  static encodeOct(v, bits) {
    return octCodec(bits).encode(v);
  }
  /**
   * Decodes an octahedral direction.
   *
   * @param bits Bits per axis, from 1 to 16.
   * @return out.
   */
  static decodeOct(code, bits, out) {
    return octCodec(bits).decode(code, out);
  }
  /**
   * Encodes a quaternion as an octahedral axis and an angle, the identity for a
   * zero one.
   *
   * @param angleBits Bits of the angle, at most 32 - 2 * axisBits.
   */
  static encodeQuatOct(q, axisBits, angleBits) {
    return quatCodec(axisBits, angleBits).encode(q);
  }
  /**
   * Decodes a quaternion from an octahedral axis and an angle.
   *
   * @param angleBits Bits of the angle, at most 32 - 2 * axisBits.
   * @return out.
   */
  static decodeQuatOct(code, axisBits, angleBits, out) {
    return quatCodec(axisBits, angleBits).decode(code, out);
  }
  /** Encodes a direction in 12 + 12 bits, where 0 means no vector. */
  static encodeOct24 = oct24.encode;
  /**
   * Decodes a 24-bit octahedral direction.
   *
   * @return out.
   */
  static decodeOct24 = oct24.decode;
  /** Encodes a quaternion as a 10 + 10 bit axis and a 12-bit angle. */
  static encodeQuatOct32 = quatOct32.encode;
  /**
   * Decodes a 32-bit quaternion code.
   *
   * @return out.
   */
  static decodeQuatOct32 = quatOct32.decode;
  /** Encodes a quaternion as an 8 + 8 bit axis and an 8-bit angle. */
  static encodeQuatOct24 = quatOct24.encode;
  /**
   * Decodes a 24-bit quaternion code.
   *
   * @return out.
   */
  static decodeQuatOct24 = quatOct24.decode;
};

// src/core/sh.ts
var COEFFICIENTS = [0, 3, 8, 15, 24];
var MAX_DEGREE = 4;
var VALUES = COEFFICIENTS[MAX_DEGREE] * 3;
var PACKED_BAND_BYTES = [10, 16, 22, 28];
var PACKED_BYTES = [0, 10, 26, 48, 76];
var EXT_CHANNELS = {
  1: ["A"],
  2: ["A", "B"],
  3: ["A", "B", "C", "D"],
  4: ["A", "B", "C", "D", "E", "F"]
};
var PACKED_CHANNELS = {
  1: ["A"],
  2: ["A", "B"],
  3: ["A", "B", "C"],
  4: ["A", "B", "C", "D", "E"]
};
var SCALE_BIAS = 192;
var SCALE_STEPS = 16;
function encodeShScale(max11) {
  if (!(max11 > 0)) {
    return 0;
  }
  let code = Math.max(
    1,
    Math.min(255, Math.ceil(Math.log2(max11) * SCALE_STEPS) + SCALE_BIAS)
  );
  while (code < 255 && decodeShScale(code) < max11) {
    code += 1;
  }
  return code;
}
function decodeShScale(code) {
  return code === 0 ? 0 : 2 ** ((code - SCALE_BIAS) / SCALE_STEPS);
}
var getByte = (words, at, b) => words[at + (b >> 2)] >>> (b & 3) * 8 & 255;
var bytes = {
  out: new Uint32Array(0),
  at: 0,
  word: 0,
  shift: 0
};
var startBytes = (out, at) => {
  bytes.out = out;
  bytes.at = at;
  bytes.word = 0;
  bytes.shift = 0;
};
var putByte = (value) => {
  bytes.word |= (value & 255) << bytes.shift;
  bytes.shift += 8;
  if (bytes.shift === 32) {
    bytes.out[bytes.at++] = bytes.word >>> 0;
    bytes.word = 0;
    bytes.shift = 0;
  }
};
var endBytes = () => {
  if (bytes.shift > 0) {
    bytes.out[bytes.at++] = bytes.word >>> 0;
  }
};
var rgb = { r: 0, g: 0, b: 0 };
var ext = {
  name: "ext",
  words: (degree) => COEFFICIENTS[degree],
  channels: (degree) => EXT_CHANNELS[degree],
  encode(coeffs, degree, out, at) {
    for (let k = 0; k < COEFFICIENTS[degree]; k += 1) {
      rgb.r = coeffs[k * 3];
      rgb.g = coeffs[k * 3 + 1];
      rgb.b = coeffs[k * 3 + 2];
      out[at + k] = Encoding.encodeExtRgb(rgb);
    }
  },
  decode(words, at, degree, out) {
    for (let k = 0; k < COEFFICIENTS[degree]; k += 1) {
      Encoding.decodeExtRgb(words[at + k], rgb);
      out[k * 3] = rgb.r;
      out[k * 3 + 1] = rgb.g;
      out[k * 3 + 2] = rgb.b;
    }
    return out;
  }
};
var packed = {
  name: "packed",
  words: (degree) => Math.ceil(PACKED_BYTES[degree] / 4),
  channels: (degree) => PACKED_CHANNELS[degree],
  encode(coeffs, degree, out, at) {
    startBytes(out, at);
    for (let band = 0; band < degree; band += 1) {
      const first = COEFFICIENTS[band] * 3;
      const end = COEFFICIENTS[band + 1] * 3;
      let max11 = 0;
      for (let v = first; v < end; v += 1) {
        max11 = Math.max(max11, Math.abs(coeffs[v]));
      }
      const code = encodeShScale(max11);
      const scale = decodeShScale(code);
      putByte(code);
      for (let v = first; v < end; v += 1) {
        putByte(
          scale > 0 ? Math.max(
            -127,
            Math.min(127, Math.round(coeffs[v] / scale * 127))
          ) : 0
        );
      }
    }
    endBytes();
  },
  decode(words, at, degree, out) {
    let byte = 0;
    for (let band = 0; band < degree; band += 1) {
      const first = COEFFICIENTS[band] * 3;
      const end = COEFFICIENTS[band + 1] * 3;
      const scale = decodeShScale(getByte(words, at, byte)) / 127;
      for (let v = first; v < end; v += 1) {
        out[v] = (getByte(words, at, byte + 1 + v - first) << 24 >> 24) * scale;
      }
      byte += PACKED_BAND_BYTES[band];
    }
    return out;
  }
};
var CODECS = { ext, packed };
var channelLookup = /* @__PURE__ */ new Map();
var channelCounts = {};
for (const codec of Object.values(CODECS)) {
  channelCounts[codec.name] = [0, 0, 0, 0, 0];
  for (const degree of [1, 2, 3, 4]) {
    const suffixes = codec.channels(degree);
    channelCounts[codec.name][degree] = suffixes.length;
    for (const suffix of suffixes) {
      const label = `${codec.name}Sh${suffix}`;
      const entry = channelLookup.get(label);
      if (entry) {
        entry.degrees |= 1 << degree;
      } else {
        channelLookup.set(label, { codec: codec.name, degrees: 1 << degree });
      }
    }
  }
}
var shDegreeOf = (n) => n === 1 || n === 2 || n === 3 || n === 4 ? n : void 0;
var Sh = class _Sh {
  /** RGB coefficients per degree, without the DC band. */
  static COEFFICIENTS = COEFFICIENTS;
  static MAX_DEGREE = MAX_DEGREE;
  /** The values of a degree-4 entry, so an array of this length fits any degree. */
  static VALUES = VALUES;
  /** The shLabel bundle, which picks a palette entry per splat. */
  static LABEL = defineBundle({ label: "uint16" });
  /** Returns a codec by name, throwing for an unknown one. */
  static codec(name) {
    const codec = CODECS[name];
    if (!codec) {
      throw new Error(`Unknown SH codec ${name}`);
    }
    return codec;
  }
  /** Returns the texels of an entry. */
  static texels(codec, degree) {
    return Math.ceil(_Sh.codec(codec).words(degree) / 4);
  }
  /**
   * Returns the degree of a coefficient count.
   *
   * @param coefficients RGB coefficients past DC, 3, 8, 15 or 24.
   * @return The degree, or undefined for other counts.
   */
  static degreeOf(coefficients) {
    return shDegreeOf(COEFFICIENTS.indexOf(coefficients));
  }
  /** Returns the name of a codec's per-splat bundle. */
  static bundleName(codec) {
    return `${_Sh.codec(codec).name}Sh`;
  }
  /** Defines a codec's per-splat bundle. */
  static bundle(codec, degree) {
    return defineBundle(
      Object.fromEntries(
        _Sh.codec(codec).channels(degree).map((suffix) => [`${codec}Sh${suffix}`, "uint32x4"])
      )
    );
  }
  /** Adds an empty per-splat SH bundle to a table. */
  static add(data, codec, degree) {
    data.addBundle(_Sh.bundleName(codec), _Sh.bundle(codec, degree), {
      meta: { codec, degree }
    });
    return data.bundles[_Sh.bundleName(codec)];
  }
  /**
   * Finds the per-splat SH bundle by its channel names and formats.
   *
   * @param bundles The bundles of an ArrayData or GpuArrays.
   */
  static find(bundles) {
    for (const name in bundles) {
      const bundle = bundles[name];
      let codec;
      let degrees = 30;
      let count = 0;
      for (const label in bundle.channels) {
        const entry = channelLookup.get(label);
        if (!entry || bundle.channels[label]?.format !== "uint32x4" || codec !== void 0 && entry.codec !== codec) {
          codec = void 0;
          break;
        }
        codec = entry.codec;
        degrees &= entry.degrees;
        count += 1;
      }
      if (codec === void 0) {
        continue;
      }
      const counts = channelCounts[codec];
      for (let degree = MAX_DEGREE; degree >= 1; degree -= 1) {
        if ((degrees & 1 << degree) !== 0 && counts[degree] === count) {
          return { name, codec, degree };
        }
      }
    }
    return void 0;
  }
  /**
   * Adds an SH bundle for a file reader and returns its encoder.
   *
   * @param degree The file's SH degree, from 0 to 4.
   * @param [target="ext"] The codec, or false to skip SH and record the degree
   *   in meta.ignoredShDegree.
   * @return The encoder, or undefined when there is no SH or it is skipped.
   */
  static prepare(data, degree, target = "ext") {
    const d = shDegreeOf(degree);
    data.meta.ignoredShDegree = d && target === false ? d : 0;
    if (!d || target === false) {
      return void 0;
    }
    _Sh.add(data, target, d);
    return _Sh.encoder(data);
  }
  /**
   * Returns a function that writes splat i's coefficients to a per-splat
   * bundle.
   *
   * @param [found=Sh.find(data.bundles)] The bundle.
   */
  static encoder(data, found = _Sh.find(data.bundles)) {
    if (!found) {
      throw new Error("No SH bundle");
    }
    const { degree } = found;
    const codec = _Sh.codec(found.codec);
    const channels = channelArrays(data.bundles[found.name]);
    const words = new Uint32Array(channels.length * 4);
    return (i, coeffs) => {
      codec.encode(coeffs, degree, words, 0);
      const at = i * 4;
      for (let t = 0; t < channels.length; t += 1) {
        const channel = channels[t];
        const w = t * 4;
        channel[at] = words[w];
        channel[at + 1] = words[w + 1];
        channel[at + 2] = words[w + 2];
        channel[at + 3] = words[w + 3];
      }
    };
  }
  /**
   * Returns a function that reads splat i's coefficients from a per-splat
   * bundle.
   *
   * @param [found=Sh.find(data.bundles)] The bundle.
   * @return The decoder, whose out holds at least COEFFICIENTS[degree] * 3
   *   values.
   */
  static decoder(data, found = _Sh.find(data.bundles)) {
    if (!found) {
      throw new Error("No SH bundle");
    }
    const { degree } = found;
    const codec = _Sh.codec(found.codec);
    const channels = channelArrays(data.bundles[found.name]);
    const words = new Uint32Array(channels.length * 4);
    return (i, out) => {
      const at = i * 4;
      for (let t = 0; t < channels.length; t += 1) {
        const channel = channels[t];
        const w = t * 4;
        words[w] = channel[at];
        words[w + 1] = channel[at + 1];
        words[w + 2] = channel[at + 2];
        words[w + 3] = channel[at + 3];
      }
      return codec.decode(words, 0, degree, out);
    };
  }
  /**
   * Returns a table with its SH in another codec, sharing every other bundle's
   * arrays.
   *
   * @param [options.degree] The highest degree to keep. By default the stored
   *   degree.
   * @return data itself when it already is in codec, else a new table.
   */
  static convert(data, codec, { degree } = {}) {
    const found = _Sh.find(data.bundles);
    if (!found) {
      return data;
    }
    const to = Math.min(degree ?? found.degree, found.degree);
    if (found.codec === codec && to === found.degree) {
      return data;
    }
    const out = shareBundles(data, found.name);
    _Sh.add(out, codec, to);
    const decode = _Sh.decoder(data, found);
    const encode = _Sh.encoder(out);
    const coeffs = new Float32Array(VALUES);
    for (let i = 0; i < data.count; i += 1) {
      encode(i, decode(i, coeffs));
    }
    return out;
  }
  /**
   * Evaluates the SH color of a direction, which the caller adds to the base
   * color.
   *
   * @param dir A unit vector in object space, from the view to the splat.
   */
  static evaluate(coeffs, dir, degree, out = [0, 0, 0]) {
    _Sh.basis(dir, basis);
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    for (let k = 0; k < COEFFICIENTS[Math.max(0, Math.min(MAX_DEGREE, degree))]; k += 1) {
      out[0] += coeffs[k * 3] * basis[k];
      out[1] += coeffs[k * 3 + 1] * basis[k];
      out[2] += coeffs[k * 3 + 2] * basis[k];
    }
    return out;
  }
  /**
   * Evaluates the 24 basis functions of bands 1 to 4, with 3DGS signs.
   *
   * @param dir A unit vector.
   * @return out.
   */
  static basis(dir, out = new Float64Array(COEFFICIENTS[MAX_DEGREE])) {
    const { x, y, z } = dir;
    const xx = x * x;
    const yy = y * y;
    const zz = z * z;
    out[0] = -0.4886025 * y;
    out[1] = 0.4886025 * z;
    out[2] = -0.4886025 * x;
    out[3] = 1.0925484 * x * y;
    out[4] = -1.0925484 * y * z;
    out[5] = 0.3153916 * (2 * zz - xx - yy);
    out[6] = -1.0925484 * x * z;
    out[7] = 0.5462742 * (xx - yy);
    out[8] = -0.5900436 * y * (3 * xx - yy);
    out[9] = 2.8906114 * x * y * z;
    out[10] = -0.4570458 * y * (4 * zz - xx - yy);
    out[11] = 0.3731763 * z * (2 * zz - 3 * xx - 3 * yy);
    out[12] = -0.4570458 * x * (4 * zz - xx - yy);
    out[13] = 1.4453057 * z * (xx - yy);
    out[14] = -0.5900436 * x * (xx - 3 * yy);
    out[15] = 2.5033429 * x * y * (xx - yy);
    out[16] = -1.7701308 * y * z * (3 * xx - yy);
    out[17] = 0.9461747 * x * y * (7 * zz - 1);
    out[18] = -0.6690465 * y * z * (7 * zz - 3);
    out[19] = 0.1057855 * (zz * (35 * zz - 30) + 3);
    out[20] = -0.6690465 * x * z * (7 * zz - 3);
    out[21] = 0.4730873 * (xx - yy) * (7 * zz - 1);
    out[22] = -1.7701308 * x * z * (xx - 3 * yy);
    out[23] = 0.6258357 * (xx * (xx - 3 * yy) - yy * (3 * xx - yy));
    return out;
  }
};
var basis = new Float64Array(COEFFICIENTS[MAX_DEGREE]);
var channelArrays = (bundle) => Object.values(bundle.channels).map((channel) => channel.data);
var channelRecord = (bundle) => Object.fromEntries(
  Object.entries(bundle.channels).map(([label, channel]) => [
    label,
    channel.data
  ])
);
function shareBundles(data, without) {
  const out = new ArrayData({
    count: data.count,
    capacity: data.capacity,
    meta: { ...data.meta }
  });
  for (const [name, bundle] of Object.entries(data.bundles)) {
    if (name !== without) {
      out.addBundle(name, bundle.def, {
        data: channelRecord(bundle),
        meta: bundle.meta
      });
    }
  }
  return out;
}
var PALETTE = defineBundle({ shEntries: "uint32x4" });
var ShPalette = class _ShPalette {
  /** The bundle of the palette's table, named shPalette. */
  static BUNDLE = PALETTE;
  data;
  /** Wraps a table with an shPalette bundle, throwing for any other. */
  constructor(data) {
    if (data.bundles.shPalette?.channels.shEntries?.format !== "uint32x4") {
      throw new Error("Not an SH palette: no shPalette.shEntries channel");
    }
    this.data = data;
  }
  /**
   * Returns the default stride, the codec's texels rounded up to a power of
   * two.
   *
   * @return The stride, in texels.
   */
  static strideOf(codec, degree) {
    return 2 ** Math.ceil(Math.log2(Sh.texels(codec, degree)));
  }
  /**
   * Makes an empty palette.
   *
   * @param [options.stride=ShPalette.strideOf(codec, degree)] Texels per entry.
   */
  static create({
    codec,
    degree,
    size,
    stride
  }) {
    const s = stride ?? _ShPalette.strideOf(codec, degree);
    if (s < Sh.texels(codec, degree)) {
      throw new Error(
        `Palette stride ${s} below the codec's ${Sh.texels(codec, degree)} texels`
      );
    }
    const data = new ArrayData({ count: size * s, meta: {} });
    data.addBundle("shPalette", PALETTE, {
      meta: { codec, degree, size, stride: s }
    });
    return new _ShPalette(data);
  }
  /** The palette's codec, degree, size and stride, as stored. */
  get meta() {
    return this.data.bundles.shPalette.meta;
  }
  get codec() {
    return Sh.codec(this.meta.codec).name;
  }
  get degree() {
    return this.meta.degree;
  }
  get size() {
    return this.meta.size;
  }
  /** Texels per entry. */
  get stride() {
    return this.meta.stride;
  }
  get words() {
    return this.data.bundles.shPalette.channels.shEntries.data;
  }
  /** Encodes entry n. */
  set(n, coeffs) {
    Sh.codec(this.codec).encode(
      coeffs,
      this.degree,
      this.words,
      n * this.stride * 4
    );
  }
  /**
   * Decodes entry n.
   *
   * @return out.
   */
  get(n, out = new Float32Array(VALUES)) {
    return Sh.codec(this.codec).decode(
      this.words,
      n * this.stride * 4,
      this.degree,
      out
    );
  }
  /**
   * Returns the same entries in another codec.
   *
   * @param [options.stride=ShPalette.strideOf(codec, this.degree)] Texels per
   *   entry.
   */
  convert(codec, { stride } = {}) {
    const out = _ShPalette.create({
      codec,
      degree: this.degree,
      size: this.size,
      stride
    });
    const coeffs = new Float32Array(VALUES);
    for (let n = 0; n < this.size; n += 1) {
      out.set(n, this.get(n, coeffs));
    }
    return out;
  }
  /**
   * Adds per-splat SH to a table from one label per splat.
   *
   * @param labels The entry of each splat.
   * @param [codec=this.codec] The codec's name.
   * @return data.
   */
  expand(data, labels, codec = this.codec) {
    Sh.add(data, codec, this.degree);
    const encode = Sh.encoder(data);
    const coeffs = new Float32Array(VALUES);
    for (let i = 0; i < labels.length; i += 1) {
      encode(i, this.get(labels[i], coeffs));
    }
    return data;
  }
  /**
   * Returns a table with per-splat SH in place of its shLabel bundle, sharing
   * every other bundle's arrays.
   *
   * @param [codec=this.codec] The codec's name.
   * @return The new table, or data itself when it has no labels.
   */
  expanded(data, codec = this.codec) {
    const labels = data.bundles.shLabel?.channels.label?.data;
    if (!labels) {
      return data;
    }
    return this.expand(
      shareBundles(data, "shLabel"),
      labels.subarray(0, data.count),
      codec
    );
  }
};

// src/core/math.ts
var SplatMath = class _SplatMath {
  /**
   * Normalizes a quaternion, giving the identity for a zero one.
   *
   * @return out.
   */
  static normalizeQuat(q, out) {
    const length5 = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
    if (!(length5 > 0)) {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      out.w = 1;
      return out;
    }
    out.x = q.x / length5;
    out.y = q.y / length5;
    out.z = q.z / length5;
    out.w = q.w / length5;
    return out;
  }
  /**
   * Computes the covariance M M^T, where M = R(q) diag(scales).
   *
   * @return out.
   */
  static covFromScaleQuat(scales, q, out) {
    const { x, y, z, w } = _SplatMath.normalizeQuat(q, {
      x: 0,
      y: 0,
      z: 0,
      w: 1
    });
    const m = [
      scales.x * (1 - 2 * (y * y + z * z)),
      scales.x * 2 * (x * y + w * z),
      scales.x * 2 * (x * z - w * y),
      scales.y * 2 * (x * y - w * z),
      scales.y * (1 - 2 * (x * x + z * z)),
      scales.y * 2 * (y * z + w * x),
      scales.z * 2 * (x * z + w * y),
      scales.z * 2 * (y * z - w * x),
      scales.z * (1 - 2 * (x * x + y * y))
    ];
    const dot5 = (i, j) => m[i] * m[j] + m[i + 3] * m[j + 3] + m[i + 6] * m[j + 6];
    out.xx = dot5(0, 0);
    out.yy = dot5(1, 1);
    out.zz = dot5(2, 2);
    out.xy = dot5(0, 1);
    out.xz = dot5(0, 2);
    out.yz = dot5(1, 2);
    return out;
  }
  /**
   * Computes the eigenvalues and eigenvectors of a symmetric 3x3 matrix.
   *
   * @return The eigenvalues in descending order, and the eigenvectors as the
   *   columns of a right-handed basis.
   */
  static symEigens(c) {
    const a = [c.xx, c.xy, c.xz, c.xy, c.yy, c.yz, c.xz, c.yz, c.zz];
    const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const at = (col, row) => col * 3 + row;
    const eps = 1e-9 * (Math.abs(c.xx) + Math.abs(c.yy) + Math.abs(c.zz));
    for (let iter = 0; iter < 16; iter += 1) {
      let p = 0;
      let q = 1;
      let max11 = Math.abs(a[at(0, 1)]);
      if (Math.abs(a[at(0, 2)]) > max11) {
        max11 = Math.abs(a[at(0, 2)]);
        q = 2;
      }
      if (Math.abs(a[at(1, 2)]) > max11) {
        max11 = Math.abs(a[at(1, 2)]);
        p = 1;
        q = 2;
      }
      if (max11 <= eps) {
        break;
      }
      const phi = 0.5 * Math.atan2(2 * a[at(p, q)], a[at(q, q)] - a[at(p, p)]);
      const cos4 = Math.cos(phi);
      const sin4 = Math.sin(phi);
      for (let r = 0; r < 3; r += 1) {
        const arp = a[at(r, p)];
        const arq = a[at(r, q)];
        a[at(r, p)] = cos4 * arp - sin4 * arq;
        a[at(r, q)] = sin4 * arp + cos4 * arq;
      }
      for (let r = 0; r < 3; r += 1) {
        const apr = a[at(p, r)];
        const aqr = a[at(q, r)];
        a[at(p, r)] = cos4 * apr - sin4 * aqr;
        a[at(q, r)] = sin4 * apr + cos4 * aqr;
      }
      a[at(p, q)] = 0;
      a[at(q, p)] = 0;
      for (let r = 0; r < 3; r += 1) {
        const vrp = v[at(r, p)];
        const vrq = v[at(r, q)];
        v[at(r, p)] = cos4 * vrp - sin4 * vrq;
        v[at(r, q)] = sin4 * vrp + cos4 * vrq;
      }
    }
    const pairs = [0, 1, 2].map((j) => {
      const vector = [v[at(0, j)], v[at(1, j)], v[at(2, j)]];
      const length5 = Math.max(
        Math.hypot(vector[0], vector[1], vector[2]),
        1e-30
      );
      return { value: a[at(j, j)], vector: vector.map((x) => x / length5) };
    });
    pairs.sort((x, y) => y.value - x.value);
    const [v0, v1, v2] = pairs.map((pair) => pair.vector);
    const det = v0[0] * (v1[1] * v2[2] - v1[2] * v2[1]) - v1[0] * (v0[1] * v2[2] - v0[2] * v2[1]) + v2[0] * (v0[1] * v1[2] - v0[2] * v1[1]);
    if (det < 0) {
      v2[0] = -v2[0];
      v2[1] = -v2[1];
      v2[2] = -v2[2];
    }
    return {
      values: { x: pairs[0].value, y: pairs[1].value, z: pairs[2].value },
      basis: [...v0, ...v1, ...v2]
    };
  }
  // After glam's Quat::from_rotation_axes
  /**
   * Converts an orthonormal basis to a quaternion with w >= 0.
   *
   * @param m The basis, as columns.
   * @return out.
   */
  static basisToQuat(m, out) {
    const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = m;
    let x;
    let y;
    let z;
    let w;
    if (m22 <= 0) {
      const dif10 = m11 - m00;
      const omm22 = 1 - m22;
      if (dif10 <= 0) {
        const four = omm22 - dif10;
        const inv = 0.5 / Math.sqrt(Math.max(four, 1e-30));
        [x, y, z, w] = [
          four * inv,
          (m01 + m10) * inv,
          (m02 + m20) * inv,
          (m12 - m21) * inv
        ];
      } else {
        const four = omm22 + dif10;
        const inv = 0.5 / Math.sqrt(Math.max(four, 1e-30));
        [x, y, z, w] = [
          (m01 + m10) * inv,
          four * inv,
          (m12 + m21) * inv,
          (m20 - m02) * inv
        ];
      }
    } else {
      const sum10 = m11 + m00;
      const opm22 = 1 + m22;
      if (sum10 <= 0) {
        const four = opm22 - sum10;
        const inv = 0.5 / Math.sqrt(Math.max(four, 1e-30));
        [x, y, z, w] = [
          (m02 + m20) * inv,
          (m12 + m21) * inv,
          four * inv,
          (m01 - m10) * inv
        ];
      } else {
        const four = opm22 + sum10;
        const inv = 0.5 / Math.sqrt(Math.max(four, 1e-30));
        [x, y, z, w] = [
          (m12 - m21) * inv,
          (m20 - m02) * inv,
          (m01 - m10) * inv,
          four * inv
        ];
      }
    }
    const s = w < 0 ? -1 : 1;
    return _SplatMath.normalizeQuat(
      { x: x * s, y: y * s, z: z * s, w: w * s },
      out
    );
  }
};

// src/core/splats.ts
var EXT = defineBundle({ extA: "uint32x4", extB: "uint32x4" });
var COV = defineBundle({ covA: "uint32x4", covB: "uint32x4" });
var PACKED = defineBundle({ packed: "uint32x4" });
var LOD_TREE = defineBundle({ node: "uint32x2" });
var LAYOUTS = {
  extSplats: EXT,
  covSplats: COV,
  packedSplats: PACKED
};
var DEFAULT_PACKED_ENCODING = {
  rgbMin: 0,
  rgbMax: 1,
  lnScaleMin: -12,
  lnScaleMax: 9
};
function hasLayout(bundle, layout) {
  const channels = LAYOUTS[layout].channels;
  const labels = Object.keys(channels);
  return labels.length === Object.keys(bundle.channels).length && labels.every((label) => bundle.channels[label]?.format === channels[label]);
}
var isExtBundle = (bundle) => "extA" in bundle.channels;
var isCovBundle = (bundle) => "covA" in bundle.channels;
var lnHalf = (v) => Encoding.encodeHalf(Math.log(v));
var expHalf = (h) => Math.exp(Encoding.decodeHalf(h));
function storeA(a, f, i4, center, opacity) {
  f[i4] = center.x;
  f[i4 + 1] = center.y;
  f[i4 + 2] = center.z;
  a[i4 + 3] = (a[i4 + 3] & 16777215 | Encoding.encodeLodOpacity(opacity) << 24) >>> 0;
}
function storeNormal(a, i4, normal) {
  a[i4 + 3] = (a[i4 + 3] & 4278190080 | Encoding.encodeOct24(normal)) >>> 0;
}
function loadCenterA(f, i4, out) {
  out.x = f[i4];
  out.y = f[i4 + 1];
  out.z = f[i4 + 2];
  return out;
}
function storeExtFields(a, f, b, i4, s) {
  storeA(a, f, i4, s.center, s.opacity);
  b[i4] = Encoding.encodeExtRgb(s.rgb);
  b[i4 + 1] = (lnHalf(s.scales.x) | lnHalf(s.scales.y) << 16) >>> 0;
  b[i4 + 2] = (b[i4 + 2] & 4294901760 | lnHalf(s.scales.z)) >>> 0;
  b[i4 + 3] = Encoding.encodeQuatOct32(s.quaternion);
}
function storeExtPbr(a, b, i4, p) {
  storeNormal(a, i4, p.normal);
  b[i4 + 2] = (b[i4 + 2] & 65535 | Encoding.encodeUnorm8(p.roughness) << 16 | Encoding.encodeUnorm8(p.metallic) << 24) >>> 0;
}
function loadExtFields(a, f, b, i4, out) {
  loadCenterA(f, i4, out.center);
  out.opacity = Encoding.decodeLodOpacity(a[i4 + 3] >>> 24);
  Encoding.decodeExtRgb(b[i4], out.rgb);
  out.scales.x = expHalf(b[i4 + 1] & 65535);
  out.scales.y = expHalf(b[i4 + 1] >>> 16);
  out.scales.z = expHalf(b[i4 + 2] & 65535);
  Encoding.decodeQuatOct32(b[i4 + 3], out.quaternion);
  return out;
}
function loadExtPbr(a, b, i4, out) {
  Encoding.decodeOct24(a[i4 + 3] & 16777215, out.normal);
  out.roughness = (b[i4 + 2] >>> 16 & 255) / 255;
  out.metallic = (b[i4 + 2] >>> 24) / 255;
  return out;
}
function encodeExtWords(a, f, b, i4, s) {
  a[i4 + 3] = 0;
  b[i4 + 2] = 0;
  storeExtFields(a, f, b, i4, s);
  storeExtPbr(a, b, i4, s);
}
function decodeExtWords(a, f, b, i4, out) {
  loadExtFields(a, f, b, i4, out);
  loadExtPbr(a, b, i4, out);
  return out;
}
function encodeCorrelation(value, a, b) {
  const c = Math.max(-1, Math.min(1, value / Math.sqrt(a * b)));
  if (c === 0 || !Number.isFinite(c)) {
    return 0;
  }
  return Math.sign(c) * Math.max(-100, Math.min(-1e-7, Math.log(Math.abs(c))));
}
function decodeCorrelation(encoded) {
  return encoded === 0 ? 0 : -Math.sign(encoded) * Math.exp(-Math.abs(encoded));
}
function storeCovFields(a, f, b, i4, center, cov, rgb2, opacity) {
  const { xx, yy, zz, xy, xz, yz } = cov;
  storeA(a, f, i4, center, opacity);
  b[i4] = Encoding.encodeExtRgb(rgb2);
  b[i4 + 1] = (lnHalf(xx) | lnHalf(yy) << 16) >>> 0;
  b[i4 + 2] = (lnHalf(zz) | Encoding.encodeHalf(encodeCorrelation(xy, xx, yy)) << 16) >>> 0;
  b[i4 + 3] = (Encoding.encodeHalf(encodeCorrelation(xz, xx, zz)) | Encoding.encodeHalf(encodeCorrelation(yz, yy, zz)) << 16) >>> 0;
}
function encodeCovWords(a, f, b, i4, c) {
  a[i4 + 3] = 0;
  storeCovFields(a, f, b, i4, c.center, c.cov, c.rgb, c.opacity);
  storeNormal(a, i4, c.normal);
}
function decodeCovWords(a, f, b, i4, out) {
  loadCenterA(f, i4, out.center);
  Encoding.decodeOct24(a[i4 + 3] & 16777215, out.normal);
  out.opacity = Encoding.decodeLodOpacity(a[i4 + 3] >>> 24);
  Encoding.decodeExtRgb(b[i4], out.rgb);
  const xx = expHalf(b[i4 + 1] & 65535);
  const yy = expHalf(b[i4 + 1] >>> 16);
  const zz = expHalf(b[i4 + 2] & 65535);
  out.cov.xx = xx;
  out.cov.yy = yy;
  out.cov.zz = zz;
  out.cov.xy = decodeCorrelation(Encoding.decodeHalf(b[i4 + 2] >>> 16)) * Math.sqrt(xx * yy);
  out.cov.xz = decodeCorrelation(Encoding.decodeHalf(b[i4 + 3] & 65535)) * Math.sqrt(xx * zz);
  out.cov.yz = decodeCorrelation(Encoding.decodeHalf(b[i4 + 3] >>> 16)) * Math.sqrt(yy * zz);
  return out;
}
function packedCodec({
  rgbMin,
  rgbMax,
  lnScaleMin,
  lnScaleMax
}) {
  const rgbRange = rgbMax - rgbMin;
  const lnStep = (lnScaleMax - lnScaleMin) / 254;
  const color = (v) => Encoding.encodeUnorm8((v - rgbMin) / rgbRange);
  const scale = (v) => v <= 0 ? 0 : Math.max(
    1,
    Math.min(255, Math.round((Math.log(v) - lnScaleMin) / lnStep) + 1)
  );
  const colorOf = (byte) => rgbMin + byte / 255 * rgbRange;
  const scaleOf = (code) => code === 0 ? 0 : Math.exp(lnScaleMin + (code - 1) * lnStep);
  return {
    encode(data, i4, s) {
      const quat = Encoding.encodeQuatOct24(s.quaternion);
      data[i4] = (color(s.rgb.r) | color(s.rgb.g) << 8 | color(s.rgb.b) << 16 | Encoding.encodeUnorm8(s.opacity) << 24) >>> 0;
      data[i4 + 1] = (Encoding.encodeHalf(s.center.x) | Encoding.encodeHalf(s.center.y) << 16) >>> 0;
      data[i4 + 2] = (Encoding.encodeHalf(s.center.z) | (quat & 65535) << 16) >>> 0;
      data[i4 + 3] = (scale(s.scales.x) | scale(s.scales.y) << 8 | scale(s.scales.z) << 16 | quat >>> 16 << 24) >>> 0;
    },
    decode(data, i4, out) {
      const x = data[i4];
      const y = data[i4 + 1];
      const z = data[i4 + 2];
      const w = data[i4 + 3];
      out.rgb.r = colorOf(x & 255);
      out.rgb.g = colorOf(x >>> 8 & 255);
      out.rgb.b = colorOf(x >>> 16 & 255);
      out.opacity = (x >>> 24) / 255;
      out.center.x = Encoding.decodeHalf(y & 65535);
      out.center.y = Encoding.decodeHalf(y >>> 16);
      out.center.z = Encoding.decodeHalf(z & 65535);
      out.scales.x = scaleOf(w & 255);
      out.scales.y = scaleOf(w >>> 8 & 255);
      out.scales.z = scaleOf(w >>> 16 & 255);
      Encoding.decodeQuatOct24(z >>> 16 | w >>> 24 << 16, out.quaternion);
      return out;
    }
  };
}
var extWords = (bundle) => {
  const a = bundle.channels.extA.data;
  return { a, f: Encoding.floatView(a), b: bundle.channels.extB.data };
};
var covWords = (bundle) => {
  const a = bundle.channels.covA.data;
  return { a, f: Encoding.floatView(a), b: bundle.channels.covB.data };
};
var arraysOf = (bundle) => Object.fromEntries(
  Object.entries(bundle.channels).map(([label, channel]) => [
    label,
    channel.data
  ])
);
var covScratch = {
  center: { x: 0, y: 0, z: 0 },
  cov: { xx: 1, yy: 1, zz: 1, xy: 0, xz: 0, yz: 0 },
  rgb: { r: 1, g: 1, b: 1 },
  opacity: 1,
  normal: { x: 0, y: 0, z: 0 }
};
var Splats = class _Splats {
  static EXT = EXT;
  static COV = COV;
  /** The packed layout's bundle, which keeps its PackedEncoding in meta.encoding. */
  static PACKED = PACKED;
  /**
   * A LoD tree in bundle lodTree, one node per splat holding its child count
   * and first child's index.
   */
  static LOD_TREE = LOD_TREE;
  static LAYOUTS = LAYOUTS;
  /** Colors from 0 to 1 and ln scales from -12 to 9. */
  static DEFAULT_PACKED_ENCODING = DEFAULT_PACKED_ENCODING;
  /** Makes a unit splat at the origin, white and opaque. */
  static makeSplat() {
    return {
      center: { x: 0, y: 0, z: 0 },
      scales: { x: 1, y: 1, z: 1 },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      rgb: { r: 1, g: 1, b: 1 },
      opacity: 1
    };
  }
  /** Makes PBR fields with no normal, roughness 1 and metallic 0. */
  static makePbr() {
    return { normal: { x: 0, y: 0, z: 0 }, roughness: 1, metallic: 0 };
  }
  /** Makes an ext splat with the fields of makeSplat and makePbr. */
  static makeExtSplat() {
    return { ..._Splats.makeSplat(), ..._Splats.makePbr() };
  }
  /** Makes a unit cov splat at the origin, white and opaque, with no normal. */
  static makeCovSplat() {
    return {
      center: { x: 0, y: 0, z: 0 },
      cov: { xx: 1, yy: 1, zz: 1, xy: 0, xz: 0, yz: 0 },
      rgb: { r: 1, g: 1, b: 1 },
      opacity: 1,
      normal: { x: 0, y: 0, z: 0 }
    };
  }
  /** Returns a packed bundle's encoding with the defaults filled in. */
  static packedEncodingOf(bundle) {
    return {
      ...DEFAULT_PACKED_ENCODING,
      ...bundle.meta.encoding
    };
  }
  /** Checks whether a bundle has the ext layout's channels. */
  static isExt(bundle) {
    return hasLayout(bundle, "extSplats");
  }
  /** Checks whether a bundle has the cov layout's channels. */
  static isCov(bundle) {
    return hasLayout(bundle, "covSplats");
  }
  /** Checks whether a bundle has the packed layout's channels. */
  static isPacked(bundle) {
    return hasLayout(bundle, "packedSplats");
  }
  static layoutOf(bundle) {
    return Object.keys(LAYOUTS).find(
      (layout) => hasLayout(bundle, layout)
    );
  }
  /**
   * Finds the splat bundle among the bundles of an ArrayData or GpuArrays.
   *
   * @param [name] The bundle to check. Without it, the standard names come
   *   first, then any bundle of a splat layout.
   */
  static findBundle(bundles, name) {
    const names = name !== void 0 ? [name] : [...Object.keys(LAYOUTS), ...Object.keys(bundles)];
    for (const candidate of names) {
      const bundle = bundles[candidate];
      const layout = bundle && _Splats.layoutOf(bundle);
      if (layout) {
        return { name: candidate, layout };
      }
    }
    return void 0;
  }
  /** Finds a table's splat bundle, as findBundle does. */
  static find(data, name) {
    const found = _Splats.findBundle(data.bundles, name);
    return found && {
      ...found,
      bundle: data.bundles[found.name]
    };
  }
  /** Gets a table's splat bundle as findBundle finds it, throwing when there is none. */
  static get(data, name) {
    const found = _Splats.find(data, name);
    if (!found) {
      throw new Error(
        name !== void 0 ? `Bundle ${name} is not a splat bundle` : "No extSplats, covSplats or packedSplats bundle"
      );
    }
    return found;
  }
  /** Finds the lodTree bundle beside the splats. */
  static findLodTree(data) {
    const bundle = data.bundles.lodTree;
    return bundle?.channels.node?.format === "uint32x2" ? bundle : void 0;
  }
  /** Adds an empty splat bundle named after its layout. */
  static add(data, { layout = "extSplats", encoding } = {}) {
    const meta = layout === "packedSplats" ? { encoding: { ...DEFAULT_PACKED_ENCODING, ...encoding } } : {};
    data.addBundle(layout, LAYOUTS[layout], { meta });
    return data.bundles[layout];
  }
  /** Makes a table of empty splats. */
  static make(count, {
    meta,
    ...target
  } = {}) {
    const data = new ArrayData({ count, meta });
    _Splats.add(data, target);
    return data;
  }
  /**
   * Returns a table with its splats in another layout, sharing every other
   * bundle's arrays.
   *
   * @param target The layout, and for packedSplats the encoding, by default the
   *   source's.
   * @return data itself when it already is in the layout, else a new table.
   */
  static convert(data, { layout, encoding }) {
    const found = _Splats.get(data);
    const source = found.layout === "packedSplats" ? _Splats.packedEncodingOf(found.bundle) : void 0;
    const sameEncoding = !encoding || layout !== "packedSplats" || source !== void 0 && Object.entries(encoding).every(
      ([key, value]) => source[key] === value
    );
    if (found.layout === layout && found.name === layout && sameEncoding) {
      return data;
    }
    const out = new ArrayData({
      count: data.count,
      capacity: data.capacity,
      meta: { ...data.meta }
    });
    for (const [name, bundle] of Object.entries(data.bundles)) {
      if (name !== found.name) {
        out.addBundle(name, bundle.def, {
          data: arraysOf(bundle),
          meta: bundle.meta
        });
      }
    }
    if (found.layout === layout && sameEncoding) {
      out.addBundle(layout, found.bundle.def, {
        data: arraysOf(found.bundle),
        meta: found.bundle.meta
      });
      return out;
    }
    const decode = _Splats.decoder(found.bundle);
    const encode = _Splats.encoder(
      _Splats.add(out, { layout, encoding: { ...source, ...encoding } })
    );
    const s = _Splats.makeExtSplat();
    for (let i = 0; i < data.count; i += 1) {
      encode(i, decode(i, s));
    }
    return out;
  }
  /** Writes every field of an ext splat. */
  static encodeExt(bundle, i, s) {
    const { a, f, b } = extWords(bundle);
    encodeExtWords(a, f, b, i * 4, s);
  }
  /**
   * Reads every field of an ext splat.
   *
   * @return out.
   */
  static decodeExt(bundle, i, out) {
    const { a, f, b } = extWords(bundle);
    return decodeExtWords(a, f, b, i * 4, out);
  }
  /** Writes every field of a cov splat. */
  static encodeCov(bundle, i, c) {
    const { a, f, b } = covWords(bundle);
    encodeCovWords(a, f, b, i * 4, c);
  }
  /**
   * Reads every field of a cov splat.
   *
   * @return out.
   */
  static decodeCov(bundle, i, out) {
    const { a, f, b } = covWords(bundle);
    return decodeCovWords(a, f, b, i * 4, out);
  }
  /**
   * Writes a packed splat.
   *
   * @param [encoding=Splats.packedEncodingOf(bundle)] The ranges of its codes.
   */
  static encodePacked(bundle, i, s, encoding = _Splats.packedEncodingOf(bundle)) {
    packedCodec(encoding).encode(bundle.channels.packed.data, i * 4, s);
  }
  /**
   * Reads a packed splat.
   *
   * @param [encoding=Splats.packedEncodingOf(bundle)] The ranges of its codes.
   * @return out.
   */
  static decodePacked(bundle, i, out, encoding = _Splats.packedEncodingOf(bundle)) {
    return packedCodec(encoding).decode(
      bundle.channels.packed.data,
      i * 4,
      out
    );
  }
  /**
   * Reads the 3DGS fields of a splat in any layout, diagonalizing cov splats.
   *
   * @return out.
   */
  static load(bundle, i, out) {
    if (isExtBundle(bundle)) {
      const { a, f, b } = extWords(bundle);
      return loadExtFields(a, f, b, i * 4, out);
    }
    if (isCovBundle(bundle)) {
      return _Splats.fromCov(_Splats.decodeCov(bundle, i, covScratch), out);
    }
    return _Splats.decodePacked(bundle, i, out);
  }
  /** Writes the 3DGS fields of a splat in any layout, keeping ext's PBR bits and cov's normal. */
  static store(bundle, i, s) {
    if (isExtBundle(bundle)) {
      const { a, f, b } = extWords(bundle);
      storeExtFields(a, f, b, i * 4, s);
    } else if (isCovBundle(bundle)) {
      const { a, f, b } = covWords(bundle);
      storeCovFields(
        a,
        f,
        b,
        i * 4,
        s.center,
        SplatMath.covFromScaleQuat(s.scales, s.quaternion, covScratch.cov),
        s.rgb,
        s.opacity
      );
    } else {
      _Splats.encodePacked(bundle, i, s);
    }
  }
  /**
   * Reads the PBR fields of an ext splat.
   *
   * @return out.
   */
  static loadPbr(bundle, i, out) {
    return loadExtPbr(
      bundle.channels.extA.data,
      bundle.channels.extB.data,
      i * 4,
      out
    );
  }
  /** Writes the PBR fields of an ext splat, keeping its 3DGS bits. */
  static storePbr(bundle, i, p) {
    storeExtPbr(bundle.channels.extA.data, bundle.channels.extB.data, i * 4, p);
  }
  /**
   * Reads the center of a splat in any layout.
   *
   * @return out.
   */
  static loadCenter(bundle, i, out) {
    if (isExtBundle(bundle)) {
      return loadCenterA(
        Encoding.floatView(bundle.channels.extA.data),
        i * 4,
        out
      );
    }
    if (isCovBundle(bundle)) {
      return loadCenterA(
        Encoding.floatView(bundle.channels.covA.data),
        i * 4,
        out
      );
    }
    const data = bundle.channels.packed.data;
    out.x = Encoding.decodeHalf(data[i * 4 + 1] & 65535);
    out.y = Encoding.decodeHalf(data[i * 4 + 1] >>> 16);
    out.z = Encoding.decodeHalf(data[i * 4 + 2] & 65535);
    return out;
  }
  /**
   * Returns a function that writes every field the layout stores, made once for
   * a loop over splats.
   */
  static encoder(bundle) {
    if (isExtBundle(bundle)) {
      const { a, f, b } = extWords(bundle);
      return (i, s) => encodeExtWords(a, f, b, i * 4, s);
    }
    if (isCovBundle(bundle)) {
      const { a, f, b } = covWords(bundle);
      const cov = _Splats.makeCovSplat();
      return (i, s) => {
        _Splats.toCov(s, cov);
        cov.normal.x = s.normal.x;
        cov.normal.y = s.normal.y;
        cov.normal.z = s.normal.z;
        encodeCovWords(a, f, b, i * 4, cov);
      };
    }
    const data = bundle.channels.packed.data;
    const codec = packedCodec(_Splats.packedEncodingOf(bundle));
    return (i, s) => codec.encode(data, i * 4, s);
  }
  /**
   * Returns a function that reads every field of a splat, made once for a loop
   * over splats, with no normal, roughness 1 and metallic 0 where the layout
   * lacks them.
   */
  static decoder(bundle) {
    if (isExtBundle(bundle)) {
      const { a, f, b } = extWords(bundle);
      return (i, out) => decodeExtWords(a, f, b, i * 4, out);
    }
    const noPbr = (out, normal) => {
      out.normal.x = normal?.x ?? 0;
      out.normal.y = normal?.y ?? 0;
      out.normal.z = normal?.z ?? 0;
      out.roughness = 1;
      out.metallic = 0;
      return out;
    };
    if (isCovBundle(bundle)) {
      const { a, f, b } = covWords(bundle);
      const cov = _Splats.makeCovSplat();
      return (i, out) => {
        _Splats.fromCov(decodeCovWords(a, f, b, i * 4, cov), out);
        return noPbr(out, cov.normal);
      };
    }
    const data = bundle.channels.packed.data;
    const codec = packedCodec(_Splats.packedEncodingOf(bundle));
    return (i, out) => noPbr(codec.decode(data, i * 4, out));
  }
  /**
   * Converts a splat to its covariance form, leaving out.normal as is.
   *
   * @return out.
   */
  static toCov(s, out) {
    out.center.x = s.center.x;
    out.center.y = s.center.y;
    out.center.z = s.center.z;
    out.rgb.r = s.rgb.r;
    out.rgb.g = s.rgb.g;
    out.rgb.b = s.rgb.b;
    out.opacity = s.opacity;
    SplatMath.covFromScaleQuat(s.scales, s.quaternion, out.cov);
    return out;
  }
  /**
   * Diagonalizes a cov splat into scales and a rotation, dropping its normal.
   *
   * @return out.
   */
  static fromCov(c, out) {
    const { values, basis: basis3 } = SplatMath.symEigens(c.cov);
    out.center.x = c.center.x;
    out.center.y = c.center.y;
    out.center.z = c.center.z;
    out.rgb.r = c.rgb.r;
    out.rgb.g = c.rgb.g;
    out.rgb.b = c.rgb.b;
    out.opacity = c.opacity;
    out.scales.x = Math.sqrt(Math.max(values.x, 0));
    out.scales.y = Math.sqrt(Math.max(values.y, 0));
    out.scales.z = Math.sqrt(Math.max(values.z, 0));
    SplatMath.basisToQuat(basis3, out.quaternion);
    return out;
  }
};

// src/core/axes.ts
var SYSTEMS = [
  "LDB",
  "RDB",
  "LUB",
  "RUB",
  "LDF",
  "RDF",
  "LUF",
  "RUF",
  "LFD",
  "RFD",
  "LFU",
  "RFU",
  "LBD",
  "RBD",
  "LBU",
  "RBU"
];
var DIRECTIONS = {
  R: [1, 0, 0],
  L: [-1, 0, 0],
  U: [0, 1, 0],
  D: [0, -1, 0],
  B: [0, 0, 1],
  F: [0, 0, -1]
};
function axesOf(system) {
  if (!SYSTEMS.includes(system)) {
    throw new Error(`Unknown coordinate system ${String(system)}`);
  }
  return [...system].map((letter) => DIRECTIONS[letter]);
}
var FIT = Array.from({ length: 32 }, (_, k) => {
  const z = 1 - (2 * k + 1) / 32;
  const r = Math.sqrt(1 - z * z);
  const phi = k * 2.399963229728653 + 0.5;
  return { x: r * Math.cos(phi), y: r * Math.sin(phi), z };
});
function bandMatrix(m, l) {
  const size = 2 * l + 1;
  const start = Sh.COEFFICIENTS[l - 1];
  const normal = new Float64Array(size * size);
  const right = new Float64Array(size * size);
  const a = new Float64Array(Sh.COEFFICIENTS[Sh.MAX_DEGREE]);
  const b = new Float64Array(Sh.COEFFICIENTS[Sh.MAX_DEGREE]);
  for (const d of FIT) {
    Sh.basis(d, a);
    Sh.basis(
      {
        x: m[0] * d.x + m[3] * d.y + m[6] * d.z,
        y: m[1] * d.x + m[4] * d.y + m[7] * d.z,
        z: m[2] * d.x + m[5] * d.y + m[8] * d.z
      },
      b
    );
    for (let i = 0; i < size; i += 1) {
      for (let j = 0; j < size; j += 1) {
        normal[i * size + j] += a[start + i] * a[start + j];
        right[i * size + j] += a[start + i] * b[start + j];
      }
    }
  }
  for (let col = 0; col < size; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < size; row += 1) {
      if (Math.abs(normal[row * size + col]) > Math.abs(normal[pivot * size + col])) {
        pivot = row;
      }
    }
    for (let j = 0; j < size; j += 1) {
      [normal[col * size + j], normal[pivot * size + j]] = [
        normal[pivot * size + j],
        normal[col * size + j]
      ];
      [right[col * size + j], right[pivot * size + j]] = [
        right[pivot * size + j],
        right[col * size + j]
      ];
    }
    const inv = 1 / normal[col * size + col];
    for (let row = 0; row < size; row += 1) {
      if (row !== col) {
        const f = normal[row * size + col] * inv;
        for (let j = 0; j < size; j += 1) {
          normal[row * size + j] -= f * normal[col * size + j];
          right[row * size + j] -= f * right[col * size + j];
        }
      }
    }
  }
  for (let row = 0; row < size; row += 1) {
    const inv = 1 / normal[row * size + row];
    for (let j = 0; j < size; j += 1) {
      right[row * size + j] *= inv;
    }
  }
  return right.map(
    (v) => Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v
  );
}
var Converter = class {
  matrix;
  identity;
  det;
  bands = [];
  scratch = new Float64Array(9);
  constructor(matrix) {
    this.matrix = matrix;
    this.identity = matrix.every((v, i2) => v === (i2 % 4 === 0 ? 1 : 0));
    const [a, b, c, d, e, f, g, h, i] = matrix;
    this.det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  }
  vec(v) {
    const m = this.matrix;
    const { x, y, z } = v;
    v.x = m[0] * x + m[1] * y + m[2] * z;
    v.y = m[3] * x + m[4] * y + m[5] * z;
    v.z = m[6] * x + m[7] * y + m[8] * z;
    return v;
  }
  // The vector part times det(M) M
  quat(q) {
    const m = this.matrix;
    const d = this.det;
    const { x, y, z } = q;
    q.x = d * (m[0] * x + m[1] * y + m[2] * z);
    q.y = d * (m[3] * x + m[4] * y + m[5] * z);
    q.z = d * (m[6] * x + m[7] * y + m[8] * z);
    return q;
  }
  scales(s) {
    const m = this.matrix;
    const { x, y, z } = s;
    s.x = Math.abs(m[0]) * x + Math.abs(m[1]) * y + Math.abs(m[2]) * z;
    s.y = Math.abs(m[3]) * x + Math.abs(m[4]) * y + Math.abs(m[5]) * z;
    s.z = Math.abs(m[6]) * x + Math.abs(m[7]) * y + Math.abs(m[8]) * z;
    return s;
  }
  cov(c) {
    const m = this.matrix;
    const s = [c.xx, c.xy, c.xz, c.xy, c.yy, c.yz, c.xz, c.yz, c.zz];
    const ms = this.scratch;
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        ms[i * 3 + j] = m[i * 3] * s[j] + m[i * 3 + 1] * s[3 + j] + m[i * 3 + 2] * s[6 + j];
      }
    }
    const at = (i, j) => ms[i * 3] * m[j * 3] + ms[i * 3 + 1] * m[j * 3 + 1] + ms[i * 3 + 2] * m[j * 3 + 2];
    c.xx = at(0, 0);
    c.yy = at(1, 1);
    c.zz = at(2, 2);
    c.xy = at(0, 1);
    c.xz = at(0, 2);
    c.yz = at(1, 2);
    return c;
  }
  splat(s) {
    this.vec(s.center);
    this.quat(s.quaternion);
    this.scales(s.scales);
    if ("normal" in s) {
      this.vec(s.normal);
    }
    return s;
  }
  sh(coeffs, degree) {
    if (this.identity) {
      return coeffs;
    }
    const tmp = this.scratch;
    for (let l = 1; l <= degree; l += 1) {
      const t = this.bands[l] ??= bandMatrix(this.matrix, l);
      const size = 2 * l + 1;
      const start = Sh.COEFFICIENTS[l - 1];
      for (let c = 0; c < 3; c += 1) {
        for (let i = 0; i < size; i += 1) {
          let sum = 0;
          for (let j = 0; j < size; j += 1) {
            sum += t[i * size + j] * coeffs[(start + j) * 3 + c];
          }
          tmp[i] = sum;
        }
        for (let i = 0; i < size; i += 1) {
          coeffs[(start + i) * 3 + c] = tmp[i];
        }
      }
    }
    return coeffs;
  }
};
var Axes = class _Axes {
  /** All 16 systems, in SPZ's numbering. */
  static SYSTEMS = SYSTEMS;
  /** The 3x3 row-major matrix from one system's coordinates to another's. */
  static matrix(from, to) {
    const a = axesOf(from);
    const b = axesOf(to);
    const m = [];
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        m.push(b[i][0] * a[j][0] + b[i][1] * a[j][1] + b[i][2] * a[j][2]);
      }
    }
    return m;
  }
  static converter(from, to) {
    return new Converter(_Axes.matrix(from, to));
  }
  /**
   * Converts a table's splat bundle and per-splat SH in place, and sets
   * meta.coordinateSystem.
   *
   * @param [options.from=data.meta.coordinateSystem] The system the data is in.
   * @param [options.shPalette] An SH palette to convert as well.
   */
  static convert(data, to, {
    from = data.meta.coordinateSystem,
    shPalette,
    progress
  } = {}) {
    if (!from) {
      throw new Error(
        "Axes.convert: the data's coordinate system is unknown (pass `from`)"
      );
    }
    const c = _Axes.converter(from, to);
    if (!c.identity) {
      const { bundle } = Splats.get(data);
      const found = Sh.find(data.bundles);
      const decodeSh = found && Sh.decoder(data, found);
      const encodeSh = found && Sh.encoder(data, found);
      const coeffs = new Float32Array(Sh.VALUES);
      const tick = counter(progress, data.count, "encoding");
      if (Splats.isCov(bundle)) {
        const s = Splats.makeCovSplat();
        for (let i = 0; i < data.count; i += 1) {
          tick(i);
          Splats.decodeCov(bundle, i, s);
          c.vec(s.center);
          c.cov(s.cov);
          c.vec(s.normal);
          Splats.encodeCov(bundle, i, s);
        }
      } else {
        const decode = Splats.decoder(bundle);
        const encode = Splats.encoder(bundle);
        const s = Splats.makeExtSplat();
        for (let i = 0; i < data.count; i += 1) {
          tick(i);
          encode(i, c.splat(decode(i, s)));
        }
      }
      if (found) {
        for (let i = 0; i < data.count; i += 1) {
          encodeSh(i, c.sh(decodeSh(i, coeffs), found.degree));
        }
      }
      if (shPalette) {
        for (let n = 0; n < shPalette.size; n += 1) {
          shPalette.set(n, c.sh(shPalette.get(n, coeffs), shPalette.degree));
        }
      }
    }
    data.meta.coordinateSystem = to;
    return data;
  }
};

// src/core/compress.ts
function transposeBytes(data, stride) {
  if (data.byteLength % stride !== 0) {
    throw new Error("Data length must be divisible by the byte stride");
  }
  const output2 = new Uint8Array(data.byteLength);
  let out = 0;
  for (let offset = 0; offset < stride; offset += 1) {
    for (let i = offset; i < data.byteLength; i += stride) {
      output2[out++] = data[i];
    }
  }
  return output2;
}
async function pipe(data, transform) {
  const stream = new Blob([data]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
var ByteReader = class {
  /** The bytes taken so far. */
  position = 0;
  // Unread chunks start at head, the first at offset
  chunks = [];
  head = 0;
  offset = 0;
  buffered = 0;
  reader;
  done = false;
  label;
  /**
   * Starts reading.
   *
   * @param [label="Data"] The name errors give the data.
   */
  constructor(input, label = "Data") {
    this.label = label;
    if (input instanceof ReadableStream) {
      this.reader = input.getReader();
      return;
    }
    const bytes2 = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    if (bytes2.byteLength > 0) {
      this.chunks.push(bytes2);
    }
    this.buffered = bytes2.byteLength;
    this.done = true;
  }
  // Returns the bytes buffered, at least n unless the input ends
  async fill(n) {
    while (this.buffered < n && !this.done) {
      const { done, value } = await this.reader.read();
      if (done) {
        this.done = true;
      } else if (value.byteLength > 0) {
        this.chunks.push(value);
        this.buffered += value.byteLength;
      }
    }
    return this.buffered;
  }
  take(n, consume) {
    const first = this.chunks[this.head];
    let out;
    if (n === 0) {
      out = new Uint8Array(0);
    } else if (first.byteLength - this.offset >= n) {
      out = first.subarray(
        this.offset,
        this.offset + n
      );
    } else {
      out = new Uint8Array(n);
      let at = 0;
      for (let k = this.head, from = this.offset; at < n; k += 1, from = 0) {
        const part = this.chunks[k].subarray(from, from + n - at);
        out.set(part, at);
        at += part.byteLength;
      }
    }
    if (consume) {
      this.drop(n);
    }
    return out;
  }
  drop(n) {
    this.position += n;
    this.buffered -= n;
    while (n > 0) {
      const left = this.chunks[this.head].byteLength - this.offset;
      if (n < left) {
        this.offset += n;
        break;
      }
      n -= left;
      this.head += 1;
      this.offset = 0;
    }
    if (this.head > 64 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }
  /** Takes exactly n bytes, throwing when the input ends first. */
  async read(n) {
    if (await this.fill(n) < n) {
      throw new Error(`${this.label} ended unexpectedly`);
    }
    return this.take(n, true);
  }
  /** Returns up to n bytes without taking them, fewer at the end. */
  async peek(n) {
    return this.take(Math.min(n, await this.fill(n)), false);
  }
  /** Skips n bytes without copying them. */
  async skip(n) {
    while (n > 0) {
      const have = await this.fill(1);
      if (have === 0) {
        throw new Error(`${this.label} ended unexpectedly`);
      }
      const step = Math.min(n, have);
      this.drop(step);
      n -= step;
    }
  }
  /** Takes the remaining bytes. */
  async rest() {
    return this.take(await this.fill(Infinity), true);
  }
  /** Checks whether every byte is taken. */
  async atEnd() {
    return await this.fill(1) === 0;
  }
  /** Returns the bytes not taken yet as a stream. */
  stream() {
    return new ReadableStream({
      pull: async (controller) => {
        if (await this.fill(1) === 0) {
          controller.close();
          return;
        }
        controller.enqueue(
          this.take(this.chunks[this.head].byteLength - this.offset, true)
        );
      },
      cancel: () => this.cancel()
    });
  }
  /** Stops reading and cancels the source stream. */
  cancel() {
    void this.reader?.cancel().catch(() => {
    });
    this.done = true;
    this.chunks = [];
    this.head = 0;
    this.buffered = 0;
    this.offset = 0;
  }
};
var Compression = class {
  /** Compresses bytes with gzip. */
  static gzip(bytes2) {
    return pipe(bytes2, new CompressionStream("gzip"));
  }
  /** Decompresses gzip bytes. */
  static gunzip(bytes2) {
    return pipe(bytes2, new DecompressionStream("gzip"));
  }
  /** Reads a whole input into one array. */
  static async readBytes(input) {
    if (input instanceof ArrayBuffer) {
      return new Uint8Array(input);
    }
    if (input instanceof Uint8Array) {
      return input;
    }
    return new Uint8Array(
      await new Response(
        input
      ).arrayBuffer()
    );
  }
  /**
   * Gzips element data with byte k of every element stored together, which
   * compresses better.
   *
   * @param values Whole elements.
   * @param elementBytes The size of an element, in bytes.
   */
  static async compressTransposed(values, elementBytes) {
    const bytes2 = new Uint8Array(
      values.buffer,
      values.byteOffset,
      values.byteLength
    );
    return pipe(
      transposeBytes(bytes2, elementBytes),
      new CompressionStream("gzip")
    );
  }
  /**
   * Reverses compressTransposed.
   *
   * @param elementBytes The size of an element, in bytes.
   */
  static async decompressTransposed(bytes2, elementBytes) {
    const transposed = await pipe(bytes2, new DecompressionStream("gzip"));
    if (transposed.byteLength % elementBytes !== 0) {
      throw new Error(
        "Decompressed length must be divisible by the element size"
      );
    }
    return transposed.byteLength === 0 ? transposed : transposeBytes(transposed, transposed.byteLength / elementBytes);
  }
};

// src/core/ply.ts
var SH_C0 = 0.28209479177387814;
var HEADER_MAX_BYTES = 64 * 1024;
var POINT_SCALE = 1e-3;
var COMPRESSED_CHUNK_SIZE = 256;
var COMPRESSED_CHUNK_PROPERTIES = [
  "min_x",
  "min_y",
  "min_z",
  "max_x",
  "max_y",
  "max_z",
  "min_scale_x",
  "min_scale_y",
  "min_scale_z",
  "max_scale_x",
  "max_scale_y",
  "max_scale_z",
  "min_r",
  "min_g",
  "min_b",
  "max_r",
  "max_g",
  "max_b"
];
var COMPRESSED_VERTEX_PROPERTIES = [
  "packed_position",
  "packed_rotation",
  "packed_scale",
  "packed_color"
];
var COMPRESSED_REQUIRED = 12;
var COLOR_DEFAULTS = [0, 0, 0, 1, 1, 1];
var TYPES = {
  char: { bytes: 1, scale: 127 },
  uchar: { bytes: 1, scale: 255 },
  short: { bytes: 2, scale: 32767 },
  ushort: { bytes: 2, scale: 65535 },
  int: { bytes: 4, scale: 2147483647 },
  uint: { bytes: 4, scale: 4294967295 },
  float: { bytes: 4, scale: 1 },
  double: { bytes: 8, scale: 1 }
};
async function readPly(input, { progress, sh, ...target } = {}) {
  const bytes2 = await Compression.readBytes(input);
  const header = parseHeader(bytes2);
  const { headerLength, littleEndian, elements, comments } = header;
  const vertex = elements.find((element) => element.name === "vertex");
  if (!vertex) {
    throw new Error("PLY has no vertex element");
  }
  const prop = (name) => vertex.properties.find((p) => p.name === name && !p.countType);
  const has = (name) => prop(name) !== void 0;
  const chunk = elements.find((element) => element.name === "chunk");
  if (chunk && COMPRESSED_VERTEX_PROPERTIES.every(has)) {
    return {
      splats: readCompressed({
        bytes: bytes2,
        header,
        vertex,
        chunk,
        target,
        sh,
        progress
      })
    };
  }
  const standard = [
    "x",
    "y",
    "z",
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
    "opacity",
    "f_dc_0",
    "f_dc_1",
    "f_dc_2"
  ];
  const pointCloud = ["x", "y", "z", "red", "green", "blue"];
  const isStandard = standard.every(has);
  if (!isStandard && !pointCloud.every(has)) {
    throw new Error(
      `PLY vertex lacks ${(standard.some(has) ? standard : pointCloud).filter((name) => !has(name)).join(", ")}`
    );
  }
  if (vertex.properties.some((p) => p.countType)) {
    throw new Error("PLY vertex list properties are not supported");
  }
  let shRest = 0;
  while (has(`f_rest_${shRest}`)) {
    shRest += 1;
  }
  const normals = has("nx") && has("ny") && has("nz");
  const metallic = prop("metallic") ?? prop("metalness");
  const roughness = prop("roughness");
  const data = new ArrayData({
    count: vertex.count,
    meta: { format: "ply", comments }
  });
  const encode = Splats.encoder(Splats.add(data, target));
  const degree = shDegree(shRest);
  const encodeSh = Sh.prepare(data, degree, sh);
  const offset = elementOffset(bytes2, headerLength, elements, vertex);
  const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
  const reader = (property, normalized = false) => property && propertyReader(view, property, littleEndian, normalized);
  const r = (name, normalized = false) => reader(prop(name), normalized);
  const [x, y, z] = [r("x"), r("y"), r("z")];
  const normal = normals ? [r("nx"), r("ny"), r("nz")] : void 0;
  const metal = reader(metallic, true);
  const rough = reader(roughness, true);
  const scale = isStandard ? ["scale_0", "scale_1", "scale_2"].map((name) => r(name)) : [];
  const rot = isStandard ? ["rot_1", "rot_2", "rot_3", "rot_0"].map((name) => r(name)) : [];
  const opacity = isStandard ? r("opacity") : reader(prop("alpha"), true);
  const color = isStandard ? ["f_dc_0", "f_dc_1", "f_dc_2"].map((name) => r(name)) : ["red", "green", "blue"].map((name) => r(name, true));
  const perChannel = shRest / 3;
  const shValues = Sh.COEFFICIENTS[degree] * 3;
  const rest = Array.from(
    { length: shValues },
    (_, v) => r(`f_rest_${v % 3 * perChannel + Math.floor(v / 3)}`)
  );
  const coeffs = new Float32Array(Sh.VALUES);
  const s = Splats.makeExtSplat();
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const tick = counter(progress, vertex.count, "decoding");
  for (let i = 0; i < vertex.count; i += 1) {
    tick(i);
    const base = offset + i * vertex.recordSize;
    s.center.x = x(base);
    s.center.y = y(base);
    s.center.z = z(base);
    s.normal.x = normal ? normal[0](base) : 0;
    s.normal.y = normal ? normal[1](base) : 0;
    s.normal.z = normal ? normal[2](base) : 0;
    s.roughness = rough ? rough(base) : 1;
    s.metallic = metal ? metal(base) : 0;
    if (isStandard) {
      s.scales.x = Math.exp(scale[0](base));
      s.scales.y = Math.exp(scale[1](base));
      s.scales.z = Math.exp(scale[2](base));
      q.x = rot[0](base);
      q.y = rot[1](base);
      q.z = rot[2](base);
      q.w = rot[3](base);
      SplatMath.normalizeQuat(q, s.quaternion);
      s.opacity = 1 / (1 + Math.exp(-opacity(base)));
      s.rgb.r = 0.5 + SH_C0 * color[0](base);
      s.rgb.g = 0.5 + SH_C0 * color[1](base);
      s.rgb.b = 0.5 + SH_C0 * color[2](base);
    } else {
      s.scales.x = POINT_SCALE;
      s.scales.y = POINT_SCALE;
      s.scales.z = POINT_SCALE;
      s.opacity = opacity ? opacity(base) : 1;
      s.rgb.r = color[0](base);
      s.rgb.g = color[1](base);
      s.rgb.b = color[2](base);
    }
    encode(i, s);
    if (encodeSh) {
      for (let v = 0; v < shValues; v += 1) {
        coeffs[v] = rest[v](base);
      }
      encodeSh(i, coeffs);
    }
  }
  return { splats: data };
}
function readCompressed({
  bytes: bytes2,
  header: { headerLength, littleEndian, elements, comments },
  vertex,
  chunk,
  target,
  sh: shTarget,
  progress
}) {
  for (const element of [chunk, vertex]) {
    if (element.properties.some((p) => p.countType)) {
      throw new Error(`PLY ${element.name} list properties are not supported`);
    }
  }
  const chunkProp = (name) => chunk.properties.find((p) => p.name === name);
  const missing = COMPRESSED_CHUNK_PROPERTIES.slice(
    0,
    COMPRESSED_REQUIRED
  ).filter((name) => !chunkProp(name));
  if (missing.length > 0) {
    throw new Error(`PLY chunk lacks ${missing.join(", ")}`);
  }
  const chunks = Math.ceil(vertex.count / COMPRESSED_CHUNK_SIZE);
  if (chunk.count < chunks) {
    throw new Error(`PLY has ${chunk.count} chunks for ${vertex.count} splats`);
  }
  const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
  const stride = COMPRESSED_CHUNK_PROPERTIES.length;
  const ranges = new Float32Array(chunks * stride);
  const chunkOffset = elementOffset(bytes2, headerLength, elements, chunk);
  COMPRESSED_CHUNK_PROPERTIES.forEach((name, k) => {
    const property = chunkProp(name);
    const read = property && propertyReader(view, property, littleEndian);
    for (let c = 0; c < chunks; c += 1) {
      ranges[c * stride + k] = read ? read(chunkOffset + c * chunk.recordSize) : COLOR_DEFAULTS[k - COMPRESSED_REQUIRED];
    }
  });
  const sh = elements.find((element) => element.name === "sh");
  let shRest = 0;
  while (sh?.properties.some((p) => p.name === `f_rest_${shRest}`)) {
    shRest += 1;
  }
  const data = new ArrayData({
    count: vertex.count,
    meta: { format: "ply", compressed: true, comments }
  });
  const encode = Splats.encoder(Splats.add(data, target));
  const degree = shDegree(shRest);
  const encodeSh = Sh.prepare(
    data,
    sh && sh.count >= vertex.count ? degree : 0,
    shTarget
  );
  const shValues = Sh.COEFFICIENTS[degree] * 3;
  const shOffset = sh && encodeSh ? elementOffset(bytes2, headerLength, elements, sh) : 0;
  const shBytes = Uint8Array.from(
    { length: shValues },
    (_, v) => sh.properties.find(
      (p) => p.name === `f_rest_${v % 3 * (shRest / 3) + Math.floor(v / 3)}`
    )?.offset ?? 0
  );
  const coeffs = new Float32Array(Sh.VALUES);
  const offset = elementOffset(bytes2, headerLength, elements, vertex);
  const [position, rotation, scale, color] = COMPRESSED_VERTEX_PROPERTIES.map(
    (name) => propertyReader(
      view,
      vertex.properties.find((p) => p.name === name),
      littleEndian
    )
  );
  const s = Splats.makeExtSplat();
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const tick = counter(progress, vertex.count, "decoding");
  for (let i = 0; i < vertex.count; i += 1) {
    tick(i);
    const base = offset + i * vertex.recordSize;
    const at = Math.floor(i / COMPRESSED_CHUNK_SIZE) * stride;
    const p = position(base);
    s.center.x = ranges[at] + (ranges[at + 3] - ranges[at]) * ((p >>> 21 & 2047) / 2047);
    s.center.y = ranges[at + 1] + (ranges[at + 4] - ranges[at + 1]) * ((p >>> 11 & 1023) / 1023);
    s.center.z = ranges[at + 2] + (ranges[at + 5] - ranges[at + 2]) * ((p & 2047) / 2047);
    const l = scale(base);
    s.scales.x = Math.exp(
      ranges[at + 6] + (ranges[at + 9] - ranges[at + 6]) * ((l >>> 21 & 2047) / 2047)
    );
    s.scales.y = Math.exp(
      ranges[at + 7] + (ranges[at + 10] - ranges[at + 7]) * ((l >>> 11 & 1023) / 1023)
    );
    s.scales.z = Math.exp(
      ranges[at + 8] + (ranges[at + 11] - ranges[at + 8]) * ((l & 2047) / 2047)
    );
    const r = rotation(base);
    const a = ((r >>> 20 & 1023) / 1023 - 0.5) * Math.SQRT2;
    const b = ((r >>> 10 & 1023) / 1023 - 0.5) * Math.SQRT2;
    const c = ((r & 1023) / 1023 - 0.5) * Math.SQRT2;
    const m = Math.sqrt(Math.max(0, 1 - a * a - b * b - c * c));
    const largest = r >>> 30;
    q.w = largest === 0 ? m : a;
    q.x = largest === 0 ? a : largest === 1 ? m : b;
    q.y = largest <= 1 ? b : largest === 2 ? m : c;
    q.z = largest <= 2 ? c : m;
    SplatMath.normalizeQuat(q, s.quaternion);
    const k = color(base);
    s.rgb.r = ranges[at + 12] + (ranges[at + 15] - ranges[at + 12]) * ((k >>> 24 & 255) / 255);
    s.rgb.g = ranges[at + 13] + (ranges[at + 16] - ranges[at + 13]) * ((k >>> 16 & 255) / 255);
    s.rgb.b = ranges[at + 14] + (ranges[at + 17] - ranges[at + 14]) * ((k >>> 8 & 255) / 255);
    s.opacity = (k & 255) / 255;
    encode(i, s);
    if (encodeSh) {
      const record2 = shOffset + i * sh.recordSize;
      for (let v = 0; v < shValues; v += 1) {
        coeffs[v] = SH_BYTE_VALUES[bytes2[record2 + shBytes[v]]];
      }
      encodeSh(i, coeffs);
    }
  }
  return data;
}
function decodeCompressedSh(byte) {
  return ((byte === 0 ? 0 : byte === 255 ? 1 : (byte + 0.5) / 256) - 0.5) * 8;
}
var SH_BYTE_VALUES = Float64Array.from(
  { length: 256 },
  (_, byte) => decodeCompressedSh(byte)
);
function encodeCompressedSh(value) {
  return Math.max(0, Math.min(255, Math.trunc((value / 8 + 0.5) * 256)));
}
function writePly(data, {
  pbr = false,
  compatibility = false,
  sh = true,
  progress
} = {}) {
  const decode = Splats.decoder(Splats.get(data).bundle);
  const found = sh ? Sh.find(data.bundles) : void 0;
  const decodeSh = found && Sh.decoder(data, found);
  const perChannel = found ? Sh.COEFFICIENTS[found.degree] : 0;
  const coeffs = new Float32Array(Sh.VALUES);
  const normals = pbr || compatibility;
  const names = [
    "x",
    "y",
    "z",
    ...normals ? ["nx", "ny", "nz"] : [],
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
    "opacity",
    "f_dc_0",
    "f_dc_1",
    "f_dc_2",
    ...Array.from({ length: perChannel * 3 }, (_, k) => `f_rest_${k}`),
    ...pbr ? ["roughness", "metallic"] : []
  ];
  const header = new TextEncoder().encode(
    [
      "ply",
      "format binary_little_endian 1.0",
      `element vertex ${data.count}`,
      ...names.map((name) => `property float ${name}`),
      "end_header",
      ""
    ].join("\n")
  );
  const bytes2 = new Uint8Array(
    header.byteLength + data.count * names.length * 4
  );
  bytes2.set(header);
  const floats = new DataView(bytes2.buffer, header.byteLength);
  const s = Splats.makeExtSplat();
  const q = { x: 0, y: 0, z: 0, w: 1 };
  let at = 0;
  const put = (value) => {
    floats.setFloat32(at, value, true);
    at += 4;
  };
  const tick = counter(progress, data.count, "encoding");
  for (let i = 0; i < data.count; i += 1) {
    tick(i);
    decode(i, s);
    put(s.center.x);
    put(s.center.y);
    put(s.center.z);
    if (normals) {
      put(pbr ? s.normal.x : 0);
      put(pbr ? s.normal.y : 0);
      put(pbr ? s.normal.z : 0);
    }
    put(Math.log(Math.max(s.scales.x, 1e-12)));
    put(Math.log(Math.max(s.scales.y, 1e-12)));
    put(Math.log(Math.max(s.scales.z, 1e-12)));
    SplatMath.normalizeQuat(s.quaternion, q);
    put(q.w);
    put(q.x);
    put(q.y);
    put(q.z);
    const opacity = Math.max(1e-12, Math.min(1 - 1e-12, s.opacity));
    put(Math.max(-100, Math.min(100, Math.log(opacity / (1 - opacity)))));
    put((s.rgb.r - 0.5) / SH_C0);
    put((s.rgb.g - 0.5) / SH_C0);
    put((s.rgb.b - 0.5) / SH_C0);
    if (decodeSh) {
      decodeSh(i, coeffs);
      for (let c = 0; c < 3; c += 1) {
        for (let k = 0; k < perChannel; k += 1) {
          put(coeffs[k * 3 + c]);
        }
      }
    }
    if (pbr) {
      put(s.roughness);
      put(s.metallic);
    }
  }
  return bytes2;
}
var PlyFile = class {
  /** Reads a binary PLY file of splats or points, or a compressed PLY file. */
  static read = readPly;
  /**
   * Writes a table's splat bundle as standard 3DGS PLY.
   *
   * @param [options.pbr=false] Whether to write ext splats' normals, roughness
   *   and metallic.
   * @param [options.compatibility=false] Whether to write zero normals for
   *   tools that expect them.
   * @param [options.sh=true] Whether to write the SH bundle.
   */
  static write = writePly;
};
function parseHeader(bytes2) {
  const text = new TextDecoder().decode(
    bytes2.subarray(0, Math.min(bytes2.byteLength, HEADER_MAX_BYTES))
  );
  const end = text.search(/end_header\r?\n/);
  if (!text.startsWith("ply") || end < 0) {
    throw new Error("Invalid PLY header");
  }
  const headerLength = new TextEncoder().encode(text.slice(0, end)).byteLength + text.slice(end).match(/end_header\r?\n/)[0].length;
  let littleEndian;
  const elements = [];
  const comments = [];
  for (const line of text.slice(0, end).split(/\r?\n/).slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === "format") {
      if (fields[1] !== "binary_little_endian" && fields[1] !== "binary_big_endian") {
        throw new Error(`Unsupported PLY format ${fields[1]}`);
      }
      littleEndian = fields[1] === "binary_little_endian";
    } else if (fields[0] === "comment") {
      comments.push(line.trim().slice(8));
    } else if (fields[0] === "element") {
      elements.push({
        name: fields[1],
        count: Number.parseInt(fields[2], 10),
        properties: [],
        recordSize: 0
      });
    } else if (fields[0] === "property") {
      const element = elements.at(-1);
      if (!element) {
        throw new Error("PLY property outside an element");
      }
      if (fields[1] === "list") {
        element.properties.push({
          name: fields[4],
          type: plyType(fields[3]),
          countType: plyType(fields[2]),
          offset: -1
        });
      } else {
        const type = plyType(fields[1]);
        element.properties.push({
          name: fields[2],
          type,
          offset: element.recordSize
        });
        element.recordSize += TYPES[type].bytes;
      }
    }
  }
  if (littleEndian === void 0) {
    throw new Error("PLY header has no format line");
  }
  return { headerLength, littleEndian, elements, comments };
}
function plyType(name) {
  const aliases = {
    int8: "char",
    uint8: "uchar",
    int16: "short",
    uint16: "ushort",
    int32: "int",
    uint32: "uint",
    float32: "float",
    float64: "double"
  };
  const type = aliases[name] ?? name;
  if (!TYPES[type]) {
    throw new Error(`Unsupported PLY property type ${name}`);
  }
  return type;
}
function shDegree(shRest) {
  return shRest >= 72 ? 4 : shRest >= 45 ? 3 : shRest >= 24 ? 2 : shRest > 0 ? 1 : 0;
}
function elementOffset(bytes2, headerLength, elements, element) {
  let offset = headerLength;
  for (const before of elements) {
    if (before === element) {
      break;
    }
    if (before.properties.some((p) => p.countType)) {
      throw new Error(
        `PLY element ${before.name} before ${element.name} has list properties`
      );
    }
    offset += before.count * before.recordSize;
  }
  if (offset + element.count * element.recordSize > bytes2.byteLength) {
    throw new Error("PLY file ended unexpectedly");
  }
  return offset;
}
function propertyReader(view, { offset: at, type }, littleEndian, normalized = false) {
  if (type === "float") {
    return (base) => view.getFloat32(base + at, littleEndian);
  }
  if (type === "uint" && !normalized) {
    return (base) => view.getUint32(base + at, littleEndian);
  }
  const scale = normalized ? TYPES[type].scale : 1;
  return (base) => readScalar(view, base + at, type, littleEndian) / scale;
}
function readScalar(view, offset, type, littleEndian) {
  switch (type) {
    case "char":
      return view.getInt8(offset);
    case "uchar":
      return view.getUint8(offset);
    case "short":
      return view.getInt16(offset, littleEndian);
    case "ushort":
      return view.getUint16(offset, littleEndian);
    case "int":
      return view.getInt32(offset, littleEndian);
    case "uint":
      return view.getUint32(offset, littleEndian);
    case "float":
      return view.getFloat32(offset, littleEndian);
    case "double":
      return view.getFloat64(offset, littleEndian);
  }
}

// src/core/sort.ts
var FLOAT_BITS_INFINITY = 2139095040;
var f322 = new Float32Array(1);
var u322 = new Uint32Array(f322.buffer);
var histogramLo = new Uint32Array(65536);
var histogramHi = new Uint32Array(65536);
var scratchIndex = new Uint32Array(0);
var scratchDigit = new Uint16Array(0);
var SortKeys = class _SortKeys {
  /** The lowest float bits 16-bit keys cover, a distance of 2^-32. */
  static KEY16_LO = 95 << 23;
  /** The highest float bits 16-bit keys cover, just below a distance of 2^32. */
  static KEY16_HI = (159 << 23) - 1;
  /** The bundle projections write sort keys to, read back as a little-endian Uint32Array. */
  static KEYS = defineBundle(
    { key: "unorm8x4" },
    { serialize: false }
  );
  /** Returns the key of splats that are not drawn, all ones. */
  static invalid(bits) {
    return 2 ** bits - 1;
  }
  /** Returns the largest valid key. */
  static validMax(bits) {
    return 255 * 2 ** (bits - 8) - 1;
  }
  /**
   * Computes the key of a distance.
   *
   * @param distance The distance, from 0 up. Non-finite distances give the
   *   invalid key.
   */
  static compute(distance, bits) {
    const mask = _SortKeys.invalid(bits);
    f322[0] = distance;
    const f = u322[0];
    if (!(f < FLOAT_BITS_INFINITY)) {
      return mask;
    }
    const q = bits === 32 ? f : bits === 24 ? f >>> 7 : Math.min(Math.max(f, _SortKeys.KEY16_LO), _SortKeys.KEY16_HI) - _SortKeys.KEY16_LO >>> 13;
    return Math.min((mask ^ q) >>> 0, _SortKeys.validMax(bits));
  }
  /**
   * Sorts keys stably in ascending order, with invalid keys last.
   *
   * @param [options.ordering=new Uint32Array(TextureLayout.alignCapacity(count))] The array
   *   the indices are written to.
   * @return The ordering, and visible, the number of valid keys.
   */
  static sort({
    keys,
    count,
    bits,
    ordering = new Uint32Array(TextureLayout.alignCapacity(count))
  }) {
    if (ordering.length < count) {
      throw new Error(
        `SortKeys.sort: ordering holds ${ordering.length} of ${count} indices`
      );
    }
    if (scratchIndex.length < count) {
      scratchIndex = new Uint32Array(count);
      scratchDigit = new Uint16Array(count);
    }
    const visible = bits === 16 ? sort1x16(keys, count, ordering) : bits === 24 ? sort11x13(keys, count, ordering) : sort2x16(keys, count, ordering);
    return { ordering, visible };
  }
};
function prefixSum(histogram, last) {
  let sum = 0;
  for (let d = 0; d <= last; d += 1) {
    const n = histogram[d];
    histogram[d] = sum;
    sum += n;
  }
}
function sort1x16(keys, count, ordering) {
  const histogram = histogramLo;
  histogram.fill(0);
  for (let i = 0; i < count; i += 1) {
    histogram[keys[i] & 65535] += 1;
  }
  const visible = count - histogram[65535];
  prefixSum(histogram, 65535);
  for (let i = 0; i < count; i += 1) {
    ordering[histogram[keys[i] & 65535]++] = i;
  }
  return visible;
}
function sort11x13(keys, count, ordering) {
  const lo = histogramLo;
  const hi = histogramHi;
  lo.fill(0, 0, 2048);
  hi.fill(0, 0, 8192);
  for (let i = 0; i < count; i += 1) {
    const k = keys[i];
    lo[k & 2047] += 1;
    hi[k >>> 11] += 1;
  }
  const visible = count - hi[8191];
  prefixSum(lo, 2047);
  prefixSum(hi, 8191);
  for (let i = 0; i < count; i += 1) {
    const k = keys[i];
    const pos = lo[k & 2047]++;
    scratchIndex[pos] = i;
    scratchDigit[pos] = k >>> 11;
  }
  for (let j = 0; j < count; j += 1) {
    ordering[hi[scratchDigit[j]]++] = scratchIndex[j];
  }
  return visible;
}
function sort2x16(keys, count, ordering) {
  const lo = histogramLo;
  const hi = histogramHi;
  lo.fill(0);
  hi.fill(0);
  for (let i = 0; i < count; i += 1) {
    const k = keys[i];
    lo[k & 65535] += 1;
    hi[k >>> 16] += 1;
  }
  const visible = count - hi[65535];
  prefixSum(lo, 65535);
  prefixSum(hi, 65535);
  for (let i = 0; i < count; i += 1) {
    const k = keys[i];
    const pos = lo[k & 65535]++;
    scratchIndex[pos] = i;
    scratchDigit[pos] = k >>> 16;
  }
  for (let j = 0; j < count; j += 1) {
    ordering[hi[scratchDigit[j]]++] = scratchIndex[j];
  }
  return visible;
}

// src/core/compressedPly.ts
var VALUES2 = 14;
var LN_SCALE_LIMIT = 20;
function writeCompressedPly(data, {
  sort = true,
  sh = true,
  progress
} = {}) {
  const { count } = data;
  const decode = Splats.decoder(Splats.get(data).bundle);
  const found = sh ? Sh.find(data.bundles) : void 0;
  const decodeSh = found && Sh.decoder(data, found);
  const perChannel = found ? Sh.COEFFICIENTS[Math.min(found.degree, 3)] : 0;
  const shValues = perChannel * 3;
  const tick = counter(progress, 2 * count, "encoding");
  const values = new Float32Array(count * VALUES2);
  const s = Splats.makeExtSplat();
  const q = { x: 0, y: 0, z: 0, w: 1 };
  for (let i = 0; i < count; i += 1) {
    tick(i);
    decode(i, s);
    SplatMath.normalizeQuat(s.quaternion, q);
    const v = i * VALUES2;
    values[v] = s.center.x;
    values[v + 1] = s.center.y;
    values[v + 2] = s.center.z;
    values[v + 3] = lnScale(s.scales.x);
    values[v + 4] = lnScale(s.scales.y);
    values[v + 5] = lnScale(s.scales.z);
    values[v + 6] = q.w;
    values[v + 7] = q.x;
    values[v + 8] = q.y;
    values[v + 9] = q.z;
    values[v + 10] = s.rgb.r;
    values[v + 11] = s.rgb.g;
    values[v + 12] = s.rgb.b;
    values[v + 13] = s.opacity;
  }
  const order = sort ? mortonOrder(values, count) : void 0;
  const chunks = Math.ceil(count / COMPRESSED_CHUNK_SIZE);
  const header = new TextEncoder().encode(
    [
      "ply",
      "format binary_little_endian 1.0",
      "comment Generated by Radix",
      `element chunk ${chunks}`,
      ...COMPRESSED_CHUNK_PROPERTIES.map((name) => `property float ${name}`),
      `element vertex ${count}`,
      ...COMPRESSED_VERTEX_PROPERTIES.map((name) => `property uint ${name}`),
      ...shValues > 0 ? [
        `element sh ${count}`,
        ...Array.from(
          { length: shValues },
          (_, k) => `property uchar f_rest_${k}`
        )
      ] : [],
      "end_header",
      ""
    ].join("\n")
  );
  const stride = COMPRESSED_CHUNK_PROPERTIES.length;
  const vertexStart = header.byteLength + chunks * stride * 4;
  const shStart = vertexStart + count * COMPRESSED_VERTEX_PROPERTIES.length * 4;
  const bytes2 = new Uint8Array(shStart + count * shValues);
  bytes2.set(header);
  const view = new DataView(bytes2.buffer);
  const range2 = new Float32Array(stride);
  const extend = (at, value) => {
    range2[at] = Math.min(range2[at], value);
    range2[at + 3] = Math.max(range2[at + 3], value);
  };
  for (let c = 0; c < chunks; c += 1) {
    const start = c * COMPRESSED_CHUNK_SIZE;
    const end = Math.min(count, start + COMPRESSED_CHUNK_SIZE);
    for (let g = 0; g < stride; g += 6) {
      range2.fill(Infinity, g, g + 3);
      range2.fill(-Infinity, g + 3, g + 6);
    }
    for (let j = start; j < end; j += 1) {
      const v = (order ? order[j] : j) * VALUES2;
      for (let k = 0; k < 3; k += 1) {
        extend(k, values[v + k]);
        extend(6 + k, values[v + 3 + k]);
        extend(12 + k, values[v + 10 + k]);
      }
    }
    for (let k = 0; k < stride; k += 1) {
      view.setFloat32(header.byteLength + (c * stride + k) * 4, range2[k], true);
    }
    for (let j = start; j < end; j += 1) {
      tick(count + j);
      const v = (order ? order[j] : j) * VALUES2;
      const at = vertexStart + j * 16;
      view.setUint32(at, pack111011(values, v, range2, 0), true);
      view.setUint32(at + 4, packRotation(values, v + 6), true);
      view.setUint32(at + 8, pack111011(values, v + 3, range2, 6), true);
      view.setUint32(at + 12, packColor(values, v + 10, range2), true);
    }
  }
  if (decodeSh) {
    const coeffs = new Float32Array(Sh.VALUES);
    for (let j = 0; j < count; j += 1) {
      decodeSh(order ? order[j] : j, coeffs);
      const at = shStart + j * shValues;
      for (let c = 0; c < 3; c += 1) {
        for (let k = 0; k < perChannel; k += 1) {
          bytes2[at + c * perChannel + k] = encodeCompressedSh(
            coeffs[k * 3 + c]
          );
        }
      }
    }
  }
  return bytes2;
}
var CompressedPlyFile = class {
  /** Reads either kind of PLY file, as PlyFile.read does. */
  static read = PlyFile.read;
  /**
   * Writes a table's splat bundle as compressed PLY.
   *
   * @param [options.sort=true] Whether to write the splats in Morton order of
   *   their centers.
   * @param [options.sh=true] Whether to write the SH bundle, up to degree 3.
   */
  static write = writeCompressedPly;
};
function lnScale(scale) {
  return Math.max(-LN_SCALE_LIMIT, Math.min(LN_SCALE_LIMIT, Math.log(scale)));
}
function unorm(value, min7, max11, bits) {
  const top = 2 ** bits - 1;
  const t = max11 > min7 ? (value - min7) / (max11 - min7) : 0;
  return Math.max(0, Math.min(top, Math.floor(t * top + 0.5)));
}
function pack111011(values, v, range2, at) {
  return unorm(values[v], range2[at], range2[at + 3], 11) * 2 ** 21 + unorm(values[v + 1], range2[at + 1], range2[at + 4], 10) * 2 ** 11 + unorm(values[v + 2], range2[at + 2], range2[at + 5], 11);
}
function packColor(values, v, range2) {
  return unorm(values[v], range2[12], range2[15], 8) * 2 ** 24 + unorm(values[v + 1], range2[13], range2[16], 8) * 2 ** 16 + unorm(values[v + 2], range2[14], range2[17], 8) * 2 ** 8 + unorm(values[v + 3], 0, 1, 8);
}
function packRotation(values, v) {
  let largest = 0;
  for (let k = 1; k < 4; k += 1) {
    if (Math.abs(values[v + k]) > Math.abs(values[v + largest])) {
      largest = k;
    }
  }
  const sign2 = values[v + largest] < 0 ? -1 : 1;
  let word = largest;
  for (let k = 0; k < 4; k += 1) {
    if (k !== largest) {
      word = word * 1024 + unorm(sign2 * values[v + k] * Math.SQRT1_2 + 0.5, 0, 1, 10);
    }
  }
  return word;
}
function mortonOrder(values, count) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      lo[k] = Math.min(lo[k], values[i * VALUES2 + k]);
      hi[k] = Math.max(hi[k], values[i * VALUES2 + k]);
    }
  }
  const cell = (value, k) => hi[k] > lo[k] ? Math.min(1023, Math.floor(1024 * (value - lo[k]) / (hi[k] - lo[k]))) : 0;
  const keys = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) {
    const v = i * VALUES2;
    keys[i] = (spread3(cell(values[v + 2], 2)) << 2 | spread3(cell(values[v + 1], 1)) << 1 | spread3(cell(values[v], 0))) >>> 0;
  }
  return SortKeys.sort({ keys, count, bits: 32 }).ordering;
}
function spread3(x) {
  let s = (x ^ x << 16) & 4278190335;
  s = (s ^ s << 8) & 50393103;
  s = (s ^ s << 4) & 51130563;
  return (s ^ s << 2) & 153391689;
}

// src/core/rad.ts
var SH_BANDS = [
  ["sh1", 9],
  ["sh2", 15],
  ["sh3", 21]
];
var RAD_MAGIC = 809779538;
var RAD_CHUNK_MAGIC = 1128546642;
var RAD_CHUNK_SIZE = 65536;
var fromHalf = Encoding.decodeHalf;
var pad8 = (n) => n + 7 & ~7;
async function readRad(input, { progress, sh, ...target } = {}) {
  const bytes2 = await Compression.readBytes(input);
  const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
  const json = (at, length5) => JSON.parse(
    new TextDecoder().decode(bytes2.subarray(at, at + length5))
  );
  const magic = view.getUint32(0, true);
  const meta = json(8, view.getUint32(4, true));
  let chunks;
  if (magic === RAD_MAGIC) {
    if (meta.version !== 1 || meta.type !== "gsplat") {
      throw new Error(
        `Unsupported RAD version ${String(meta.version)} or type ${String(meta.type)}`
      );
    }
    const start = 8 + pad8(view.getUint32(4, true));
    chunks = meta.chunks.map(
      (range2) => {
        if (range2.filename) {
          throw new Error("RAD external chunk files are not supported");
        }
        return { at: start + range2.offset, standalone: false };
      }
    );
  } else if (magic === RAD_CHUNK_MAGIC) {
    chunks = [{ at: 0, standalone: true }];
  } else {
    throw new Error(`Invalid RAD magic 0x${magic.toString(16)}`);
  }
  const count = meta.count;
  const lod = (meta.lodTree ?? meta.lod_tree) === true;
  const maxSh = Number(meta.maxSh ?? meta.max_sh ?? 0);
  const codeCount = Number(meta.shCodeCount ?? meta.sh_code_count ?? 0);
  const data = new ArrayData({ count, meta: { format: "rad" } });
  const encode = Splats.encoder(Splats.add(data, target));
  let clusters;
  let encodeSh;
  if (codeCount > 0 && sh !== false && maxSh >= 1 && maxSh <= 3) {
    data.meta.ignoredShDegree = 0;
    clusters = {
      palette: ShPalette.create({
        codec: sh ?? "ext",
        degree: maxSh,
        size: codeCount
      }),
      labels: new Uint32Array(count),
      read: false
    };
  } else {
    encodeSh = Sh.prepare(data, maxSh, sh);
  }
  const nodes3 = lod ? data.addBundle("lodTree", Splats.LOD_TREE).bundles.lodTree.channels.node.data : void 0;
  for (const [index, { at, standalone }] of chunks.entries()) {
    progress?.(index / chunks.length, "decoding");
    if (view.getUint32(at, true) !== RAD_CHUNK_MAGIC) {
      throw new Error("Invalid RAD chunk");
    }
    const length5 = view.getUint32(at + 4, true);
    const raw = json(at + 8, length5);
    const chunk = {
      base: standalone ? 0 : raw.base,
      count: raw.count,
      payloadBytes: raw.payloadBytes ?? raw.payload_bytes,
      lodTree: (raw.lodTree ?? raw.lod_tree) === true,
      properties: raw.properties
    };
    const payloadAt = at + 8 + pad8(length5) + 8;
    await decodeChunk(
      chunk,
      bytes2.subarray(payloadAt, payloadAt + chunk.payloadBytes),
      encode,
      nodes3,
      encodeSh && { encode: encodeSh, degree: maxSh },
      clusters
    );
  }
  progress?.(1, "decoding");
  if (!clusters) {
    return { splats: data };
  }
  const { palette, labels } = clusters;
  if (!clusters.read) {
    throw new Error("RAD file with shCodeCount misses sh1_code");
  }
  for (let i = 0; i < count; i += 1) {
    if (labels[i] >= palette.size) {
      throw new Error(
        `RAD sh_label ${labels[i]} past shCodeCount ${palette.size}`
      );
    }
  }
  if (palette.size > 65536) {
    palette.expand(data, labels);
    return { splats: data };
  }
  data.addBundle("shLabel", Sh.LABEL).bundles.shLabel.channels.label.data.set(labels);
  return {
    splats: data,
    shPalette: palette
  };
}
async function decodeChunk(chunk, payload, encode, nodes3, sh, clusters) {
  const n = chunk.count;
  const columns = {};
  const codes = {};
  for (const property of chunk.properties) {
    let bytes2 = payload.subarray(
      property.offset,
      property.offset + property.bytes
    );
    if (property.compression) {
      bytes2 = await decompress(bytes2);
    }
    switch (property.property) {
      case "center":
      case "alpha":
      case "rgb":
      case "scales":
        columns[property.property] = decodeNumbers(
          property,
          bytes2,
          property.property === "alpha" ? 1 : 3,
          n
        );
        break;
      case "orientation":
        columns.orientation = decodeOrientation(property, bytes2, n);
        break;
      case "child_count":
      case "child_start":
        columns[property.property] = decodeUints(property, bytes2, n);
        break;
      case "sh1":
      case "sh2":
      case "sh3":
        if (sh) {
          columns[property.property] = decodeNumbers(
            property,
            bytes2,
            SH_BANDS.find(([name]) => name === property.property)[1],
            n
          );
        }
        break;
      case "sh1_code":
      case "sh2_code":
      case "sh3_code":
        if (clusters) {
          const band = property.property.slice(0, 3);
          codes[band] = decodeNumbers(
            property,
            bytes2,
            SH_BANDS.find(([name]) => name === band)[1],
            clusters.palette.size
          );
        }
        break;
      case "sh_label":
        if (clusters) {
          clusters.labels.set(decodeUints(property, bytes2, n), chunk.base);
        }
        break;
    }
  }
  for (const required of ["center", "alpha", "rgb", "scales", "orientation"]) {
    if (n > 0 && !columns[required]) {
      throw new Error(`RAD chunk misses ${required}`);
    }
  }
  const {
    center,
    alpha,
    rgb: rgb2,
    scales,
    orientation,
    child_count: childCounts,
    child_start: childStarts
  } = columns;
  const s = Splats.makeExtSplat();
  for (let i = 0; i < n; i += 1) {
    s.center.x = center[i * 3];
    s.center.y = center[i * 3 + 1];
    s.center.z = center[i * 3 + 2];
    s.opacity = alpha[i];
    s.rgb.r = rgb2[i * 3];
    s.rgb.g = rgb2[i * 3 + 1];
    s.rgb.b = rgb2[i * 3 + 2];
    s.scales.x = scales[i * 3];
    s.scales.y = scales[i * 3 + 1];
    s.scales.z = scales[i * 3 + 2];
    s.quaternion.x = orientation[i * 4];
    s.quaternion.y = orientation[i * 4 + 1];
    s.quaternion.z = orientation[i * 4 + 2];
    s.quaternion.w = orientation[i * 4 + 3];
    encode(chunk.base + i, s);
  }
  if (sh) {
    gatherSh(
      n,
      sh.degree,
      columns,
      (i, coeffs) => sh.encode(chunk.base + i, coeffs)
    );
  }
  if (clusters && codes.sh1) {
    const { palette } = clusters;
    gatherSh(
      palette.size,
      palette.degree,
      codes,
      (e, coeffs) => palette.set(e, coeffs)
    );
    clusters.read = true;
  }
  if (nodes3 && chunk.lodTree) {
    if (!childCounts || !childStarts) {
      throw new Error("RAD chunk misses child_count or child_start");
    }
    for (let i = 0; i < n; i += 1) {
      nodes3[(chunk.base + i) * 2] = childCounts[i];
      nodes3[(chunk.base + i) * 2 + 1] = childStarts[i];
    }
  }
}
function gatherSh(n, degree, columns, put) {
  const coeffs = new Float32Array(Sh.VALUES);
  const bands = SH_BANDS.slice(0, degree).map(([name, values]) => ({
    values,
    column: columns[name]
  }));
  for (let i = 0; i < n; i += 1) {
    let at = 0;
    for (let b = 0; b < bands.length; b += 1) {
      const { values, column } = bands[b];
      for (let v = 0; v < values; v += 1) {
        coeffs[at + v] = column ? column[i * values + v] : 0;
      }
      at += values;
    }
    put(i, coeffs);
  }
}
var f323 = new Float32Array(1);
var u323 = new Uint32Array(f323.buffer);
var floatOfBits = (bits) => {
  u323[0] = bits;
  return f323[0];
};
function decodeNumbers(property, bytes2, dims, n) {
  const out = new Float32Array(dims * n);
  const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
  const stride = dims * n;
  const min7 = property.min ?? 0;
  const max11 = property.max ?? 1;
  const signed = (byte) => (byte << 24 >> 24) / 127 * max11;
  for (let d = 0; d < dims; d += 1) {
    let last = 0;
    for (let i = 0; i < n; i += 1) {
      const k = d * n + i;
      let value;
      switch (property.encoding) {
        case "f32":
          value = view.getFloat32(k * 4, true);
          break;
        case "f16":
          value = fromHalf(view.getUint16(k * 2, true));
          break;
        case "f32_lebytes":
          value = floatOfBits(
            (bytes2[k] | bytes2[k + stride] << 8 | bytes2[k + stride * 2] << 16 | bytes2[k + stride * 3] << 24) >>> 0
          );
          break;
        case "f16_lebytes":
          value = fromHalf(bytes2[k] | bytes2[k + stride] << 8);
          break;
        case "r8":
          value = bytes2[k] / 255 * (max11 - min7) + min7;
          break;
        case "r8_delta":
          last = last + bytes2[k] & 255;
          value = last / 255 * (max11 - min7) + min7;
          break;
        case "s8":
          value = signed(bytes2[k]);
          break;
        case "s8_delta":
          last = last + bytes2[k] & 255;
          value = signed(last);
          break;
        case "ln_0r8":
          value = bytes2[k] === 0 ? 0 : Math.exp(min7 + (bytes2[k] - 1) * ((max11 - min7) / 254));
          break;
        case "ln_f16":
          value = Math.exp(fromHalf(view.getUint16(k * 2, true)));
          break;
        default:
          throw new Error(
            `Unsupported RAD ${property.property} encoding ${property.encoding}`
          );
      }
      out[i * dims + d] = value;
    }
  }
  return out;
}
function decodeOrientation(property, bytes2, n) {
  const out = new Float32Array(n * 4);
  if (property.encoding === "oct88r8") {
    const axis = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i += 1) {
      const code = bytes2[i * 3] | bytes2[i * 3 + 1] << 8;
      if (code === 0) {
        Object.assign(axis, { x: 0, y: 0, z: -1 });
      } else {
        Encoding.decodeOct(code, 8, axis);
      }
      const angle = bytes2[i * 3 + 2] / 255 * Math.PI;
      const s = Math.sin(angle / 2);
      out[i * 4] = axis.x * s;
      out[i * 4 + 1] = axis.y * s;
      out[i * 4 + 2] = axis.z * s;
      out[i * 4 + 3] = Math.cos(angle / 2);
    }
    return out;
  }
  const xyz = decodeNumbers(property, bytes2, 3, n);
  for (let i = 0; i < n; i += 1) {
    const x = xyz[i * 3];
    const y = xyz[i * 3 + 1];
    const z = xyz[i * 3 + 2];
    out[i * 4] = x;
    out[i * 4 + 1] = y;
    out[i * 4 + 2] = z;
    out[i * 4 + 3] = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z));
  }
  return out;
}
function decodeUints(property, bytes2, n) {
  if (property.encoding !== "u16" && property.encoding !== "u32") {
    throw new Error(
      `Unsupported RAD ${property.property} encoding ${property.encoding}`
    );
  }
  const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = property.encoding === "u16" ? view.getUint16(i * 2, true) : view.getUint32(i * 4, true);
  }
  return out;
}
async function decompress(bytes2) {
  for (const format of ["deflate", "deflate-raw", "gzip"]) {
    try {
      const stream = new Blob([bytes2.slice()]).stream().pipeThrough(new DecompressionStream(format));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
    }
  }
  return bytes2;
}
var RadFile = class {
  /**
   * Reads a RAD file, or one RADC chunk.
   *
   * @return The splats, and a palette for clustered SH.
   */
  static read = readRad;
  /**
   * Writes a table's splat bundle and LoD tree as one RAD0 file.
   *
   * @param [options.chunkSize=65536] Splats per chunk.
   * @param [options.sh=true] Whether to write the SH bundle.
   * @param [options.radSh="s8"] The SH encoding, where s8 is over each band's
   *   largest value per chunk.
   * @param [options.shPalette] The palette shLabel indexes, written as
   *   clustered SH.
   */
  static write = writeRad;
};
var bytesOf = (values) => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
async function writeRad(data, {
  chunkSize = RAD_CHUNK_SIZE,
  sh = true,
  radSh = "s8",
  shPalette,
  progress
} = {}) {
  const decode = Splats.decoder(Splats.get(data).bundle);
  const tree = Splats.findLodTree(data);
  const labels = sh && shPalette ? data.bundles.shLabel?.channels.label?.data : void 0;
  const found = sh && !labels ? Sh.find(data.bundles) : void 0;
  const decodeSh = found && Sh.decoder(data, found);
  const maxSh = Math.min(labels ? shPalette.degree : found?.degree ?? 0, 3);
  const bandMax = [0, 0, 0];
  const encoder = new TextEncoder();
  const s = Splats.makeExtSplat();
  const shColumns = (n, suffix, get) => {
    const coeffs = new Float32Array(Sh.VALUES);
    const bands = SH_BANDS.slice(0, maxSh).map(
      ([, values]) => new Float32Array(values * n)
    );
    for (let i = 0; i < n; i += 1) {
      get(i, coeffs);
      let at2 = 0;
      for (let b = 0; b < bands.length; b += 1) {
        const band = bands[b];
        const values = SH_BANDS[b][1];
        for (let v = 0; v < values; v += 1) {
          band[v * n + i] = coeffs[at2 + v];
        }
        at2 += values;
      }
    }
    return bands.map((band, b) => {
      const name = SH_BANDS[b][0] + suffix;
      if (radSh === "f32") {
        return [name, "f32", bytesOf(band)];
      }
      if (radSh === "f16") {
        const halves = new Uint16Array(band.length);
        for (let k = 0; k < band.length; k += 1) {
          halves[k] = Encoding.encodeHalf(band[k]);
        }
        return [name, "f16", bytesOf(halves)];
      }
      let max11 = 0;
      for (let k = 0; k < band.length; k += 1) {
        max11 = Math.max(max11, Math.abs(band[k]));
      }
      max11 ||= 1;
      bandMax[b] = Math.max(bandMax[b], max11);
      const codes = new Uint8Array(band.length);
      for (let k = 0; k < band.length; k += 1) {
        codes[k] = Math.max(-127, Math.min(127, Math.round(band[k] / max11 * 127))) & 255;
      }
      return [name, "s8", codes, { min: -max11, max: max11 }];
    });
  };
  const chunks = [];
  const ranges = [];
  let offset = 0;
  const tick = counter(progress, data.count, "encoding");
  for (let base = 0; base < data.count; base += chunkSize) {
    const n = Math.min(chunkSize, data.count - base);
    const center = new Float32Array(n * 3);
    const alpha = new Float32Array(n);
    const rgb2 = new Float32Array(n * 3);
    const scales = new Float32Array(n * 3);
    const orientation = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) {
      tick(base + i);
      decode(base + i, s);
      const q = s.quaternion;
      const sign2 = q.w < 0 ? -1 : 1;
      center[i] = s.center.x;
      center[n + i] = s.center.y;
      center[2 * n + i] = s.center.z;
      rgb2[i] = s.rgb.r;
      rgb2[n + i] = s.rgb.g;
      rgb2[2 * n + i] = s.rgb.b;
      scales[i] = s.scales.x;
      scales[n + i] = s.scales.y;
      scales[2 * n + i] = s.scales.z;
      orientation[i] = q.x * sign2;
      orientation[n + i] = q.y * sign2;
      orientation[2 * n + i] = q.z * sign2;
      alpha[i] = s.opacity;
    }
    const columns = [
      ["center", "f32", bytesOf(center)],
      ["alpha", "f32", bytesOf(alpha)],
      ["rgb", "f32", bytesOf(rgb2)],
      ["scales", "f32", bytesOf(scales)],
      ["orientation", "f32", bytesOf(orientation)]
    ];
    if (decodeSh) {
      columns.push(
        ...shColumns(n, "", (i, coeffs) => decodeSh(base + i, coeffs))
      );
    }
    if (labels) {
      if (base === 0) {
        columns.push(
          ...shColumns(
            shPalette.size,
            "_code",
            (e, coeffs) => shPalette.get(e, coeffs)
          )
        );
      }
      columns.push([
        "sh_label",
        "u16",
        bytesOf(Uint16Array.from(labels.subarray(base, base + n)))
      ]);
    }
    if (tree) {
      const nodes3 = tree.channels.node.data;
      const counts = new Uint32Array(n);
      const starts = new Uint32Array(n);
      for (let i = 0; i < n; i += 1) {
        counts[i] = nodes3[(base + i) * 2];
        starts[i] = nodes3[(base + i) * 2 + 1];
      }
      columns.push(
        ["child_count", "u32", bytesOf(counts)],
        ["child_start", "u32", bytesOf(starts)]
      );
    }
    const payloads = await Promise.all(
      columns.map(([, , bytes2]) => Compression.gzip(bytes2))
    );
    const properties = [];
    let payloadBytes = 0;
    columns.forEach(([property, encoding, , range2], c) => {
      properties.push({
        offset: payloadBytes,
        bytes: payloads[c].byteLength,
        property,
        encoding,
        compression: "gz",
        ...range2
      });
      payloadBytes += pad8(payloads[c].byteLength);
    });
    const meta = encoder.encode(
      JSON.stringify({
        version: 1,
        base,
        count: n,
        payloadBytes,
        maxSh,
        lodTree: tree !== void 0,
        properties
      })
    );
    const chunk = new Uint8Array(8 + pad8(meta.byteLength) + 8 + payloadBytes);
    const view2 = new DataView(chunk.buffer);
    view2.setUint32(0, RAD_CHUNK_MAGIC, true);
    view2.setUint32(4, meta.byteLength, true);
    chunk.set(meta, 8);
    const payloadAt = 8 + pad8(meta.byteLength);
    view2.setUint32(payloadAt, payloadBytes, true);
    properties.forEach(
      (property, c) => chunk.set(payloads[c], payloadAt + 8 + property.offset)
    );
    chunks.push(chunk);
    ranges.push({ offset, bytes: chunk.byteLength });
    offset += chunk.byteLength;
  }
  const splatEncoding = maxSh > 0 && radSh === "s8" ? {
    sh1Max: bandMax[0] || 1,
    sh2Max: bandMax[1] || 1,
    sh3Max: bandMax[2] || 1
  } : void 0;
  const header = encoder.encode(
    JSON.stringify({
      version: 1,
      type: "gsplat",
      count: data.count,
      maxSh,
      lodTree: tree !== void 0,
      chunkSize,
      chunks: ranges,
      splatEncoding,
      shCodeCount: labels ? shPalette.size : void 0
    })
  );
  const file = new Uint8Array(8 + pad8(header.byteLength) + offset);
  const view = new DataView(file.buffer);
  view.setUint32(0, RAD_MAGIC, true);
  view.setUint32(4, header.byteLength, true);
  file.set(header, 8);
  let at = 8 + pad8(header.byteLength);
  for (const chunk of chunks) {
    file.set(chunk, at);
    at += chunk.byteLength;
  }
  progress?.(1, "encoding");
  return file;
}

// src/core/url.ts
function fileName(url) {
  return url.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop();
}

// src/core/rdx.ts
var RDX_VERSION = 1;
var RDX_CHUNK_SIZE = 65536;
var RDX_MAGIC = 1213744210;
var CHUNK_MAGIC = 1129858130;
var HEAD_READ_BYTES = 64 * 1024;
var align16 = (n) => Math.ceil(n / 16) * 16;
function encodeContainer(magic, meta, payloads) {
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const sizesAt = 16 + align16(metaBytes.byteLength);
  const payloadsAt = sizesAt + align16(payloads.length * 4);
  const total = payloadsAt + payloads.reduce((sum, payload) => sum + align16(payload.byteLength), 0);
  const bytes2 = new Uint8Array(total);
  const view = new DataView(bytes2.buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, metaBytes.byteLength, true);
  view.setUint32(8, payloads.length, true);
  bytes2.set(metaBytes, 16);
  let offset = payloadsAt;
  payloads.forEach((payload, i) => {
    view.setUint32(sizesAt + i * 4, payload.byteLength, true);
    bytes2.set(payload, offset);
    offset += align16(payload.byteLength);
  });
  return bytes2;
}
function decodeContainer(bytes2, magic) {
  const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
  if (bytes2.byteLength < 16 || view.getUint32(0, true) !== magic) {
    throw new Error("Not an RDX piece of the expected type");
  }
  const metaLength = view.getUint32(4, true);
  const payloadCount = view.getUint32(8, true);
  const meta = JSON.parse(
    new TextDecoder().decode(bytes2.subarray(16, 16 + metaLength))
  );
  const sizesAt = 16 + align16(metaLength);
  let offset = sizesAt + align16(payloadCount * 4);
  const payloads = Array.from({ length: payloadCount }, (_, i) => {
    const size = view.getUint32(sizesAt + i * 4, true);
    const payload = bytes2.subarray(offset, offset + size);
    offset += align16(size);
    return payload;
  });
  return { meta, payloads, byteLength: offset };
}
async function encodeRdxChunks(data, {
  chunkSize = RDX_CHUNK_SIZE,
  progress
} = {}) {
  if (chunkSize <= 0 || chunkSize % TextureLayout.ROW_ELEMENTS !== 0) {
    throw new Error(
      `Chunk size ${chunkSize} is not a positive multiple of ${TextureLayout.ROW_ELEMENTS}`
    );
  }
  const bundles = Object.entries(data.bundles).filter(
    ([, bundle]) => bundle.def.serialize
  );
  const chunkCount = Math.ceil(data.count / chunkSize);
  const chunks = [];
  for (let chunk = 0; chunk < chunkCount; chunk += 1) {
    progress?.(chunk / chunkCount, "encoding");
    const start = chunk * chunkSize;
    const count = Math.min(chunkSize, data.count - start);
    const payloads = [];
    for (const [, bundle] of bundles) {
      for (const channel of Object.values(bundle.channels)) {
        const info = ArrayFormats.info(channel.format);
        payloads.push(
          await Compression.compressTransposed(
            channel.data.subarray(
              start * info.components,
              (start + count) * info.components
            ),
            info.bytes
          )
        );
      }
    }
    chunks.push(encodeContainer(CHUNK_MAGIC, { start, count }, payloads));
  }
  progress?.(1, "encoding");
  const header = {
    version: RDX_VERSION,
    count: data.count,
    chunkSize,
    meta: data.meta,
    bundles: Object.fromEntries(
      bundles.map(([name, bundle]) => [
        name,
        { def: bundle.def, meta: bundle.meta }
      ])
    ),
    chunks: chunks.map((chunk) => chunk.byteLength)
  };
  return { header: encodeContainer(RDX_MAGIC, header, []), chunks };
}
function rdxChunkName(headerName, chunk) {
  const at = headerName.search(/\.rdx($|[?#])/);
  if (at < 0) {
    throw new Error(`${fileName(headerName)} does not end in .rdx`);
  }
  return `${headerName.slice(0, at)}-${chunk}${headerName.slice(at)}`;
}
async function encodeRdxFiles(data, headerName, options = {}) {
  const { header, chunks } = await encodeRdxChunks(data, options);
  const files = {
    [headerName]: header
  };
  chunks.forEach((chunk, i) => files[rdxChunkName(headerName, i)] = chunk);
  return files;
}
async function encodeRdx(data, options = {}) {
  const { header, chunks } = await encodeRdxChunks(data, options);
  const file = new Uint8Array(
    header.byteLength + chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  );
  file.set(header);
  let offset = header.byteLength;
  for (const chunk of chunks) {
    file.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return file;
}
function decodeRdxHeader(bytes2) {
  const { meta, byteLength } = decodeContainer(bytes2, RDX_MAGIC);
  const header = meta;
  if (header.version !== RDX_VERSION) {
    throw new Error(`RDX version ${header.version} is not ${RDX_VERSION}`);
  }
  return { header, byteLength };
}
function rdxData(header) {
  const data = new ArrayData({ count: header.count, meta: header.meta });
  for (const [name, { def, meta }] of Object.entries(header.bundles)) {
    data.addBundle(
      name,
      defineBundle(def.channels, {
        packing: def.packing,
        serialize: def.serialize
      }),
      { meta }
    );
  }
  return data;
}
async function decodeRdxChunk(header, bytes2, into) {
  const { meta, payloads } = decodeContainer(bytes2, CHUNK_MAGIC);
  const { start, count } = meta;
  into.ensureCapacity(start + count);
  let index = 0;
  for (const [name, { def }] of Object.entries(header.bundles)) {
    for (const [label, format] of Object.entries(def.channels)) {
      const info = ArrayFormats.info(format);
      const decoded = await Compression.decompressTransposed(
        payloads[index++],
        info.bytes
      );
      if (decoded.byteLength !== count * info.bytes) {
        throw new Error(
          `Chunk at ${start}: ${name}.${label} holds ${decoded.byteLength} bytes, expected ${count * info.bytes}`
        );
      }
      const channel = into.bundles[name]?.channels[label];
      if (channel?.format !== format) {
        throw new Error(
          `Channel ${name}.${label} missing from the target or of another format`
        );
      }
      channel.data.set(
        new info.array(
          decoded.buffer,
          decoded.byteOffset,
          count * info.components
        ),
        start * info.components
      );
    }
  }
  into.count = Math.max(into.count, start + count);
}
async function decodeRdx(bytes2, { progress } = {}) {
  const { header, byteLength } = decodeRdxHeader(bytes2);
  const data = rdxData(header);
  let offset = byteLength;
  for (const [chunk, size] of header.chunks.entries()) {
    progress?.(chunk / header.chunks.length, "decoding");
    await decodeRdxChunk(header, bytes2.subarray(offset, offset + size), data);
    offset += size;
  }
  progress?.(1, "decoding");
  return data;
}
async function openRdx(readRange) {
  let head = await readRange(0, HEAD_READ_BYTES);
  if (head.byteLength < 16) {
    throw new Error("Not an RDX file");
  }
  const metaLength = new DataView(
    head.buffer,
    head.byteOffset,
    head.byteLength
  ).getUint32(4, true);
  const headerLength = 16 + align16(metaLength);
  if (head.byteLength < headerLength) {
    head = await readRange(0, headerLength);
  }
  const { header, byteLength } = decodeRdxHeader(
    head.subarray(0, headerLength)
  );
  const offsets = [];
  let offset = byteLength;
  for (const size of header.chunks) {
    offsets.push(offset);
    offset += size;
  }
  return {
    header,
    async readChunk(chunk, into) {
      if (!(chunk >= 0 && chunk < offsets.length)) {
        throw new Error(`No chunk ${chunk} (the file has ${offsets.length})`);
      }
      await decodeRdxChunk(
        header,
        await readRange(offsets[chunk], offsets[chunk] + header.chunks[chunk]),
        into
      );
    }
  };
}
async function fetchBytes(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Failed to load ${fileName(url)}: ${response.status}`);
  }
  return {
    status: response.status,
    bytes: new Uint8Array(await response.arrayBuffer())
  };
}
async function loadRdx(url, {
  chunked = false,
  init = {}
} = {}) {
  if (chunked) {
    const { header } = decodeRdxHeader((await fetchBytes(url, init)).bytes);
    return {
      header,
      async readChunk(chunk, into) {
        await decodeRdxChunk(
          header,
          (await fetchBytes(rdxChunkName(url, chunk), init)).bytes,
          into
        );
      }
    };
  }
  let whole;
  return openRdx(async (start, end) => {
    if (!whole) {
      const headers = new Headers(init.headers);
      headers.set("Range", `bytes=${start}-${end - 1}`);
      const { status, bytes: bytes2 } = await fetchBytes(url, { ...init, headers });
      if (status === 206) {
        return bytes2;
      }
      whole = bytes2;
    }
    return whole.subarray(start, end);
  });
}
var RdxFile = class {
  /** The default chunk size, in rows. */
  static CHUNK_SIZE = RDX_CHUNK_SIZE;
  /**
   * Writes a whole file: the header, then every chunk.
   *
   * @param [options.chunkSize=65536] Rows per chunk, a multiple of 4096.
   */
  static encode = encodeRdx;
  static decode = decodeRdx;
  /**
   * Writes the header and the chunks as separate pieces.
   *
   * @param [options.chunkSize=65536] Rows per chunk, a multiple of 4096.
   * @return The header and the chunks.
   */
  static encodeChunks = encodeRdxChunks;
  /**
   * Writes a chunked set of files.
   *
   * @param headerName The header's file name, ending in .rdx.
   * @param [options.chunkSize=65536] Rows per chunk, a multiple of 4096.
   * @return The files by name, chunk 0 of scene.rdx being scene-0.rdx.
   */
  static encodeFiles = encodeRdxFiles;
  /**
   * Names a chunk file, scene-0.rdx for scene.rdx.
   *
   * @param headerName The header's file name, ending in .rdx before any query
   *   or hash.
   */
  static chunkName = rdxChunkName;
  /**
   * Reads the header at the start of a file.
   *
   * @return The header, and its length in bytes, where chunk 0 starts.
   */
  static decodeHeader = decodeRdxHeader;
  /** Makes an empty table for a file's chunks. */
  static makeData = rdxData;
  static decodeChunk = decodeRdxChunk;
  /**
   * Opens a whole file through a range reader, with one read per chunk.
   *
   * @param readRange Reads bytes [start, end), fewer past the end of the file.
   */
  static open = openRdx;
  /**
   * Opens a file over HTTP Range requests.
   *
   * @param url The file's URL, or the header's for a chunked set.
   * @param [options.chunked=false] Whether to read a header file and one file
   *   per chunk.
   */
  static load = loadRdx;
};

// node_modules/fzstd/esm/index.mjs
var ab = ArrayBuffer;
var u8 = Uint8Array;
var u162 = Uint16Array;
var i16 = Int16Array;
var i32 = Int32Array;
var slc = function(v, s, e) {
  if (u8.prototype.slice)
    return u8.prototype.slice.call(v, s, e);
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  var n = new u8(e - s);
  n.set(v.subarray(s, e));
  return n;
};
var fill = function(v, n, s, e) {
  if (u8.prototype.fill)
    return u8.prototype.fill.call(v, n, s, e);
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  for (; s < e; ++s)
    v[s] = n;
  return v;
};
var cpw = function(v, t, s, e) {
  if (u8.prototype.copyWithin)
    return u8.prototype.copyWithin.call(v, t, s, e);
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  while (s < e) {
    v[t++] = v[s++];
  }
};
var ec = [
  "invalid zstd data",
  "window size too large (>2046MB)",
  "invalid block type",
  "FSE accuracy too high",
  "match distance too far back",
  "unexpected EOF"
];
var err = function(ind, msg, nt) {
  var e = new Error(msg || ec[ind]);
  e.code = ind;
  if (Error.captureStackTrace)
    Error.captureStackTrace(e, err);
  if (!nt)
    throw e;
  return e;
};
var rb = function(d, b, n) {
  var i = 0, o = 0;
  for (; i < n; ++i)
    o |= d[b++] << (i << 3);
  return o;
};
var b4 = function(d, b) {
  return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> 0;
};
var rzfh = function(dat, w) {
  var n3 = dat[0] | dat[1] << 8 | dat[2] << 16;
  if (n3 == 3126568 && dat[3] == 253) {
    var flg = dat[4];
    var ss = flg >> 5 & 1, cc = flg >> 2 & 1, df = flg & 3, fcf = flg >> 6;
    if (flg & 8)
      err(0);
    var bt = 6 - ss;
    var db = df == 3 ? 4 : df;
    var di = rb(dat, bt, db);
    bt += db;
    var fsb = fcf ? 1 << fcf : ss;
    var fss = rb(dat, bt, fsb) + (fcf == 1 && 256);
    var ws = fss;
    if (!ss) {
      var wb = 1 << 10 + (dat[5] >> 3);
      ws = wb + (wb >> 3) * (dat[5] & 7);
    }
    if (ws > 2145386496)
      err(1);
    var buf = new u8((w == 1 ? fss || ws : w ? 0 : ws) + 12);
    buf[0] = 1, buf[4] = 4, buf[8] = 8;
    return {
      b: bt + fsb,
      y: 0,
      l: 0,
      d: di,
      w: w && w != 1 ? w : buf.subarray(12),
      e: ws,
      o: new i32(buf.buffer, 0, 3),
      u: fss,
      c: cc,
      m: Math.min(131072, ws)
    };
  } else if ((n3 >> 4 | dat[3] << 20) == 25481893) {
    return b4(dat, 4) + 8;
  }
  err(0);
};
var msb = function(val) {
  var bits = 0;
  for (; 1 << bits <= val; ++bits)
    ;
  return bits - 1;
};
var rfse = function(dat, bt, mal) {
  var tpos = (bt << 3) + 4;
  var al = (dat[bt] & 15) + 5;
  if (al > mal)
    err(3);
  var sz = 1 << al;
  var probs = sz, sym = -1, re = -1, i = -1, ht = sz;
  var buf = new ab(512 + (sz << 2));
  var freq = new i16(buf, 0, 256);
  var dstate = new u162(buf, 0, 256);
  var nstate = new u162(buf, 512, sz);
  var bb1 = 512 + (sz << 1);
  var syms = new u8(buf, bb1, sz);
  var nbits = new u8(buf, bb1 + sz);
  while (sym < 255 && probs > 0) {
    var bits = msb(probs + 1);
    var cbt = tpos >> 3;
    var msk = (1 << bits + 1) - 1;
    var val = (dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (tpos & 7) & msk;
    var msk1fb = (1 << bits) - 1;
    var msv = msk - probs - 1;
    var sval = val & msk1fb;
    if (sval < msv)
      tpos += bits, val = sval;
    else {
      tpos += bits + 1;
      if (val > msk1fb)
        val -= msv;
    }
    freq[++sym] = --val;
    if (val == -1) {
      probs += val;
      syms[--ht] = sym;
    } else
      probs -= val;
    if (!val) {
      do {
        var rbt = tpos >> 3;
        re = (dat[rbt] | dat[rbt + 1] << 8) >> (tpos & 7) & 3;
        tpos += 2;
        sym += re;
      } while (re == 3);
    }
  }
  if (sym > 255 || probs)
    err(0);
  var sympos = 0;
  var sstep = (sz >> 1) + (sz >> 3) + 3;
  var smask = sz - 1;
  for (var s = 0; s <= sym; ++s) {
    var sf = freq[s];
    if (sf < 1) {
      dstate[s] = -sf;
      continue;
    }
    for (i = 0; i < sf; ++i) {
      syms[sympos] = s;
      do {
        sympos = sympos + sstep & smask;
      } while (sympos >= ht);
    }
  }
  if (sympos)
    err(0);
  for (i = 0; i < sz; ++i) {
    var ns = dstate[syms[i]]++;
    var nb = nbits[i] = al - msb(ns);
    nstate[i] = (ns << nb) - sz;
  }
  return [tpos + 7 >> 3, {
    b: al,
    s: syms,
    n: nbits,
    t: nstate
  }];
};
var rhu = function(dat, bt) {
  var i = 0, wc = -1;
  var buf = new u8(292), hb = dat[bt];
  var hw = buf.subarray(0, 256);
  var rc = buf.subarray(256, 268);
  var ri = new u162(buf.buffer, 268);
  if (hb < 128) {
    var _a = rfse(dat, bt + 1, 6), ebt = _a[0], fdt = _a[1];
    bt += hb;
    var epos = ebt << 3;
    var lb = dat[bt];
    if (!lb)
      err(0);
    var st1 = 0, st2 = 0, btr1 = fdt.b, btr2 = btr1;
    var fpos = (++bt << 3) - 8 + msb(lb);
    for (; ; ) {
      fpos -= btr1;
      if (fpos < epos)
        break;
      var cbt = fpos >> 3;
      st1 += (dat[cbt] | dat[cbt + 1] << 8) >> (fpos & 7) & (1 << btr1) - 1;
      hw[++wc] = fdt.s[st1];
      fpos -= btr2;
      if (fpos < epos)
        break;
      cbt = fpos >> 3;
      st2 += (dat[cbt] | dat[cbt + 1] << 8) >> (fpos & 7) & (1 << btr2) - 1;
      hw[++wc] = fdt.s[st2];
      btr1 = fdt.n[st1];
      st1 = fdt.t[st1];
      btr2 = fdt.n[st2];
      st2 = fdt.t[st2];
    }
    if (++wc > 255)
      err(0);
  } else {
    wc = hb - 127;
    for (; i < wc; i += 2) {
      var byte = dat[++bt];
      hw[i] = byte >> 4;
      hw[i + 1] = byte & 15;
    }
    ++bt;
  }
  var wes = 0;
  for (i = 0; i < wc; ++i) {
    var wt = hw[i];
    if (wt > 11)
      err(0);
    wes += wt && 1 << wt - 1;
  }
  var mb = msb(wes) + 1;
  var ts = 1 << mb;
  var rem = ts - wes;
  if (rem & rem - 1)
    err(0);
  hw[wc++] = msb(rem) + 1;
  for (i = 0; i < wc; ++i) {
    var wt = hw[i];
    ++rc[hw[i] = wt && mb + 1 - wt];
  }
  var hbuf = new u8(ts << 1);
  var syms = hbuf.subarray(0, ts), nb = hbuf.subarray(ts);
  ri[mb] = 0;
  for (i = mb; i > 0; --i) {
    var pv = ri[i];
    fill(nb, i, pv, ri[i - 1] = pv + rc[i] * (1 << mb - i));
  }
  if (ri[0] != ts)
    err(0);
  for (i = 0; i < wc; ++i) {
    var bits = hw[i];
    if (bits) {
      var code = ri[bits];
      fill(syms, i, code, ri[bits] = code + (1 << mb - bits));
    }
  }
  return [bt, {
    n: nb,
    b: mb,
    s: syms
  }];
};
var dllt = rfse(/* @__PURE__ */ new u8([
  81,
  16,
  99,
  140,
  49,
  198,
  24,
  99,
  12,
  33,
  196,
  24,
  99,
  102,
  102,
  134,
  70,
  146,
  4
]), 0, 6)[1];
var dmlt = rfse(/* @__PURE__ */ new u8([
  33,
  20,
  196,
  24,
  99,
  140,
  33,
  132,
  16,
  66,
  8,
  33,
  132,
  16,
  66,
  8,
  33,
  68,
  68,
  68,
  68,
  68,
  68,
  68,
  68,
  36,
  9
]), 0, 6)[1];
var doct = rfse(/* @__PURE__ */ new u8([
  32,
  132,
  16,
  66,
  102,
  70,
  68,
  68,
  68,
  68,
  36,
  73,
  2
]), 0, 5)[1];
var b2bl = function(b, s) {
  var len = b.length, bl = new i32(len);
  for (var i = 0; i < len; ++i) {
    bl[i] = s;
    s += 1 << b[i];
  }
  return bl;
};
var llb = /* @__PURE__ */ new u8((/* @__PURE__ */ new i32([
  0,
  0,
  0,
  0,
  16843009,
  50528770,
  134678020,
  202050057,
  269422093
])).buffer, 0, 36);
var llbl = /* @__PURE__ */ b2bl(llb, 0);
var mlb = /* @__PURE__ */ new u8((/* @__PURE__ */ new i32([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  16843009,
  50528770,
  117769220,
  185207048,
  252579084,
  16
])).buffer, 0, 53);
var mlbl = /* @__PURE__ */ b2bl(mlb, 3);
var dhu = function(dat, out, hu) {
  var len = dat.length, ss = out.length, lb = dat[len - 1], msk = (1 << hu.b) - 1, eb = -hu.b;
  if (!lb)
    err(0);
  var st = 0, btr = hu.b, pos = (len << 3) - 8 + msb(lb) - btr, i = -1;
  for (; pos > eb && i < ss; ) {
    var cbt = pos >> 3;
    var val = (dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (pos & 7);
    st = (st << btr | val) & msk;
    out[++i] = hu.s[st];
    pos -= btr = hu.n[st];
  }
  if (pos != eb || i + 1 != ss)
    err(0);
};
var dhu4 = function(dat, out, hu) {
  var bt = 6;
  var ss = out.length, sz1 = ss + 3 >> 2, sz2 = sz1 << 1, sz3 = sz1 + sz2;
  dhu(dat.subarray(bt, bt += dat[0] | dat[1] << 8), out.subarray(0, sz1), hu);
  dhu(dat.subarray(bt, bt += dat[2] | dat[3] << 8), out.subarray(sz1, sz2), hu);
  dhu(dat.subarray(bt, bt += dat[4] | dat[5] << 8), out.subarray(sz2, sz3), hu);
  dhu(dat.subarray(bt), out.subarray(sz3), hu);
};
var rzb = function(dat, st, out) {
  var _a;
  var bt = st.b;
  var b0 = dat[bt], btype = b0 >> 1 & 3;
  st.l = b0 & 1;
  var sz = b0 >> 3 | dat[bt + 1] << 5 | dat[bt + 2] << 13;
  var ebt = (bt += 3) + sz;
  if (btype == 1) {
    if (bt >= dat.length)
      return;
    st.b = bt + 1;
    if (out) {
      fill(out, dat[bt], st.y, st.y += sz);
      return out;
    }
    return fill(new u8(sz), dat[bt]);
  }
  if (ebt > dat.length)
    return;
  if (btype == 0) {
    st.b = ebt;
    if (out) {
      out.set(dat.subarray(bt, ebt), st.y);
      st.y += sz;
      return out;
    }
    return slc(dat, bt, ebt);
  }
  if (btype == 2) {
    var b3 = dat[bt], lbt = b3 & 3, sf = b3 >> 2 & 3;
    var lss = b3 >> 4, lcs = 0, s4 = 0;
    if (lbt < 2) {
      if (sf & 1)
        lss |= dat[++bt] << 4 | (sf & 2 && dat[++bt] << 12);
      else
        lss = b3 >> 3;
    } else {
      s4 = sf;
      if (sf < 2)
        lss |= (dat[++bt] & 63) << 4, lcs = dat[bt] >> 6 | dat[++bt] << 2;
      else if (sf == 2)
        lss |= dat[++bt] << 4 | (dat[++bt] & 3) << 12, lcs = dat[bt] >> 2 | dat[++bt] << 6;
      else
        lss |= dat[++bt] << 4 | (dat[++bt] & 63) << 12, lcs = dat[bt] >> 6 | dat[++bt] << 2 | dat[++bt] << 10;
    }
    ++bt;
    var buf = out ? out.subarray(st.y, st.y + st.m) : new u8(st.m);
    var spl = buf.length - lss;
    if (lbt == 0)
      buf.set(dat.subarray(bt, bt += lss), spl);
    else if (lbt == 1)
      fill(buf, dat[bt++], spl);
    else {
      var hu = st.h;
      if (lbt == 2) {
        var hud = rhu(dat, bt);
        lcs += bt - (bt = hud[0]);
        st.h = hu = hud[1];
      } else if (!hu)
        err(0);
      (s4 ? dhu4 : dhu)(dat.subarray(bt, bt += lcs), buf.subarray(spl), hu);
    }
    var ns = dat[bt++];
    if (ns) {
      if (ns == 255)
        ns = (dat[bt++] | dat[bt++] << 8) + 32512;
      else if (ns > 127)
        ns = ns - 128 << 8 | dat[bt++];
      var scm = dat[bt++];
      if (scm & 3)
        err(0);
      var dts = [dmlt, doct, dllt];
      for (var i = 2; i > -1; --i) {
        var md = scm >> (i << 1) + 2 & 3;
        if (md == 1) {
          var rbuf = new u8([0, 0, dat[bt++]]);
          dts[i] = {
            s: rbuf.subarray(2, 3),
            n: rbuf.subarray(0, 1),
            t: new u162(rbuf.buffer, 0, 1),
            b: 0
          };
        } else if (md == 2) {
          _a = rfse(dat, bt, 9 - (i & 1)), bt = _a[0], dts[i] = _a[1];
        } else if (md == 3) {
          if (!st.t)
            err(0);
          dts[i] = st.t[i];
        }
      }
      var _b = st.t = dts, mlt = _b[0], oct = _b[1], llt = _b[2];
      var lb = dat[ebt - 1];
      if (!lb)
        err(0);
      var spos = (ebt << 3) - 8 + msb(lb) - llt.b, cbt = spos >> 3, oubt = 0;
      var lst = (dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << llt.b) - 1;
      cbt = (spos -= oct.b) >> 3;
      var ost = (dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << oct.b) - 1;
      cbt = (spos -= mlt.b) >> 3;
      var mst = (dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << mlt.b) - 1;
      for (++ns; --ns; ) {
        var llc = llt.s[lst];
        var lbtr = llt.n[lst];
        var mlc = mlt.s[mst];
        var mbtr = mlt.n[mst];
        var ofc = oct.s[ost];
        var obtr = oct.n[ost];
        cbt = (spos -= ofc) >> 3;
        var ofp = 1 << ofc;
        var off = ofp + ((dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16 | dat[cbt + 3] << 24) >>> (spos & 7) & ofp - 1);
        cbt = (spos -= mlb[mlc]) >> 3;
        var ml = mlbl[mlc] + ((dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (spos & 7) & (1 << mlb[mlc]) - 1);
        cbt = (spos -= llb[llc]) >> 3;
        var ll = llbl[llc] + ((dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (spos & 7) & (1 << llb[llc]) - 1);
        cbt = (spos -= lbtr) >> 3;
        lst = llt.t[lst] + ((dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << lbtr) - 1);
        cbt = (spos -= mbtr) >> 3;
        mst = mlt.t[mst] + ((dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << mbtr) - 1);
        cbt = (spos -= obtr) >> 3;
        ost = oct.t[ost] + ((dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << obtr) - 1);
        if (off > 3) {
          st.o[2] = st.o[1];
          st.o[1] = st.o[0];
          st.o[0] = off -= 3;
        } else {
          var idx = off - (ll != 0);
          if (idx) {
            off = idx == 3 ? st.o[0] - 1 : st.o[idx];
            if (idx > 1)
              st.o[2] = st.o[1];
            st.o[1] = st.o[0];
            st.o[0] = off;
          } else
            off = st.o[0];
        }
        for (var i = 0; i < ll; ++i) {
          buf[oubt + i] = buf[spl + i];
        }
        oubt += ll, spl += ll;
        var stin = oubt - off;
        if (stin < 0) {
          var len = -stin;
          var bs = st.e + stin;
          if (len > ml)
            len = ml;
          for (var i = 0; i < len; ++i) {
            buf[oubt + i] = st.w[bs + i];
          }
          oubt += len, ml -= len, stin = 0;
        }
        for (var i = 0; i < ml; ++i) {
          buf[oubt + i] = buf[stin + i];
        }
        oubt += ml;
      }
      if (oubt != spl) {
        while (spl < buf.length) {
          buf[oubt++] = buf[spl++];
        }
      } else
        oubt = buf.length;
      if (out)
        st.y += oubt;
      else
        buf = slc(buf, 0, oubt);
    } else if (out) {
      st.y += lss;
      if (spl) {
        for (var i = 0; i < lss; ++i) {
          buf[i] = buf[spl + i];
        }
      }
    } else if (spl)
      buf = slc(buf, spl);
    st.b = ebt;
    return buf;
  }
  err(2);
};
var cct = function(bufs, ol) {
  if (bufs.length == 1)
    return bufs[0];
  var buf = new u8(ol);
  for (var i = 0, b = 0; i < bufs.length; ++i) {
    var chk = bufs[i];
    buf.set(chk, b);
    b += chk.length;
  }
  return buf;
};
function decompress2(dat, buf) {
  var bufs = [], nb = +!buf;
  var bt = 0, ol = 0;
  for (; dat.length; ) {
    var st = rzfh(dat, nb || buf);
    if (typeof st == "object") {
      if (nb) {
        buf = null;
        if (st.w.length == st.u) {
          bufs.push(buf = st.w);
          ol += st.u;
        }
      } else {
        bufs.push(buf);
        st.e = 0;
      }
      for (; !st.l; ) {
        var blk = rzb(dat, st, buf);
        if (!blk)
          err(5);
        if (buf)
          st.e = st.y;
        else {
          bufs.push(blk);
          ol += blk.length;
          cpw(st.w, 0, blk.length);
          st.w.set(blk, st.w.length - blk.length);
        }
      }
      bt = st.b + st.c * 4;
    } else
      bt = st;
    dat = dat.subarray(bt);
  }
  return cct(bufs, ol);
}

// src/core/zstd.ts
var LEVEL = 12;
var zlib;
function nodeZstd() {
  if (zlib === void 0) {
    const process = globalThis.process;
    const found = process?.getBuiltinModule?.("node:zlib");
    zlib = found?.zstdCompressSync && found.zstdDecompressSync ? found : null;
  }
  return zlib;
}
var streamSupport = {};
function streams(kind) {
  if (streamSupport[kind] === void 0) {
    try {
      void (kind === "compress" ? new CompressionStream("zstd") : new DecompressionStream("zstd"));
      streamSupport[kind] = true;
    } catch {
      streamSupport[kind] = false;
    }
  }
  return streamSupport[kind];
}
function own(bytes2) {
  return bytes2.byteOffset === 0 && bytes2.byteLength === bytes2.buffer.byteLength && bytes2.buffer instanceof ArrayBuffer ? new Uint8Array(bytes2.buffer) : new Uint8Array(bytes2);
}
var Zstd = class {
  /**
   * Decodes one or more frames.
   *
   * @param size The decoded size in bytes, which must match.
   * @param [options.native=true] Whether to try the platform's zstd before
   *   fzstd.
   */
  static async decompress(bytes2, size, { native = true } = {}) {
    const zstd = native ? nodeZstd() : null;
    let out;
    try {
      out = zstd ? zstd.zstdDecompressSync(bytes2) : native && streams("decompress") ? await pipe(
        new Uint8Array(bytes2),
        new DecompressionStream("zstd")
      ) : decompress2(bytes2);
    } catch (error) {
      throw new Error(
        `Invalid zstd stream: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      );
    }
    if (out.byteLength !== size) {
      throw new Error(
        `zstd stream decoded to ${out.byteLength} bytes, not ${size}`
      );
    }
    return own(out);
  }
  /**
   * Encodes bytes as one frame.
   *
   * @param [options.native=true] Whether to try the platform's zstd before
   *   Radix's encoder.
   * @param [options.level=12] Node's zstd level, from 1 to 22.
   */
  static async compress(bytes2, { native = true, level = LEVEL } = {}) {
    const zstd = native ? nodeZstd() : null;
    if (zstd) {
      return own(
        zstd.zstdCompressSync(bytes2, {
          params: { [zstd.constants.ZSTD_c_compressionLevel]: level }
        })
      );
    }
    if (native && streams("compress")) {
      return pipe(
        new Uint8Array(bytes2),
        new CompressionStream("zstd")
      );
    }
    return encodeFrame(bytes2);
  }
};
var BLOCK = 1 << 17;
var MAX_BITS = 11;
var WEIGHT_LOG = 6;
var MIN_HUFFMAN = 64;
var BitWriter = class {
  bytes;
  pos;
  acc = 0;
  n = 0;
  constructor(bytes2, pos = 0) {
    this.bytes = bytes2;
    this.pos = pos;
  }
  // nbits <= 24
  add(value, nbits) {
    this.acc |= value << this.n;
    this.n += nbits;
    while (this.n >= 8) {
      this.bytes[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.n -= 8;
    }
  }
  flush() {
    if (this.n > 0) {
      this.bytes[this.pos++] = this.acc & 255;
    }
    this.acc = 0;
    this.n = 0;
    return this.pos;
  }
  close() {
    this.add(1, 1);
    return this.flush();
  }
};
function huffmanLengths(counts, lengths) {
  lengths.fill(0);
  const syms = [];
  for (let s = 0; s < 256; s += 1) {
    if (counts[s] > 0) {
      syms.push(s);
    }
  }
  syms.sort((a, b) => counts[a] - counts[b] || a - b);
  const n = syms.length;
  const weight = new Float64Array(2 * n - 1);
  const parent = new Int32Array(2 * n - 1);
  const depth = new Uint8Array(2 * n - 1);
  for (let i = 0; i < n; i += 1) {
    weight[i] = counts[syms[i]];
  }
  let leaf = 0;
  let inner = n;
  const pick = (next) => leaf < n && (inner >= next || weight[leaf] <= weight[inner]) ? leaf++ : inner++;
  for (let next = n; next < 2 * n - 1; next += 1) {
    const a = pick(next);
    const b = pick(next);
    weight[next] = weight[a] + weight[b];
    parent[a] = next;
    parent[b] = next;
  }
  const lengthCount = new Uint32Array(257);
  let longest = 0;
  for (let i = 2 * n - 3; i >= 0; i -= 1) {
    depth[i] = depth[parent[i]] + 1;
    if (i < n) {
      lengthCount[depth[i]] += 1;
      longest = Math.max(longest, depth[i]);
    }
  }
  for (let i = longest; i > MAX_BITS; i -= 1) {
    while (lengthCount[i] > 0) {
      let j = i - 2;
      while (lengthCount[j] === 0) {
        j -= 1;
      }
      lengthCount[i] -= 2;
      lengthCount[i - 1] += 1;
      lengthCount[j + 1] += 2;
      lengthCount[j] -= 1;
    }
  }
  let at = n - 1;
  let max11 = 0;
  for (let len = 1; len <= Math.min(longest, MAX_BITS); len += 1) {
    for (let k = 0; k < lengthCount[len]; k += 1) {
      lengths[syms[at--]] = len;
      max11 = len;
    }
  }
  return max11;
}
function huffmanCodes(lengths, maxBits, codes) {
  let slot = 0;
  for (let len = maxBits; len >= 1; len -= 1) {
    const span2 = 1 << maxBits - len;
    for (let s = 0; s < 256; s += 1) {
      if (lengths[s] === len) {
        codes[s] = slot >> maxBits - len;
        slot += span2;
      }
    }
  }
}
var highBit = (v) => 31 - Math.clz32(v);
function fseWeights(weights, count, out, at) {
  const size = 1 << WEIGHT_LOG;
  const freq = new Uint32Array(MAX_BITS + 1);
  for (let i = 0; i < count; i += 1) {
    freq[weights[i]] += 1;
  }
  let maxSym = 0;
  let distinct = 0;
  for (let s = 0; s <= MAX_BITS; s += 1) {
    if (freq[s] > 0) {
      maxSym = s;
      distinct += 1;
    }
  }
  if (distinct < 2 || count <= 2) {
    return void 0;
  }
  const norm = new Int32Array(maxSym + 1);
  let sum = 0;
  for (let s = 0; s <= maxSym; s += 1) {
    if (freq[s] > 0) {
      norm[s] = Math.max(1, Math.floor(freq[s] * size / count));
      sum += norm[s];
    }
  }
  while (sum !== size) {
    let pickS = -1;
    for (let s = 0; s <= maxSym; s += 1) {
      if (sum > size ? norm[s] > 1 && (pickS < 0 || norm[s] > norm[pickS]) : freq[s] > 0 && (pickS < 0 || freq[s] > freq[pickS])) {
        pickS = s;
      }
    }
    norm[pickS] += sum > size ? -1 : 1;
    sum += sum > size ? -1 : 1;
  }
  const scratch5 = new Uint8Array(256);
  const header = new BitWriter(scratch5);
  header.add(WEIGHT_LOG - 5, 4);
  let remaining = size + 1;
  let threshold = size;
  let nbBits = WEIGHT_LOG + 1;
  let previousIs0 = false;
  for (let s = 0; s <= maxSym && remaining > 1; ) {
    if (previousIs0) {
      let start = s;
      while (norm[s] === 0) {
        s += 1;
      }
      while (s >= start + 3) {
        start += 3;
        header.add(3, 2);
      }
      header.add(s - start, 2);
    }
    let value = norm[s++];
    const max11 = 2 * threshold - 1 - remaining;
    remaining -= value;
    value += 1;
    if (value >= threshold) {
      value += max11;
    }
    header.add(value, value < max11 ? nbBits - 1 : nbBits);
    previousIs0 = value === 1;
    while (remaining < threshold) {
      nbBits -= 1;
      threshold >>= 1;
    }
  }
  let end = header.flush();
  const spread = new Uint8Array(size);
  let pos = 0;
  for (let s = 0; s <= maxSym; s += 1) {
    for (let i = 0; i < norm[s]; i += 1) {
      spread[pos] = s;
      pos = pos + (size >> 1) + (size >> 3) + 3 & size - 1;
    }
  }
  const cumul = new Int32Array(maxSym + 2);
  for (let s = 0; s <= maxSym; s += 1) {
    cumul[s + 1] = cumul[s] + norm[s];
  }
  const stateTable = new Uint16Array(size);
  for (let u = 0; u < size; u += 1) {
    stateTable[cumul[spread[u]]++] = size + u;
  }
  const deltaNbBits = new Int32Array(maxSym + 1);
  const deltaFind = new Int32Array(maxSym + 1);
  let total = 0;
  for (let s = 0; s <= maxSym; s += 1) {
    if (norm[s] === 1) {
      deltaNbBits[s] = (WEIGHT_LOG << 16) - size;
      deltaFind[s] = total - 1;
      total += 1;
    } else if (norm[s] > 1) {
      const maxBitsOut = WEIGHT_LOG - highBit(norm[s] - 1);
      deltaNbBits[s] = (maxBitsOut << 16) - (norm[s] << maxBitsOut);
      deltaFind[s] = total - norm[s];
      total += norm[s];
    }
  }
  const stream = new BitWriter(scratch5, end);
  const states = [0, 0];
  const started = [false, false];
  for (let k = count - 1; k >= 0; k -= 1) {
    const s = weights[k];
    const which = k & 1;
    if (!started[which]) {
      const nbOut = deltaNbBits[s] + (1 << 15) >> 16;
      const value = (nbOut << 16) - deltaNbBits[s];
      states[which] = stateTable[(value >> nbOut) + deltaFind[s]];
      started[which] = true;
    } else {
      const value = states[which];
      const nbOut = value + deltaNbBits[s] >> 16;
      stream.add(value & (1 << nbOut) - 1, nbOut);
      states[which] = stateTable[(value >> nbOut) + deltaFind[s]];
    }
  }
  stream.add(states[1] & size - 1, WEIGHT_LOG);
  stream.add(states[0] & size - 1, WEIGHT_LOG);
  end = stream.close();
  if (end > 127) {
    return void 0;
  }
  out.set(scratch5.subarray(0, end), at);
  return end;
}
function treeDescription(lengths, maxBits, out, at) {
  let last = 255;
  while (lengths[last] === 0) {
    last -= 1;
  }
  const weights = new Uint8Array(256);
  for (let s = 0; s < last; s += 1) {
    weights[s] = lengths[s] ? maxBits + 1 - lengths[s] : 0;
  }
  const fse = new Uint8Array(128);
  const fseSize = fseWeights(weights, last, fse, 0);
  const directSize = last <= 128 ? 1 + (last + 1 >> 1) : Infinity;
  if (fseSize !== void 0 && fseSize + 1 < directSize) {
    out[at] = fseSize;
    out.set(fse.subarray(0, fseSize), at + 1);
    return fseSize + 1;
  }
  if (directSize === Infinity) {
    return void 0;
  }
  out[at] = 127 + last;
  for (let s = 0; s < last; s += 2) {
    out[at + 1 + (s >> 1)] = weights[s] << 4 | (s + 1 < last ? weights[s + 1] : 0);
  }
  return directSize;
}
function writeLE(out, at, value, bytes2) {
  for (let i = 0; i < bytes2; i += 1) {
    out[at + i] = value % 256;
    value = Math.floor(value / 256);
  }
}
function encodeFrame(src) {
  const blocks = Math.max(1, Math.ceil(src.byteLength / BLOCK));
  const out = new Uint8Array(14 + src.byteLength + blocks * 3);
  writeLE(out, 0, 4247762216, 4);
  const wide = src.byteLength >= 2 ** 32;
  out[4] = (wide ? 3 : 2) << 6;
  out[5] = 17 - 10 << 3;
  writeLE(out, 6, src.byteLength, wide ? 8 : 4);
  let at = wide ? 14 : 10;
  const counts = new Uint32Array(256);
  const lengths = new Uint8Array(256);
  const codes = new Uint16Array(256);
  const prevLengths = new Uint8Array(256);
  const prevCodes = new Uint16Array(256);
  let hasPrev = false;
  const block = new Uint8Array(2 * BLOCK);
  for (let b = 0; b < blocks; b += 1) {
    const start = b * BLOCK;
    const n = Math.min(BLOCK, src.byteLength - start);
    const last = b === blocks - 1 ? 1 : 0;
    const lit = src.subarray(start, start + n);
    counts.fill(0);
    for (let i = 0; i < n; i += 1) {
      counts[lit[i]] += 1;
    }
    if (n > 0 && counts[lit[0]] === n) {
      writeLE(out, at, last | 1 << 1 | n << 3, 3);
      out[at + 3] = lit[0];
      at += 4;
      continue;
    }
    const [size, fresh2] = n >= MIN_HUFFMAN ? compressBlock(
      lit,
      counts,
      lengths,
      codes,
      prevLengths,
      prevCodes,
      hasPrev,
      block
    ) : [0, false];
    if (size > 0 && size < n) {
      writeLE(out, at, last | 2 << 1 | size << 3, 3);
      out.set(block.subarray(0, size), at + 3);
      at += 3 + size;
      if (fresh2) {
        prevLengths.set(lengths);
        prevCodes.set(codes);
      }
      hasPrev = true;
    } else {
      writeLE(out, at, last | n << 3, 3);
      out.set(lit, at + 3);
      at += 3 + n;
    }
  }
  return out.slice(0, at);
}
function compressBlock(lit, counts, lengths, codes, prevLengths, prevCodes, hasPrev, block) {
  const n = lit.byteLength;
  const maxBits = huffmanLengths(counts, lengths);
  const tree = new Uint8Array(256);
  const treeSize = treeDescription(lengths, maxBits, tree, 0);
  let newBits = 0;
  let prevBits = hasPrev ? 0 : Infinity;
  for (let s = 0; s < 256; s += 1) {
    if (counts[s] > 0) {
      newBits += counts[s] * lengths[s];
      prevBits += prevLengths[s] > 0 ? counts[s] * prevLengths[s] : Infinity;
    }
  }
  const newCost = treeSize === void 0 ? Infinity : newBits + treeSize * 8;
  if (newCost === Infinity && prevBits === Infinity) {
    return [0, false];
  }
  const treeless = prevBits <= newCost;
  if (!treeless) {
    huffmanCodes(lengths, maxBits, codes);
  }
  const useLengths = treeless ? prevLengths : lengths;
  const useCodes = treeless ? prevCodes : codes;
  const headerMax = 5;
  let at = headerMax;
  if (!treeless) {
    block.set(tree.subarray(0, treeSize), at);
    at += treeSize;
  }
  const jump = at;
  at += 6;
  const segment = Math.ceil(n / 4);
  const sizes = [0, 0, 0];
  for (let k = 0; k < 4; k += 1) {
    const from = Math.min(n, k * segment);
    const to = Math.min(n, from + segment);
    const writer = new BitWriter(block, at);
    for (let i = to - 1; i >= from; i -= 1) {
      const s = lit[i];
      writer.add(useCodes[s], useLengths[s]);
    }
    const end = writer.close();
    if (k < 3) {
      sizes[k] = end - at;
    }
    at = end;
    if (at > BLOCK) {
      return [0, false];
    }
  }
  writeLE(block, jump, sizes[0], 2);
  writeLE(block, jump + 2, sizes[1], 2);
  writeLE(block, jump + 4, sizes[2], 2);
  const compressed = at - headerMax;
  const format = Math.max(n, compressed) <= 1023 ? 1 : Math.max(n, compressed) <= 16383 ? 2 : 3;
  const headerSize = format + 2;
  const type = treeless ? 3 : 2;
  const header = type + (format << 2) + n * 16 + compressed * 2 ** (format === 1 ? 14 : format === 2 ? 18 : 22);
  const begin = headerMax - headerSize;
  writeLE(block, begin, header, headerSize);
  block[at] = 0;
  at += 1;
  block.copyWithin(0, begin, at);
  return [at - begin, !treeless];
}

// src/core/spz.ts
var SPZ_MAGIC = 1347635022;
var GZIP_LATEST = 4;
var NGSP_VERSION = 4;
var FLAG_ANTIALIASED = 1;
var FLAG_EXTENSIONS = 2;
var RECORD_SAFE_ORBIT = 2914910210;
var RECORD_COORDINATE_SYSTEM = 2914910211;
var COLOR_SCALE = SH_C0 / 0.15;
var SH_VECTORS = { 0: 0, 1: 3, 2: 8, 3: 15, 4: 24 };
var le32 = (bytes2, at) => (bytes2[at] | bytes2[at + 1] << 8 | bytes2[at + 2] << 16 | bytes2[at + 3] << 24) >>> 0;
function parseRecords(bytes2) {
  const records = [];
  let at = 0;
  while (at + 8 <= bytes2.byteLength) {
    const type = le32(bytes2, at);
    const length5 = le32(bytes2, at + 4);
    if (at + 8 + length5 > bytes2.byteLength) {
      throw new Error(
        `SPZ extension record 0x${type.toString(16)} runs past its end`
      );
    }
    records.push({ type, data: bytes2.subarray(at + 8, at + 8 + length5) });
    at += 8 + length5;
  }
  return records;
}
function checkHeader(version, shDegree2, latest) {
  if (version < 1 || version > latest || !(shDegree2 in SH_VECTORS)) {
    throw new Error(
      `Unsupported SPZ version ${version} or SH degree ${shDegree2}`
    );
  }
}
async function unpackGzip(r, sh) {
  const head = await r.read(16);
  if (le32(head, 0) !== SPZ_MAGIC) {
    throw new Error("Invalid SPZ file");
  }
  const version = le32(head, 4);
  const count = le32(head, 8);
  const [shDegree2, fractionalBits, flags] = [head[12], head[13], head[14]];
  checkHeader(version, shDegree2, GZIP_LATEST);
  const shBytes = count * SH_VECTORS[shDegree2] * 3;
  const out = {
    container: "gzip",
    version,
    count,
    shDegree: shDegree2,
    fractionalBits,
    flags,
    centers: await r.read(count * (version === 1 ? 6 : 9)),
    alphas: await r.read(count),
    colors: await r.read(count * 3),
    scales: await r.read(count * 3),
    rotations: await r.read(count * (version >= 3 ? 4 : 3)),
    extensions: []
  };
  if (sh && shBytes > 0) {
    out.sh = await r.read(shBytes);
  } else {
    await r.skip(shBytes);
  }
  const rest = await r.rest();
  if (flags & FLAG_EXTENSIONS) {
    out.extensions = parseRecords(rest);
  }
  return out;
}
async function unpackNgsp(r, sh) {
  const head = await r.read(32);
  const version = le32(head, 4);
  const count = le32(head, 8);
  const [shDegree2, fractionalBits, flags, numStreams] = [
    head[12],
    head[13],
    head[14],
    head[15]
  ];
  const tocByteOffset = le32(head, 16);
  if (version !== NGSP_VERSION) {
    throw new Error(`Unsupported SPZ version ${version} in the NGSP container`);
  }
  checkHeader(version, shDegree2, NGSP_VERSION);
  if (count > 2147483647) {
    throw new Error(`Invalid SPZ point count ${count}`);
  }
  if (tocByteOffset < 32) {
    throw new Error("SPZ 4 table of contents inside the header");
  }
  const records = await r.read(tocByteOffset - 32);
  const sizes = [9, 1, 3, 3, 4, SH_VECTORS[shDegree2] * 3].map(
    (bytes2) => count * bytes2
  );
  const present = sizes.flatMap((size, i) => size > 0 ? [i] : []);
  if (numStreams !== present.length) {
    throw new Error(
      `SPZ 4 file with ${numStreams} streams, ${present.length} expected`
    );
  }
  const toc = await r.read(numStreams * 16);
  const compressed = [];
  let total = tocByteOffset + toc.byteLength;
  for (let k = 0; k < numStreams; k += 1) {
    const [low, high, sizeLow, sizeHigh] = [0, 4, 8, 12].map(
      (at) => le32(toc, k * 16 + at)
    );
    if (high >= 1 << 21 || sizeHigh !== 0 || sizeLow !== sizes[present[k]]) {
      throw new Error(`SPZ 4 stream ${k} sizes don't match its header`);
    }
    compressed.push(high * 2 ** 32 + low);
    total += compressed[k];
  }
  if (count * 9 > total * 1024) {
    throw new Error(`Invalid SPZ point count ${count} for ${total} bytes`);
  }
  const columns = sizes.map(() => new Uint8Array(0));
  let complete = true;
  for (let k = 0; k < numStreams; k += 1) {
    if (present[k] === 5 && !sh) {
      r.cancel();
      complete = false;
      break;
    }
    columns[present[k]] = await Zstd.decompress(
      await r.read(compressed[k]),
      sizes[present[k]]
    );
  }
  if (complete && !await r.atEnd()) {
    throw new Error("SPZ 4 file has bytes after its last stream");
  }
  return {
    container: "ngsp",
    version,
    count,
    shDegree: shDegree2,
    fractionalBits,
    flags,
    centers: columns[0],
    alphas: columns[1],
    colors: columns[2],
    scales: columns[3],
    rotations: columns[4],
    sh: sh && columns[5].byteLength > 0 ? columns[5] : void 0,
    extensions: flags & FLAG_EXTENSIONS ? parseRecords(records) : []
  };
}
async function unpackSpz(input, { sh = true } = {}) {
  const raw = new ByteReader(input, "SPZ file");
  const head = await raw.peek(4);
  if (head.byteLength === 4 && le32(head, 0) === SPZ_MAGIC) {
    return unpackNgsp(raw, sh);
  }
  if (head[0] !== 31 || head[1] !== 139) {
    raw.cancel();
    throw new Error("Invalid SPZ file");
  }
  return unpackGzip(
    new ByteReader(
      raw.stream().pipeThrough(new DecompressionStream("gzip")),
      "SPZ file"
    ),
    sh
  );
}
async function readSpz(input, {
  progress,
  sh: shTarget,
  coordinateSystem,
  ...target
} = {}) {
  const u = await unpackSpz(input, { sh: shTarget !== false });
  const { version, count, shDegree: shDegree2 } = u;
  const meta = {
    format: "spz",
    version,
    container: u.container,
    flags: u.flags,
    antialiased: (u.flags & FLAG_ANTIALIASED) !== 0
  };
  let stored = "RUB";
  const skipped = [];
  for (const { type, data: bytes2 } of u.extensions) {
    const view = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
    if (type === RECORD_SAFE_ORBIT && bytes2.byteLength >= 12) {
      meta.safeOrbitCamera = {
        elevationMin: view.getFloat32(0, true),
        elevationMax: view.getFloat32(4, true),
        radiusMin: view.getFloat32(8, true)
      };
    } else if (type === RECORD_COORDINATE_SYSTEM && bytes2.byteLength >= 4) {
      const code = view.getUint32(0, true);
      if (code > Axes.SYSTEMS.length) {
        throw new Error(`Unknown SPZ coordinate system ${code}`);
      }
      stored = code === 0 ? "RUB" : Axes.SYSTEMS[code - 1];
    } else {
      skipped.push(type);
    }
  }
  if (skipped.length > 0) {
    meta.skippedExtensions = skipped;
  }
  meta.coordinateSystem = coordinateSystem ?? stored;
  const convert = coordinateSystem && coordinateSystem !== stored ? Axes.converter(stored, coordinateSystem) : void 0;
  const data = new ArrayData({ count, meta });
  const encode = Splats.encoder(Splats.add(data, target));
  const encodeSh = Sh.prepare(data, shDegree2, shTarget);
  const shValues = SH_VECTORS[shDegree2] * 3;
  const coeffs = new Float32Array(Sh.VALUES);
  const { centers, alphas, colors, scales, rotations, sh } = u;
  const centerView = new DataView(
    centers.buffer,
    centers.byteOffset,
    centers.byteLength
  );
  const rotationView = new DataView(
    rotations.buffer,
    rotations.byteOffset,
    rotations.byteLength
  );
  const fixed = 1 / (1 << u.fractionalBits);
  const int24 = (at) => (centers[at] | centers[at + 1] << 8 | centers[at + 2] << 16) << 8 >> 8;
  const s = Splats.makeExtSplat();
  const color = (byte) => (byte / 255 - 0.5) * COLOR_SCALE + 0.5;
  const scale = (byte) => Math.exp(byte / 16 - 10);
  const tick = counter(progress, count, "decoding");
  for (let i = 0; i < count; i += 1) {
    tick(i);
    if (version === 1) {
      s.center.x = Encoding.decodeHalf(centerView.getUint16(i * 6, true));
      s.center.y = Encoding.decodeHalf(centerView.getUint16(i * 6 + 2, true));
      s.center.z = Encoding.decodeHalf(centerView.getUint16(i * 6 + 4, true));
    } else {
      s.center.x = int24(i * 9) * fixed;
      s.center.y = int24(i * 9 + 3) * fixed;
      s.center.z = int24(i * 9 + 6) * fixed;
    }
    s.opacity = alphas[i] / 255;
    s.rgb.r = color(colors[i * 3]);
    s.rgb.g = color(colors[i * 3 + 1]);
    s.rgb.b = color(colors[i * 3 + 2]);
    s.scales.x = scale(scales[i * 3]);
    s.scales.y = scale(scales[i * 3 + 1]);
    s.scales.z = scale(scales[i * 3 + 2]);
    if (version >= 3) {
      decodeSmallestThree(rotationView.getUint32(i * 4, true), s.quaternion);
    } else {
      const x = rotations[i * 3] / 127.5 - 1;
      const y = rotations[i * 3 + 1] / 127.5 - 1;
      const z = rotations[i * 3 + 2] / 127.5 - 1;
      s.quaternion.x = x;
      s.quaternion.y = y;
      s.quaternion.z = z;
      s.quaternion.w = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z));
    }
    encode(i, convert ? convert.splat(s) : s);
    if (encodeSh && sh) {
      for (let v = 0; v < shValues; v += 1) {
        coeffs[v] = (sh[i * shValues + v] - 128) / 128;
      }
      encodeSh(i, convert ? convert.sh(coeffs, shDegree2) : coeffs);
    }
  }
  return { splats: data };
}
function record(type, payload) {
  const out = new Uint8Array(8 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, type, true);
  view.setUint32(4, payload.byteLength, true);
  out.set(payload, 8);
  return out;
}
var concat = (parts) => {
  const out = new Uint8Array(
    parts.reduce((sum, part) => sum + part.byteLength, 0)
  );
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
};
async function writeSpz(data, {
  version = 3,
  fractionalBits = 12,
  antialiased = true,
  sh = true,
  coordinateSystem,
  zstdLevel,
  progress
} = {}) {
  if (version !== 2 && version !== 3 && version !== 4) {
    throw new Error(
      `SPZ version ${String(version)} cannot be written (2, 3 or 4)`
    );
  }
  const decode = Splats.decoder(Splats.get(data).bundle);
  const found = sh ? Sh.find(data.bundles) : void 0;
  const decodeSh = found && Sh.decoder(data, found);
  const shValues = found ? SH_VECTORS[found.degree] * 3 : 0;
  const coeffs = new Float32Array(Sh.VALUES);
  const count = data.count;
  const rotationBytes = version === 2 ? 3 : 4;
  const alphas = 16 + count * 9;
  const colors = alphas + count;
  const scales = colors + count * 3;
  const rotations = scales + count * 3;
  const shStart = rotations + count * rotationBytes;
  const size = shStart + count * shValues;
  const bytes2 = new Uint8Array(size);
  const view = new DataView(bytes2.buffer);
  const flags = antialiased ? FLAG_ANTIALIASED : 0;
  view.setUint32(0, SPZ_MAGIC, true);
  view.setUint32(4, version, true);
  view.setUint32(8, count, true);
  view.setUint8(12, found?.degree ?? 0);
  view.setUint8(13, fractionalBits);
  view.setUint8(14, flags);
  const fixed = 1 << fractionalBits;
  const byte = (value) => Math.round(Math.max(0, Math.min(255, value)));
  const colorByte = (value) => byte(((value - 0.5) / COLOR_SCALE + 0.5) * 255);
  const scaleByte = (value) => byte((Math.log(Math.max(value, Number.MIN_VALUE)) + 10) * 16);
  const putCenter = (at, value) => {
    const code = Math.max(
      -8388607,
      Math.min(8388607, Math.round(value * fixed))
    );
    bytes2[at] = code & 255;
    bytes2[at + 1] = code >> 8 & 255;
    bytes2[at + 2] = code >> 16 & 255;
  };
  const s = Splats.makeExtSplat();
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const tick = counter(span(progress, 0, 0.8), count, "encoding");
  for (let i = 0; i < count; i += 1) {
    tick(i);
    decode(i, s);
    putCenter(16 + i * 9, s.center.x);
    putCenter(16 + i * 9 + 3, s.center.y);
    putCenter(16 + i * 9 + 6, s.center.z);
    bytes2[colors + i * 3] = colorByte(s.rgb.r);
    bytes2[colors + i * 3 + 1] = colorByte(s.rgb.g);
    bytes2[colors + i * 3 + 2] = colorByte(s.rgb.b);
    bytes2[scales + i * 3] = scaleByte(s.scales.x);
    bytes2[scales + i * 3 + 1] = scaleByte(s.scales.y);
    bytes2[scales + i * 3 + 2] = scaleByte(s.scales.z);
    bytes2[alphas + i] = byte(s.opacity * 255);
    if (version === 2) {
      SplatMath.normalizeQuat(s.quaternion, q);
      const sign2 = q.w < 0 ? -1 : 1;
      bytes2[rotations + i * 3] = byte((q.x * sign2 + 1) * 127.5);
      bytes2[rotations + i * 3 + 1] = byte((q.y * sign2 + 1) * 127.5);
      bytes2[rotations + i * 3 + 2] = byte((q.z * sign2 + 1) * 127.5);
    } else {
      view.setUint32(
        rotations + i * 4,
        encodeSmallestThree(s.quaternion),
        true
      );
    }
    if (decodeSh) {
      decodeSh(i, coeffs);
      for (let v = 0; v < shValues; v += 1) {
        bytes2[shStart + i * shValues + v] = byte(coeffs[v] * 128 + 128);
      }
    }
  }
  progress?.(0.8, "compressing");
  if (version < 4) {
    const compressed = await Compression.gzip(bytes2);
    progress?.(1, "compressing");
    return compressed;
  }
  const records = [];
  const orbit = data.meta.safeOrbitCamera;
  if (orbit) {
    records.push(
      record(
        RECORD_SAFE_ORBIT,
        new Uint8Array(
          Float32Array.of(
            orbit.elevationMin,
            orbit.elevationMax,
            orbit.radiusMin
          ).buffer
        )
      )
    );
  }
  const system = coordinateSystem ?? data.meta.coordinateSystem;
  if (system && system !== "RUB") {
    const code = Axes.SYSTEMS.indexOf(system) + 1;
    if (code === 0) {
      throw new Error(`Unknown coordinate system ${system}`);
    }
    records.push(
      record(
        RECORD_COORDINATE_SYSTEM,
        new Uint8Array(Uint32Array.of(code).buffer)
      )
    );
  }
  const streams2 = [];
  const sizes = [];
  const bounds = [16, alphas, colors, scales, rotations, shStart, size];
  for (let k = 0; k < 6; k += 1) {
    if (bounds[k + 1] > bounds[k]) {
      streams2.push(
        await Zstd.compress(bytes2.subarray(bounds[k], bounds[k + 1]), {
          level: zstdLevel
        })
      );
      sizes.push(bounds[k + 1] - bounds[k]);
    }
  }
  const extensions = concat(records);
  const head = new Uint8Array(32 + extensions.byteLength + streams2.length * 16);
  const headView = new DataView(head.buffer);
  headView.setUint32(0, SPZ_MAGIC, true);
  headView.setUint32(4, NGSP_VERSION, true);
  headView.setUint32(8, count, true);
  head[12] = found?.degree ?? 0;
  head[13] = fractionalBits;
  head[14] = flags | (records.length > 0 ? FLAG_EXTENSIONS : 0);
  head[15] = streams2.length;
  headView.setUint32(16, 32 + extensions.byteLength, true);
  head.set(extensions, 32);
  for (let k = 0; k < streams2.length; k += 1) {
    const at = 32 + extensions.byteLength + k * 16;
    headView.setUint32(at, streams2[k].byteLength % 2 ** 32, true);
    headView.setUint32(
      at + 4,
      Math.floor(streams2[k].byteLength / 2 ** 32),
      true
    );
    headView.setUint32(at + 8, sizes[k], true);
  }
  progress?.(1, "compressing");
  return concat([head, ...streams2]);
}
var SpzFile = class {
  /** Reads versions 1 to 4 in the gzip container, and SPZ 4. */
  static read = readSpz;
  /** Writes a table's splat bundle, in any layout. */
  static write = writeSpz;
  /**
   * Reads the header and byte columns without decoding them.
   *
   * @param [options.sh=true] Whether to read the SH.
   */
  static unpack = unpackSpz;
};
function encodeSmallestThree(quaternion) {
  const n = SplatMath.normalizeQuat(quaternion, { x: 0, y: 0, z: 0, w: 1 });
  const q = [n.x, n.y, n.z, n.w];
  let largest = 0;
  for (let i = 1; i < 4; i += 1) {
    if (Math.abs(q[i]) > Math.abs(q[largest])) {
      largest = i;
    }
  }
  const negate = q[largest] < 0 ? 1 : 0;
  let packed3 = largest;
  for (let i = 0; i < 4; i += 1) {
    if (i !== largest) {
      const sign2 = (q[i] < 0 ? 1 : 0) ^ negate;
      const magnitude = Math.max(
        0,
        Math.min(511, Math.round(511 * Math.abs(q[i]) / Math.SQRT1_2))
      );
      packed3 = packed3 << 10 | sign2 << 9 | magnitude;
    }
  }
  return packed3 >>> 0;
}
function decodeSmallestThree(packed3, out) {
  const largest = packed3 >>> 30;
  const q = [0, 0, 0, 0];
  let rest = packed3;
  let sum = 0;
  for (let i = 3; i >= 0; i -= 1) {
    if (i !== largest) {
      const value = Math.SQRT1_2 * ((rest & 511) / 511) * (rest >>> 9 & 1 ? -1 : 1);
      rest >>>= 10;
      q[i] = value;
      sum += value * value;
    }
  }
  q[largest] = Math.sqrt(Math.max(1 - sum, 0));
  [out.x, out.y, out.z, out.w] = q;
}

// src/core/files.ts
var SplatFiles = class _SplatFiles {
  /**
   * Detects a file's format from its first bytes, else its name's extension.
   *
   * @param [name=""] The file's name or URL.
   * @return The format, where compressed PLY is "ply".
   */
  static detectFormat(bytes2, name = "") {
    const magic = bytes2.byteLength >= 4 ? new DataView(
      bytes2.buffer,
      bytes2.byteOffset,
      bytes2.byteLength
    ).getUint32(0, true) : 0;
    if (magic === RDX_MAGIC) {
      return "rdx";
    }
    if (magic === RAD_MAGIC || magic === RAD_CHUNK_MAGIC) {
      return "rad";
    }
    if (bytes2[0] === 112 && bytes2[1] === 108 && bytes2[2] === 121) {
      return "ply";
    }
    const extension = name.toLowerCase().replace(/[?#].*$/, "").split(".").pop();
    if (bytes2[0] === 31 && bytes2[1] === 139 || magic === SPZ_MAGIC || extension === "spz") {
      return "spz";
    }
    throw new Error(`Unknown splat file format${name ? `: ${name}` : ""}`);
  }
  /**
   * Reads a file in any format.
   *
   * @return The splats, and a palette for RAD's clustered SH.
   */
  static async decode(bytes2, {
    name = "",
    progress,
    layout = "extSplats",
    encoding,
    sh,
    coordinateSystem
  } = {}) {
    const options = { progress, layout, encoding, sh, coordinateSystem };
    switch (_SplatFiles.detectFormat(bytes2, name)) {
      case "rdx":
        return {
          splats: _SplatFiles.withSh(
            Splats.convert(await RdxFile.decode(bytes2, { progress }), {
              layout,
              encoding
            }),
            sh
          )
        };
      case "rad":
        return RadFile.read(bytes2, options);
      case "ply":
      case "compressed-ply":
        return PlyFile.read(bytes2, options);
      case "spz":
        return SpzFile.read(bytes2, options);
    }
  }
  /**
   * Keeps, drops or converts a table's SH, recording a dropped degree in
   * meta.ignoredShDegree.
   *
   * @param sh The codec to convert to, false to drop the SH, or undefined to
   *   keep it.
   * @return The table, or a converted one.
   */
  static withSh(data, sh) {
    const table = data;
    const found = Sh.find(table.bundles);
    if (sh === void 0 || !found) {
      return data;
    }
    if (sh === false) {
      table.removeBundle(found.name);
      table.meta.ignoredShDegree = found.degree;
      return data;
    }
    return Sh.convert(table, sh);
  }
  /**
   * Writes a table in any format: its splats and SH, with the LoD tree for
   * RAD, or every serialized bundle for RDX.
   */
  static async encode(data, format, options = {}) {
    if (options.shPalette && format !== "rad" && options.sh !== false) {
      data = options.shPalette.expanded(data);
    }
    switch (format) {
      case "ply":
        return PlyFile.write(data, options);
      case "compressed-ply":
        return CompressedPlyFile.write(data, options);
      case "spz":
        return SpzFile.write(data, options);
      case "rad":
        return RadFile.write(data, options);
      case "rdx":
        return RdxFile.encode(data, options);
    }
  }
  /**
   * Downloads and decodes a file.
   *
   * @param [options.progress] Reports progress, the download being the first
   *   40%.
   * @return The splats, and a palette for RAD's clustered SH.
   */
  static async fetch(url, {
    init,
    progress,
    ...target
  } = {}) {
    const response = await fetch(url, init);
    if (!response.ok) {
      throw new Error(`Failed to load ${fileName(url)}: ${response.status}`);
    }
    const bytes2 = await readResponse(response, span(progress, 0, 0.4));
    return _SplatFiles.decode(bytes2, {
      ...target,
      name: fileName(url),
      progress: span(progress, 0.4, 1)
    });
  }
};

// src/gpu/createRenderer.ts
import * as THREE3 from "three/webgpu";
import { WebGPURenderer } from "three/webgpu";

// src/gpu/backend.ts
function backendOf(renderer) {
  return renderer.backend;
}
function isWebGPUBackend(renderer) {
  return backendOf(renderer).isWebGPUBackend === true;
}
function gpuTextureOf(renderer, texture) {
  return backendOf(renderer).get(texture).texture;
}
function glTextureOf(renderer, texture) {
  return backendOf(renderer).get(texture).textureGPU;
}

// src/gpu/baseline.ts
var WEBGPU_BASELINE_LIMITS = {
  maxTextureDimension1D: 16384,
  maxTextureDimension2D: 16384,
  maxTextureArrayLayers: 2048,
  maxBufferSize: 1 << 30,
  maxStorageBufferBindingSize: 256 << 20,
  // 1 GiB is under 95%
  maxComputeWorkgroupStorageSize: 32768,
  maxColorAttachmentBytesPerSample: 64,
  // 128 is under 95%, and not on Apple GPUs
  maxStorageBuffersPerShaderStage: 10,
  maxStorageBuffersInVertexStage: 10,
  maxStorageBuffersInFragmentStage: 10
};
var WEBGPU_DEFAULT_LIMITS = {
  maxTextureDimension1D: 8192,
  maxTextureDimension2D: 8192,
  maxTextureArrayLayers: 256,
  maxBufferSize: 256 << 20,
  maxStorageBufferBindingSize: 128 << 20,
  maxComputeWorkgroupStorageSize: 16384,
  maxColorAttachmentBytesPerSample: 32,
  maxStorageBuffersPerShaderStage: 8,
  maxStorageBuffersInVertexStage: 8,
  maxStorageBuffersInFragmentStage: 8
};
var WEBGL2_BASELINE = {
  MAX_TEXTURE_SIZE: 8192,
  MAX_ARRAY_TEXTURE_LAYERS: 512,
  MAX_DRAW_BUFFERS: 4,
  MAX_COLOR_ATTACHMENTS: 4,
  MAX_TEXTURE_IMAGE_UNITS: 16,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 16,
  MAX_UNIFORM_BLOCK_SIZE: 16384,
  // 32 KiB is under 95%
  MAX_VARYING_VECTORS: 15,
  MAX_VERTEX_ATTRIBS: 16,
  MAX_SAMPLES: 4
};
var WEBGL2_REQUIRED_EXTENSIONS = ["EXT_color_buffer_float"];
var WEBGL2_OPTIONAL_EXTENSIONS = ["EXT_float_blend"];

// src/gpu/GpuProfiler.ts
import {
  InspectorBase,
  TimestampQuery
} from "three/webgpu";
var GpuProfiler = class extends InspectorBase {
  /**
   * The phase of the passes recorded from now on.
   *
   * @default "other"
   */
  label = "other";
  frame = 0;
  passes = /* @__PURE__ */ new Map();
  cpu = {};
  cpuFrames = /* @__PURE__ */ new Set();
  /**
   * Starts a frame. Call it before each frame's render.
   */
  beginFrame() {
    this.frame += 1;
  }
  /** Runs fn with its passes labeled name, and times it on the CPU. */
  phase(name, fn) {
    const previous = this.label;
    this.label = name;
    const start = performance.now();
    try {
      return fn();
    } finally {
      this.mark(name, performance.now() - start);
      this.label = previous;
    }
  }
  /** Adds CPU milliseconds to a phase. */
  mark(name, ms) {
    this.cpu[name] = (this.cpu[name] ?? 0) + ms;
    this.cpuFrames.add(this.frame);
  }
  /** Called by three as a compute dispatch starts. */
  beginCompute(uid, computeNode) {
    if (!this.active) {
      return;
    }
    const nodes3 = Array.isArray(computeNode) ? computeNode : [computeNode];
    const name = nodes3.map((node) => node.name).filter(Boolean).join(",");
    this.passes.set(uid, {
      phase: this.label !== "other" ? this.label : name || "compute",
      frame: this.frame
    });
  }
  /** Called by three as a render starts. */
  beginRender(uid) {
    if (this.active) {
      this.passes.set(uid, { phase: this.label, frame: this.frame });
    }
  }
  /**
   * Whether timestamps are tracked. Set it between frames, never inside a
   * render.
   */
  get active() {
    return this.backend()?.trackTimestamp === true;
  }
  set active(on) {
    const backend = this.backend();
    if (backend) {
      backend.trackTimestamp = on && this.supported;
    }
  }
  /** Whether the device has timestamp queries. */
  get supported() {
    const renderer = this.getRenderer();
    const gl = this.backend()?.gl;
    return renderer !== null && (gl ? gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null : renderer.hasFeature("timestamp-query"));
  }
  backend() {
    return this.getRenderer()?.backend;
  }
  /**
   * Resolves pending queries.
   *
   * @return The times, or undefined when nothing new resolved.
   */
  async collect() {
    const gpu = {};
    const frames = /* @__PURE__ */ new Set();
    const renderer = this.getRenderer();
    if (renderer && this.active) {
      await renderer.resolveTimestampsAsync(TimestampQuery.RENDER);
      await renderer.resolveTimestampsAsync(TimestampQuery.COMPUTE);
      const pools = renderer.backend.timestampQueryPool;
      for (const type of [TimestampQuery.RENDER, TimestampQuery.COMPUTE]) {
        for (const [uid, ms] of pools[type]?.timestamps ?? []) {
          const pass = this.passes.get(uid);
          if (pass) {
            this.passes.delete(uid);
            gpu[pass.phase] = (gpu[pass.phase] ?? 0) + ms;
            frames.add(pass.frame);
          }
        }
      }
      for (const [uid, pass] of this.passes) {
        if (pass.frame < this.frame - 8) {
          this.passes.delete(uid);
        }
      }
    }
    const cpuFrames = Math.max(1, this.cpuFrames.size);
    const cpu = Object.fromEntries(
      Object.entries(this.cpu).map(([name, ms]) => [name, ms / cpuFrames])
    );
    const resolved = Math.max(1, frames.size);
    this.cpu = {};
    this.cpuFrames.clear();
    if (frames.size === 0 && Object.keys(cpu).length === 0) {
      return void 0;
    }
    return {
      gpu: Object.fromEntries(
        Object.entries(gpu).map(([name, ms]) => [name, ms / resolved])
      ),
      cpu,
      frames: frames.size
    };
  }
  /** Formats times as one line, with phases sorted by time. */
  static format(profile) {
    const list = (times) => Object.entries(times).sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${ms.toFixed(2)}`).join(", ");
    return `GPU ${list(profile.gpu) || "-"} | CPU ${list(profile.cpu) || "-"} ms`;
  }
};

// src/gpu/hdr.ts
import * as THREE2 from "three/webgpu";

// src/gpu/tsl.ts
import * as TSLStrict from "three/tsl";
var TEXTURE_WIDTH = TextureLayout.WIDTH;
var TSL = TSLStrict;
function texelCoord(texel, yBits, yMask) {
  const row = texel.shiftRight(TSL.uint(Math.log2(TEXTURE_WIDTH))).toVar();
  return {
    x: texel.bitAnd(TSL.uint(TEXTURE_WIDTH - 1)),
    y: row.bitAnd(yMask),
    layer: row.shiftRight(yBits)
  };
}

// src/gpu/hdr.ts
var {
  Fn,
  clamp,
  exp,
  float,
  max,
  mix,
  select,
  sRGBTransferEOTF,
  uniform,
  vec3
} = TSL;
function displaySupportsHdr() {
  return typeof window !== "undefined" && window.matchMedia?.("(dynamic-range: high)").matches === true;
}
function canvasSupportsHdr(renderer) {
  const backend = backendOf(renderer);
  if (!backend.isWebGPUBackend || backend.parameters.outputType !== THREE2.HalfFloatType) {
    return false;
  }
  const configuration = backend.context?.getConfiguration?.();
  return !configuration || configuration.toneMapping !== void 0;
}
function setHdrOutput(renderer, extended) {
  if (!canvasSupportsHdr(renderer)) {
    return false;
  }
  const backend = backendOf(renderer);
  backend.context.configure({
    device: backend.device,
    format: "rgba16float",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    alphaMode: backend.parameters.alpha ? "premultiplied" : "opaque",
    toneMapping: { mode: extended ? "extended" : "standard" }
  });
  return true;
}
var toneMappings = /* @__PURE__ */ new WeakMap();
function useHdrToneMapping(renderer, {
  headroom,
  knee,
  whiten,
  enabled = true
} = {}) {
  let toneMapping = toneMappings.get(renderer);
  if (!toneMapping) {
    const u = {
      headroom: uniform(1),
      knee: uniform(0.75),
      whiten: uniform(0.5)
    };
    renderer.library.addToneMapping(
      Fn(([color, exposure]) => {
        const c = sRGBTransferEOTF(max(color, vec3(0))).mul(exposure).toVar();
        const peak = max(c.r, max(c.g, c.b)).toVar();
        const limit = max(u.headroom, 1e-3).toVar();
        const start = limit.mul(clamp(u.knee, 0, 0.99)).toVar();
        const range2 = limit.sub(start).toVar();
        const mapped = select(
          peak.lessThanEqual(start),
          peak,
          start.add(
            range2.mul(float(1).sub(exp(peak.sub(start).div(range2).negate())))
          )
        ).toVar();
        const scaled = c.mul(mapped.div(max(peak, 1e-6)));
        const past = max(peak.sub(limit), 0).div(limit);
        return mix(
          scaled,
          vec3(mapped),
          float(1).sub(exp(past.mul(u.whiten).negate()))
        );
      }),
      THREE2.CustomToneMapping
    );
    const saved = {
      toneMapping: renderer.toneMapping,
      outputColorSpace: renderer.outputColorSpace
    };
    let on = false;
    toneMapping = {
      ...u,
      get exposure() {
        return renderer.toneMappingExposure;
      },
      set exposure(value) {
        renderer.toneMappingExposure = value;
      },
      get enabled() {
        return on;
      },
      set enabled(value) {
        if (value === on) {
          return;
        }
        on = value;
        if (on) {
          saved.toneMapping = renderer.toneMapping;
          saved.outputColorSpace = renderer.outputColorSpace;
          renderer.toneMapping = THREE2.CustomToneMapping;
          renderer.outputColorSpace = THREE2.SRGBColorSpace;
        } else {
          renderer.toneMapping = saved.toneMapping;
          renderer.outputColorSpace = saved.outputColorSpace;
        }
      }
    };
    toneMapping.headroom.value = canvasSupportsHdr(renderer) ? 4 : 1;
    toneMappings.set(renderer, toneMapping);
  }
  if (headroom !== void 0) {
    toneMapping.headroom.value = headroom;
  }
  if (knee !== void 0) {
    toneMapping.knee.value = knee;
  }
  if (whiten !== void 0) {
    toneMapping.whiten.value = whiten;
  }
  toneMapping.enabled = enabled;
  return toneMapping;
}
function hdrToneMappingActive(renderer) {
  return toneMappings.get(renderer)?.enabled === true && renderer.toneMapping === THREE2.CustomToneMapping;
}
var Hdr = class {
  /** Tells whether the display reports high dynamic range. */
  static displaySupports = displaySupportsHdr;
  /**
   * Tells whether the canvas can show the extended range, which needs WebGPU
   * and createRenderer({ hdr }).
   */
  static canvasSupports = canvasSupportsHdr;
  /**
   * Switches an HDR canvas between the extended and the standard range.
   *
   * @return False when the canvas cannot.
   */
  static setOutput = setHdrOutput;
  /**
   * The headroom tone mapping of a renderer, made on the first call. Each call
   * applies its options.
   *
   * @param [options.headroom] The brightest linear output.
   * @param [options.knee] The fraction of the headroom left unchanged.
   * @param [options.whiten] How fast colors past the headroom fade to white.
   * @param [options.enabled=true] Whether the pass runs.
   */
  static useToneMapping = useHdrToneMapping;
};

// src/gpu/createRenderer.ts
async function createRenderer(options = {}) {
  const requested = options.backend ?? "auto";
  const profile = options.profile ?? false;
  const timing = profile || (options.timing ?? false);
  const multiview = options.multiview ?? false;
  const directCanvas = options.directCanvas ?? true;
  const hdrOption = options.hdr ?? false;
  const xr = options.xr ?? false;
  const forceWebGL = requested === "webgpu-gl" || !navigator.gpu;
  const hdr = !forceWebGL && (hdrOption === true || hdrOption === "auto" && Hdr.displaySupports());
  const requiredLimits = forceWebGL ? void 0 : await adapterLimits(xr, options.limits);
  const renderer = new WebGPURenderer({
    canvas: options.canvas,
    antialias: options.antialias,
    forceWebGL,
    trackTimestamp: timing,
    multiview,
    logarithmicDepthBuffer: options.logarithmicDepthBuffer ?? false,
    // three makes this an rgba16float canvas with extended tone mapping
    ...hdr ? { outputType: THREE3.HalfFloatType } : {},
    ...requiredLimits ? { requiredLimits } : {}
  });
  renderer.xr.enabled = xr;
  await renderer.init();
  const internals = backendOf(renderer);
  if (internals.gl) {
    if (requested === "webgpu") {
      console.warn("WebGPU unavailable, using the WebGL2 backend");
    }
    internals.trackTimestamp = profile && internals.gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null;
    checkWebGL2(internals.gl);
  }
  if (hdrOption === true && !Hdr.canvasSupports(renderer)) {
    console.info(
      "HDR canvas unavailable (needs the WebGPU backend and canvas tone mapping)"
    );
  }
  if (directCanvas) {
    renderer.outputColorSpace = THREE3.LinearSRGBColorSpace;
    renderer.toneMapping = THREE3.NoToneMapping;
  }
  if (profile) {
    renderer.inspector = new GpuProfiler();
  }
  return renderer;
}
async function adapterLimits(xrCompatible, overrides = {}) {
  const adapter = await navigator.gpu.requestAdapter({
    featureLevel: "compatibility",
    xrCompatible
  });
  if (!adapter) {
    return void 0;
  }
  const supported = adapter.limits;
  const limits = {};
  const short = [];
  for (const [name, request] of Object.entries({
    ...WEBGPU_BASELINE_LIMITS,
    ...overrides
  })) {
    if (!(name in adapter.limits)) {
      continue;
    }
    const lowerIsBetter = name.startsWith("min");
    const available = supported[name];
    let value = available;
    if (request !== "adapter") {
      value = lowerIsBetter ? Math.max(request, available) : Math.min(request, available);
      if (value !== request) {
        short.push(`${name} ${available} (baseline ${request})`);
      }
    }
    const fallback = WEBGPU_DEFAULT_LIMITS[name];
    if (fallback === void 0 || (lowerIsBetter ? value < fallback : value > fallback)) {
      limits[name] = value;
    }
  }
  if (short.length > 0) {
    console.info(
      `WebGPU adapter below the limit baseline: ${short.join(", ")}`
    );
  }
  return Object.keys(limits).length > 0 ? limits : void 0;
}
function checkWebGL2(gl) {
  for (const name of WEBGL2_REQUIRED_EXTENSIONS) {
    if (!gl.getExtension(name)) {
      console.warn(
        `WebGL2 extension ${name} missing: float16 / float32 targets and readback will fail`
      );
    }
  }
  for (const name of WEBGL2_OPTIONAL_EXTENSIONS) {
    gl.getExtension(name);
  }
  const short = Object.entries(WEBGL2_BASELINE).map(
    ([name, baseline]) => [
      name,
      baseline,
      gl.getParameter(
        gl[name]
      )
    ]
  ).filter(([, baseline, value]) => value < baseline).map(
    ([name, baseline, value]) => `${name} ${value} (baseline ${baseline})`
  );
  if (short.length > 0) {
    console.info(`WebGL2 device below the baseline: ${short.join(", ")}`);
  }
}
function getGpuCaps(renderer) {
  const backend = backendOf(renderer);
  if (backend.isWebGPUBackend) {
    const limits = backend.device.limits;
    return {
      backend: "webgpu",
      compute: true,
      maxTextureSize: limits.maxTextureDimension2D,
      maxTextureLayers: limits.maxTextureArrayLayers,
      maxColorAttachments: limits.maxColorAttachments,
      maxTexturesPerStage: limits.maxSampledTexturesPerShaderStage,
      maxStorageTexturesPerStage: limits.maxStorageTexturesPerShaderStage,
      maxStorageBuffersPerStage: limits.maxStorageBuffersPerShaderStage,
      maxWorkgroupStorage: limits.maxComputeWorkgroupStorageSize,
      float32Blendable: renderer.hasFeature("float32-blendable"),
      float32Filterable: renderer.hasFeature("float32-filterable"),
      subgroups: renderer.hasFeature("subgroups"),
      multiview: backend.device.features.has("multiview") ? "webgpu" : false,
      hdr: Hdr.canvasSupports(renderer)
    };
  }
  const gl = backend.gl;
  return {
    backend: "webgpu-gl",
    compute: false,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    maxTextureLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
    maxColorAttachments: gl.getParameter(gl.MAX_DRAW_BUFFERS),
    maxTexturesPerStage: Math.min(
      gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS)
    ),
    maxStorageTexturesPerStage: 0,
    maxStorageBuffersPerStage: 0,
    maxWorkgroupStorage: 0,
    float32Blendable: gl.getExtension("EXT_float_blend") !== null,
    float32Filterable: gl.getExtension("OES_texture_float_linear") !== null,
    subgroups: false,
    multiview: gl.getExtension("OVR_multiview2") !== null ? "ovr" : false,
    hdr: false
  };
}

// src/gpu/encoding.tsl.ts
var {
  Fn: Fn2,
  If,
  abs,
  acos,
  ceil,
  clamp: clamp2,
  cos,
  float: float2,
  floor,
  int,
  length,
  log2,
  max: max2,
  min,
  normalize,
  packHalf2x16,
  select: select2,
  sin,
  uint,
  uintBitsToFloat,
  unpackHalf2x16,
  vec2,
  vec3: vec32,
  vec4
} = TSL;
var PI = Math.PI;
var roundHalfUp = (x) => floor(x.add(0.5));
var encodeExtRgb = Fn2(([rgb2]) => {
  const absRgb = abs(rgb2).toVar();
  const maxAbs = max2(absRgb.x, max2(absRgb.y, absRgb.z)).toVar();
  const base = clamp2(
    int(select2(maxAbs.greaterThan(0), ceil(log2(maxAbs)), float2(0))).add(
      int(15)
    ),
    int(0),
    int(31)
  ).toVar();
  const scale = uintBitsToFloat(uint(int(142).sub(base)).shiftLeft(uint(23))).mul(255).toVar();
  const magnitude = (v) => uint(min(roundHalfUp(v.mul(scale)), 255));
  const signs = select2(rgb2.x.lessThan(0), uint(1), uint(0)).bitOr(select2(rgb2.y.lessThan(0), uint(2), uint(0))).bitOr(select2(rgb2.z.lessThan(0), uint(4), uint(0)));
  return magnitude(absRgb.x).bitOr(magnitude(absRgb.y).shiftLeft(uint(8))).bitOr(magnitude(absRgb.z).shiftLeft(uint(16))).bitOr(uint(base).shiftLeft(uint(3)).bitOr(signs).shiftLeft(uint(24)));
});
var decodeExtRgb = Fn2(([encoded]) => {
  const unit = uintBitsToFloat(
    encoded.shiftRight(uint(27)).add(uint(112)).shiftLeft(uint(23))
  ).div(255).toVar();
  const channel = (shift, signBit) => {
    const value = float2(encoded.shiftRight(uint(shift)).bitAnd(uint(255))).mul(
      unit
    );
    return select2(
      encoded.bitAnd(uint(signBit)).notEqual(uint(0)),
      value.negate(),
      value
    );
  };
  return vec32(
    channel(0, 16777216),
    channel(8, 33554432),
    channel(16, 67108864)
  );
});
var octDecoders = /* @__PURE__ */ new Map();
var octEncoders = /* @__PURE__ */ new Map();
function octDecoder(bits) {
  let decode = octDecoders.get(bits);
  if (!decode) {
    const maxCode = 2 ** bits - 1;
    decode = Fn2(([c]) => {
      const x = float2(c.bitAnd(uint(maxCode))).div(maxCode).mul(2).sub(1).toVar();
      const y = float2(c.shiftRight(uint(bits)).bitAnd(uint(maxCode))).div(maxCode).mul(2).sub(1).toVar();
      const z = float2(1).sub(abs(x)).sub(abs(y)).toVar();
      const t = max2(z.negate(), 0).toVar();
      x.addAssign(select2(x.greaterThanEqual(0), t.negate(), t));
      y.addAssign(select2(y.greaterThanEqual(0), t.negate(), t));
      return select2(c.equal(uint(0)), vec32(0), normalize(vec32(x, y, z)));
    });
    octDecoders.set(bits, decode);
  }
  return decode;
}
function octEncoder(bits) {
  let encode = octEncoders.get(bits);
  if (!encode) {
    const maxCode = 2 ** bits - 1;
    const allOnes = (maxCode | maxCode << bits) >>> 0;
    encode = Fn2(([dir]) => {
      const result = uint(0).toVar();
      const l1 = abs(dir.x).add(abs(dir.y)).add(abs(dir.z)).toVar();
      If(l1.greaterThan(0), () => {
        const p = dir.xy.div(l1).toVar();
        If(dir.z.lessThan(0), () => {
          const px = p.x.toVar();
          p.x.assign(
            float2(1).sub(abs(p.y)).mul(select2(px.greaterThanEqual(0), float2(1), float2(-1)))
          );
          p.y.assign(
            float2(1).sub(abs(px)).mul(select2(p.y.greaterThanEqual(0), float2(1), float2(-1)))
          );
        });
        const uw = p.mul(0.5).add(0.5).mul(maxCode).toVar();
        const code = uint(roundHalfUp(uw.x)).bitOr(uint(roundHalfUp(uw.y)).shiftLeft(uint(bits))).toVar();
        result.assign(select2(code.equal(uint(0)), uint(allOnes), code));
      });
      return result;
    });
    octEncoders.set(bits, encode);
  }
  return encode;
}
function encodeQuatOct(q, axisBits, angleBits) {
  const angleMax = 2 ** angleBits - 1;
  const result = uint(0).toVar();
  const len = length(q).toVar();
  If(len.greaterThan(0), () => {
    const s = select2(q.w.lessThan(0), float2(-1), float2(1)).div(len).toVar();
    const angle = acos(min(q.w.mul(s), 1)).mul(2);
    const angleCode = uint(roundHalfUp(angle.div(PI).mul(angleMax)));
    result.assign(
      octEncoder(axisBits)(q.xyz.mul(s)).bitOr(
        angleCode.shiftLeft(uint(2 * axisBits))
      )
    );
  });
  return result;
}
function decodeQuatOct(code, axisBits, angleBits) {
  const angleMax = 2 ** angleBits - 1;
  const axis = octDecoder(axisBits)(code.bitAnd(uint(2 ** (2 * axisBits) - 1)));
  const half = float2(code.shiftRight(uint(2 * axisBits)).bitAnd(uint(angleMax))).div(angleMax).mul(PI / 2).toVar();
  return vec4(axis.mul(sin(half)), cos(half));
}
var GpuEncoding = class {
  /** Encodes a float as half-float bits in the low 16 bits. */
  static encodeHalf(f) {
    return packHalf2x16(vec2(f, 0)).bitAnd(uint(65535));
  }
  /** Encodes two half floats in a uint, x in the low 16 bits and y in the high. */
  static encodeHalf2(v) {
    return packHalf2x16(v);
  }
  /** Decodes two half floats, x from the low 16 bits and y from the high. */
  static decodeHalf2(word) {
    return unpackHalf2x16(word);
  }
  /** Decodes the half float in the low 16 bits. */
  static decodeHalf(h) {
    return unpackHalf2x16(h.bitAnd(uint(65535))).x;
  }
  /** Encodes a value from 0 to 1 as a byte, clamping it. */
  static encodeUnorm8(v) {
    return uint(roundHalfUp(clamp2(v, 0, 1).mul(255)));
  }
  /** Encodes an opacity as a byte where 128 is 1, up to 255 / 128. */
  static encodeLodOpacity(opacity) {
    return uint(clamp2(roundHalfUp(max2(opacity, 0).mul(128)), 0, 255));
  }
  /** Decodes an opacity byte where 128 is 1. */
  static decodeLodOpacity(byte) {
    return float2(byte).div(128);
  }
  /** Encodes RGB as 8-bit magnitudes, 3 sign bits and a 5-bit shared exponent. */
  static encodeExtRgb = encodeExtRgb;
  /** Decodes RGB from 8-bit magnitudes, 3 sign bits and a 5-bit shared exponent. */
  static decodeExtRgb = decodeExtRgb;
  /**
   * Encodes a direction as an octahedral code.
   *
   * @param bits Bits per axis, a number the shader is specialized to.
   * @return The code, 0 for a zero vector.
   */
  static encodeOct(v, bits) {
    return octEncoder(bits)(v);
  }
  /**
   * Decodes an octahedral code.
   *
   * @param bits Bits per axis.
   * @return The unit direction, zero for code 0.
   */
  static decodeOct(code, bits) {
    return octDecoder(bits)(code);
  }
  /**
   * Encodes a quaternion as an octahedral axis in the low 2 * axisBits bits and
   * an angle from 0 to pi above, with w >= 0.
   *
   * @return The code, 0 for a zero quaternion.
   */
  static encodeQuatOct = encodeQuatOct;
  /** Decodes a quaternion from an octahedral axis and an angle. */
  static decodeQuatOct = decodeQuatOct;
  /** Encodes a direction in 12 + 12 bits. */
  static encodeOct24(v) {
    return octEncoder(12)(v);
  }
  /** Decodes a direction from 12 + 12 bits. */
  static decodeOct24(code) {
    return octDecoder(12)(code);
  }
  /** Encodes a quaternion as a 10 + 10 bit axis and a 12-bit angle. */
  static encodeQuatOct32(q) {
    return encodeQuatOct(q, 10, 12);
  }
  /** Decodes a quaternion from a 10 + 10 bit axis and a 12-bit angle. */
  static decodeQuatOct32(code) {
    return decodeQuatOct(code, 10, 12);
  }
  /** Encodes a quaternion as an 8 + 8 bit axis and an 8-bit angle. */
  static encodeQuatOct24(q) {
    return encodeQuatOct(q, 8, 8);
  }
  /** Decodes a quaternion from an 8 + 8 bit axis and an 8-bit angle. */
  static decodeQuatOct24(code) {
    return decodeQuatOct(code, 8, 8);
  }
};

// src/gpu/GpuArrayReader.ts
import { TextureNode } from "three/webgpu";

// src/gpu/GpuArrays.ts
import * as THREE5 from "three/webgpu";
import { StorageArrayTexture } from "three/webgpu";

// src/gpu/gpuFormats.ts
import * as THREE4 from "three/webgpu";
var SCALAR_GPU = {
  uint8: {
    kind: "uint",
    webgpu: "8uint",
    gl: "8UI",
    glType: "UNSIGNED_BYTE",
    threeType: THREE4.UnsignedIntType
  },
  sint8: {
    kind: "sint",
    webgpu: "8sint",
    gl: "8I",
    glType: "BYTE",
    threeType: THREE4.IntType
  },
  unorm8: {
    kind: "float",
    webgpu: "8unorm",
    gl: "8",
    glType: "UNSIGNED_BYTE",
    threeType: THREE4.UnsignedByteType
  },
  snorm8: {
    kind: "float",
    webgpu: "8snorm",
    gl: "8_SNORM",
    glType: "BYTE",
    threeType: THREE4.ByteType
  },
  uint16: {
    kind: "uint",
    webgpu: "16uint",
    gl: "16UI",
    glType: "UNSIGNED_SHORT",
    threeType: THREE4.UnsignedIntType
  },
  sint16: {
    kind: "sint",
    webgpu: "16sint",
    gl: "16I",
    glType: "SHORT",
    threeType: THREE4.IntType
  },
  float16: {
    kind: "float",
    webgpu: "16float",
    gl: "16F",
    glType: "HALF_FLOAT",
    threeType: THREE4.HalfFloatType
  },
  uint32: {
    kind: "uint",
    webgpu: "32uint",
    gl: "32UI",
    glType: "UNSIGNED_INT",
    threeType: THREE4.UnsignedIntType
  },
  sint32: {
    kind: "sint",
    webgpu: "32sint",
    gl: "32I",
    glType: "INT",
    threeType: THREE4.IntType
  },
  float32: {
    kind: "float",
    webgpu: "32float",
    gl: "32F",
    glType: "FLOAT",
    threeType: THREE4.FloatType
  }
};
var CHANNELS = {
  1: {
    webgpu: "r",
    gl: "R",
    glFormat: "RED",
    three: THREE4.RedFormat,
    threeInteger: THREE4.RedIntegerFormat
  },
  2: {
    webgpu: "rg",
    gl: "RG",
    glFormat: "RG",
    three: THREE4.RGFormat,
    threeInteger: THREE4.RGIntegerFormat
  },
  4: {
    webgpu: "rgba",
    gl: "RGBA",
    glFormat: "RGBA",
    three: THREE4.RGBAFormat,
    threeInteger: THREE4.RGBAIntegerFormat
  }
};
var cache2 = /* @__PURE__ */ new Map();
function gpuFormatInfo(format) {
  const cached = cache2.get(format);
  if (cached) {
    return cached;
  }
  const { scalar, components, gpu } = ArrayFormats.info(format);
  if (!gpu) {
    throw new Error(
      `Format ${format} is CPU-only (GPU formats have 1, 2 or 4 components)`
    );
  }
  const s = SCALAR_GPU[scalar];
  const channels = CHANNELS[components];
  const integer = s.kind !== "float";
  const vectorPrefix = { uint: "u", sint: "i", float: "" }[s.kind];
  const scalarNode = { uint: "uint", sint: "int", float: "float" }[s.kind];
  const info = {
    format,
    components,
    scalar,
    kind: s.kind,
    webgpu: `${channels.webgpu}${s.webgpu}`,
    gl: `${channels.gl}${s.gl}`,
    glFormat: `${channels.glFormat}${integer ? "_INTEGER" : ""}`,
    glType: s.glType,
    threeFormat: integer ? channels.threeInteger : channels.three,
    threeType: s.threeType,
    node: components === 1 ? scalarNode : `${vectorPrefix}vec${components}`,
    renderable: scalar !== "snorm8",
    storable: ArrayFormats.info(format).scalarBytes === 4 || components === 4 && (scalar === "unorm8" || scalar === "snorm8" || scalar === "float16")
  };
  cache2.set(format, info);
  return info;
}

// src/gpu/textureIo.ts
function uploadTexels(renderer, texture, format, spans, values) {
  const { bytes: bytes2, components } = ArrayFormats.info(format);
  const backend = backendOf(renderer);
  if (backend.isWebGPUBackend) {
    const gpuTexture = gpuTextureOf(renderer, texture);
    for (const { x, y, layer, width, rows, offset } of spans) {
      backend.device.queue.writeTexture(
        { texture: gpuTexture, origin: { x, y, z: layer } },
        values,
        {
          offset: offset * bytes2,
          bytesPerRow: width * bytes2,
          rowsPerImage: rows
        },
        { width, height: rows, depthOrArrayLayers: 1 }
      );
    }
    return;
  }
  const gl = backend.gl;
  const state = backend.state;
  const info = gpuFormatInfo(format);
  withGlBindings(
    gl,
    () => withTightUnpack(gl, state, () => {
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
      state.bindTexture(gl.TEXTURE_2D_ARRAY, glTextureOf(renderer, texture));
      for (const { x, y, layer, width, rows, offset } of spans) {
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          x,
          y,
          layer,
          width,
          rows,
          1,
          glEnum(gl, info.glFormat),
          glEnum(gl, info.glType),
          values,
          offset * components
        );
      }
    })
  );
}
async function readTexels(renderer, texture, format, spans, dest) {
  const backend = backendOf(renderer);
  if (backend.isWebGPUBackend) {
    await readWebGPU(
      backend.device,
      gpuTextureOf(renderer, texture),
      format,
      spans,
      dest
    );
  } else {
    await readWebGL(
      backend.gl,
      glTextureOf(renderer, texture),
      format,
      spans,
      dest
    );
  }
}
function copyTexels(renderer, src, dst, spans) {
  const backend = backendOf(renderer);
  if (backend.isWebGPUBackend) {
    const device = backend.device;
    const encoder = device.createCommandEncoder({ label: "radix_copyTexels" });
    for (const span2 of spans) {
      encoder.copyTextureToTexture(
        {
          texture: gpuTextureOf(renderer, src),
          origin: { x: span2.src.x, y: span2.src.y, z: span2.src.layer }
        },
        {
          texture: gpuTextureOf(renderer, dst),
          origin: { x: span2.dst.x, y: span2.dst.y, z: span2.dst.layer }
        },
        { width: span2.width, height: span2.rows, depthOrArrayLayers: 1 }
      );
    }
    device.queue.submit([encoder.finish()]);
    return;
  }
  const gl = backend.gl;
  withGlBindings(gl, () => {
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    backend.state.bindTexture(gl.TEXTURE_2D_ARRAY, glTextureOf(renderer, dst));
    for (const span2 of spans) {
      gl.framebufferTextureLayer(
        gl.READ_FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        glTextureOf(renderer, src),
        0,
        span2.src.layer
      );
      gl.copyTexSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        span2.dst.x,
        span2.dst.y,
        span2.dst.layer,
        span2.src.x,
        span2.src.y,
        span2.width,
        span2.rows
      );
    }
    gl.deleteFramebuffer(framebuffer);
  });
}
async function readWebGPU(device, texture, format, spans, dest) {
  const { bytes: bytes2 } = ArrayFormats.info(format);
  const align = (n) => Math.ceil(n / 256) * 256;
  const offsets = [];
  let size = 0;
  for (const span2 of spans) {
    offsets.push(size);
    size += align(span2.width * bytes2) * span2.rows;
  }
  const buffer = device.createBuffer({
    label: "radix_readTexels",
    size: Math.max(size, 4),
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
  });
  const encoder = device.createCommandEncoder({ label: "radix_readTexels" });
  spans.forEach((span2, i) => {
    encoder.copyTextureToBuffer(
      { texture, origin: { x: span2.x, y: span2.y, z: span2.layer } },
      {
        buffer,
        offset: offsets[i],
        bytesPerRow: align(span2.width * bytes2),
        rowsPerImage: span2.rows
      },
      { width: span2.width, height: span2.rows, depthOrArrayLayers: 1 }
    );
  });
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buffer.getMappedRange());
  const out = new Uint8Array(dest.buffer, dest.byteOffset, dest.byteLength);
  spans.forEach((span2, i) => {
    for (let row = 0; row < span2.rows; row += 1) {
      const at = (span2.offset + row * span2.width) * bytes2;
      const length5 = Math.min(span2.width * bytes2, out.length - at);
      if (length5 > 0) {
        const from = offsets[i] + row * align(span2.width * bytes2);
        out.set(mapped.subarray(from, from + length5), at);
      }
    }
  });
  buffer.unmap();
  buffer.destroy();
}
async function readWebGL(gl, texture, format, spans, dest) {
  const info = gpuFormatInfo(format);
  if (info.scalar === "snorm8") {
    throw new Error("snorm8 cannot be read back on WebGL2 (not renderable)");
  }
  const read = info.kind === "uint" ? { format: gl.RGBA_INTEGER, type: gl.UNSIGNED_INT, array: Uint32Array } : info.kind === "sint" ? { format: gl.RGBA_INTEGER, type: gl.INT, array: Int32Array } : info.scalar === "unorm8" ? { format: gl.RGBA, type: gl.UNSIGNED_BYTE, array: Uint8Array } : { format: gl.RGBA, type: gl.FLOAT, array: Float32Array };
  const texelBytes = 4 * read.array.BYTES_PER_ELEMENT;
  const total = spans.reduce((sum, span2) => sum + span2.width * span2.rows, 0);
  const pack = gl.createBuffer();
  withGlBindings(gl, () => {
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    gl.bufferData(
      gl.PIXEL_PACK_BUFFER,
      Math.max(total * texelBytes, 4),
      gl.STREAM_READ
    );
    let at2 = 0;
    for (const span2 of spans) {
      gl.framebufferTextureLayer(
        gl.READ_FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        texture,
        0,
        span2.layer
      );
      gl.readPixels(
        span2.x,
        span2.y,
        span2.width,
        span2.rows,
        read.format,
        read.type,
        at2 * texelBytes
      );
      at2 += span2.width * span2.rows;
    }
    gl.deleteFramebuffer(framebuffer);
  });
  await glFence(gl);
  const components = info.components;
  const half = info.scalar === "float16";
  if (components === 4 && !half && dest instanceof read.array) {
    withGlBindings(gl, () => {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
      let at2 = 0;
      for (const span2 of spans) {
        const length5 = Math.min(
          span2.width * span2.rows * 4,
          dest.length - span2.offset * 4
        );
        if (length5 > 0) {
          gl.getBufferSubData(
            gl.PIXEL_PACK_BUFFER,
            at2 * texelBytes,
            dest,
            span2.offset * 4,
            length5
          );
        }
        at2 += span2.width * span2.rows;
      }
    });
    gl.deleteBuffer(pack);
    return;
  }
  const texels = new read.array(total * 4);
  withGlBindings(gl, () => {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, texels);
  });
  gl.deleteBuffer(pack);
  let at = 0;
  for (const span2 of spans) {
    for (let i = 0; i < span2.width * span2.rows; i += 1, at += 1) {
      const base = (span2.offset + i) * components;
      for (let c = 0; c < components && base + c < dest.length; c += 1) {
        const value = texels[at * 4 + c];
        dest[base + c] = half ? toHalfBits(value) : value;
      }
    }
  }
}
async function glFence(gl) {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  try {
    while (true) {
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.WAIT_FAILED) {
        throw new Error("clientWaitSync failed");
      }
      if (status !== gl.TIMEOUT_EXPIRED) {
        return;
      }
      await new Promise((resolve2) => setTimeout(resolve2, 1));
    }
  } finally {
    gl.deleteSync(sync);
  }
}
function withGlBindings(gl, fn) {
  const bindings = {
    readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    packBuffer: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING),
    unpackBuffer: gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING)
  };
  try {
    fn();
  } finally {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bindings.readFramebuffer);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, bindings.packBuffer);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, bindings.unpackBuffer);
  }
}
function withTightUnpack(gl, state, fn) {
  const names = [
    gl.UNPACK_ALIGNMENT,
    gl.UNPACK_FLIP_Y_WEBGL,
    gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,
    gl.UNPACK_ROW_LENGTH,
    gl.UNPACK_IMAGE_HEIGHT,
    gl.UNPACK_SKIP_PIXELS,
    gl.UNPACK_SKIP_ROWS,
    gl.UNPACK_SKIP_IMAGES
  ];
  const saved = names.map((name) => state.getParameter(name));
  names.forEach(
    (name) => state.pixelStorei(name, name === gl.UNPACK_ALIGNMENT ? 1 : 0)
  );
  try {
    fn();
  } finally {
    names.forEach((name, i) => state.pixelStorei(name, saved[i]));
  }
}
function glEnum(gl, name) {
  return gl[name];
}
var floatView = new Float32Array(1);
var bitsView = new Uint32Array(floatView.buffer);
function toHalfBits(value) {
  floatView[0] = value;
  const bits = bitsView[0];
  const sign2 = bits >>> 16 & 32768;
  const exponent = (bits >>> 23 & 255) - 127 + 15;
  const mantissa = bits & 8388607;
  if (exponent >= 31) {
    return sign2 | 31744 | ((bits >>> 23 & 255) === 255 && mantissa ? 512 : 0);
  }
  if (exponent <= 0) {
    return exponent < -10 ? sign2 : sign2 | (mantissa | 8388608) >> 14 - exponent;
  }
  return sign2 | exponent << 10 | mantissa >> 13;
}

// src/gpu/GpuArrays.ts
var nextTextureVersion = 1;
function makeArrayTexture(name, format, layout, {
  internalFormat,
  storage: storage2 = false
} = {}) {
  const info = gpuFormatInfo(format);
  const texture = storage2 ? new StorageArrayTexture(layout.width, layout.height, layout.layers) : new THREE5.DataArrayTexture(
    null,
    layout.width,
    layout.height,
    layout.layers
  );
  texture.name = name;
  texture.format = info.threeFormat;
  texture.type = info.threeType;
  texture.internalFormat = internalFormat ?? null;
  texture.minFilter = THREE5.NearestFilter;
  texture.magFilter = THREE5.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE5.NoColorSpace;
  texture.needsUpdate = true;
  texture.version = nextTextureVersion++;
  texture.source.dataReady = false;
  return texture;
}
var GpuArrays = class _GpuArrays {
  renderer;
  schema;
  /**
   * Whether storable channels are writable from compute, on WebGPU only.
   *
   * @default false
   */
  storage;
  /** The valid elements. */
  count = 0;
  /** The elements the textures hold, including the layout's padding. */
  capacity = 0;
  /** Grows whenever these methods change the contents. */
  version = 0;
  bundles;
  targets = /* @__PURE__ */ new Map();
  /**
   * Allocates the textures of a schema.
   *
   * @param [options.capacity=1] The elements to hold.
   * @param [options.storage=false] Whether storable channels are writable from
   *   compute, which needs WebGPU.
   */
  constructor({
    renderer,
    bundles,
    capacity = 1,
    storage: storage2 = false
  }) {
    if (storage2 && !isWebGPUBackend(renderer)) {
      throw new Error("GpuArrays with storage: true need the WebGPU backend");
    }
    this.renderer = renderer;
    this.schema = bundles;
    this.storage = storage2;
    this.bundles = {};
    this.allocate(capacity);
  }
  /** Tells whether every channel of a bundle can live on the GPU. */
  static supports(def) {
    return Object.values(def.channels).every((format) => {
      const { scalar, components } = ArrayFormats.info(format);
      return ArrayFormats.info(
        ArrayFormats.make(scalar, components * def.packing)
      ).gpu;
    });
  }
  /**
   * Uploads data's GPU-capable bundles, or the named ones.
   *
   * @param [options.storage=false] Whether storable channels are writable from
   *   compute.
   */
  static fromData(renderer, data, {
    bundles,
    storage: storage2
  } = {}) {
    const names = bundles ?? Object.keys(data.bundles).filter(
      (name) => _GpuArrays.supports(data.bundles[name].def)
    );
    const schema = Object.fromEntries(
      names.map((name) => [name, data.bundles[name].def])
    );
    const arrays = new _GpuArrays({
      renderer,
      bundles: schema,
      capacity: data.capacity,
      storage: storage2
    });
    arrays.upload(data);
    return arrays;
  }
  /**
   * Uploads elements of data, growing to fit when no range is given. Packed
   * starts must be multiples of the packing, and a range starting on a row
   * rounds up to whole rows.
   *
   * @param [options.bundles] The bundles to upload, by default those data
   *   holds.
   * @param [options.srcStart=0] The first element read.
   * @param [options.dstStart=0] The first element written.
   * @param [options.count=data.count - srcStart] The elements to upload.
   */
  upload(data, {
    bundles,
    srcStart = 0,
    dstStart = 0,
    count
  } = {}) {
    const full = count === void 0 && srcStart === 0 && dstStart === 0;
    const n = count ?? data.count - srcStart;
    if (full) {
      this.ensureCapacity(n);
    } else if (dstStart + n > this.capacity) {
      throw new Error(
        `Upload of ${n} elements at ${dstStart} exceeds capacity ${this.capacity}`
      );
    }
    for (const name of bundles ?? Object.keys(this.bundles).filter((name2) => name2 in data.bundles)) {
      const bundle = this.bundle(name);
      const source = data.bundles[name];
      if (!source) {
        throw new Error(`Bundle ${name} missing from the uploaded data`);
      }
      bundle.meta = { ...source.meta };
      const packing = bundle.def.packing;
      if (srcStart % packing !== 0 || dstStart % packing !== 0) {
        throw new Error(
          `Bundle ${name}: starts must be multiples of the packing ${packing}`
        );
      }
      const src = srcStart / packing;
      const dst = dstStart / packing;
      let texels = Math.ceil(n / packing);
      const { width } = bundle.layout;
      if (src % width === 0 && dst % width === 0) {
        const available = Math.ceil(data.capacity / packing) - src;
        texels = Math.max(
          texels,
          Math.min(
            Math.ceil(texels / width) * width,
            bundle.layout.texels - dst,
            available
          )
        );
      }
      const spans = bundle.layout.spans(dst, texels);
      for (const [label, channel] of Object.entries(bundle.channels)) {
        const values = source.channels[label];
        if (values?.format !== channel.format) {
          throw new Error(
            `Channel ${name}.${label} missing or of another format`
          );
        }
        const texelComponents = ArrayFormats.info(
          channel.texelFormat
        ).components;
        uploadTexels(
          this.renderer,
          channel.texture,
          channel.texelFormat,
          spans,
          padded(values.data, src * texelComponents, texels * texelComponents)
        );
      }
    }
    this.count = full ? n : Math.max(this.count, dstStart + n);
    this.version += 1;
  }
  /**
   * Reads elements back into a new ArrayData, or into.
   *
   * @param [options.bundles] The bundles to read, by default all.
   * @param [options.start=0] The first element.
   * @param [options.count=count - start] The elements to read.
   */
  async read({
    bundles,
    start = 0,
    count = this.count - start,
    into
  } = {}) {
    const out = into ?? new ArrayData({ count });
    out.ensureCapacity(count);
    out.count = count;
    const reads = [];
    for (const name of bundles ?? Object.keys(this.bundles)) {
      const bundle = this.bundle(name);
      if (!(name in out.bundles)) {
        out.addBundle(name, bundle.def);
      }
      out.bundles[name].meta = { ...bundle.meta };
      const packing = bundle.def.packing;
      if (start % packing !== 0) {
        throw new Error(
          `Bundle ${name}: start must be a multiple of the packing ${packing}`
        );
      }
      const spans = bundle.layout.spans(
        start / packing,
        Math.ceil(count / packing)
      );
      for (const [label, channel] of Object.entries(bundle.channels)) {
        const components = ArrayFormats.info(channel.format).components;
        const dest = out.bundles[name].channels[label].data.subarray(
          0,
          count * components
        );
        reads.push(
          readTexels(
            this.renderer,
            channel.texture,
            channel.texelFormat,
            spans,
            dest
          )
        );
      }
    }
    await Promise.all(reads);
    return out;
  }
  /**
   * Copies elements from src on the GPU. The bundles must match.
   *
   * @param [options.bundles] The bundles to copy, by default those both hold.
   * @param [options.srcStart=0] The first element read.
   * @param [options.dstStart=0] The first element written.
   * @param [options.count=src.count - srcStart] The elements to copy.
   */
  copyFrom(src, {
    bundles,
    srcStart = 0,
    dstStart = 0,
    count
  } = {}) {
    const n = count ?? src.count - srcStart;
    if (dstStart + n > this.capacity || srcStart + n > src.capacity) {
      throw new Error(
        `Copy of ${n} elements from ${srcStart} to ${dstStart} is out of range`
      );
    }
    for (const name of bundles ?? Object.keys(this.bundles).filter((name2) => name2 in src.bundles)) {
      const to = this.bundle(name);
      const from = src.bundle(name);
      const packing = to.def.packing;
      if (from.def.packing !== packing || srcStart % packing !== 0 || dstStart % packing !== 0) {
        throw new Error(
          `Bundle ${name}: packings differ or starts are not multiples of ${packing}`
        );
      }
      const spans = TextureLayout.copySpans(
        from.layout,
        srcStart / packing,
        to.layout,
        dstStart / packing,
        Math.ceil(n / packing)
      );
      for (const [label, channel] of Object.entries(to.channels)) {
        const source = from.channels[label];
        if (source?.format !== channel.format) {
          throw new Error(
            `Channel ${name}.${label} missing or of another format`
          );
        }
        copyTexels(this.renderer, source.texture, channel.texture, spans);
      }
      to.meta = { ...from.meta };
    }
    this.count = Math.max(this.count, dstStart + n);
    this.version += 1;
  }
  /**
   * Reallocates the textures, discarding the contents.
   *
   * @param capacity The elements to hold.
   * @return False when the layouts stay the same.
   */
  setCapacity(capacity) {
    const unchanged = Object.values(this.anyBundles).every(
      (bundle) => TextureLayout.for(Math.ceil(capacity / bundle.def.packing)).texels === bundle.layout.texels
    );
    if (unchanged && this.capacity > 0) {
      return false;
    }
    this.allocate(capacity);
    this.count = 0;
    this.version += 1;
    return true;
  }
  /**
   * Grows at least twofold when smaller than capacity, discarding the contents.
   *
   * @param capacity The elements needed.
   * @return Whether it reallocated.
   */
  ensureCapacity(capacity) {
    if (capacity <= this.capacity) {
      return false;
    }
    return this.setCapacity(Math.max(capacity, this.capacity * 2));
  }
  /**
   * Narrows the type so compute writers are accepted.
   *
   * @return Whether compute can write these arrays.
   */
  hasStorage() {
    return this.storage === true;
  }
  /** Runs a writer over a range, and count becomes at least its end. */
  write(writer, range2) {
    writer.run(this, [{ writer, ...range2 }]);
    this.version += 1;
  }
  /**
   * Runs each writer kind together. Ranges should not overlap.
   */
  writeBatch(items) {
    const kinds = /* @__PURE__ */ new Map();
    for (const item of items) {
      kinds.set(item.writer.run, [...kinds.get(item.writer.run) ?? [], item]);
    }
    for (const [run, group] of kinds) {
      run(this, group);
    }
    this.version += 1;
  }
  /**
   * Swaps contents with other. Readers bound to either must be bound again.
   *
   * @param other Arrays of the same renderer and storage.
   */
  swap(other) {
    if (other.renderer !== this.renderer || other.storage !== this.storage) {
      throw new Error(
        "Cannot swap arrays of different renderers or storage settings"
      );
    }
    [this.bundles, other.bundles] = [other.bundles, this.bundles];
    [this.count, other.count] = [other.count, this.count];
    [this.capacity, other.capacity] = [other.capacity, this.capacity];
    [this.targets, other.targets] = [other.targets, this.targets];
    this.version += 1;
    other.version += 1;
  }
  /**
   * A cached render target over these channel textures. It throws for storage channels,
   * which three creates again when a render target marks them for update.
   */
  renderTarget(outputs) {
    const key = outputs.map(({ bundle, channel }) => `${bundle}.${channel}`).join(",");
    let target = this.targets.get(key);
    if (!target) {
      const layout = this.bundle(outputs[0].bundle).layout;
      const textures = outputs.map(({ bundle, channel }) => {
        if (this.bundle(bundle).layout.texels !== layout.texels) {
          throw new Error(
            "Writer outputs must share one texel layout (same packing)"
          );
        }
        const { texture, storage: storage2 } = this.bundle(bundle).channels[channel];
        if (storage2) {
          throw new Error(
            `Channel ${bundle}.${channel} is a storage texture: write it with a WgpuArrayWriter`
          );
        }
        return texture;
      });
      target = new THREE5.RenderTarget(layout.width, layout.height, {
        depth: layout.layers,
        depthBuffer: false,
        count: outputs.length
      });
      target.textures = textures;
      this.targets.set(key, target);
    }
    return target;
  }
  /** A bundle by name, throwing when it is missing. */
  bundle(name) {
    const bundle = this.anyBundles[name];
    if (!bundle) {
      throw new Error(`Bundle ${name} not in these GpuArrays`);
    }
    return bundle;
  }
  dispose() {
    this.releaseTextures();
    this.bundles = {};
    this.count = 0;
    this.capacity = 0;
  }
  allocate(capacity) {
    this.releaseTextures();
    const webgpu = isWebGPUBackend(this.renderer);
    const bundles = {};
    let allocated = Number.POSITIVE_INFINITY;
    for (const [name, def] of Object.entries(this.schema)) {
      if (!_GpuArrays.supports(def)) {
        throw new Error(`Bundle ${name} has CPU-only formats`);
      }
      const layout = TextureLayout.for(Math.ceil(capacity / def.packing));
      allocated = Math.min(allocated, layout.texels * def.packing);
      const channels = {};
      for (const [label, format] of Object.entries(def.channels)) {
        const { scalar, components } = ArrayFormats.info(format);
        const texelFormat = ArrayFormats.make(scalar, components * def.packing);
        const info = gpuFormatInfo(texelFormat);
        const storage2 = this.storage && info.storable;
        const texture = makeArrayTexture(
          `radix_${name}_${label}`,
          texelFormat,
          layout,
          { internalFormat: webgpu ? info.webgpu : info.gl, storage: storage2 }
        );
        this.renderer.initTexture(texture);
        channels[label] = { format, texelFormat, texture, storage: storage2 };
      }
      bundles[name] = {
        def,
        layout,
        channels,
        meta: { ...this.anyBundles[name]?.meta }
      };
    }
    this.bundles = bundles;
    this.capacity = Number.isFinite(allocated) ? allocated : capacity;
  }
  releaseTextures() {
    for (const target of this.targets.values()) {
      target.dispose();
    }
    this.targets.clear();
    for (const bundle of Object.values(this.anyBundles)) {
      for (const channel of Object.values(bundle.channels)) {
        channel.texture.dispose();
      }
    }
  }
  get anyBundles() {
    return this.bundles;
  }
};
function padded(values, start, length5) {
  if (start + length5 <= values.length) {
    return values.subarray(start, start + length5);
  }
  const out = new values.constructor(length5);
  out.set(values.subarray(start));
  return out;
}

// src/gpu/GpuArrayReader.ts
var { int: int2, ivec2, nodeObject, select: select3, uint: uint2, uniform: uniform2 } = TSL;
var ArrayTextureNode = class extends TextureNode {
  constructor(value, uvNode, levelNode, biasNode) {
    super(value, uvNode, levelNode, biasNode);
    this.updateMatrix = false;
  }
  setupUV(_builder, uvNode) {
    return uvNode;
  }
};
var GpuArrayReader = class {
  def;
  /** A uint uniform, past which load() reads zero. */
  count;
  // log2 and mask of the bound layout's height
  yBits;
  yMask;
  channels = {};
  /** Builds the reads of a bundle, bound to nothing. */
  constructor(def) {
    this.def = def;
    this.count = uniform2(0, "uint");
    this.yBits = uniform2(0, "uint");
    this.yMask = uniform2(0, "uint");
    for (const [label, format] of Object.entries(def.channels)) {
      const { scalar, components } = ArrayFormats.info(format);
      const texelFormat = ArrayFormats.make(scalar, components * def.packing);
      this.channels[label] = {
        format,
        texelFormat,
        node: nodeObject(new ArrayTextureNode(placeholder(texelFormat)))
      };
    }
  }
  /**
   * Reads a bundle of arrays from now on. Rebind after the arrays' count or
   * capacity changes.
   *
   * @param [arrays] The arrays, or none to read zero.
   */
  bind(arrays, name) {
    if (!arrays || !name) {
      this.count.value = 0;
      for (const label in this.channels) {
        const channel = this.channels[label];
        channel.node.value = placeholder(channel.texelFormat);
      }
      return this;
    }
    const source = arrays.bundle(name);
    if (source.def.packing !== this.def.packing) {
      throw new Error(
        `Bundle ${name} has packing ${source.def.packing}, the reader ${this.def.packing}`
      );
    }
    for (const label in this.channels) {
      const channel = this.channels[label];
      const texture = source.channels[label];
      if (texture?.format !== channel.format) {
        throw new Error(
          `Channel ${name}.${label} missing or not ${channel.format}`
        );
      }
      channel.node.value = texture.texture;
    }
    this.count.value = arrays.count;
    this.yBits.value = source.layout.yBits;
    this.yMask.value = source.layout.height - 1;
    return this;
  }
  /** Reads an element, typed by the channel's format, or zero past count. */
  load(channel, index) {
    const { node } = gpuFormatInfo(this.channel(channel).format);
    return select3(
      index.lessThan(this.count),
      this.fetch(channel, index),
      TSL[node](0)
    );
  }
  /** Reads an element without a bounds check. */
  fetch(channel, index) {
    const { format, node } = this.channel(channel);
    const components = ArrayFormats.info(format).components;
    const packing = this.def.packing;
    const { x, y, layer } = texelCoord(
      packing === 1 ? index : index.shiftRight(uint2(Math.log2(packing))),
      this.yBits,
      this.yMask
    );
    const texel = node.load(ivec2(int2(x), int2(y))).depth(int2(layer)).toVar();
    if (packing === 1) {
      return components === 1 ? texel.x : components === 2 ? texel.xy : texel;
    }
    const slot = index.bitAnd(uint2(packing - 1));
    return components === 1 ? texel.element(slot) : select3(slot.equal(uint2(0)), texel.xy, texel.zw);
  }
  channel(label) {
    const channel = this.channels[label];
    if (!channel) {
      throw new Error(`Channel ${label} not in the reader's bundle`);
    }
    return channel;
  }
};
var placeholders = /* @__PURE__ */ new Map();
function placeholder(texelFormat) {
  let texture = placeholders.get(texelFormat);
  if (!texture) {
    texture = makeArrayTexture(
      `radix_readerPlaceholder_${texelFormat}`,
      texelFormat,
      TextureLayout.for(1)
    );
    placeholders.set(texelFormat, texture);
  }
  return texture;
}

// src/gpu/GpuArrayWriter.ts
import * as THREE6 from "three/webgpu";
import {
  Node,
  NodeMaterial,
  OutputStructNode
} from "three/webgpu";
var {
  Discard,
  If: If2,
  float: float3,
  int: int3,
  ivec4,
  mix: mix2,
  positionGeometry,
  uint: uint3,
  uniform: uniform3,
  uvec2,
  uvec4,
  vec4: vec42
} = TSL;
var MAX_WRITER_CHANNELS = 4;
var MAX_WRITER_BYTES = 64;
function writerChannels(outputs) {
  const channels = [];
  const packings = /* @__PURE__ */ new Set();
  for (const [bundle, def] of Object.entries(outputs)) {
    packings.add(def.packing);
    for (const [channel, format] of Object.entries(def.channels)) {
      const { scalar, components } = ArrayFormats.info(format);
      channels.push({
        bundle,
        channel,
        texelFormat: ArrayFormats.make(scalar, components * def.packing)
      });
    }
  }
  if (channels.length === 0) {
    throw new Error("Writer has no output channels");
  }
  if (packings.size > 1) {
    throw new Error("Writer outputs must share one packing");
  }
  return { channels, packing: [...packings][0] };
}
function writerVars(channels) {
  const out = {};
  const vars = channels.map(({ bundle, channel, texelFormat }) => {
    const value = TSL[gpuFormatInfo(texelFormat).node](
      0
    ).toVar(`out_${bundle}_${channel}`);
    (out[bundle] ??= {})[channel] = value;
    return value;
  });
  return { out, vars };
}
function writeItemTexels(arrays, item) {
  const { writer } = item;
  const at = item.at ?? 0;
  if (at % writer.packing !== 0) {
    throw new Error(
      `Write at ${at} is not a multiple of the packing ${writer.packing}`
    );
  }
  for (const { bundle, channel, texelFormat } of writer.channels) {
    if (arrays.bundle(bundle).channels[channel]?.texelFormat !== texelFormat) {
      throw new Error(
        `Writer output ${bundle}.${channel} does not match the arrays`
      );
    }
  }
  if (at + item.count > arrays.capacity) {
    throw new Error(
      `Write of ${item.count} elements at ${at} exceeds capacity ${arrays.capacity}`
    );
  }
  return {
    start: at / writer.packing,
    end: Math.ceil((at + item.count) / writer.packing)
  };
}
function countWrites(arrays, items) {
  for (const item of items) {
    if (item.count > 0) {
      arrays.count = Math.max(
        arrays.count,
        Math.min(arrays.capacity, (item.at ?? 0) + item.count)
      );
    }
  }
}
var GpuArrayWriter = class {
  static MAX_CHANNELS = MAX_WRITER_CHANNELS;
  /** Bytes per texel, with rgba8unorm counted as 8. */
  static MAX_BYTES = MAX_WRITER_BYTES;
  outputs;
  /** The elements per texel. */
  packing;
  /** The channels in attachment order. */
  channels;
  material;
  storage = false;
  run = runWriters;
  /**
   * Builds the fragment pass.
   *
   * @param options.write Assigns each output channel a texel for index.
   * @param [options.label] Names the pipeline in WebGPU errors and debuggers,
   *   by default after the channels.
   */
  constructor({
    outputs,
    write,
    label
  }) {
    this.outputs = outputs;
    const { channels, packing } = writerChannels(outputs);
    this.channels = channels;
    this.packing = packing;
    let bytes2 = 0;
    for (const { bundle, channel, texelFormat } of channels) {
      const info = gpuFormatInfo(texelFormat);
      if (!info.renderable) {
        throw new Error(
          `Writer output ${bundle}.${channel}: ${texelFormat} is not renderable`
        );
      }
      const normalized8x4 = info.components === 4 && info.kind === "float" && ArrayFormats.info(texelFormat).scalarBytes === 1;
      bytes2 += normalized8x4 ? 8 : ArrayFormats.info(texelFormat).bytes;
    }
    if (channels.length > MAX_WRITER_CHANNELS || bytes2 > MAX_WRITER_BYTES) {
      throw new Error(
        `Writer writes ${channels.length} channels, ${bytes2} bytes per texel (1 to ${MAX_WRITER_CHANNELS}, at most ${MAX_WRITER_BYTES})`
      );
    }
    const range2 = (key) => uniform3(0, "uint").onObjectUpdate(
      ({ object }) => object.userData[key]
    );
    const r = {
      start: range2("start"),
      end: range2("end"),
      first: range2("first"),
      layer: range2("layer"),
      yBits: range2("yBits")
    };
    const rowStart = range2("rowStart");
    const rowEnd = range2("rowEnd");
    const height = range2("height");
    const flip = uniform3(1).onObjectUpdate(
      ({ object }) => object.userData.flip
    );
    const row = mix2(float3(rowStart), float3(rowEnd), positionGeometry.y);
    this.material = new NodeMaterial();
    this.material.name = label ?? `radix_write_${channels.map(({ bundle, channel }) => `${bundle}_${channel}`).join("_")}`;
    this.material.vertexNode = vec42(
      positionGeometry.x.mul(2).sub(1),
      flip.mul(float3(1).sub(row.mul(2).div(float3(height)))),
      0,
      1
    );
    this.material.fragmentNode = new WriterOutputNode(() => {
      const coord = uvec2(new FragCoordNode());
      const texel = r.layer.shiftLeft(r.yBits).bitOr(coord.y).shiftLeft(uint3(Math.log2(TextureLayout.WIDTH))).bitOr(coord.x).toVar();
      If2(texel.lessThan(r.start).or(texel.greaterThanEqual(r.end)), () => {
        Discard();
      });
      const { out, vars } = writerVars(channels);
      write(
        texel.sub(r.start).mul(uint3(packing)).add(r.first),
        out
      );
      return vars.map((value, i) => widen(channels[i].texelFormat, value));
    });
    this.material.blending = THREE6.NoBlending;
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.material.side = THREE6.DoubleSide;
  }
  dispose() {
    this.material.dispose();
  }
};
var quadPosition = new THREE6.Float32BufferAttribute(
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
  3
);
quadPosition.name = "radix_writerQuadPosition";
var quadIndex = new THREE6.Uint16BufferAttribute([0, 1, 2, 2, 1, 3], 1);
quadIndex.name = "radix_writerQuadIndex";
var quad = new THREE6.BufferGeometry();
quad.setAttribute("position", quadPosition);
quad.setIndex(quadIndex);
var scene = new THREE6.Scene();
var camera = new THREE6.OrthographicCamera(-1, 1, 1, -1, 0, 1);
var meshes = [];
function runWriters(arrays, items) {
  if (arrays.storage) {
    throw new Error(
      "GpuArrays made with storage: true take a WgpuArrayWriter, not a GpuArrayWriter"
    );
  }
  const renderer = arrays.renderer;
  const flip = isWebGPUBackend(renderer) ? 1 : -1;
  const groups = /* @__PURE__ */ new Map();
  for (const item of items) {
    if (item.count <= 0) {
      continue;
    }
    const writer = item.writer;
    const { start, end } = writeItemTexels(arrays, item);
    const target = arrays.renderTarget(writer.channels);
    groups.set(target, [
      ...groups.get(target) ?? [],
      { writer, start, end, first: item.first ?? 0 }
    ]);
  }
  const saved = {
    target: renderer.getRenderTarget(),
    layer: renderer.getActiveCubeFace(),
    level: renderer.getActiveMipmapLevel(),
    autoClear: renderer.autoClear,
    xr: renderer.xr.enabled
  };
  renderer.autoClear = false;
  renderer.xr.enabled = false;
  try {
    for (const [target, group] of groups) {
      const { width, height, yBits } = arrays.bundle(
        group[0].writer.channels[0].bundle
      ).layout;
      const layerSize = width * height;
      const firstLayer = Math.min(
        ...group.map((item) => Math.floor(item.start / layerSize))
      );
      const lastLayer = Math.max(
        ...group.map((item) => Math.floor((item.end - 1) / layerSize))
      );
      for (let layer = firstLayer; layer <= lastLayer; layer += 1) {
        scene.clear();
        for (const item of group) {
          const start = Math.max(item.start, layer * layerSize);
          const end = Math.min(item.end, (layer + 1) * layerSize);
          if (start >= end) {
            continue;
          }
          const mesh = meshes[scene.children.length] ??= Object.assign(
            new THREE6.Mesh(quad),
            { frustumCulled: false }
          );
          mesh.material = item.writer.material;
          const range2 = {
            start: item.start,
            end: item.end,
            first: item.first,
            layer,
            height,
            yBits,
            flip,
            rowStart: Math.floor((start - layer * layerSize) / width),
            rowEnd: Math.ceil((end - layer * layerSize) / width)
          };
          mesh.userData = range2;
          scene.add(mesh);
        }
        renderer.setRenderTarget(target, layer);
        renderer.render(scene, camera);
      }
    }
  } finally {
    scene.clear();
    renderer.setRenderTarget(saved.target, saved.layer, saved.level);
    renderer.autoClear = saved.autoClear;
    renderer.xr.enabled = saved.xr;
  }
  countWrites(arrays, items);
}
function widen(texelFormat, value) {
  const { components, kind } = gpuFormatInfo(texelFormat);
  if (components === 4) {
    return value;
  }
  const make = kind === "uint" ? uvec4 : kind === "sint" ? ivec4 : vec42;
  const zero = kind === "uint" ? uint3(0) : kind === "sint" ? int3(0) : float3(0);
  return components === 1 ? make(value, zero, zero, zero) : make(value, zero, zero);
}
var FragCoordNode = class extends Node {
  constructor() {
    super("vec2");
  }
  generate(builder) {
    return builder.getFragCoord();
  }
};
var WriterOutputNode = class extends OutputStructNode {
  body;
  constructor(body) {
    super();
    this.body = body;
  }
  setup(builder) {
    const stacks = builder;
    const stack = stacks.addStack();
    const members = this.body();
    stacks.removeStack();
    stack.outputNode = members[0];
    this.members = [stack, ...members.slice(1)];
    return super.setup(builder);
  }
};

// src/gpu/math.tsl.ts
var {
  Break,
  Fn: Fn3,
  If: If3,
  Loop,
  abs: abs2,
  atan,
  cos: cos2,
  cross,
  dot,
  float: float4,
  inverseSqrt,
  mat3,
  max: max3,
  normalize: normalize2,
  select: select4,
  sin: sin2,
  struct,
  transpose,
  vec3: vec33,
  vec4: vec43
} = TSL;
var Eigens = struct({ values: "vec3", basis: "mat3" }, "SplatEigens");
var quatRotate = Fn3(([q, v]) => {
  const t = cross(q.xyz, v).mul(2).toVar();
  return v.add(q.w.mul(t)).add(cross(q.xyz, t));
});
var quatMul = Fn3(
  ([q1, q2]) => vec43(
    q1.w.mul(q2.x).add(q1.x.mul(q2.w)).add(q1.y.mul(q2.z)).sub(q1.z.mul(q2.y)),
    q1.w.mul(q2.y).sub(q1.x.mul(q2.z)).add(q1.y.mul(q2.w)).add(q1.z.mul(q2.x)),
    q1.w.mul(q2.z).add(q1.x.mul(q2.y)).sub(q1.y.mul(q2.x)).add(q1.z.mul(q2.w)),
    q1.w.mul(q2.w).sub(q1.x.mul(q2.x)).sub(q1.y.mul(q2.y)).sub(q1.z.mul(q2.z))
  )
);
var scaleQuatMatrix = Fn3(([s, q]) => {
  return mat3(
    vec33(
      s.x.mul(float4(1).sub(float4(2).mul(q.y.mul(q.y).add(q.z.mul(q.z))))),
      s.x.mul(float4(2).mul(q.x.mul(q.y).add(q.w.mul(q.z)))),
      s.x.mul(float4(2).mul(q.x.mul(q.z).sub(q.w.mul(q.y))))
    ),
    vec33(
      s.y.mul(float4(2).mul(q.x.mul(q.y).sub(q.w.mul(q.z)))),
      s.y.mul(float4(1).sub(float4(2).mul(q.x.mul(q.x).add(q.z.mul(q.z))))),
      s.y.mul(float4(2).mul(q.y.mul(q.z).add(q.w.mul(q.x))))
    ),
    vec33(
      s.z.mul(float4(2).mul(q.x.mul(q.z).add(q.w.mul(q.y)))),
      s.z.mul(float4(2).mul(q.y.mul(q.z).sub(q.w.mul(q.x)))),
      s.z.mul(float4(1).sub(float4(2).mul(q.x.mul(q.x).add(q.y.mul(q.y)))))
    )
  );
});
var symEigens = Fn3(([xxyyzz, xyxzyz]) => {
  const a00 = xxyyzz.x.toVar();
  const a11 = xxyyzz.y.toVar();
  const a22 = xxyyzz.z.toVar();
  const a01 = xyxzyz.x.toVar();
  const a02 = xyxzyz.y.toVar();
  const a12 = xyxzyz.z.toVar();
  const r0 = vec33(1, 0, 0).toVar();
  const r1 = vec33(0, 1, 0).toVar();
  const r2 = vec33(0, 0, 1).toVar();
  Loop(16, () => {
    const tol = float4(1e-14);
    const done = a01.mul(a01).lessThanEqual(tol.mul(abs2(a00.mul(a11)))).and(a02.mul(a02).lessThanEqual(tol.mul(abs2(a00.mul(a22))))).and(a12.mul(a12).lessThanEqual(tol.mul(abs2(a11.mul(a22)))));
    If3(done, () => {
      Break();
    });
    const is12 = abs2(a12).greaterThan(max3(abs2(a01), abs2(a02))).toVar();
    const is02 = abs2(a02).greaterThan(abs2(a01)).and(is12.not()).toVar();
    const is01 = is12.or(is02).not().toVar();
    const app = select4(is12, a11, a00).toVar();
    const aqq = select4(is01, a11, a22).toVar();
    const apq = select4(is12, a12, select4(is02, a02, a01)).toVar();
    const akp = select4(is01, a02, a01).toVar();
    const akq = select4(is12, a02, a12).toVar();
    const rp = select4(is12, r1, r0).toVar();
    const rq = select4(is01, r1, r2).toVar();
    const phi = atan(apq.mul(2), aqq.sub(app)).mul(0.5);
    const c = cos2(phi).toVar();
    const s = sin2(phi).toVar();
    const pp = c.mul(c.mul(app).sub(s.mul(apq))).sub(s.mul(c.mul(apq).sub(s.mul(aqq)))).toVar();
    const qq = s.mul(s.mul(app).add(c.mul(apq))).add(c.mul(s.mul(apq).add(c.mul(aqq)))).toVar();
    const kp = c.mul(akp).sub(s.mul(akq)).toVar();
    const kq = s.mul(akp).add(c.mul(akq)).toVar();
    const np = c.mul(rp).sub(s.mul(rq)).toVar();
    const nq = s.mul(rp).add(c.mul(rq)).toVar();
    const zero = float4(0);
    a00.assign(select4(is12, a00, pp));
    a11.assign(select4(is01, qq, select4(is12, pp, a11)));
    a22.assign(select4(is01, a22, qq));
    a01.assign(select4(is01, zero, kp));
    a02.assign(select4(is02, zero, select4(is01, kp, kq)));
    a12.assign(select4(is12, zero, kq));
    r0.assign(select4(is12, r0, np));
    r1.assign(select4(is01, nq, select4(is12, np, r1)));
    r2.assign(select4(is01, r2, nq));
  });
  const l0 = a00.toVar();
  const l1 = a11.toVar();
  const l2 = a22.toVar();
  const v0 = normalize2(r0).toVar();
  const v1 = normalize2(r1).toVar();
  const v2 = normalize2(r2).toVar();
  const swap = (la, lb, va, vb) => {
    If3(la.lessThan(lb), () => {
      const l = la.toVar();
      la.assign(lb);
      lb.assign(l);
      const w = va.toVar();
      va.assign(vb);
      vb.assign(w);
    });
  };
  swap(l0, l1, v0, v1);
  swap(l0, l2, v0, v2);
  swap(l1, l2, v1, v2);
  If3(dot(cross(v0, v1), v2).lessThan(0), () => {
    v2.assign(v2.negate());
  });
  return Eigens(vec33(l0, l1, l2), mat3(v0, v1, v2));
});
var basisToQuat = Fn3(([basis3]) => {
  const x = basis3.element(0).toVar();
  const y = basis3.element(1).toVar();
  const z = basis3.element(2).toVar();
  const q = vec43(0).toVar();
  const set = (four, make) => {
    const inv = inverseSqrt(max3(four, 1e-30)).mul(0.5).toVar();
    q.assign(make(inv));
  };
  If3(z.z.lessThanEqual(0), () => {
    const dif10 = y.y.sub(x.x).toVar();
    const omm22 = float4(1).sub(z.z).toVar();
    If3(dif10.lessThanEqual(0), () => {
      const four = omm22.sub(dif10).toVar();
      set(
        four,
        (inv) => vec43(
          four.mul(inv),
          x.y.add(y.x).mul(inv),
          x.z.add(z.x).mul(inv),
          y.z.sub(z.y).mul(inv)
        )
      );
    }).Else(() => {
      const four = omm22.add(dif10).toVar();
      set(
        four,
        (inv) => vec43(
          x.y.add(y.x).mul(inv),
          four.mul(inv),
          y.z.add(z.y).mul(inv),
          z.x.sub(x.z).mul(inv)
        )
      );
    });
  }).Else(() => {
    const sum10 = y.y.add(x.x).toVar();
    const opm22 = float4(1).add(z.z).toVar();
    If3(sum10.lessThanEqual(0), () => {
      const four = opm22.sub(sum10).toVar();
      set(
        four,
        (inv) => vec43(
          x.z.add(z.x).mul(inv),
          y.z.add(z.y).mul(inv),
          four.mul(inv),
          x.y.sub(y.x).mul(inv)
        )
      );
    }).Else(() => {
      const four = opm22.add(sum10).toVar();
      set(
        four,
        (inv) => vec43(
          y.z.sub(z.y).mul(inv),
          z.x.sub(x.z).mul(inv),
          x.y.sub(y.x).mul(inv),
          four.mul(inv)
        )
      );
    });
  });
  q.assign(normalize2(q));
  return select4(q.w.lessThan(0), q.negate(), q);
});
var GpuSplatMath = class {
  /** Rotates a vector by a unit quaternion. */
  static quatRotate = quatRotate;
  /** Multiplies quaternions, q1 applied after q2. */
  static quatMul = quatMul;
  static quatConj(q) {
    return vec43(q.xyz.negate(), q.w);
  }
  /** The upper-left 3x3 of a mat4, since WGSL has no mat3x3(mat4x4) constructor. */
  static mat3FromMat4(m) {
    return mat3(m.element(0).xyz, m.element(1).xyz, m.element(2).xyz);
  }
  /**
   * R(q) * diag(s), as columns.
   *
   * @param quat The unit quaternion.
   */
  static scaleQuatMatrix = scaleQuatMatrix;
  /** The covariance M M^T with M = R(q) diag(scales), normalizing q. */
  static covFromScaleQuat(scales, quat) {
    const m = scaleQuatMatrix(scales, normalize2(quat)).toVar();
    return m.mul(transpose(m));
  }
  /** The symmetric matrix of a covariance. */
  static covMatrix(xxyyzz, xyxzyz) {
    const d = xxyyzz.toVar();
    const o = xyxzyz.toVar();
    return mat3(vec33(d.x, o.x, o.y), vec33(o.x, d.y, o.z), vec33(o.y, o.z, d.z));
  }
  /**
   * Diagonalizes a symmetric matrix by Jacobi rotations.
   *
   * @return A struct of descending eigenvalues in "values" and right-handed
   *   eigenvector columns in "basis".
   */
  static symEigens = symEigens;
  /**
   * The quaternion of an orthonormal basis, with w >= 0.
   *
   * @param basis The basis, as columns.
   */
  static basisToQuat = basisToQuat;
};

// src/gpu/sh.tsl.ts
var {
  If: If4,
  exp2,
  float: float5,
  int: int4,
  max: max4,
  min: min2,
  normalize: normalize3,
  select: select5,
  uint: uint4,
  uniform: uniform4,
  vec3: vec34
} = TSL;
var COMPONENTS = ["x", "y", "z", "w"];
var wordOf = (texel, w) => texel(w >> 2)[COMPONENTS[w & 3]];
var byteOf = (texel, b) => wordOf(texel, b >> 2).shiftRight(uint4((b & 3) * 8)).bitAnd(uint4(255));
var range = (band) => Array.from(
  { length: Sh.COEFFICIENTS[band] - Sh.COEFFICIENTS[band - 1] },
  (_, i) => Sh.COEFFICIENTS[band - 1] + i
);
var ext2 = {
  name: "ext",
  decodeBand: (band, texel) => range(band).map((k) => GpuEncoding.decodeExtRgb(wordOf(texel, k)))
};
var PACKED_BAND_START = [0, 0, 10, 26, 48];
var packed2 = {
  name: "packed",
  decodeBand(band, texel) {
    const start = PACKED_BAND_START[band];
    const code = byteOf(texel, start).toVar();
    const scale = select5(
      code.equal(uint4(0)),
      float5(0),
      exp2(float5(code).sub(192).div(16))
    ).div(127).mul(2 ** -24).toVar();
    const signed = (b) => float5(
      int4(
        wordOf(texel, b >> 2).shiftLeft(uint4(24 - (b & 3) * 8)).bitAnd(uint4(4278190080))
      )
    );
    const first = Sh.COEFFICIENTS[band - 1];
    return range(band).map((k) => {
      const at = start + 1 + (k - first) * 3;
      return vec34(signed(at), signed(at + 1), signed(at + 2)).mul(scale);
    });
  }
};
var CODECS2 = { ext: ext2, packed: packed2 };
function basis2(band, d, squares) {
  const { x, y, z } = d;
  if (band === 1) {
    return [y.mul(-0.4886025), z.mul(0.4886025), x.mul(-0.4886025)];
  }
  const xx = squares.xx ??= x.mul(x).toVar();
  const yy = squares.yy ??= y.mul(y).toVar();
  const zz = squares.zz ??= z.mul(z).toVar();
  if (band === 2) {
    return [
      x.mul(y).mul(1.0925484),
      y.mul(z).mul(-1.0925484),
      zz.mul(2).sub(xx).sub(yy).mul(0.3153916),
      x.mul(z).mul(-1.0925484),
      xx.sub(yy).mul(0.5462742)
    ];
  }
  if (band === 3) {
    return [
      y.mul(xx.mul(3).sub(yy)).mul(-0.5900436),
      x.mul(y).mul(z).mul(2.8906114),
      y.mul(zz.mul(4).sub(xx).sub(yy)).mul(-0.4570458),
      z.mul(zz.mul(2).sub(xx.mul(3)).sub(yy.mul(3))).mul(0.3731763),
      x.mul(zz.mul(4).sub(xx).sub(yy)).mul(-0.4570458),
      z.mul(xx.sub(yy)).mul(1.4453057),
      x.mul(xx.sub(yy.mul(3))).mul(-0.5900436)
    ];
  }
  const zz7m1 = zz.mul(7).sub(1).toVar();
  const zz7m3 = zz.mul(7).sub(3).toVar();
  return [
    x.mul(y).mul(xx.sub(yy)).mul(2.5033429),
    y.mul(z).mul(xx.mul(3).sub(yy)).mul(-1.7701308),
    x.mul(y).mul(zz7m1).mul(0.9461747),
    y.mul(z).mul(zz7m3).mul(-0.6690465),
    zz.mul(zz.mul(35).sub(30)).add(3).mul(0.1057855),
    x.mul(z).mul(zz7m3).mul(-0.6690465),
    xx.sub(yy).mul(zz7m1).mul(0.4730873),
    x.mul(z).mul(xx.sub(yy.mul(3))).mul(-1.7701308),
    xx.mul(xx.sub(yy.mul(3))).sub(yy.mul(xx.mul(3).sub(yy))).mul(0.6258357)
  ];
}
var GpuSh = class _GpuSh {
  /**
   * The drawn degree cap, set per object from objectParams.maxShDegree.
   *
   * @default Sh.MAX_DEGREE
   */
  static maxDegree = uniform4(Sh.MAX_DEGREE, "uint");
  static codec(name) {
    return CODECS2[Sh.codec(name).name];
  }
  /**
   * The SH color along a unit direction. coefficients(b) runs in a branch on
   * min(maxDegree, limit) >= b, nested in band b - 1's.
   *
   * @param dir The unit direction.
   * @param coefficients Gives a band's vec3 coefficients.
   * @param [options.cap=true] Whether to branch on the degree cap.
   * @param [options.limit] A uint node that also caps the degree.
   */
  static evaluate(dir, degree, coefficients, { cap = true, limit } = {}) {
    const d = dir.toVar();
    const sum = vec34(0, 0, 0).toVar();
    const top = cap ? (limit ? min2(_GpuSh.maxDegree, limit) : _GpuSh.maxDegree).toVar() : void 0;
    const squares = {};
    const add = (band) => {
      const values = coefficients(band);
      sum.addAssign(
        basis2(band, d, squares).reduce(
          (total, w, k) => total.add(values[k].mul(w)),
          vec34(0, 0, 0)
        )
      );
      if (band < degree) {
        next(band + 1);
      }
    };
    const next = (band) => top ? If4(top.greaterThanEqual(uint4(band)), () => add(band)) : add(band);
    if (degree >= 1) {
      next(1);
    }
    return sum;
  }
};
var GpuShReader = class _GpuShReader {
  codec;
  degree;
  /** Whether it reads labels and palette entries rather than per-splat SH. */
  palette;
  gpuCodec;
  // Per-splat channels, so a lower-degree bundle binds what it has
  channels;
  labels;
  stride;
  // The degree of the SH bound, 0 for none
  bound;
  /**
   * Builds a reader, bound to nothing.
   *
   * @param [options.palette=false] Whether to read labels and palette entries.
   */
  constructor({
    codec,
    degree,
    palette = false
  }) {
    this.codec = codec;
    this.degree = degree;
    this.palette = palette;
    this.gpuCodec = GpuSh.codec(codec);
    const names = palette ? ["shEntries"] : Object.keys(Sh.bundle(this.codec, degree).channels);
    this.channels = names.map((name) => ({
      name,
      reader: new GpuArrayReader(defineBundle({ [name]: "uint32x4" }))
    }));
    this.labels = palette ? new GpuArrayReader(Sh.LABEL) : void 0;
    this.stride = uniform4(1, "uint");
    this.bound = uniform4(0, "uint");
  }
  /**
   * A reader of the SH in arrays and a palette.
   *
   * @param [options.degree=Sh.MAX_DEGREE] The highest band, 0 for no reader.
   * @return The reader, or undefined without SH.
   */
  static for(arrays, { palette, degree } = {}) {
    const found = _GpuShReader.find(arrays, palette);
    if (!found || degree === 0) {
      return void 0;
    }
    return new _GpuShReader({
      codec: found.codec,
      degree: Math.min(degree ?? Sh.MAX_DEGREE, found.degree),
      palette: found.palette
    });
  }
  /**
   * What SH arrays and a palette hold.
   *
   * @return The codec, the degree and whether it is a palette, or undefined
   *   without SH.
   */
  static find(arrays, palette) {
    if (palette && arrays.bundles.shLabel) {
      const meta = palette.bundle("shPalette").meta;
      return {
        codec: Sh.codec(meta.codec).name,
        degree: meta.degree,
        palette: true
      };
    }
    const found = Sh.find(arrays.bundles);
    return found && { codec: found.codec, degree: found.degree, palette: false };
  }
  /**
   * Reads the SH of arrays from now on. Lower degrees read what they have, and
   * no SH reads zero.
   */
  bind(arrays, palette) {
    if (this.labels) {
      const ok = !!(arrays?.bundles.shLabel && palette?.bundles.shPalette);
      const meta = ok ? palette.bundle("shPalette").meta : void 0;
      const usable2 = ok && meta.codec === this.codec;
      this.labels.bind(usable2 ? arrays : void 0, "shLabel");
      this.channels[0].reader.bind(usable2 ? palette : void 0, "shPalette");
      this.stride.value = meta?.stride ?? 1;
      this.bound.value = usable2 ? Math.min(this.degree, meta.degree) : 0;
      return this;
    }
    const found = arrays && Sh.find(arrays.bundles);
    const usable = found?.codec === this.codec ? found : void 0;
    const bundle = usable && arrays.bundle(usable.name);
    for (const { name, reader } of this.channels) {
      reader.bind(bundle?.channels[name] ? arrays : void 0, usable?.name);
    }
    this.bound.value = usable ? Math.min(this.degree, usable.degree) : 0;
    return this;
  }
  // Loads each texel once and keeps it, so use it in one scope or nested ones
  texels(index) {
    const loaded = [];
    let first;
    return (j) => {
      if (!loaded[j]) {
        if (this.labels) {
          first ??= uint4(this.labels.load("label", index)).mul(this.stride).toVar();
          loaded[j] = this.channels[0].reader.load("shEntries", first.add(uint4(j))).toVar();
        } else {
          loaded[j] = this.channels[j].reader.load(this.channels[j].name, index).toVar();
        }
      }
      return loaded[j];
    };
  }
  decode(band, texel) {
    return this.gpuCodec.decodeBand(band, texel);
  }
  /**
   * Decodes a band of a stored splat.
   *
   * @param index The stored splat's index.
   * @return Its vec3 coefficients.
   */
  band(index, band) {
    return this.decode(band, this.texels(index));
  }
  /**
   * Decodes every band through the reader's degree, ignoring the cap.
   *
   * @param index The stored splat's index.
   * @return The vec3 coefficients.
   */
  coefficients(index) {
    const texel = this.texels(index);
    return [1, 2, 3, 4].filter((b) => b <= this.degree).flatMap((b) => this.decode(b, texel));
  }
  /**
   * The SH color of a stored splat. Add it to rgb and clamp at 0.
   *
   * @param index The stored splat's index.
   * @param origin The viewpoint, in the splats' space.
   * @param center The splat's center, in the splats' space.
   */
  color(index, origin, center) {
    const texel = this.texels(index.toVar());
    return GpuSh.evaluate(
      normalize3(center.sub(origin)),
      this.degree,
      (band) => this.decode(band, texel),
      { limit: this.bound }
    );
  }
  /**
   * Adds the SH color to a splat's rgb, clamped at 0.
   *
   * @param splat A splat node of either form.
   * @param index The stored splat's index.
   * @param origin The viewpoint, in the splats' space.
   */
  apply(splat, index, origin) {
    const out = splat.toVar();
    const rgb2 = out.get("rgb");
    rgb2.assign(
      max4(rgb2.add(this.color(index, origin, out.get("center"))), vec34(0, 0, 0))
    );
    return out;
  }
};
var GpuShPalette = class {
  static upload(renderer, palette) {
    return GpuArrays.fromData(renderer, palette.data);
  }
  /**
   * Makes an empty palette for a GPU writer to fill.
   *
   * @param options.size The entries.
   * @param [options.stride=ShPalette.strideOf(codec, degree)] Texels per entry.
   * @param [options.storage=false] Whether compute can write it.
   */
  static create(renderer, {
    codec,
    degree,
    size,
    stride,
    storage: storage2
  }) {
    const s = stride ?? ShPalette.strideOf(codec, degree);
    const arrays = new GpuArrays({
      renderer,
      bundles: { shPalette: ShPalette.BUNDLE },
      capacity: size * s,
      storage: storage2
    });
    arrays.bundle("shPalette").meta = { codec, degree, size, stride: s };
    return arrays;
  }
};

// src/gpu/sortKey.tsl.ts
var { clamp: clamp3, floatBitsToUint, floor: floor2, max: max5, min: min3, select: select6, uint: uint5, uvec4: uvec42, vec4: vec44 } = TSL;
var GpuSortKeys = class _GpuSortKeys {
  /** The invalid key of a width, all ones. */
  static invalid(bits) {
    return select6(
      bits.equal(uint5(32)),
      uint5(4294967295),
      uint5(1).shiftLeft(bits).sub(uint5(1))
    );
  }
  /**
   * The key of a distance. Non-finite distances give the invalid key.
   *
   * @param distance A distance of 0 or more.
   */
  static compute(distance, bits) {
    const mask = _GpuSortKeys.invalid(bits).toVar();
    const validMax = uint5(255).shiftLeft(bits.sub(uint5(8))).sub(uint5(1));
    const f = floatBitsToUint(max5(distance, 0)).toVar();
    const q16 = clamp3(f, uint5(SortKeys.KEY16_LO), uint5(SortKeys.KEY16_HI)).sub(uint5(SortKeys.KEY16_LO)).shiftRight(uint5(13));
    const q = select6(
      bits.equal(uint5(32)),
      f,
      select6(bits.equal(uint5(24)), f.shiftRight(uint5(7)), q16)
    );
    return select6(
      f.lessThan(uint5(2139095040)),
      min3(mask.bitXor(q), validMax),
      mask
    );
  }
  /** A key as an RGBA8 texel of SortKeys.KEYS, each byte as byte / 255. */
  static pack(key) {
    return vec44(
      uvec42(
        key,
        key.shiftRight(uint5(8)),
        key.shiftRight(uint5(16)),
        key.shiftRight(uint5(24))
      ).bitAnd(uvec42(255))
    ).div(255);
  }
  /** The key of an RGBA8 texel, each byte read as round(v * 255). */
  static unpack(rgba) {
    const bytes2 = uvec42(floor2(rgba.mul(255).add(0.5))).toVar();
    return bytes2.x.bitOr(bytes2.y.shiftLeft(uint5(8))).bitOr(bytes2.z.shiftLeft(uint5(16))).bitOr(bytes2.w.shiftLeft(uint5(24)));
  }
};

// src/gpu/splatGenerator.ts
import * as THREE7 from "three/webgpu";
var { uniform: uniform5 } = TSL;
function makeContext() {
  const values = {
    viewOrigin: new THREE7.Vector3(),
    viewForward: new THREE7.Vector3(0, 0, -1),
    objectToHead: new THREE7.Matrix4(),
    headToObject: new THREE7.Matrix4(),
    objectToWorld: new THREE7.Matrix4()
  };
  const nodes3 = {
    viewOrigin: uniform5(values.viewOrigin),
    viewForward: uniform5(values.viewForward),
    objectToHead: uniform5(values.objectToHead),
    headToObject: uniform5(values.headToObject),
    objectToWorld: uniform5(values.objectToWorld)
  };
  const set = (toWorld, toHead) => {
    values.objectToWorld.copy(toWorld);
    values.objectToHead.copy(toHead);
    values.headToObject.copy(toHead).invert();
    values.viewOrigin.setFromMatrixPosition(values.headToObject);
    values.viewForward.set(0, 0, -1).transformDirection(values.headToObject);
  };
  return { nodes: nodes3, values, set };
}
var generatorContext = makeContext();
var modifierContext = makeContext();
var SplatGenerator = {
  /** The generator context, for code outside a generator call. */
  context: generatorContext.nodes,
  /**
   * A generator of stored splats at remap(i). Make it once, so every object
   * shares one program.
   *
   * @param [options.layout="extSplats"] The layout of the splat arrays.
   * @param [options.remap] "indices" to read an index list, or a TSL function
   *   of the index, by default the index itself.
   * @param [options.modifiers=[]] Functions run in turn after the SH is added.
   */
  fromSplats({
    layout = "extSplats",
    remap,
    modifiers = [],
    sh
  } = {}) {
    const reader = GpuSplatReader.for(layout);
    const list = remap === "indices" ? new GpuArrayReader(ArrayData.INDICES) : void 0;
    const shReader = sh ? new GpuShReader(sh) : void 0;
    const at = (i) => list ? list.load("index", i) : typeof remap === "function" ? remap(i) : i;
    const bind = ({ splats, indices, shPalette }) => {
      reader.bind(splats);
      shReader?.bind(splats, shPalette);
      if (list) {
        if (!indices) {
          throw new Error(
            'SplatGenerator.fromSplats: remap "indices" needs { splats, indices } as data'
          );
        }
        list.bind(indices, "indices");
      }
    };
    const withSh = (load2) => (i, context = generatorContext.nodes) => {
      if (!shReader) {
        return load2(at(i));
      }
      const stored = at(i).toVar();
      return shReader.apply(load2(stored), stored, context.viewOrigin);
    };
    const loadSplat = withSh((i) => reader.loadSplat(i));
    if (modifiers.length === 0) {
      return {
        generateSplat: loadSplat,
        generateCovSplat: withSh((i) => reader.loadCovSplat(i)),
        bind
      };
    }
    return {
      generateSplat: (i, context = generatorContext.nodes) => modifiers.reduce(
        (splat, modifier) => modifier(splat, context),
        loadSplat(i, context)
      ),
      bind
    };
  },
  /**
   * fromSplats for the arrays' layout and SH, shared per kind unless modifiers
   * are given.
   *
   * @param [options.remap] "indices" to read an index list.
   * @param [options.modifiers] Functions run in turn, which make a generator of
   *   its own.
   * @param [options.sh] Caps the SH degree, 0 or false for none.
   */
  forArrays(arrays, {
    remap,
    modifiers,
    sh,
    shPalette
  } = {}) {
    const layout = Splats.findBundle(
      arrays.bundles
    )?.layout;
    if (!layout) {
      throw new Error(
        "SplatGenerator.forArrays: no splat bundle in these arrays"
      );
    }
    const found = sh === false || sh === 0 ? void 0 : GpuShReader.find(arrays, shPalette);
    const shOptions = found && {
      codec: found.codec,
      degree: Math.min(sh || 4, found.degree),
      palette: found.palette
    };
    if (modifiers) {
      return SplatGenerator.fromSplats({
        layout,
        remap,
        modifiers,
        sh: shOptions
      });
    }
    const key = `${layout}|${remap ?? ""}|${shOptions ? `${shOptions.codec}|${shOptions.degree}|${shOptions.palette}` : ""}`;
    let generator = shared.get(key);
    if (!generator) {
      generator = SplatGenerator.fromSplats({ layout, remap, sh: shOptions });
      shared.set(key, generator);
    }
    return generator;
  },
  /**
   * An index list as GpuArrays.
   *
   * @param [into] Arrays to upload into instead of new ones.
   */
  indices(renderer, list, into) {
    const data = new ArrayData({ count: list.length }).addBundle(
      "indices",
      ArrayData.INDICES
    );
    data.bundles.indices.channels.index.data.set(list);
    const arrays = into ?? new GpuArrays({ renderer, bundles: { indices: ArrayData.INDICES } });
    arrays.upload(data);
    return arrays;
  },
  /**
   * Sets the context uniforms for an object's dispatch. The renderer calls it.
   *
   * @param [space] A modifier space's matrices to world and head.
   */
  setContext(objectToWorld, worldToHead, space) {
    generatorContext.set(
      objectToWorld,
      scratch.multiplyMatrices(worldToHead, objectToWorld)
    );
    if (space) {
      modifierContext.set(space.toWorld, space.toHead);
    }
  }
};
var shared = /* @__PURE__ */ new Map();
var scratch = new THREE7.Matrix4();

// src/gpu/splats.tsl.ts
var {
  Fn: Fn4,
  clamp: clamp4,
  exp: exp3,
  float: float6,
  floatBitsToUint: floatBitsToUint2,
  log,
  max: max6,
  min: min4,
  normalize: normalize4,
  select: select7,
  sign,
  sqrt,
  struct: struct2,
  uint: uint6,
  uintBitsToFloat: uintBitsToFloat2,
  uvec4: uvec43,
  vec3: vec35,
  vec4: vec45,
  abs: abs3
} = TSL;
var SplatStruct = struct2(
  {
    center: "vec3",
    scales: "vec3",
    quaternion: "vec4",
    rgb: "vec3",
    opacity: "float",
    index: "uint"
  },
  "Splat"
);
var PbrStruct = struct2(
  {
    normal: "vec3",
    roughness: "float",
    metallic: "float"
  },
  "SplatPbr"
);
var CovSplatStruct = struct2(
  {
    center: "vec3",
    xxyyzz: "vec3",
    xyxzyz: "vec3",
    rgb: "vec3",
    opacity: "float",
    normal: "vec3",
    index: "uint"
  },
  "CovSplat"
);
var EncodedSplat = struct2({ a: "uvec4", b: "uvec4" }, "EncodedSplat");
var lnHalf2 = (v) => GpuEncoding.encodeHalf(log(v));
var expHalf2 = (h) => exp3(GpuEncoding.decodeHalf(h));
var decodeExt = Fn4(([a, b]) => {
  const s = SplatStruct().toVar();
  s.get("center").assign(uintBitsToFloat2(a.xyz));
  s.get("opacity").assign(
    GpuEncoding.decodeLodOpacity(a.w.shiftRight(uint6(24)))
  );
  s.get("rgb").assign(GpuEncoding.decodeExtRgb(b.x));
  s.get("scales").assign(
    vec35(expHalf2(b.y), expHalf2(b.y.shiftRight(uint6(16))), expHalf2(b.z))
  );
  s.get("quaternion").assign(GpuEncoding.decodeQuatOct32(b.w));
  return s;
});
var decodeExtPbr = Fn4(([a, b]) => {
  const p = PbrStruct().toVar();
  p.get("normal").assign(GpuEncoding.decodeOct24(a.w.bitAnd(uint6(16777215))));
  p.get("roughness").assign(
    float6(b.z.shiftRight(uint6(16)).bitAnd(uint6(255))).div(255)
  );
  p.get("metallic").assign(float6(b.z.shiftRight(uint6(24))).div(255));
  return p;
});
var encodeExt = Fn4(([s, p]) => {
  const scales = s.get("scales").toVar();
  const a = uvec43(
    floatBitsToUint2(s.get("center")),
    GpuEncoding.encodeOct24(p.get("normal")).bitOr(
      GpuEncoding.encodeLodOpacity(s.get("opacity")).shiftLeft(uint6(24))
    )
  );
  const b = uvec43(
    GpuEncoding.encodeExtRgb(s.get("rgb")),
    lnHalf2(scales.x).bitOr(lnHalf2(scales.y).shiftLeft(uint6(16))),
    lnHalf2(scales.z).bitOr(GpuEncoding.encodeUnorm8(p.get("roughness")).shiftLeft(uint6(16))).bitOr(GpuEncoding.encodeUnorm8(p.get("metallic")).shiftLeft(uint6(24))),
    GpuEncoding.encodeQuatOct32(s.get("quaternion"))
  );
  return EncodedSplat(a, b);
});
var encodeCorrelation2 = Fn4(([value, a, b]) => {
  const c = clamp4(value.div(sqrt(a.mul(b))), -1, 1).toVar();
  return select7(
    c.equal(0),
    float6(0),
    sign(c).mul(clamp4(log(abs3(c)), -100, -1e-7))
  );
});
var decodeCorrelation2 = (encoded) => select7(
  encoded.equal(0),
  float6(0),
  sign(encoded).negate().mul(exp3(abs3(encoded).negate()))
);
var decodeCov = Fn4(([a, b]) => {
  const c = CovSplatStruct().toVar();
  c.get("center").assign(uintBitsToFloat2(a.xyz));
  c.get("normal").assign(GpuEncoding.decodeOct24(a.w.bitAnd(uint6(16777215))));
  c.get("opacity").assign(
    GpuEncoding.decodeLodOpacity(a.w.shiftRight(uint6(24)))
  );
  c.get("rgb").assign(GpuEncoding.decodeExtRgb(b.x));
  const d = vec35(
    expHalf2(b.y),
    expHalf2(b.y.shiftRight(uint6(16))),
    expHalf2(b.z)
  ).toVar();
  c.get("xxyyzz").assign(d);
  const correlations = vec35(
    decodeCorrelation2(GpuEncoding.decodeHalf(b.z.shiftRight(uint6(16)))),
    decodeCorrelation2(GpuEncoding.decodeHalf(b.w)),
    decodeCorrelation2(GpuEncoding.decodeHalf(b.w.shiftRight(uint6(16))))
  );
  c.get("xyxzyz").assign(
    correlations.mul(sqrt(vec35(d.x.mul(d.y), d.x.mul(d.z), d.y.mul(d.z))))
  );
  return c;
});
var encodeCov = Fn4(([c]) => {
  const d = c.get("xxyyzz").toVar();
  const o = c.get("xyxzyz").toVar();
  const a = uvec43(
    floatBitsToUint2(c.get("center")),
    GpuEncoding.encodeOct24(c.get("normal")).bitOr(
      GpuEncoding.encodeLodOpacity(c.get("opacity")).shiftLeft(uint6(24))
    )
  );
  const b = uvec43(
    GpuEncoding.encodeExtRgb(c.get("rgb")),
    lnHalf2(d.x).bitOr(lnHalf2(d.y).shiftLeft(uint6(16))),
    lnHalf2(d.z).bitOr(
      GpuEncoding.encodeHalf(encodeCorrelation2(o.x, d.x, d.y)).shiftLeft(
        uint6(16)
      )
    ),
    GpuEncoding.encodeHalf(encodeCorrelation2(o.y, d.x, d.z)).bitOr(
      GpuEncoding.encodeHalf(encodeCorrelation2(o.z, d.y, d.z)).shiftLeft(
        uint6(16)
      )
    )
  );
  return EncodedSplat(a, b);
});
var decodePacked = Fn4(([p, encoding]) => {
  const s = SplatStruct().toVar();
  const byte = (word, shift) => float6(word.shiftRight(uint6(shift)).bitAnd(uint6(255)));
  const color = (v) => encoding.x.add(v.div(255).mul(encoding.y.sub(encoding.x)));
  s.get("rgb").assign(
    vec35(color(byte(p.x, 0)), color(byte(p.x, 8)), color(byte(p.x, 16)))
  );
  s.get("opacity").assign(byte(p.x, 24).div(255));
  s.get("center").assign(
    vec35(
      GpuEncoding.decodeHalf(p.y),
      GpuEncoding.decodeHalf(p.y.shiftRight(uint6(16))),
      GpuEncoding.decodeHalf(p.z)
    )
  );
  const step = encoding.w.sub(encoding.z).div(254).toVar();
  const scale = (code) => select7(
    code.equal(0),
    float6(0),
    exp3(encoding.z.add(code.sub(1).mul(step)))
  );
  s.get("scales").assign(
    vec35(scale(byte(p.w, 0)), scale(byte(p.w, 8)), scale(byte(p.w, 16)))
  );
  s.get("quaternion").assign(
    GpuEncoding.decodeQuatOct24(
      p.z.shiftRight(uint6(16)).bitOr(p.w.shiftRight(uint6(24)).shiftLeft(uint6(16)))
    )
  );
  return s;
});
var encodePacked = Fn4(([s, encoding]) => {
  const rgb2 = s.get("rgb").sub(encoding.x).div(encoding.y.sub(encoding.x)).toVar();
  const x = GpuEncoding.encodeUnorm8(rgb2.x).bitOr(GpuEncoding.encodeUnorm8(rgb2.y).shiftLeft(uint6(8))).bitOr(GpuEncoding.encodeUnorm8(rgb2.z).shiftLeft(uint6(16))).bitOr(GpuEncoding.encodeUnorm8(s.get("opacity")).shiftLeft(uint6(24)));
  const step = encoding.w.sub(encoding.z).div(254).toVar();
  const scale = (v) => select7(
    v.lessThanEqual(0),
    uint6(0),
    uint6(
      clamp4(
        roundHalfUp(log(v).sub(encoding.z).div(step)).add(1),
        1,
        255
      )
    )
  );
  const scales = s.get("scales").toVar();
  const center = s.get("center").toVar();
  const quat = GpuEncoding.encodeQuatOct24(s.get("quaternion")).toVar();
  return uvec43(
    x,
    GpuEncoding.encodeHalf(center.x).bitOr(
      GpuEncoding.encodeHalf(center.y).shiftLeft(uint6(16))
    ),
    GpuEncoding.encodeHalf(center.z).bitOr(
      quat.bitAnd(uint6(65535)).shiftLeft(uint6(16))
    ),
    scale(scales.x).bitOr(scale(scales.y).shiftLeft(uint6(8))).bitOr(scale(scales.z).shiftLeft(uint6(16))).bitOr(quat.shiftRight(uint6(16)).shiftLeft(uint6(24)))
  );
});
var toCov = Fn4(([s]) => {
  const c = CovSplatStruct().toVar();
  c.get("center").assign(s.get("center"));
  c.get("rgb").assign(s.get("rgb"));
  c.get("opacity").assign(s.get("opacity"));
  c.get("normal").assign(vec35(0));
  c.get("index").assign(s.get("index"));
  const cov = GpuSplatMath.covFromScaleQuat(
    s.get("scales"),
    s.get("quaternion")
  ).toVar();
  c.get("xxyyzz").assign(
    vec35(cov.element(0).x, cov.element(1).y, cov.element(2).z)
  );
  c.get("xyxzyz").assign(
    vec35(cov.element(0).y, cov.element(0).z, cov.element(1).z)
  );
  return c;
});
var fromCov = Fn4(([c]) => {
  const s = SplatStruct().toVar();
  s.get("center").assign(c.get("center"));
  s.get("rgb").assign(c.get("rgb"));
  s.get("opacity").assign(c.get("opacity"));
  s.get("index").assign(c.get("index"));
  const eigens = GpuSplatMath.symEigens(
    c.get("xxyyzz"),
    c.get("xyxzyz")
  ).toVar();
  s.get("scales").assign(sqrt(max6(eigens.get("values"), vec35(0))));
  s.get("quaternion").assign(GpuSplatMath.basisToQuat(eigens.get("basis")));
  return s;
});
var encodingVec4 = (encoding) => encoding.isNode ? encoding : vec45(
  encoding.rgbMin,
  encoding.rgbMax,
  encoding.lnScaleMin,
  encoding.lnScaleMax
);
var GpuSplats = class _GpuSplats {
  /**
   * Builds a splat struct. Missing fields are zero.
   *
   * @param fields The center, scales, quaternion, rgb, opacity and index.
   */
  static Splat = SplatStruct;
  /**
   * Builds a covariance splat struct. Missing fields are zero.
   *
   * @param fields The center, xxyyzz, xyxzyz, rgb, opacity, normal and index.
   */
  static CovSplat = CovSplatStruct;
  /**
   * Builds a PBR struct. Missing fields are zero.
   *
   * @param fields The normal, roughness and metallic.
   */
  static Pbr = PbrStruct;
  /**
   * Decodes an ext splat.
   *
   * @param a The extA word.
   * @param b The extB word.
   */
  static decodeExt(a, b) {
    return decodeExt(a, b);
  }
  /**
   * Decodes an ext splat's PBR fields.
   *
   * @param a The extA word.
   * @param b The extB word.
   */
  static decodeExtPbr(a, b) {
    return decodeExtPbr(a, b);
  }
  /**
   * Encodes an ext splat.
   *
   * @return A struct of words a and b.
   */
  static encodeExt(s, p) {
    return encodeExt(s, p);
  }
  /**
   * Decodes a cov splat.
   *
   * @param a The covA word.
   * @param b The covB word.
   */
  static decodeCov(a, b) {
    return decodeCov(a, b);
  }
  /**
   * Encodes a cov splat.
   *
   * @return A struct of words a and b.
   */
  static encodeCov(c) {
    return encodeCov(c);
  }
  /**
   * Decodes a packed splat.
   *
   * @param [encoding=Splats.DEFAULT_PACKED_ENCODING] A PackedEncoding or a vec4
   *   node.
   */
  static decodePacked(p, encoding = Splats.DEFAULT_PACKED_ENCODING) {
    return decodePacked(p, encodingVec4(encoding));
  }
  /**
   * Encodes a packed splat.
   *
   * @param [encoding=Splats.DEFAULT_PACKED_ENCODING] A PackedEncoding or a vec4
   *   node.
   */
  static encodePacked(s, encoding = Splats.DEFAULT_PACKED_ENCODING) {
    return encodePacked(s, encodingVec4(encoding));
  }
  /**
   * Writes an ext splat to a writer's outputs.
   *
   * @param [pbr] Its PBR fields, by default no normal, roughness 0 and metallic
   *   0.
   */
  static storeExt(out, s, pbr) {
    const encoded = encodeExt(
      s,
      pbr ?? PbrStruct(vec35(0), float6(0), float6(0))
    ).toVar();
    out.extA.assign(encoded.get("a"));
    out.extB.assign(encoded.get("b"));
  }
  /** Writes a cov splat to a writer's outputs. */
  static storeCov(out, c) {
    const encoded = encodeCov(c).toVar();
    out.covA.assign(encoded.get("a"));
    out.covB.assign(encoded.get("b"));
  }
  /**
   * Writes a packed splat to a writer's output.
   *
   * @param [encoding=Splats.DEFAULT_PACKED_ENCODING] A PackedEncoding or a vec4
   *   node.
   */
  static storePacked(out, s, encoding = Splats.DEFAULT_PACKED_ENCODING) {
    out.packed.assign(encodePacked(s, encodingVec4(encoding)));
  }
  /** Converts a splat to covariance form, with a zero normal. */
  static toCov(s) {
    return toCov(s);
  }
  /** Converts a cov splat to 3DGS form by a Jacobi eigen decomposition. */
  static fromCov(c) {
    return fromCov(c);
  }
  /**
   * Generates a splat in 3DGS form, converting when the generator has only
   * covariances.
   *
   * @param [context=SplatGenerator.context] The generator context.
   */
  static splatOf(generator, index, context = generatorContext.nodes) {
    return generator.generateSplat ? generator.generateSplat(index, context) : _GpuSplats.fromCov(generator.generateCovSplat(index, context));
  }
  /**
   * Generates a splat in covariance form, converting when the generator has
   * only 3DGS splats.
   *
   * @param [context=SplatGenerator.context] The generator context.
   */
  static covSplatOf(generator, index, context = generatorContext.nodes) {
    return generator.generateCovSplat ? generator.generateCovSplat(index, context) : _GpuSplats.toCov(generator.generateSplat(index, context));
  }
  /**
   * Sets a splat struct's index field.
   *
   * @return A var of the struct.
   */
  static withIndex(node, index) {
    const v = node.toVar();
    v.get("index").assign(uint6(index));
    return v;
  }
  /**
   * The rotated axis of a splat's smallest scale, a flat splat's normal.
   *
   * @return The unit normal.
   */
  static normalOf(s) {
    const scales = s.get("scales").toVar();
    const axis = select7(
      scales.x.lessThanEqual(min4(scales.y, scales.z)),
      vec35(1, 0, 0),
      select7(
        scales.y.lessThanEqual(scales.z),
        vec35(0, 1, 0),
        vec35(0, 0, 1)
      )
    );
    return GpuSplatMath.quatRotate(normalize4(s.get("quaternion")), axis);
  }
};

// src/gpu/splatAccess.ts
var { float: float7, uint: uint7, uintBitsToFloat: uintBitsToFloat3, uniform: uniform6, vec3: vec36, vec4: vec46 } = TSL;
function splatBundleName(arrays, layout, name) {
  const bundles = arrays.bundles;
  const match = (name !== void 0 ? [name] : [layout, ...Object.keys(bundles)]).find((n) => bundles[n] && Splats.layoutOf(bundles[n]) === layout);
  if (match === void 0) {
    throw new Error(
      name !== void 0 ? `Bundle ${name} is not ${layout}` : `No ${layout} bundle in these arrays`
    );
  }
  return match;
}
var GpuSplatReader = class _GpuSplatReader extends GpuArrayReader {
  static for(layout) {
    return layout === "extSplats" ? new GpuExtSplatReader() : layout === "covSplats" ? new GpuCovSplatReader() : new GpuPackedSplatReader();
  }
  /**
   * A reader bound to a splat bundle of arrays. Narrow it by layout.
   *
   * @param [name] The bundle, by default a standard name, else any splat
   *   bundle.
   */
  static from(arrays, name) {
    const found = Splats.findBundle(
      arrays.bundles,
      name
    );
    if (!found) {
      throw new Error(
        name !== void 0 ? `Bundle ${name} is not a splat bundle` : "No extSplats, covSplats or packedSplats bundle in these arrays"
      );
    }
    return _GpuSplatReader.for(found.layout).bind(arrays, found.name);
  }
  /**
   * Reads a splat bundle of arrays from now on.
   *
   * @param [arrays] The arrays, or none to read zero.
   * @param [name] The bundle, by default the layout's standard one, else any of
   *   the layout.
   */
  bind(arrays, name) {
    return super.bind(
      arrays,
      arrays && splatBundleName(arrays, this.layout, name)
    );
  }
};
var GpuExtSplatReader = class extends GpuSplatReader {
  layout = "extSplats";
  /** Builds an extSplats reader, bound to nothing. */
  constructor() {
    super(Splats.EXT);
  }
  loadSplat(index) {
    return GpuSplats.withIndex(
      GpuSplats.decodeExt(this.load("extA", index), this.load("extB", index)),
      index
    );
  }
  loadCovSplat(index) {
    return GpuSplats.toCov(this.loadSplat(index));
  }
  loadPbr(index) {
    return GpuSplats.decodeExtPbr(
      this.load("extA", index),
      this.load("extB", index)
    );
  }
  loadCenter(index) {
    return uintBitsToFloat3(this.load("extA", index).xyz);
  }
  loadRgb(index) {
    return GpuEncoding.decodeExtRgb(this.load("extB", index).x);
  }
  loadOpacity(index) {
    return GpuEncoding.decodeLodOpacity(
      this.load("extA", index).w.shiftRight(uint7(24))
    );
  }
};
var GpuCovSplatReader = class extends GpuSplatReader {
  layout = "covSplats";
  /** Builds a covSplats reader, bound to nothing. */
  constructor() {
    super(Splats.COV);
  }
  /** Loads a splat in 3DGS form, by a Jacobi eigen decomposition per call. */
  loadSplat(index) {
    return GpuSplats.fromCov(this.loadCovSplat(index));
  }
  loadCovSplat(index) {
    return GpuSplats.withIndex(
      GpuSplats.decodeCov(this.load("covA", index), this.load("covB", index)),
      index
    );
  }
  loadCenter(index) {
    return uintBitsToFloat3(this.load("covA", index).xyz);
  }
  loadRgb(index) {
    return GpuEncoding.decodeExtRgb(this.load("covB", index).x);
  }
  loadOpacity(index) {
    return GpuEncoding.decodeLodOpacity(
      this.load("covA", index).w.shiftRight(uint7(24))
    );
  }
};
var GpuPackedSplatReader = class extends GpuSplatReader {
  layout = "packedSplats";
  /** vec4(rgbMin, rgbMax, lnScaleMin, lnScaleMax), set by bind. */
  encoding;
  /** Builds a packedSplats reader, bound to nothing. */
  constructor() {
    super(Splats.PACKED);
    const { rgbMin, rgbMax, lnScaleMin, lnScaleMax } = Splats.DEFAULT_PACKED_ENCODING;
    this.encoding = uniform6(vec46(rgbMin, rgbMax, lnScaleMin, lnScaleMax));
  }
  /**
   * Reads a splat bundle of arrays from now on.
   *
   * @param [arrays] The arrays, or none to read zero.
   * @param [name] The bundle, by default the layout's standard one, else any of
   *   the layout.
   */
  bind(arrays, name) {
    const bundle = arrays && splatBundleName(arrays, this.layout, name);
    super.bind(arrays, bundle);
    const { rgbMin, rgbMax, lnScaleMin, lnScaleMax } = arrays && bundle ? Splats.packedEncodingOf(arrays.bundle(bundle)) : Splats.DEFAULT_PACKED_ENCODING;
    this.encoding.value.set(rgbMin, rgbMax, lnScaleMin, lnScaleMax);
    return this;
  }
  loadSplat(index) {
    return GpuSplats.withIndex(
      GpuSplats.decodePacked(this.load("packed", index), this.encoding),
      index
    );
  }
  loadCovSplat(index) {
    return GpuSplats.toCov(this.loadSplat(index));
  }
  loadCenter(index) {
    const p = this.load("packed", index).toVar();
    return vec36(
      GpuEncoding.decodeHalf(p.y),
      GpuEncoding.decodeHalf(p.y.shiftRight(uint7(16))),
      GpuEncoding.decodeHalf(p.z)
    );
  }
  loadRgb(index) {
    return this.loadSplat(index).get("rgb");
  }
  loadOpacity(index) {
    return float7(this.load("packed", index).x.shiftRight(uint7(24))).div(255);
  }
};

// src/render/SplatCollection.ts
import * as THREE8 from "three/webgpu";
var IDENTITY = new THREE8.Matrix4();
var LOCKED = ["generator", "data", "count"];
var SplatCollection = class _SplatCollection {
  static EMPTY = new _SplatCollection([]);
  objects;
  /** The number of splats in all objects. */
  count;
  /**
   * Makes a collection, locking generator, data and count on each object.
   *
   * @param objects The objects, in drawing order.
   */
  constructor(objects) {
    let offset = 0;
    this.objects = Object.freeze(
      objects.map((object) => {
        for (const key of LOCKED) {
          Object.defineProperty(object, key, {
            value: object[key],
            writable: false,
            configurable: false,
            enumerable: true
          });
        }
        const mapped = Object.freeze({ object, offset });
        offset += object.count;
        return mapped;
      })
    );
    this.count = offset;
  }
  /**
   * Checks an object's data against its generator's type.
   *
   * @return The object, unchanged.
   */
  static object(object) {
    return object;
  }
  /**
   * Makes an object for splat arrays, drawn with their spherical harmonics.
   *
   * @param [options] The object's other fields, and its spherical harmonics.
   * @param [options.count=arrays.count] The number of splats.
   * @param [options.sh=4] The highest spherical-harmonics degree drawn, 0 to 4,
   *   or false for none.
   * @param [options.shPalette] The arrays of an SH palette.
   */
  static arrays(arrays, {
    sh,
    shPalette,
    ...object
  } = {}) {
    if (!Splats.findBundle(arrays.bundles)) {
      throw new Error(
        "SplatCollection.arrays: no splat bundle in these arrays"
      );
    }
    const generator = SplatGenerator.forArrays(arrays, { sh, shPalette });
    return {
      count: arrays.count,
      ...object,
      generator,
      data: { splats: arrays, shPalette }
    };
  }
  /**
   * Returns an object's world transform for this render.
   *
   * @return Its world transform, or the identity.
   */
  static matrixWorldOf(object) {
    return (typeof object.matrixWorld === "function" ? object.matrixWorld() : object.matrixWorld) ?? IDENTITY;
  }
};

// src/render/splatCamera.ts
import * as THREE9 from "three/webgpu";

// src/render/viewIndex.ts
import { Node as Node2 } from "three/webgpu";
var ViewIndexNode = class extends Node2 {
  constructor() {
    super("uint");
  }
  generate(builder) {
    const b = builder;
    if (b.camera?.isMultiViewCamera) {
      return b.renderer.backend.isWebGPUBackend ? b.getBuiltin("view_index", "viewIndex", "u32", "attribute") : "gl_ViewID_OVR";
    }
    return TSL.cameraIndex.build(builder, "uint");
  }
};
var splatViewIndex = TSL.nodeObject(new ViewIndexNode());

// src/render/splatCamera.ts
var { uint: uint8, uniform: uniform7, uniformArray } = TSL;
var MAX_EYES = 2;
var nodes = {
  fromHeads: uniformArray(
    Array.from({ length: MAX_EYES }, () => new THREE9.Matrix4())
  ),
  fromHeadQuats: uniformArray(
    Array.from({ length: MAX_EYES }, () => new THREE9.Vector4(0, 0, 0, 1))
  ),
  projections: uniformArray(
    Array.from({ length: MAX_EYES }, () => new THREE9.Matrix4())
  ),
  orthos: uniformArray(new Array(MAX_EYES).fill(0), "uint"),
  renderSize: uniform7(new THREE9.Vector2(1, 1)),
  // Near plane NDC depth: -1 in WebGL's clip convention, 0 in WebGPU's
  ndcZMin: uniform7(0)
};
var TO_WEBGPU = new THREE9.Matrix4().set(
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0.5,
  0.5,
  0,
  0,
  0,
  1
);
var TO_WEBGL = TO_WEBGPU.clone().invert();
var SplatCamera = class _SplatCamera {
  // The eye being drawn, in a draw's shaders
  static viewIndex = splatViewIndex;
  // Eyes of the latest set()
  static eyes = 1;
  // World to head of the latest set()
  static head = new THREE9.Matrix4();
  static eye(v) {
    const at = typeof v === "number" ? uint8(v) : v;
    return {
      fromHead: nodes.fromHeads.element(at),
      fromHeadQuat: nodes.fromHeadQuats.element(at),
      projection: nodes.projections.element(at),
      isOrtho: nodes.orthos.element(at).notEqual(uint8(0)),
      renderSize: nodes.renderSize,
      ndcZMin: nodes.ndcZMin
    };
  }
  // An eye in the renderer's other clip convention is converted in the uniforms only
  static set(renderer, camera2) {
    const array = camera2;
    const cameras = array.isArrayCamera && array.cameras.length > 0 ? array.cameras : [camera2];
    const count = Math.min(cameras.length, MAX_EYES);
    camera2.updateMatrixWorld();
    const size = scratch2.size;
    const viewport = cameras[0].viewport;
    const target = renderer.getRenderTarget();
    if (viewport && array.isArrayCamera) {
      size.set(viewport.z, viewport.w);
    } else if (target) {
      size.set(target.width, target.height);
    } else {
      renderer.getDrawingBufferSize(size);
      const canvas = renderer.getViewport(scratch2.viewport);
      const full = renderer.getSize(scratch2.canvas);
      if (canvas.z !== full.x || canvas.w !== full.y) {
        const ratio = renderer.getPixelRatio();
        size.set(Math.floor(canvas.z * ratio), Math.floor(canvas.w * ratio));
      }
    }
    const webgpu = renderer.coordinateSystem === THREE9.WebGPUCoordinateSystem;
    scratch2.eyes.length = count;
    for (let v = 0; v < count; v += 1) {
      const eye = cameras[v];
      eye.updateMatrixWorld();
      scratch2.eyes[v] ??= {
        view: new THREE9.Matrix4(),
        projection: new THREE9.Matrix4()
      };
      const setting = scratch2.eyes[v];
      setting.view.copy(eye.matrixWorld).invert();
      const converted = !renderer.xr.isPresenting && eye.coordinateSystem !== renderer.coordinateSystem;
      setting.projection.copy(eye.projectionMatrix);
      if (converted) {
        setting.projection.premultiply(webgpu ? TO_WEBGPU : TO_WEBGL);
      }
      setting.ortho = eye.isOrthographicCamera === true;
    }
    _SplatCamera.setViews({
      head: scratch2.head.copy(camera2.matrixWorld).invert(),
      eyes: scratch2.eyes,
      size,
      ndcZMin: webgpu ? 0 : -1
    });
  }
  // head and each eye's view map world to view
  static setViews({
    head,
    eyes,
    size,
    ndcZMin
  }) {
    if (eyes.length < 1 || eyes.length > MAX_EYES) {
      throw new Error(`SplatCamera: 1 or ${MAX_EYES} eyes, not ${eyes.length}`);
    }
    _SplatCamera.eyes = eyes.length;
    _SplatCamera.head.copy(head);
    const headWorld = scratch2.headWorld.copy(head).invert();
    eyes.forEach(({ view, projection, ortho = false }, v) => {
      const fromHead = view.equals(head) ? scratch2.fromHead.identity() : scratch2.fromHead.multiplyMatrices(view, headWorld);
      nodes.fromHeads.array[v].copy(fromHead);
      fromHead.decompose(scratch2.position, scratch2.quaternion, scratch2.scale);
      const q = scratch2.quaternion;
      nodes.fromHeadQuats.array[v].set(q.x, q.y, q.z, q.w);
      nodes.projections.array[v].copy(projection);
      nodes.orthos.array[v] = ortho ? 1 : 0;
    });
    nodes.renderSize.value.copy(size);
    nodes.ndcZMin.value = ndcZMin;
  }
};
var scratch2 = {
  head: new THREE9.Matrix4(),
  headWorld: new THREE9.Matrix4(),
  size: new THREE9.Vector2(),
  viewport: new THREE9.Vector4(),
  canvas: new THREE9.Vector2(),
  eyes: [],
  fromHead: new THREE9.Matrix4(),
  position: new THREE9.Vector3(),
  quaternion: new THREE9.Quaternion(),
  scale: new THREE9.Vector3()
};

// src/render/splatParams.ts
var { uniform: uniform8 } = TSL;
var nodes2 = {
  minAlpha: uniform8(0.5 / 255),
  maxStdDev: uniform8(Math.sqrt(8)),
  falloff: uniform8(1),
  lodInflate: uniform8(true),
  blurAmount: uniform8(0.3),
  preBlurAmount: uniform8(0),
  clipXY: uniform8(1.4),
  minPixelRadius: uniform8(0),
  maxPixelRadius: uniform8(512),
  minContribution: uniform8(0),
  focalDistance: uniform8(0),
  apertureTan: uniform8(0),
  sortGuard: uniform8(0),
  maxShDegree: GpuSh.maxDegree
};
var SplatParams = class _SplatParams {
  static VIEW = {
    maxStdDev: Math.sqrt(8),
    minAlpha: 0.5 / 255,
    falloff: 1
  };
  static OBJECT = {
    lodInflate: true,
    blurAmount: 0.3,
    preBlurAmount: 0,
    clipXY: 1.4,
    minPixelRadius: 0,
    maxPixelRadius: 512,
    minContribution: 0,
    focalDistance: 0,
    apertureTan: 0,
    sortGuard: 0,
    maxShDegree: 4
  };
  static nodes = nodes2;
  static setView(params) {
    nodes2.maxStdDev.value = params.maxStdDev;
    nodes2.minAlpha.value = params.minAlpha;
    nodes2.falloff.value = params.falloff;
  }
  static setObject(params, overrides) {
    for (const key of Object.keys(
      _SplatParams.OBJECT
    )) {
      nodes2[key].value = overrides?.[key] ?? params[key];
    }
  }
};

// src/render/projection.tsl.ts
var { quatConj, quatMul: quatMul2, quatRotate: quatRotate2 } = GpuSplatMath;
var {
  Discard: Discard2,
  Fn: Fn5,
  If: If5,
  abs: abs4,
  all,
  any,
  atan: atan2,
  bool,
  ceil: ceil2,
  clamp: clamp5,
  cos: cos3,
  cross: cross2,
  dot: dot2,
  exp: exp4,
  exp2: exp22,
  float: float8,
  floatBitsToUint: floatBitsToUint3,
  floor: floor3,
  length: length2,
  log: log3,
  log2: log22,
  max: max7,
  min: min5,
  mix: mix3,
  normalize: normalize5,
  pow,
  sRGBTransferEOTF: sRGBTransferEOTF2,
  select: select8,
  sin: sin3,
  sqrt: sqrt2,
  transpose: transpose2,
  uint: uint9,
  uintBitsToFloat: uintBitsToFloat4,
  uniform: uniform9,
  uvec2: uvec22,
  vec2: vec22,
  vec3: vec37,
  vec4: vec47
} = TSL;
var E = Math.E;
var NDC_RANGE = 2;
var LOG_SCALE_MIN = -4;
var LOG_SCALE_MAX = 12;
function prepareSplat(source, form, params) {
  const splat = source.toVar();
  const opacity = splat.get("opacity").toVar();
  const inflate = float8(1).toVar();
  If5(opacity.greaterThan(1), () => {
    opacity.assign(min5(opacity.mul(4).sub(3), 5));
    If5(params.lodInflate, () => {
      inflate.assign(pow(exp4(opacity.mul(opacity).sub(1).div(E)), 1 / 3));
      opacity.assign(1);
    });
  });
  if (form === "cov") {
    splat.get("xxyyzz").mulAssign(inflate.mul(inflate));
    splat.get("xyxzyz").mulAssign(inflate.mul(inflate));
  } else {
    splat.get("scales").mulAssign(inflate);
  }
  const stdDev = select8(
    opacity.greaterThan(1),
    params.maxStdDev.add(opacity.sub(1).mul(0.7)),
    params.maxStdDev
  ).toVar();
  return { form, splat, opacity, stdDev };
}
function cullInvisible({ form, splat, opacity }, params) {
  const degenerate = all(
    splat.get(form === "cov" ? "xxyyzz" : "scales").equal(vec37(0))
  );
  return opacity.lessThanEqual(0).or(opacity.lessThan(params.minAlpha)).or(degenerate);
}
var storedOpacity = (opacity) => select8(opacity.greaterThan(1), opacity.add(3).mul(0.25), opacity);
function eyeFrame(v) {
  const eye = SplatCamera.eye(v);
  return {
    matrix: eye.fromHead,
    quat: eye.fromHeadQuat,
    projection: eye.projection,
    isOrtho: eye.isOrtho,
    renderSize: eye.renderSize,
    ndcZMin: eye.ndcZMin
  };
}
function headFrame() {
  return { ...eyeFrame(0), matrix: void 0, quat: void 0 };
}
var frameQuat = (frame, q) => frame.quat ? quatMul2(frame.quat, normalize5(q)) : normalize5(q);
function splatInView(s, frame, params) {
  const splatCenter = s.splat.get("center");
  const center = (frame.matrix ? frame.matrix.mul(vec47(splatCenter, 1)).xyz : splatCenter).toVar();
  const clip = frame.projection.mul(vec47(center, 1)).toVar();
  const blur = params.blurAmount.toVar();
  If5(
    params.focalDistance.greaterThan(0).and(params.apertureTan.greaterThan(0)).and(center.z.lessThan(0)),
    () => {
      const depth = center.z.negate().toVar();
      const cocView = abs4(depth.sub(params.focalDistance)).mul(
        params.apertureTan
      );
      const focalPixels = frame.renderSize.y.mul(0.5).mul(frame.projection.element(1).y);
      const cocPixels = select8(
        frame.isOrtho,
        cocView.mul(focalPixels),
        cocView.mul(focalPixels).div(depth)
      ).toVar();
      blur.assign(
        clamp5(
          cocPixels.mul(cocPixels),
          blur,
          params.maxPixelRadius.mul(params.maxPixelRadius)
        )
      );
    }
  );
  const ndc = select8(
    clip.w.greaterThan(0),
    clip.xy.div(clip.w),
    vec22(0)
  ).toVar();
  return { frame, center, clip, ndc, blur };
}
function cullDepth({ center, clip, frame }) {
  return center.z.greaterThanEqual(0).or(clip.z.lessThan(frame.ndcZMin.mul(clip.w))).or(clip.z.greaterThanEqual(clip.w));
}
function cullClipXY({ clip }, params) {
  const limit = min5(params.clipXY, NDC_RANGE).mul(clip.w).toVar();
  return abs4(clip.x).greaterThan(limit).or(abs4(clip.y).greaterThan(limit));
}
function inSortGuard({ form, splat }, head, guard, params) {
  const s = splat;
  const extent = form === "cov" ? sqrt2(max7(max7(s.get("xxyyzz").x, s.get("xxyyzz").y), s.get("xxyyzz").z)) : max7(max7(s.get("scales").x, s.get("scales").y), s.get("scales").z);
  const radius = extent.mul(params.maxStdDev).toVar();
  const { center, clip, frame } = head;
  const w = max7(clip.w, 1e-6).toVar();
  const reach = vec22(
    frame.projection.element(0).x,
    frame.projection.element(1).y
  ).mul(radius).div(w);
  const inside = all(
    abs4(clip.xy.div(w)).sub(reach).lessThanEqual(vec22(guard.add(1)))
  );
  const near = center.z.negate().lessThanEqual(radius);
  return center.z.lessThan(radius).and(inside.or(near));
}
function viewCov(s, frame) {
  const cov = GpuSplatMath.covMatrix(
    s.splat.get("xxyyzz"),
    s.splat.get("xyxzyz")
  );
  if (!frame.matrix) {
    return cov;
  }
  const M = GpuSplatMath.mat3FromMat4(frame.matrix).toVar();
  return M.mul(cov).mul(transpose2(M));
}
function viewBasis(s, frame) {
  const quat = frameQuat(frame, s.splat.get("quaternion")).toVar();
  const scales = s.splat.get("scales").toVar();
  scales.assign(
    max7(scales, vec37(max7(scales.x, max7(scales.y, scales.z)).mul(1e-4)))
  );
  return { quat, scales };
}
var detTimesMahalanobis = (l2, s2) => l2.x.mul(s2.y).mul(s2.z).add(l2.y.mul(s2.x).mul(s2.z)).add(l2.z.mul(s2.x).mul(s2.y));
function mipInflate(v, quat, scales, opacity, params) {
  const local = quatRotate2(quatConj(quat), v.center).toVar();
  const l2 = local.mul(local).toVar();
  const pixel = float8(2).div(v.frame.renderSize.y.mul(v.frame.projection.element(1).y)).toVar();
  const footprint = pixel.mul(pixel).mul(select8(v.frame.isOrtho, float8(1), dot2(v.center, v.center))).toVar();
  const s2 = scales.mul(scales).add(params.preBlurAmount.mul(footprint)).toVar();
  const s2Blur = s2.add(v.blur.mul(footprint)).toVar();
  const num = detTimesMahalanobis(l2, s2).toVar();
  const den = detTimesMahalanobis(l2, s2Blur).toVar();
  opacity.mulAssign(
    select8(den.greaterThan(0), sqrt2(max7(num.div(den), 0)), float8(1))
  );
  scales.assign(sqrt2(s2Blur));
}
var mahalanobis2 = (center, quat, scales) => {
  const local = quatRotate2(quatConj(quat), center).div(scales);
  return dot2(local, local);
};
var makeBound = () => ({
  ndc: vec22(0).toVar(),
  angle: float8(0).toVar(),
  scales: vec22(0).toVar()
});
var eigenvector2 = Fn5(
  ([a, b, d, eig]) => {
    const v = select8(
      abs4(a.sub(eig)).greaterThanEqual(abs4(d.sub(eig))),
      vec22(b, eig.sub(a)),
      vec22(eig.sub(d), b)
    ).toVar();
    const len = length2(v).toVar();
    return select8(len.greaterThan(0), v.div(len), vec22(1, 0));
  }
);
function boundFromCov(a, b, d, stdDev, params, bound) {
  const det = a.mul(d).sub(b.mul(b));
  const half = a.sub(d).mul(0.5).toVar();
  const eigen1 = a.add(d).mul(0.5).add(sqrt2(half.mul(half).add(b.mul(b)))).toVar();
  const eigen2 = select8(
    eigen1.greaterThan(0),
    max7(det.div(eigen1), 0),
    float8(0)
  );
  const scale1 = min5(
    params.maxPixelRadius,
    stdDev.mul(sqrt2(max7(eigen1, 0)))
  ).toVar();
  const scale2 = min5(params.maxPixelRadius, stdDev.mul(sqrt2(eigen2))).toVar();
  const ok = scale1.greaterThanEqual(params.minPixelRadius).or(scale2.greaterThanEqual(params.minPixelRadius)).toVar();
  If5(ok, () => {
    const axis = eigenvector2(a, b, d, eigen1).toVar();
    const angle = atan2(axis.y, axis.x).toVar();
    bound.angle.assign(select8(angle.lessThan(0), angle.add(Math.PI), angle));
    bound.scales.assign(vec22(scale1, scale2));
  });
  return ok;
}
function screenBound(frame, params, bound) {
  bound.ndc.assign(vec22(0));
  bound.angle.assign(0);
  bound.scales.assign(
    vec22(min5(params.maxPixelRadius, length2(frame.renderSize).mul(0.5)))
  );
}
function clipBoundToScreen(renderSize, bound) {
  const halfSize = renderSize.mul(0.5).toVar();
  const c = cos3(bound.angle).mul(bound.scales).toVar();
  const s = sin3(bound.angle).mul(bound.scales).toVar();
  const extent = vec22(length2(vec22(c.x, s.y)), length2(vec22(s.x, c.y))).toVar();
  const center = bound.ndc.mul(halfSize).toVar();
  const lo = center.sub(extent).toVar();
  const hi = center.add(extent).toVar();
  const ok = bool(true).toVar();
  If5(
    all(lo.greaterThanEqual(halfSize.negate())).and(all(hi.lessThanEqual(halfSize))).not(),
    () => {
      lo.assign(max7(lo, halfSize.negate()));
      hi.assign(min5(hi, halfSize));
      If5(any(lo.greaterThanEqual(hi)), () => {
        ok.assign(false);
      }).Else(() => {
        bound.ndc.assign(lo.add(hi).mul(0.5).div(halfSize));
        bound.angle.assign(0);
        bound.scales.assign(hi.sub(lo).mul(0.5));
      });
    }
  );
  return ok;
}
var encodeFixed16 = (value) => uint9(
  clamp5(
    floor3(
      value.add(NDC_RANGE).div(2 * NDC_RANGE).mul(65535).add(0.5)
    ),
    0,
    65535
  )
);
var decodeFixed16 = (code) => float8(code).div(65535).mul(2 * NDC_RANGE).sub(NDC_RANGE);
var encodeNdc = (ndc) => encodeFixed16(ndc.x).bitOr(encodeFixed16(ndc.y).shiftLeft(uint9(16)));
var decodeNdc = (word) => vec22(
  decodeFixed16(word.bitAnd(uint9(65535))),
  decodeFixed16(word.shiftRight(uint9(16)))
);
var DEPTH_LO = 113 << 23;
var encodeDepth20 = (viewZ) => {
  const f = clamp5(
    floatBitsToUint3(viewZ.negate()),
    uint9(DEPTH_LO),
    uint9((145 << 23) - 1)
  );
  return min5(
    f.sub(uint9(DEPTH_LO)).add(uint9(128)).shiftRight(uint9(8)),
    uint9(1048575)
  );
};
var decodeDepth20 = (code) => uintBitsToFloat4(code.shiftLeft(uint9(8)).add(uint9(DEPTH_LO))).negate();
var encodeAngle12 = (angle) => uint9(floor3(angle.div(Math.PI).mul(4096).add(0.5))).bitAnd(uint9(4095));
var decodeAngle12 = (code) => float8(code).div(4096).mul(Math.PI);
function encodeLogScale(scale, bits, outward = false) {
  const top = 2 ** bits - 2;
  const normalized = clamp5(
    log22(max7(scale, 1e-20)),
    LOG_SCALE_MIN,
    LOG_SCALE_MAX
  ).sub(LOG_SCALE_MIN).div(LOG_SCALE_MAX - LOG_SCALE_MIN).mul(top);
  return uint9(
    clamp5(outward ? ceil2(normalized) : floor3(normalized.add(0.5)), 0, top)
  ).add(uint9(1));
}
function decodeLogScale(code, bits) {
  return exp22(
    float8(code.sub(uint9(1))).div(2 ** bits - 2).mul(LOG_SCALE_MAX - LOG_SCALE_MIN).add(LOG_SCALE_MIN)
  );
}
var encodeOpacity = (opacity) => max7(uint9(floor3(clamp5(opacity.mul(128), 0, 255).add(0.5))), uint9(1));
var decodeOpacity = (byte) => float8(byte).div(128);
function encodeCenter(center) {
  const distance = length2(center).toVar();
  const p = center.xy.div(max7(abs4(center.x).add(abs4(center.y)).add(abs4(center.z)), 1e-30)).toVar();
  const signs = vec22(
    select8(p.x.greaterThanEqual(0), float8(1), float8(-1)),
    select8(p.y.greaterThanEqual(0), float8(1), float8(-1))
  );
  If5(center.z.lessThan(0), () => {
    p.assign(
      vec22(float8(1).sub(abs4(p.y)), float8(1).sub(abs4(p.x))).mul(signs)
    );
  });
  const q = uvec22(floor3(p.mul(0.5).add(0.5).mul(1048575).add(0.5))).toVar();
  const dir = q.x.shiftRight(uint9(4)).bitOr(q.y.shiftRight(uint9(4)).shiftLeft(uint9(16)));
  const low = q.x.bitAnd(uint9(15)).shiftLeft(uint9(24)).bitOr(q.y.shiftLeft(uint9(28)));
  return [dir, floatBitsToUint3(distance), low];
}
var decodeCenter = Fn5(
  ([dir, distance, last]) => {
    const qx = dir.bitAnd(uint9(65535)).shiftLeft(uint9(4)).bitOr(last.shiftRight(uint9(24)).bitAnd(uint9(15)));
    const qy = dir.shiftRight(uint9(16)).shiftLeft(uint9(4)).bitOr(last.shiftRight(uint9(28)));
    const x = float8(qx).div(1048575).mul(2).sub(1).toVar();
    const y = float8(qy).div(1048575).mul(2).sub(1).toVar();
    const z = float8(1).sub(abs4(x)).sub(abs4(y)).toVar();
    const t = max7(z.negate(), 0).toVar();
    x.addAssign(select8(x.greaterThanEqual(0), t.negate(), t));
    y.addAssign(select8(y.greaterThanEqual(0), t.negate(), t));
    return normalize5(vec37(x, y, z)).mul(uintBitsToFloat4(distance));
  }
);
var ANGLE_STEPS = 1024;
function encodeBound(bound) {
  const angleCode = uint9(
    floor3(bound.angle.div(Math.PI).mul(ANGLE_STEPS).add(0.5))
  ).bitAnd(uint9(ANGLE_STEPS - 1));
  const slack = max7(bound.scales.x, bound.scales.y).mul(Math.sin(Math.PI / ANGLE_STEPS / 2) * 1.001).toVar();
  const scales = bound.scales.add(slack).toVar();
  return [
    encodeNdc(bound.ndc),
    angleCode.bitOr(encodeLogScale(scales.x, 11, true).shiftLeft(uint9(10))).bitOr(encodeLogScale(scales.y, 11, true).shiftLeft(uint9(21)))
  ];
}
function decodeBound(w0, w1) {
  return {
    ndc: decodeNdc(w0),
    angle: float8(w1.bitAnd(uint9(ANGLE_STEPS - 1))).div(ANGLE_STEPS).mul(Math.PI),
    scales: vec22(
      decodeLogScale(w1.shiftRight(uint9(10)).bitAnd(uint9(2047)), 11),
      decodeLogScale(w1.shiftRight(uint9(21)), 11)
    )
  };
}
var clipW = (viewZ, projection) => projection.element(2).w.mul(viewZ).add(projection.element(3).w);
var clipZ = (viewZ, projection) => projection.element(2).z.mul(viewZ).add(projection.element(3).z);
var unproject = Fn5(
  ([ndc, viewZ, projection]) => {
    const w = clipW(viewZ, projection).toVar();
    return vec37(
      ndc.x.mul(w).sub(projection.element(2).x.mul(viewZ)).sub(projection.element(3).x).div(projection.element(0).x),
      ndc.y.mul(w).sub(projection.element(2).y.mul(viewZ)).sub(projection.element(3).y).div(projection.element(1).y),
      viewZ
    );
  }
);
function boundCorner(bound, center, corner, projection, renderSize, out) {
  const axis1 = vec22(cos3(bound.angle), sin3(bound.angle)).toVar();
  const axis2 = vec22(axis1.y, axis1.x.negate());
  const pixelOffset = corner.x.mul(axis1).mul(bound.scales.x).add(corner.y.mul(axis2).mul(bound.scales.y));
  const ndc = bound.ndc.add(vec22(2).div(renderSize).mul(pixelOffset)).toVar();
  const w = clipW(center.z, projection).toVar();
  out.get("position").assign(vec47(ndc.mul(w), clipZ(center.z, projection), w));
  return ndc;
}
function rayVertex(bound, center, quat, scales, cornerIn, shrink, projection, isOrtho, renderSize, out) {
  const axis1 = vec22(cos3(bound.angle), sin3(bound.angle)).toVar();
  const axis2 = vec22(axis1.y, axis1.x.negate()).toVar();
  const halfSize = renderSize.mul(0.5).toVar();
  const extent = vec22(
    length2(vec22(axis1.x.mul(bound.scales.x), axis2.x.mul(bound.scales.y))),
    length2(vec22(axis1.y.mul(bound.scales.x), axis2.y.mul(bound.scales.y)))
  ).toVar();
  const onScreen = all(
    abs4(bound.ndc.mul(halfSize)).add(extent).lessThan(halfSize)
  );
  const corner = select8(onScreen, cornerIn.mul(shrink), cornerIn).toVar();
  const ndc = boundCorner(bound, center, corner, projection, renderSize, out);
  const viewPos = unproject(ndc, center.z, projection).toVar();
  const origin = select8(isOrtho, vec37(viewPos.xy, 0), vec37(0)).toVar();
  const dir = select8(isOrtho, vec37(0, 0, -1), viewPos).toVar();
  const conj = quatConj(quat).toVar();
  const localOrigin = quatRotate2(conj, origin.sub(center)).div(scales).toVar();
  const localDir = quatRotate2(conj, dir).div(scales).toVar();
  out.get("localDir").assign(localDir);
  out.get("localCross").assign(cross2(localOrigin, localDir));
}
function rayDensity(v) {
  const dd = dot2(v.localDir, v.localDir).toVar();
  return select8(
    dd.lessThanEqual(0),
    float8(1e30),
    dot2(v.localCross, v.localCross).div(max7(dd, 1e-30))
  );
}
function fragmentAlpha(z2, opacity, falloff) {
  const alpha = opacity.toVar();
  const g = exp4(z2.mul(-0.5)).toVar();
  If5(alpha.lessThanEqual(1), () => {
    alpha.assign(mix3(alpha, alpha.mul(g), falloff));
  }).Else(() => {
    const a = exp4(alpha.mul(alpha).sub(1).div(E));
    alpha.assign(mix3(1, float8(1).sub(pow(float8(1).sub(g), a)), falloff));
  });
  return alpha;
}
function unstretch(alpha, bound, params) {
  alpha.assign(min5(alpha.mul(4).sub(3), 5));
  bound.assign(params.maxStdDev.add(alpha.sub(1).mul(0.7)));
}
function gaussianQuadSize({
  opacity,
  params
}) {
  const alpha = opacity.toVar();
  const bound = params.maxStdDev.toVar();
  const cut = params.maxStdDev.toVar();
  If5(alpha.greaterThan(1), () => {
    unstretch(alpha, bound, params);
    cut.assign(bound);
  }).ElseIf(params.falloff.greaterThanEqual(1), () => {
    cut.assign(
      min5(
        cut,
        sqrt2(log3(max7(alpha, params.minAlpha).div(params.minAlpha)).mul(2))
      )
    );
  });
  return { opacity: alpha, boundStdDev: bound, cutoffStdDev: cut };
}
function fixedQuadSize({ opacity, params }) {
  const alpha = opacity.toVar();
  const bound = params.maxStdDev.toVar();
  If5(alpha.greaterThan(1), () => {
    unstretch(alpha, bound, params);
  });
  return { opacity: alpha, boundStdDev: bound, cutoffStdDev: bound };
}
function gaussianAlpha({
  varyings,
  distanceSquared,
  params
}) {
  if (distanceSquared === void 0) {
    throw new Error(
      "SplatProjection.gaussianAlpha: the fragment parts need distanceSquared"
    );
  }
  const z2 = distanceSquared.toVar();
  If5(z2.greaterThan(varyings.cutoff.mul(varyings.cutoff)), () => {
    Discard2();
  });
  return fragmentAlpha(z2, varyings.opacity, params.falloff);
}
var outputLinear = uniform9(0);
var drawnAlpha = (alpha) => min5(float8(alpha), 1).toVar();
function premultiplied(rgb2, a) {
  If5(a.lessThan(SplatParams.nodes.minAlpha), () => {
    Discard2();
  });
  const color = select8(
    outputLinear.greaterThan(0.5),
    sRGBTransferEOTF2(rgb2),
    rgb2
  );
  return vec47(color.mul(a), a);
}
var output = (rgb2, alpha) => premultiplied(rgb2, drawnAlpha(alpha));
var weighted = (value, alpha) => vec47(vec37(TSL.nodeObject(value).mul(alpha)), alpha);
var radialSortDistance = ({ head }) => length2(head.center);
var depthSortDistance = ({
  head,
  sortDepthBias: sortDepthBias2
}) => head.center.z.negate().add(sortDepthBias2);
var sortDistance = (ctx) => select8(ctx.sortRadial, radialSortDistance(ctx), depthSortDistance(ctx));

// src/render/projections.tsl.ts
var { basisToQuat: basisToQuat2, quatConj: quatConj2, quatMul: quatMul3, quatRotate: quatRotate3, scaleQuatMatrix: scaleQuatMatrix2 } = GpuSplatMath;
var {
  decodeExtRgb: decodeExtRgb2,
  decodeHalf,
  decodeHalf2,
  decodeQuatOct32,
  encodeExtRgb: encodeExtRgb2,
  encodeHalf,
  encodeHalf2,
  encodeQuatOct32
} = GpuEncoding;
var {
  If: If6,
  bool: bool2,
  cross: cross3,
  dot: dot3,
  exp: exp5,
  float: float9,
  floatBitsToUint: floatBitsToUint4,
  inverseSqrt: inverseSqrt2,
  length: length3,
  log: log4,
  mat3: mat32,
  mat4,
  max: max8,
  normalize: normalize6,
  select: select9,
  sqrt: sqrt3,
  transpose: transpose3,
  uint: uint10,
  uintBitsToFloat: uintBitsToFloat5,
  vec2: vec23,
  vec3: vec38,
  vec4: vec48
} = TSL;
var zeroWords = (n) => Array.from({ length: n }, () => uint10(0).toVar());
function assignWords(words, values) {
  values.forEach((value, i) => words[i].assign(value));
}
var ewa = {
  input: "cov",
  headWords: 0,
  eyeWords: 4,
  varyings: { uv: "vec2" },
  project({ splat: s, eyes, params }) {
    const words = [];
    const visible = bool2(false).toVar();
    for (let v = 0; v < eyes; v += 1) {
      const eye = splatInView(s, eyeFrame(v), params);
      const out = zeroWords(4);
      const ok = cullInvisible(s, params).or(cullDepth(eye)).or(cullClipXY(eye, params)).not().toVar();
      If6(ok, () => {
        const { frame, center } = eye;
        const cov3D = viewCov(s, frame).toVar();
        const focal = frame.renderSize.mul(0.5).mul(
          vec23(frame.projection.element(0).x, frame.projection.element(1).y)
        ).toVar();
        const J = mat32(vec38(0), vec38(0), vec38(0)).toVar();
        If6(frame.isOrtho, () => {
          J.assign(
            mat32(vec38(focal.x, 0, 0), vec38(0, focal.y, 0), vec38(0))
          );
        }).Else(() => {
          const invZ = float9(1).div(center.z).toVar();
          const J1 = focal.mul(invZ).toVar();
          const J2 = J1.mul(center.xy).negate().mul(invZ).toVar();
          J.assign(
            mat32(vec38(J1.x, 0, J2.x), vec38(0, J1.y, J2.y), vec38(0))
          );
        });
        const cov2D = transpose3(J).mul(cov3D).mul(J).toVar();
        const a = cov2D.element(0).x.add(params.preBlurAmount).toVar();
        const d = cov2D.element(1).y.add(params.preBlurAmount).toVar();
        const b = cov2D.element(0).y.toVar();
        const detOrig = a.mul(d).sub(b.mul(b)).toVar();
        a.addAssign(eye.blur);
        d.addAssign(eye.blur);
        const opacity = s.opacity.mul(sqrt3(max8(0, detOrig.div(a.mul(d).sub(b.mul(b)))))).toVar();
        const contribution = opacity.mul(2 * Math.PI).mul(sqrt3(max8(0, a.mul(d).sub(b.mul(b)))));
        const bound = makeBound();
        ok.assign(
          opacity.greaterThanEqual(params.minAlpha).and(contribution.greaterThanEqual(params.minContribution)).and(boundFromCov(a, b, d, s.stdDev, params, bound))
        );
        If6(ok, () => {
          assignWords(out, [
            encodeNdc(eye.ndc),
            encodeDepth20(center.z).bitOr(
              encodeAngle12(bound.angle).shiftLeft(uint10(20))
            ),
            encodeExtRgb2(s.splat.get("rgb")),
            encodeOpacity(storedOpacity(opacity)).bitOr(encodeLogScale(bound.scales.x, 12).shiftLeft(uint10(8))).bitOr(encodeLogScale(bound.scales.y, 12).shiftLeft(uint10(20)))
          ]);
          visible.assign(true);
        });
      });
      words.push(out);
    }
    return { head: [], eyes: words, visible };
  },
  vertex: {
    decode: ({ eye }) => {
      const byte = eye[3].bitAnd(uint10(255));
      return {
        visible: byte.notEqual(uint10(0)),
        rgb: decodeExtRgb2(eye[2]),
        opacity: decodeOpacity(byte)
      };
    },
    // The bound's center is the splat's
    center: ({ eye, view }) => unproject(
      decodeNdc(eye[0]),
      decodeDepth20(eye[1].bitAnd(uint10(1048575))),
      view.projection
    ),
    placeCorner({ eye, view, corner, boundStdDev, cutoffStdDev, out }) {
      const bound = {
        ndc: decodeNdc(eye[0]),
        angle: decodeAngle12(eye[1].shiftRight(uint10(20))),
        scales: vec23(
          decodeLogScale(eye[3].shiftRight(uint10(8)).bitAnd(uint10(4095)), 12),
          decodeLogScale(eye[3].shiftRight(uint10(20)), 12)
        )
      };
      boundCorner(
        bound,
        vec38(0, 0, decodeDepth20(eye[1].bitAnd(uint10(1048575)))),
        corner.mul(cutoffStdDev.div(boundStdDev)),
        view.projection,
        view.renderSize,
        out
      );
      out.get("uv").assign(corner.mul(cutoffStdDev));
    }
  },
  fragment: { distanceSquared: ({ varyings: v }) => dot3(v.uv, v.uv) }
};
var eyeCenter = (view, dir, distance, last) => view.fromHead.mul(vec48(decodeCenter(dir, distance, last), 1)).xyz;
function headBasis({ splat: s, head, params }) {
  const ok = cullInvisible(s, params).not().toVar();
  const opacity = s.opacity.toVar();
  const { quat, scales } = viewBasis(s, head.frame);
  mipInflate(head, quat, scales, opacity, params);
  ok.assign(ok.and(opacity.greaterThanEqual(params.minAlpha)));
  return { ok, opacity, quat, scales };
}
function gutBound(eye, quat, scales, stdDev, params, bound) {
  const ok = bool2(true).toVar();
  const basis3 = scaleQuatMatrix2(scales.mul(Math.sqrt(3)), quat).toVar();
  const c = eye.center;
  const points = [
    c,
    c.add(basis3.element(0)),
    c.sub(basis3.element(0)),
    c.add(basis3.element(1)),
    c.sub(basis3.element(1)),
    c.add(basis3.element(2)),
    c.sub(basis3.element(2))
  ];
  const halfSize = eye.frame.renderSize.mul(0.5).toVar();
  const inFront = bool2(true).toVar();
  const pixels = points.map((point) => {
    const clip = eye.frame.projection.mul(vec48(point, 1)).toVar();
    inFront.assign(inFront.and(clip.w.greaterThan(0)));
    return clip.xy.div(clip.w).mul(halfSize).toVar();
  });
  If6(inFront.not(), () => {
    screenBound(eye.frame, params, bound);
  }).Else(() => {
    const mean = vec23(0).toVar();
    for (let i = 1; i < 7; i += 1) {
      mean.addAssign(pixels[i].mul(1 / 6));
    }
    const d0 = pixels[0].sub(mean).toVar();
    const a = d0.x.mul(d0.x).mul(2).toVar();
    const b = d0.x.mul(d0.y).mul(2).toVar();
    const d = d0.y.mul(d0.y).mul(2).toVar();
    for (let i = 1; i < 7; i += 1) {
      const di = pixels[i].sub(mean).toVar();
      a.addAssign(di.x.mul(di.x).mul(1 / 6));
      b.addAssign(di.x.mul(di.y).mul(1 / 6));
      d.addAssign(di.y.mul(di.y).mul(1 / 6));
    }
    ok.assign(boundFromCov(a, b, d, stdDev, params, bound));
    bound.ndc.assign(mean.div(halfSize));
  });
  return ok;
}
function htgsBound(eye, quat, scales, stdDev, params, bound) {
  const ok = bool2(true).toVar();
  const basis3 = scaleQuatMatrix2(scales.mul(stdDev), quat).toVar();
  const T = eye.frame.projection.mul(
    mat4(
      vec48(basis3.element(0), 0),
      vec48(basis3.element(1), 0),
      vec48(basis3.element(2), 0),
      vec48(eye.center, 1)
    )
  ).toVar();
  const xs = vec38(T.element(0).x, T.element(1).x, T.element(2).x).toVar();
  const ys = vec38(T.element(0).y, T.element(1).y, T.element(2).y).toVar();
  const ws = vec38(T.element(0).w, T.element(1).w, T.element(2).w).toVar();
  const c3 = T.element(3).toVar();
  const qww = dot3(ws, ws).sub(c3.w.mul(c3.w)).toVar();
  const valid = qww.lessThan(0).and(c3.w.greaterThan(0)).toVar();
  const center = vec23(0).toVar();
  const a = float9(0).toVar();
  const b = float9(0).toVar();
  const d = float9(0).toVar();
  If6(valid, () => {
    const u = xs.mul(c3.w).sub(ws.mul(c3.x)).toVar();
    const v = ys.mul(c3.w).sub(ws.mul(c3.y)).toVar();
    const sww = dot3(ws, ws).toVar();
    const xw = dot3(xs, ws).toVar();
    const yw = dot3(ys, ws).toVar();
    const invC2 = float9(1).div(qww.mul(qww)).toVar();
    const halfSize = eye.frame.renderSize.mul(0.5).toVar();
    a.assign(
      dot3(u, u).sub(sww.mul(dot3(xs, xs)).sub(xw.mul(xw))).mul(invC2).mul(halfSize.x).mul(halfSize.x)
    );
    b.assign(
      dot3(u, v).sub(sww.mul(dot3(xs, ys)).sub(xw.mul(yw))).mul(invC2).mul(halfSize.x).mul(halfSize.y)
    );
    d.assign(
      dot3(v, v).sub(sww.mul(dot3(ys, ys)).sub(yw.mul(yw))).mul(invC2).mul(halfSize.y).mul(halfSize.y)
    );
    center.assign(eye.ndc.add(vec23(dot3(ws, u), dot3(ws, v)).div(c3.w.mul(qww))));
    valid.assign(
      a.greaterThan(0).and(d.greaterThan(0)).and(a.mul(d).sub(b.mul(b)).greaterThan(0))
    );
  });
  If6(valid.not(), () => {
    screenBound(eye.frame, params, bound);
  }).Else(() => {
    ok.assign(boundFromCov(a, b, d, float9(1), params, bound));
    bound.ndc.assign(center);
  });
  return ok;
}
function rayProjection(boundOf, shrinkToCutoff) {
  return {
    input: "splat",
    headWords: 6,
    eyeWords: 2,
    // The ray in the splat's whitened frame, and its origin crossed with it
    varyings: { localDir: "vec3", localCross: "vec3" },
    project(ctx) {
      const { splat: s, eyes, params } = ctx;
      const { ok, opacity, quat, scales } = headBasis(ctx);
      const head = zeroWords(6);
      const words = [];
      const visible = bool2(false).toVar();
      for (let v = 0; v < eyes; v += 1) {
        const eye = splatInView(s, eyeFrame(v), params);
        const out = zeroWords(2);
        If6(ok.and(cullDepth(eye).not()), () => {
          const bound = makeBound();
          const eyeQuat = frameQuat(eye.frame, s.splat.get("quaternion"));
          If6(
            boundOf(eye, eyeQuat, scales, s.stdDev, params, bound).and(
              clipBoundToScreen(eye.frame.renderSize, bound)
            ),
            () => {
              assignWords(out, encodeBound(bound));
              visible.assign(true);
            }
          );
        });
        words.push(out);
      }
      If6(ok, () => {
        const [dir, distance, low] = encodeCenter(ctx.head.center);
        assignWords(head, [
          dir,
          distance,
          encodeExtRgb2(s.splat.get("rgb")),
          encodeQuatOct32(quat),
          encodeHalf2(log4(scales.xy)),
          encodeHalf(log4(scales.z)).bitOr(encodeOpacity(storedOpacity(opacity)).shiftLeft(uint10(16))).bitOr(low)
        ]);
      });
      return { head, eyes: words, visible };
    },
    vertex: {
      decode: ({ head, eye }) => ({
        visible: eye[1].notEqual(uint10(0)),
        rgb: decodeExtRgb2(head[2]),
        opacity: decodeOpacity(head[5].shiftRight(uint10(16)).bitAnd(uint10(255)))
      }),
      center: ({ head, view }) => eyeCenter(view, head[0], head[1], head[5]),
      placeCorner({ head, eye, view, corner, boundStdDev, cutoffStdDev, out }) {
        const center = eyeCenter(view, head[0], head[1], head[5]).toVar();
        const quat = quatMul3(
          view.fromHeadQuat,
          decodeQuatOct32(head[3])
        ).toVar();
        const scales = exp5(
          vec38(decodeHalf2(head[4]), decodeHalf(head[5]))
        ).toVar();
        const shrink = shrinkToCutoff ? cutoffStdDev.div(boundStdDev) : float9(1);
        rayVertex(
          decodeBound(eye[0], eye[1]),
          center,
          quat,
          scales,
          corner,
          shrink,
          view.projection,
          view.isOrtho,
          view.renderSize,
          out
        );
      }
    },
    fragment: { distanceSquared: ({ varyings }) => rayDensity(varyings) }
  };
}
function quadOffScreen(projection, mu, axis0, axis1) {
  const c = projection.mul(vec48(mu, 1)).toVar();
  const a0 = projection.mul(vec48(axis0, 0)).toVar();
  const a1 = projection.mul(vec48(axis1, 0)).toVar();
  const inFront = bool2(true).toVar();
  const outside = [
    bool2(true).toVar(),
    bool2(true).toVar(),
    bool2(true).toVar(),
    bool2(true).toVar()
  ];
  for (let i = 0; i < 4; i += 1) {
    const clip = c.add((i & 1) === 0 ? a0.negate() : a0).add((i & 2) === 0 ? a1.negate() : a1).toVar();
    inFront.assign(inFront.and(clip.w.greaterThan(0)));
    outside[0].assign(outside[0].and(clip.x.lessThan(clip.w.negate())));
    outside[1].assign(outside[1].and(clip.x.greaterThan(clip.w)));
    outside[2].assign(outside[2].and(clip.y.lessThan(clip.w.negate())));
    outside[3].assign(outside[3].and(clip.y.greaterThan(clip.w)));
  }
  return inFront.and(outside[0].or(outside[1]).or(outside[2]).or(outside[3]));
}
function raygsFrame(eye, quat, scales, stdDev) {
  const ok = bool2(true).toVar();
  const kappa = stdDev.mul(stdDev).toVar();
  const c2 = mahalanobis2(eye.center, quat, scales).toVar();
  const muHat = vec38(0).toVar();
  If6(eye.frame.isOrtho, () => {
    muHat.assign(
      normalize6(quatRotate3(quatConj2(quat), vec38(0, 0, -1)).div(scales))
    );
    c2.assign(1e18);
  }).Else(() => {
    ok.assign(c2.greaterThan(kappa.mul(1.0001)));
    muHat.assign(
      quatRotate3(quatConj2(quat), eye.center).div(scales).mul(inverseSqrt2(c2))
    );
  });
  const t = muHat.add(
    vec38(
      0,
      0,
      select9(muHat.z.greaterThanEqual(0), float9(1), float9(-1))
    )
  ).toVar();
  const invDen = float9(2).div(dot3(t, t)).toVar();
  const q0 = quatRotate3(
    quat,
    scales.mul(t.mul(t.x.mul(invDen)).sub(vec38(1, 0, 0)))
  ).toVar();
  const q1 = quatRotate3(
    quat,
    scales.mul(t.mul(t.y.mul(invDen)).sub(vec38(0, 1, 0)))
  ).toVar();
  const bxx = dot3(q0, q0).toVar();
  const bxy = dot3(q0, q1).toVar();
  const byy = dot3(q1, q1).toVar();
  const diff = bxx.sub(byy);
  const eig1 = bxx.add(byy).mul(0.5).add(sqrt3(max8(0, diff.mul(diff).mul(0.25).add(bxy.mul(bxy))))).toVar();
  const u1 = eigenvector2(bxx, bxy, byy, eig1).toVar();
  const u0 = vec23(u1.y.negate(), u1.x).toVar();
  const axis0 = q0.mul(u0.x).add(q1.mul(u0.y)).toVar();
  const axis1 = q0.mul(u1.x).add(q1.mul(u1.y)).toVar();
  const lengths = vec23(length3(axis0), length3(axis1)).toVar();
  ok.assign(ok.and(lengths.x.greaterThan(0)).and(lengths.y.greaterThan(0)));
  const zScale = stdDev.mul(inverseSqrt2(max8(float9(1).sub(kappa.div(c2)), 1e-4))).toVar();
  ok.assign(
    ok.and(
      quadOffScreen(
        eye.frame.projection,
        eye.center,
        axis0.mul(zScale),
        axis1.mul(zScale)
      ).not()
    )
  );
  const n0 = axis0.div(lengths.x).toVar();
  const n1 = axis1.div(lengths.y).toVar();
  return { ok, quat: basisToQuat2(mat32(n0, n1, cross3(n0, n1))), lengths, c2 };
}
var raygs = {
  input: "splat",
  headWords: 4,
  eyeWords: 3,
  varyings: { uv: "vec2", c2: "float" },
  project(ctx) {
    const { splat: s, eyes, params } = ctx;
    const { ok, opacity, scales } = headBasis(ctx);
    const head = zeroWords(4);
    const words = [];
    const visible = bool2(false).toVar();
    for (let v = 0; v < eyes; v += 1) {
      const eye = splatInView(s, eyeFrame(v), params);
      const out = zeroWords(3);
      If6(ok.and(cullDepth(eye).not()), () => {
        const eyeQuat = frameQuat(eye.frame, s.splat.get("quaternion"));
        const frame = raygsFrame(eye, eyeQuat, scales, s.stdDev);
        If6(frame.ok, () => {
          assignWords(out, [
            encodeQuatOct32(frame.quat),
            floatBitsToUint4(frame.c2),
            encodeHalf2(log4(frame.lengths))
          ]);
          visible.assign(true);
        });
      });
      words.push(out);
    }
    If6(ok, () => {
      const [dir, distance, low] = encodeCenter(ctx.head.center);
      assignWords(head, [
        dir,
        distance,
        encodeExtRgb2(s.splat.get("rgb")),
        encodeOpacity(storedOpacity(opacity)).bitOr(low)
      ]);
    });
    return { head, eyes: words, visible };
  },
  vertex: {
    decode: ({ head, eye }) => ({
      visible: eye[1].notEqual(uint10(0)),
      rgb: decodeExtRgb2(head[2]),
      opacity: decodeOpacity(head[3].bitAnd(uint10(255)))
    }),
    center: ({ head, view }) => eyeCenter(view, head[0], head[1], head[3]),
    // z = (sqrt(kappa) / b) * corner with b = sqrt(1 - kappa / c^2). The quad is
    // built around the center, so the tighter cutoff applies directly.
    placeCorner({ head, eye, view, corner, cutoffStdDev, out }) {
      const center = eyeCenter(view, head[0], head[1], head[3]).toVar();
      const quat = decodeQuatOct32(eye[0]).toVar();
      const c2 = uintBitsToFloat5(eye[1]).toVar();
      const lengths = exp5(decodeHalf2(eye[2])).toVar();
      const kappa = cutoffStdDev.mul(cutoffStdDev);
      const z = corner.mul(
        cutoffStdDev.mul(
          inverseSqrt2(max8(float9(1).sub(kappa.div(c2)), 1e-4))
        )
      ).toVar();
      const offset = quatRotate3(
        quat,
        vec38(lengths.x.mul(z.x), lengths.y.mul(z.y), 0)
      );
      const centerClip = view.projection.mul(vec48(center, 1)).toVar();
      const clip = centerClip.add(view.projection.mul(vec48(offset, 0))).toVar();
      out.get("position").assign(
        vec48(clip.xy, centerClip.z.div(centerClip.w).mul(clip.w), clip.w)
      );
      out.get("uv").assign(z);
      out.get("c2").assign(c2);
    }
  },
  fragment: {
    // D = 1 / (1/c^2 + 1/|z|^2)
    distanceSquared({ varyings: v }) {
      const zz = dot3(v.uv, v.uv).toVar();
      return zz.mul(v.c2).div(v.c2.add(zz));
    }
  }
};
var BUILTIN_PROJECTIONS = {
  ewa,
  "3dgut": rayProjection(gutBound, true),
  htgs: rayProjection(htgsBound, false),
  raygs
};

// src/render/SplatProjectionProgram.ts
var {
  If: If7,
  max: max9,
  select: select10,
  struct: struct3,
  uint: uint11,
  uniform: uniform10,
  uvec2: uvec23,
  uvec4: uvec44,
  varyingProperty,
  vec3: vec39
} = TSL;
var sortBits = uniform10(32, "uint");
var cullKeys = uniform10(1, "uint");
var sortRadial = uniform10(1, "uint");
var sortDepthBias = uniform10(1);
var MAX_WORDS = 12;
var BUILTIN = ["ewa", "3dgut", "htgs", "raygs"];
var STANDARD_VARYINGS = {
  rgb: "vec3",
  opacity: "float",
  cutoff: "float"
};
var RESERVED_VARYINGS = ["position", ...Object.keys(STANDARD_VARYINGS)];
var shaderName = (name) => `vSplat_${name}`;
var VARYING_TYPES = [
  "float",
  "vec2",
  "vec3",
  "vec4",
  "uint",
  "uvec2",
  "uvec3",
  "uvec4",
  "int",
  "ivec2",
  "ivec3",
  "ivec4"
];
var RESERVED_OUTPUTS = ["output", "depth"];
function wordChannels(words) {
  const channels = [];
  for (let left = words; left > 0; left -= 4) {
    channels.push(left > 2 ? 4 : 2);
  }
  return channels;
}
var guarded = (prepared, head, params) => params.sortGuard.lessThanEqual(0).or(inSortGuard(prepared, head, params.sortGuard, params));
var sortContext = (head, params) => ({
  head,
  params,
  sortRadial: sortRadial.equal(uint11(1)),
  sortDepthBias
});
var functionIds = /* @__PURE__ */ new WeakMap();
var nextFunctionId = 0;
function idOf(fn) {
  let id = functionIds.get(fn);
  if (id === void 0) {
    id = nextFunctionId++;
    functionIds.set(fn, id);
  }
  return id;
}
var registry = /* @__PURE__ */ new Map();
var uses = /* @__PURE__ */ new Map();
var releaseListeners = /* @__PURE__ */ new Set();
function dryRun(run) {
  const previous = TSL.getCurrentStack();
  TSL.setCurrentStack(TSL.stack());
  try {
    return run();
  } finally {
    TSL.setCurrentStack(previous);
  }
}
function mergeStage(own2, base) {
  if (own2 === void 0 || typeof own2 === "function") {
    return own2 ?? base;
  }
  const defined = Object.fromEntries(
    Object.entries(own2).filter(([, part]) => part !== void 0)
  );
  return base !== void 0 && typeof base !== "function" ? { ...base, ...defined } : defined;
}
function resolve(name, def) {
  const fail = (what) => {
    throw new Error(`SplatProjection.define("${name}"): ${what}`);
  };
  const base = def.extends === void 0 ? void 0 : SplatProjectionProgram.of(def.extends).def;
  const need = (value, what) => value ?? fail(`it needs ${what}`);
  const input = need(def.input ?? base?.input, 'an input, "splat" or "cov"');
  if (input !== "splat" && input !== "cov") {
    fail(`input is "${String(input)}", not "splat" or "cov"`);
  }
  const headWords = need(def.headWords ?? base?.headWords, "headWords");
  const eyeWords = need(def.eyeWords ?? base?.eyeWords, "eyeWords");
  for (const [key, count] of [
    ["headWords", headWords],
    ["eyeWords", eyeWords]
  ]) {
    if (!Number.isInteger(count) || count < 0) {
      fail(`${key} is ${count}, not a whole number of 0 or more`);
    }
  }
  if (headWords + eyeWords < 1 || headWords + eyeWords > MAX_WORDS) {
    fail(
      `${headWords} head words and ${eyeWords} eye words make ${headWords + eyeWords} words for one eye (1 to ${MAX_WORDS})`
    );
  }
  const varyings = { ...base?.varyings, ...def.varyings };
  for (const [varying, type] of Object.entries(varyings)) {
    if (RESERVED_VARYINGS.includes(varying)) {
      fail(`the varying "${varying}" is one every projection has`);
    }
    if (!/^[A-Za-z]\w*$/.test(varying) || varying.includes("__")) {
      fail(
        `"${varying}" is not a varying name (letters, digits and _, starting with a letter, without __)`
      );
    }
    if (!VARYING_TYPES.includes(type)) {
      fail(
        `the varying "${varying}" has the type "${String(type)}" (one of ${VARYING_TYPES.join(", ")})`
      );
    }
  }
  const functions = {
    project: need(def.project ?? base?.project, "project"),
    sortDistance: def.sortDistance ?? base?.sortDistance ?? sortDistance,
    bind: def.bind ?? base?.bind,
    material: def.material ?? base?.material
  };
  for (const [key, value] of Object.entries(functions)) {
    if (value !== void 0 && typeof value !== "function") {
      fail(`${key} is not a function`);
    }
  }
  let vertex = need(
    mergeStage(
      def.vertex,
      base?.vertex
    ),
    "a vertex stage"
  );
  if (typeof vertex !== "function") {
    vertex = Object.freeze({ quadSize: gaussianQuadSize, ...vertex });
    for (const part of ["decode", "quadSize", "placeCorner"]) {
      if (typeof vertex[part] !== "function") {
        fail(`the vertex parts need ${part}`);
      }
    }
    if (vertex.center !== void 0 && typeof vertex.center !== "function") {
      fail("the vertex part center is not a function");
    }
  }
  let fragment = need(
    mergeStage(
      def.fragment,
      base?.fragment
    ),
    "a fragment stage"
  );
  if (typeof fragment !== "function") {
    const parts = {
      alpha: gaussianAlpha,
      color: ({ rgb: rgb2, alpha }) => ({ rgb: rgb2, alpha }),
      outputs: () => ({}),
      ...fragment
    };
    for (const part of ["alpha", "color", "outputs"]) {
      if (typeof parts[part] !== "function") {
        fail(`the fragment part ${part} is not a function`);
      }
    }
    if (parts.alpha === gaussianAlpha && typeof parts.distanceSquared !== "function") {
      fail("the fragment parts need distanceSquared, or an alpha of their own");
    }
    fragment = Object.freeze(parts);
  }
  return Object.freeze({
    name,
    input,
    headWords,
    eyeWords,
    varyings: Object.freeze(varyings),
    ...functions,
    vertex,
    fragment
  });
}
var SplatProjectionProgram = class _SplatProjectionProgram {
  static BUILTIN = BUILTIN;
  static MAX_WORDS = MAX_WORDS;
  def;
  // Projections with one programId share their projection programs, and with
  // one keysId their key programs
  programId;
  keysId;
  constructor(def) {
    this.def = def;
    const sort = def.sortDistance === sortDistance ? "" : `${idOf(def.sortDistance)}`;
    this.programId = `project${idOf(def.project)}_${sort}_${def.input}_${def.headWords}_${def.eyeWords}`;
    this.keysId = `keys${sort}`;
  }
  get name() {
    return this.def.name;
  }
  get input() {
    return this.def.input;
  }
  get headWords() {
    return this.def.headWords;
  }
  get eyeWords() {
    return this.def.eyeWords;
  }
  // The default sort distance is radial or by depth, as the sort settings say
  get hasDefaultSort() {
    return this.def.sortDistance === sortDistance;
  }
  static of(name) {
    const program = registry.get(name);
    if (!program) {
      throw new Error(
        `SplatProjection: no projection named "${String(name)}" (registered: ${[...registry.keys()].join(", ")})`
      );
    }
    return program;
  }
  static names() {
    return [...registry.keys()];
  }
  // A projection of the name already registered is replaced, and its programs
  // freed unless another registered projection shares them
  static define(name, def, builtin = false) {
    if (typeof name !== "string" || name === "") {
      throw new Error("SplatProjection.define: a projection needs a name");
    }
    if (!builtin && BUILTIN.includes(name)) {
      throw new Error(
        `SplatProjection.define: "${name}" is a built-in projection`
      );
    }
    const program = new _SplatProjectionProgram(resolve(name, def));
    if (!builtin) {
      program.check();
    }
    const previous = registry.get(name);
    registry.set(name, program);
    program.retain();
    previous?.release();
    return program;
  }
  static remove(name) {
    if (BUILTIN.includes(name)) {
      throw new Error(
        `SplatProjection.remove: "${name}" is a built-in projection`
      );
    }
    const program = _SplatProjectionProgram.of(name);
    registry.delete(name);
    program.release();
  }
  // Called with a programId or keysId no registered projection uses any more
  static onRelease(listener) {
    releaseListeners.add(listener);
  }
  static setKeys(bits, cull, radial = true, depthBias = 1) {
    sortBits.value = bits;
    cullKeys.value = cull ? 1 : 0;
    sortRadial.value = radial ? 1 : 0;
    sortDepthBias.value = depthBias;
  }
  words(eyes) {
    const words = this.headWords + this.eyeWords * eyes;
    if (words > MAX_WORDS) {
      throw new Error(
        `SplatProjection "${this.name}": ${words} words for ${eyes} eyes (at most ${MAX_WORDS})`
      );
    }
    return words;
  }
  bundle(eyes) {
    const channels = {};
    wordChannels(this.words(eyes)).forEach((components, c) => {
      channels[`w${c}`] = components === 4 ? "uint32x4" : "uint32x2";
    });
    return defineBundle(channels, { serialize: false });
  }
  outputs(eyes) {
    return { projected: this.bundle(eyes), sortKeys: SortKeys.KEYS };
  }
  reader(eyes) {
    return new GpuArrayReader(this.bundle(eyes));
  }
  loadWords(reader, eyes, index) {
    const words = [];
    wordChannels(this.words(eyes)).forEach((components, c) => {
      const texel = reader.load(`w${c}`, index).toVar();
      words.push(
        ...["x", "y", "z", "w"].slice(0, components).map((k) => texel[k])
      );
    });
    return words.slice(0, this.words(eyes));
  }
  project(splat, eyes) {
    const params = SplatParams.nodes;
    const prepared = prepareSplat(splat, this.input, params);
    const head = splatInView(prepared, headFrame(), params);
    const projected = this.def.project({ splat: prepared, head, eyes, params });
    return {
      words: this.flatten(projected, eyes),
      visible: projected.visible,
      invisible: cullInvisible(prepared, params),
      guarded: guarded(prepared, head, params),
      distance: this.def.sortDistance(sortContext(head, params))
    };
  }
  write(splat, eyes) {
    return (index, out) => {
      const { words, visible, invisible, guarded: guarded2, distance } = this.project(
        splat(index),
        eyes
      );
      wordChannels(words.length).forEach((components, c) => {
        const w = (i) => words[c * 4 + i] ?? uint11(0);
        out.projected[`w${c}`].assign(
          components === 4 ? uvec44(w(0), w(1), w(2), w(3)) : uvec23(w(0), w(1))
        );
      });
      const keyed = select10(
        cullKeys.equal(uint11(1)),
        visible,
        invisible.not().and(guarded2)
      );
      out.sortKeys.key.assign(
        GpuSortKeys.pack(
          select10(
            keyed,
            GpuSortKeys.compute(distance, sortBits),
            GpuSortKeys.invalid(sortBits)
          )
        )
      );
    };
  }
  // A key-only writer body, for a splat in either form. Invisible splats and
  // those outside sortGuard get the invalid key.
  writeKeys(splat, form) {
    return (index, out) => {
      const params = SplatParams.nodes;
      const prepared = prepareSplat(splat(index), form, params);
      const head = splatInView(prepared, headFrame(), params);
      const keyed = cullInvisible(prepared, params).not().and(guarded(prepared, head, params));
      const distance = this.def.sortDistance(sortContext(head, params));
      out.sortKeys.key.assign(
        GpuSortKeys.pack(
          select10(
            keyed,
            GpuSortKeys.compute(distance, sortBits),
            GpuSortKeys.invalid(sortBits)
          )
        )
      );
    };
  }
  // What a vertex stage assigns: the position, the declared varyings, then the standard ones
  vertexFields() {
    return { position: "vec4", ...this.def.varyings, ...STANDARD_VARYINGS };
  }
  // The draw's vertex struct, a member per field
  vertexStruct() {
    const members = Object.entries(this.vertexFields()).map(([name, type]) => [
      shaderName(name),
      type
    ]);
    return struct3(Object.fromEntries(members), "SplatDrawVertex");
  }
  // A vertex stage's out, over a var of the draw's vertex struct
  vertexOutputs(vertex) {
    const fields = this.vertexFields();
    return {
      get: (name) => {
        if (!Object.hasOwn(fields, name)) {
          throw new Error(
            `SplatProjection "${this.name}": "${name}" is not one of its vertex outputs (${Object.keys(fields).join(", ")})`
          );
        }
        return vertex.get(shaderName(name));
      }
    };
  }
  // One varyingProperty per varying, for both stages of a draw
  varyingNodes() {
    const types = { ...this.def.varyings, ...STANDARD_VARYINGS };
    return Object.fromEntries(
      Object.entries(types).map(([name, type]) => [
        name,
        varyingProperty(type, shaderName(name))
      ])
    );
  }
  // Fills ctx.out for one corner. A splat this eye does not draw keeps the
  // position the draw set, which is clipped.
  vertexStage(ctx) {
    const vertex = this.def.vertex;
    const { head, eye, params, out } = ctx;
    if (typeof vertex === "function") {
      vertex(ctx);
    } else {
      const look = vertex.decode({ head, eye });
      If7(look.visible, () => {
        const size = vertex.quadSize({ opacity: look.opacity, params });
        out.get("rgb").assign(look.rgb);
        out.get("opacity").assign(size.opacity);
        out.get("cutoff").assign(size.cutoffStdDev);
        vertex.placeCorner({
          ...ctx,
          boundStdDev: size.boundStdDev,
          cutoffStdDev: size.cutoffStdDev
        });
      });
    }
    out.get("rgb").assign(max9(out.get("rgb"), vec39(0)));
  }
  fragmentStage(ctx) {
    const fragment = this.def.fragment;
    let outputs;
    if (typeof fragment === "function") {
      const result = fragment(ctx);
      if (result?.isNode === true) {
        outputs = { output: result, named: {} };
      } else {
        const { output: color, ...named } = result ?? {};
        outputs = { output: color, named };
      }
    } else {
      const distanceSquared = fragment.distanceSquared?.(ctx);
      const alpha = fragment.alpha({ ...ctx, distanceSquared });
      const shaded = fragment.color({ ...ctx, rgb: ctx.varyings.rgb, alpha });
      const drawn = drawnAlpha(shaded.alpha);
      outputs = {
        output: premultiplied(shaded.rgb, drawn),
        named: fragment.outputs({ ...ctx, rgb: shaded.rgb, alpha: drawn })
      };
    }
    if (outputs.output?.isNode !== true) {
      throw new Error(
        `SplatProjection "${this.name}": the fragment stage returned no color`
      );
    }
    for (const reserved of RESERVED_OUTPUTS) {
      if (reserved in outputs.named) {
        throw new Error(
          `SplatProjection "${this.name}": "${reserved}" cannot name an output (three uses it for ${reserved === "depth" ? "the fragment depth" : "the color"})`
        );
      }
    }
    return outputs;
  }
  flatten({ head, eyes: perEye, visible }, eyes) {
    const fail = (what) => {
      throw new Error(
        `SplatProjection "${this.name}": project returned ${what}`
      );
    };
    if (!Array.isArray(head) || head.length !== this.headWords) {
      fail(
        `${Array.isArray(head) ? head.length : "no"} head words (headWords is ${this.headWords})`
      );
    }
    if (!Array.isArray(perEye) || perEye.length !== eyes) {
      fail(
        `words for ${Array.isArray(perEye) ? perEye.length : "no"} eyes (${eyes} asked)`
      );
    }
    perEye.forEach((words, v) => {
      if (!Array.isArray(words) || words.length !== this.eyeWords) {
        fail(
          `${Array.isArray(words) ? words.length : "no"} words for eye ${v} (eyeWords is ${this.eyeWords})`
        );
      }
    });
    if (visible?.isNode !== true) {
      fail("no visible node");
    }
    this.words(eyes);
    return [...head, ...perEye.flat()];
  }
  // Runs project and the fragment stage on placeholder nodes, so that a
  // definition that returns the wrong things throws where it is defined
  check() {
    const splat = this.input === "cov" ? GpuSplats.CovSplat() : GpuSplats.Splat();
    for (const eyes of [1, 2]) {
      if (this.headWords + this.eyeWords * eyes <= MAX_WORDS) {
        dryRun(() => this.project(splat, eyes));
      }
    }
    dryRun(
      () => this.fragmentStage({
        varyings: this.varyingNodes(),
        params: SplatParams.nodes,
        view: SplatCamera.eye(0)
      })
    );
  }
  retain() {
    for (const id of [this.programId, this.keysId]) {
      uses.set(id, (uses.get(id) ?? 0) + 1);
    }
  }
  release() {
    for (const id of [this.programId, this.keysId]) {
      const left = (uses.get(id) ?? 1) - 1;
      if (left > 0) {
        uses.set(id, left);
      } else {
        uses.delete(id);
        releaseListeners.forEach((listener) => listener(id));
      }
    }
  }
};
for (const name of BUILTIN) {
  SplatProjectionProgram.define(
    name,
    BUILTIN_PROJECTIONS[name],
    true
  );
}

// src/render/SplatProjection.ts
var SplatProjection = class {
  /** The built-in methods. */
  static METHODS = SplatProjectionProgram.BUILTIN;
  /** The most uint32 words a projection writes per splat, for the eye count in use. */
  static MAX_WORDS = SplatProjectionProgram.MAX_WORDS;
  static define(name, def) {
    return SplatProjectionProgram.define(name, def).def;
  }
  static get(name) {
    return SplatProjectionProgram.of(name).def;
  }
  /** Lists every registered name, the built-in methods first. */
  static names() {
    return SplatProjectionProgram.names();
  }
  /**
   * Unregisters a projection and frees its programs. A renderer still set to the
   * name throws at its next render.
   *
   * @param name A registered name that is not built in.
   */
  static remove(name) {
    SplatProjectionProgram.remove(name);
  }
  /** The default quadSize part: undoes the LoD stretch and shrinks the quad to where a Gaussian falls below minAlpha. */
  static gaussianQuadSize = gaussianQuadSize;
  /** A quadSize part that undoes the LoD stretch and never shrinks the quad. */
  static fixedQuadSize = fixedQuadSize;
  /** The default alpha part: discards past the cutoff, then the Gaussian falloff of distanceSquared. */
  static gaussianAlpha = gaussianAlpha;
  /**
   * The fragment stage's tail, for inside a fragment: the minAlpha discard, the
   * linear encoding where the target is linear, and the premultiply.
   *
   * @param rgb The sRGB color.
   * @param alpha The alpha, drawn as 1 when above it.
   * @return The premultiplied vec4.
   */
  static output = output;
  /**
   * A named output that blends as the color does, so the target sums value
   * times alpha and the coverage. A float fills r, g and b.
   *
   * @return vec4(value * alpha, alpha).
   */
  static weighted = weighted;
  /** The default sortDistance: radial or by depth, as sortRadial says. */
  static sortDistance = sortDistance;
  /** A sortDistance: the distance from the head. */
  static radialSortDistance = radialSortDistance;
  /** A sortDistance: the depth along the head's viewing direction plus sortDepthBias. */
  static depthSortDistance = depthSortDistance;
  /**
   * The frame of an eye: its matrix from head space and its lens.
   *
   * @param v The eye, 0 or 1, as a number or a uint node.
   */
  static eyeFrame = eyeFrame;
  /** A splat's center in a frame: in view space, in clip space and as NDC, with its depth of field blur. */
  static splatInView = splatInView;
  /** A head-space rotation in a frame, normalized. */
  static frameQuat = frameQuat;
  /** Whether a splat shows in no view: no opacity, an opacity below minAlpha, or no size. */
  static cullInvisible = cullInvisible;
  /** Whether a center is behind the eye or outside the depth range. */
  static cullDepth = cullDepth;
  /** Whether a center is further outside the frustum than clipXY. */
  static cullClipXY = cullClipXY;
  /** A covariance splat's 3x3 covariance in a frame. */
  static viewCov = viewCov;
  /** A splat's rotation and scales in a frame, with a sliver of thickness for flat splats. */
  static viewBasis = viewBasis;
  /** Anti-aliasing for ray evaluation: grows the scales by the pixel footprint and lowers the opacity to match, in place. */
  static mipInflate = mipInflate;
  /** Makes a 2D bound: vars for its NDC center, its angle and its half extents in pixels. */
  static makeBound = makeBound;
  /**
   * Sets a bound's angle and half extents from a 2D covariance in pixels.
   *
   * @return A bool node, false when the bound is too small to draw.
   */
  static boundFromCov = boundFromCov;
  /** Sets a bound that covers the screen, for a camera inside a splat. */
  static screenBound = screenBound;
  /**
   * Clips a bound to the screen, in place.
   *
   * @return A bool node, false when the bound is off screen.
   */
  static clipBoundToScreen = clipBoundToScreen;
  /**
   * Assigns the position of a bound's corner, at the depth of a view-space center.
   *
   * @return The corner's NDC.
   */
  static boundCorner = boundCorner;
  /** Encodes NDC within 2 of the center as 2 x 16 bits. */
  static encodeNdc = encodeNdc;
  /** Decodes encodeNdc's word. */
  static decodeNdc = decodeNdc;
  /** Encodes a negative view z as 20 bits of its float. */
  static encodeDepth20 = encodeDepth20;
  /** Decodes encodeDepth20's code to a view z. */
  static decodeDepth20 = decodeDepth20;
  /** Encodes an angle on [0, pi) as 12 bits. */
  static encodeAngle12 = encodeAngle12;
  /** Decodes encodeAngle12's code. */
  static decodeAngle12 = decodeAngle12;
  /**
   * Encodes a pixel scale as a log2 code of the given bits, never 0.
   *
   * @param [outward=false] Whether to round up, for bounds that must cover.
   */
  static encodeLogScale = encodeLogScale;
  /** Decodes encodeLogScale's code of the given bits. */
  static decodeLogScale = decodeLogScale;
  /** Encodes an opacity up to 2 as a byte, never 0, so that a zero byte can mark a culled eye. */
  static encodeOpacity = encodeOpacity;
  /** Decodes encodeOpacity's byte. */
  static decodeOpacity = decodeOpacity;
  /** Squashes a LoD-stretched opacity of 1 to 5 back to 1 to 2, for encodeOpacity. */
  static storedOpacity = storedOpacity;
  /**
   * Encodes a head-space center as a direction of 20 + 20 bits and a float distance.
   *
   * @return The direction word, the distance word, and the direction's low bits
   *   in bits 24 to 31, to OR into another word.
   */
  static encodeCenter = encodeCenter;
  /** Decodes encodeCenter's direction word, distance word and the word holding the low bits. */
  static decodeCenter = decodeCenter;
  /** Encodes a bound as 2 words, rounded outward. A zero second word marks a culled eye. */
  static encodeBound = encodeBound;
  /** Decodes encodeBound's words. */
  static decodeBound = decodeBound;
  /** Places a bound's corner and assigns the localDir and localCross varyings of its ray in the splat's whitened frame. */
  static rayVertex = rayVertex;
  /** The squared Mahalanobis distance of a ray's closest approach, from the localDir and localCross varyings. */
  static rayDensity = rayDensity;
  /** The squared Mahalanobis distance of a view-space center from the eye. */
  static mahalanobis2 = mahalanobis2;
  /** The view-space point at a view depth under an NDC position. */
  static unproject = unproject;
  /** The alpha of a squared Mahalanobis distance, with Spark's shaping for LoD opacities above 1. */
  static fragmentAlpha = fragmentAlpha;
};

// src/wgpu/WgpuArrayStore.ts
var { int: int5, storageTexture, textureStore, uint: uint12, uniform: uniform11, uvec2: uvec24 } = TSL;
var WgpuArrayStore = class {
  def;
  // log2 and mask of the bound layout's height
  yBits;
  yMask;
  channels = {};
  /** Builds the store's shader code from a bundle definition. */
  constructor(def) {
    this.def = def;
    this.yBits = uniform11(0, "uint");
    this.yMask = uniform11(0, "uint");
    for (const [label, format] of Object.entries(def.channels)) {
      const { scalar, components } = ArrayFormats.info(format);
      const texelFormat = ArrayFormats.make(scalar, components * def.packing);
      if (!gpuFormatInfo(texelFormat).storable) {
        throw new Error(
          `Channel ${label}: ${texelFormat} cannot be a storage texture`
        );
      }
      this.channels[label] = {
        format,
        texelFormat,
        node: storageTexture(placeholder2(texelFormat))
      };
    }
  }
  /**
   * Points the store at a bundle of arrays. Call it again after the arrays are
   * resized or swapped.
   *
   * @param name The bundle's name.
   */
  bind(arrays, name) {
    const target = arrays.bundle(name);
    if (target.def.packing !== this.def.packing) {
      throw new Error(
        `Bundle ${name} has packing ${target.def.packing}, the store ${this.def.packing}`
      );
    }
    for (const [label, channel] of Object.entries(this.channels)) {
      const texture = target.channels[label];
      if (texture?.format !== channel.format) {
        throw new Error(
          `Channel ${name}.${label} missing or not ${channel.format}`
        );
      }
      if (!texture.storage) {
        throw new Error(
          `Channel ${name}.${label} is not a storage texture (GpuArrays with storage: true)`
        );
      }
      channel.node.value = texture.texture;
    }
    this.yBits.value = target.layout.yBits;
    this.yMask.value = target.layout.height - 1;
    return this;
  }
  /**
   * Stores one element of an unpacked bundle.
   *
   * @param index The element's index, a TSL uint.
   */
  store(channel, index, value) {
    if (this.def.packing !== 1) {
      throw new Error(
        "store() writes unpacked bundles; use storeTexel() for whole packed texels"
      );
    }
    this.storeTexel(channel, index, value);
  }
  /**
   * Stores a whole texel of a bundle.
   *
   * @param texel The texel's index, a TSL uint.
   * @param value A value of the texel format, so packing 2 of "uint32x2" takes
   *   a uvec4.
   */
  storeTexel(channel, texel, value) {
    const entry = this.channels[channel];
    if (!entry) {
      throw new Error(`Channel ${channel} not in the store's bundle`);
    }
    const { x, y, layer } = texelCoord(uint12(texel), this.yBits, this.yMask);
    textureStore(
      entry.node.depth(int5(layer)),
      uvec24(x, y),
      widen(entry.texelFormat, value)
    );
  }
};
var placeholders2 = /* @__PURE__ */ new Map();
function placeholder2(texelFormat) {
  let texture = placeholders2.get(texelFormat);
  if (!texture) {
    texture = makeArrayTexture(
      `radix_storePlaceholder_${texelFormat}`,
      texelFormat,
      TextureLayout.for(1),
      { storage: true }
    );
    placeholders2.set(texelFormat, texture);
  }
  return texture;
}

// src/wgpu/workgroupScan.ts
var {
  If: If8,
  Loop: Loop2,
  invocationSubgroupIndex,
  select: select11,
  subgroupAdd,
  subgroupExclusiveAdd,
  subgroupIndex,
  subgroupSize,
  uint: uint13,
  workgroupBarrier
} = TSL;
var SCAN_WORKGROUP = 256;
function scanTier(renderer, tier = "auto") {
  const subgroups = getGpuCaps(renderer).subgroups;
  if (tier === "subgroup" && !subgroups) {
    throw new Error("Subgroups are not supported on this device");
  }
  return tier === "auto" ? subgroups ? "subgroup" : "portable" : tier;
}
function threadRank(tier, localId2) {
  return tier === "subgroup" ? subgroupIndex.mul(subgroupSize).add(invocationSubgroupIndex).toVar() : localId2.x.toVar();
}
function workgroupExclusiveScan(tier, scratch5, rank, value) {
  if (tier === "subgroup") {
    const inTile = subgroupExclusiveAdd(value).toVar();
    const tileSum = subgroupAdd(value).toVar();
    If8(invocationSubgroupIndex.equal(uint13(0)), () => {
      scratch5.element(subgroupIndex).assign(tileSum);
    });
    workgroupBarrier();
    const before = uint13(0).toVar();
    const total2 = uint13(0).toVar();
    Loop2(
      {
        start: uint13(0),
        end: uint13(SCAN_WORKGROUP).div(subgroupSize),
        type: "uint",
        condition: "<"
      },
      ({ i }) => {
        const sum = scratch5.element(i).toVar();
        before.addAssign(select11(i.lessThan(subgroupIndex), sum, uint13(0)));
        total2.addAssign(sum);
      }
    );
    workgroupBarrier();
    return { exclusive: before.add(inTile), total: total2 };
  }
  scratch5.element(rank).assign(value);
  workgroupBarrier();
  for (let stride = 1; stride < SCAN_WORKGROUP; stride <<= 1) {
    const partner = select11(
      rank.greaterThanEqual(uint13(stride)),
      scratch5.element(rank.sub(uint13(stride))),
      uint13(0)
    ).toVar();
    workgroupBarrier();
    scratch5.element(rank).addAssign(partner);
    workgroupBarrier();
  }
  const inclusive = scratch5.element(rank).toVar();
  const total = scratch5.element(uint13(SCAN_WORKGROUP - 1)).toVar();
  workgroupBarrier();
  return { exclusive: inclusive.sub(value), total };
}

// src/wgpu/WgpuCompute.ts
var { Fn: Fn6, globalId, instanceIndex, localId, numWorkgroups, workgroupId } = TSL;
function requireWebGPU(renderer, what) {
  if (!isWebGPUBackend(renderer)) {
    throw new Error(`${what} needs the WebGPU backend`);
  }
}
var WgpuCompute = class {
  /** The threads in a workgroup of the scan helpers. */
  static SCAN_WORKGROUP = SCAN_WORKGROUP;
  /**
   * Picks the scan tier for a device.
   *
   * @param [tier="auto"] The tier, where "auto" picks "subgroup" if the device
   *   has subgroups.
   */
  static scanTier = scanTier;
  /** Each thread's rank in scan order, which in the subgroup tier can differ from its local id. */
  static threadRank = threadRank;
  /**
   * An exclusive prefix sum of one uint per thread across the workgroup, in
   * rank order.
   *
   * @param scratch A workgroup array of SCAN_WORKGROUP uints, reusable after
   *   the call.
   * @param rank The thread's rank from threadRank.
   * @return The thread's exclusive sum and the workgroup's total.
   */
  static workgroupExclusiveScan = workgroupExclusiveScan;
  /** The threads per workgroup in x, y and z. */
  workgroupSize;
  computeNode;
  /**
   * Builds the kernel.
   *
   * @param [options.workgroupSize=[64]] The threads per workgroup, in 1 to 3
   *   dimensions.
   * @param options.body Writes the kernel in TSL, given the builtins.
   * @param [options.label] The kernel's name in GPU profilers.
   */
  constructor({
    workgroupSize = [64],
    body,
    label
  }) {
    this.workgroupSize = [
      workgroupSize[0],
      workgroupSize[1] ?? 1,
      workgroupSize[2] ?? 1
    ];
    this.computeNode = Fn6(() => {
      body({
        globalId,
        localId,
        workgroupId,
        numWorkgroups,
        index: instanceIndex
      });
    })().computeKernel(this.workgroupSize);
    if (label) {
      this.computeNode.name = label;
    }
  }
  /** Runs the kernel now. */
  dispatch(renderer, size) {
    requireWebGPU(renderer, "WgpuCompute");
    if (typeof size !== "number" || size > 0) {
      renderer.compute(this.prepare(size));
    }
  }
  /** Sets the dispatch size, called by WgpuComputeBatch before it dispatches. */
  prepare(size) {
    this.computeNode.dispatchSize = typeof size === "number" ? size : dispatchArgument(size);
    return this.computeNode;
  }
  dispose() {
    this.computeNode.dispose?.();
  }
};
function dispatchArgument(size) {
  return Array.isArray(size) ? [size[0], size[1] ?? 1, size[2] ?? 1] : size;
}
function sizeKey(size) {
  if (typeof size === "number") {
    return `${size}`;
  }
  return Array.isArray(size) ? `${size[0]},${size[1] ?? 1},${size[2] ?? 1}` : size;
}
var WgpuComputeBatch = class {
  renderer;
  queue = [];
  constructor(renderer) {
    requireWebGPU(renderer, "WgpuComputeBatch");
    this.renderer = renderer;
  }
  /** Queues a dispatch of a kernel. */
  add(kernel, size) {
    const empty = typeof size === "number" ? size <= 0 : Array.isArray(size) && size[0] <= 0;
    if (!empty) {
      this.queue.push({ kernel, size });
    }
    return this;
  }
  /**
   * Dispatches the queue and empties it.
   *
   * @param [options.split=false] Dispatches one kernel at a time, so GPU
   *   profilers time each.
   */
  submit({ split = false } = {}) {
    const { renderer, queue } = this;
    this.queue = [];
    if (split) {
      for (const { kernel, size } of queue) {
        kernel.dispatch(renderer, size);
      }
      return;
    }
    let pass = [];
    const sizes = /* @__PURE__ */ new Map();
    const flush = () => {
      if (pass.length > 0) {
        renderer.compute(pass.map(({ kernel, size }) => kernel.prepare(size)));
      }
      pass = [];
      sizes.clear();
    };
    for (const entry of queue) {
      const key = sizeKey(entry.size);
      const previous = sizes.get(entry.kernel);
      if (previous !== void 0 && previous !== key) {
        flush();
      }
      sizes.set(entry.kernel, key);
      pass.push(entry);
    }
    flush();
  }
};

// src/wgpu/WgpuArrayWriter.ts
var { If: If9, uint: uint14, uniform: uniform12 } = TSL;
var MAX_COMPUTE_WRITER_CHANNELS = 4;
var WgpuArrayWriter = class {
  static MAX_CHANNELS = MAX_COMPUTE_WRITER_CHANNELS;
  outputs;
  /** The elements per texel of every output. */
  packing;
  channels;
  /** Whether it writes from compute into arrays made with storage: true, always true. */
  storage = true;
  /** Runs writes of this kind, called by GpuArrays.write and writeBatch. */
  run = runComputeWriters;
  kernel;
  stores = {};
  range = {
    start: uniform12(0, "uint"),
    count: uniform12(0, "uint"),
    first: uniform12(0, "uint")
  };
  /**
   * Builds the writer's kernel.
   *
   * @param options.write Assigns one texel per output channel, given the
   *   element index.
   * @param [options.workgroupSize=64] The threads per workgroup.
   * @param [options.label] The kernel's name in GPU profilers, by default made
   *   from the channel names.
   */
  constructor({
    outputs,
    write,
    workgroupSize = 64,
    label
  }) {
    this.outputs = outputs;
    const { channels, packing } = writerChannels(outputs);
    this.channels = channels;
    this.packing = packing;
    for (const { bundle, channel, texelFormat } of channels) {
      if (!gpuFormatInfo(texelFormat).storable) {
        throw new Error(
          `Writer output ${bundle}.${channel}: ${texelFormat} cannot be a storage texture`
        );
      }
    }
    if (channels.length > MAX_COMPUTE_WRITER_CHANNELS) {
      throw new Error(
        `Compute writer writes ${channels.length} channels (at most ${MAX_COMPUTE_WRITER_CHANNELS})`
      );
    }
    for (const [bundle, def] of Object.entries(outputs)) {
      this.stores[bundle] = new WgpuArrayStore(def);
    }
    const { start, count, first } = this.range;
    this.kernel = new WgpuCompute({
      workgroupSize: [workgroupSize],
      label: label ?? `radix_write_${channels.map(({ bundle, channel }) => `${bundle}_${channel}`).join("_")}`,
      body: ({ index }) => {
        If9(index.lessThan(count), () => {
          const { out, vars } = writerVars(channels);
          write(index.mul(uint14(packing)).add(first), out);
          const texel = index.add(start).toVar();
          channels.forEach(
            ({ bundle, channel }, i) => this.stores[bundle].storeTexel(channel, texel, vars[i])
          );
        });
      }
    });
  }
  /**
   * Binds the arrays and sets the range, called before each dispatch.
   *
   * @param start The first texel.
   * @param end The texel after the last.
   * @param first The element index of the first texel.
   */
  prepare(arrays, start, end, first) {
    for (const [bundle, store] of Object.entries(this.stores)) {
      store.bind(arrays, bundle);
    }
    this.range.start.value = start;
    this.range.count.value = end - start;
    this.range.first.value = first;
  }
  dispose() {
    this.kernel.dispose();
  }
};
function runComputeWriters(arrays, items) {
  requireWebGPU(arrays.renderer, "WgpuArrayWriter");
  for (const item of items) {
    if (item.count <= 0) {
      continue;
    }
    const writer = item.writer;
    const { start, end } = writeItemTexels(arrays, item);
    writer.prepare(
      arrays,
      start,
      end,
      item.first ?? 0
    );
    writer.kernel.dispatch(arrays.renderer, end - start);
  }
  countWrites(arrays, items);
}

// src/render/splatTransform.tsl.ts
import * as THREE10 from "three/webgpu";
var {
  If: If10,
  cross: cross4,
  dot: dot4,
  float: float10,
  length: length4,
  normalize: normalize7,
  select: select12,
  transpose: transpose4,
  uint: uint15,
  uniform: uniform13,
  vec3: vec310,
  vec4: vec49
} = TSL;
var transformNodes = () => ({
  matrix: uniform13(new THREE10.Matrix4()),
  quat: uniform13(new THREE10.Vector4(0, 0, 0, 1)),
  scale: uniform13(1),
  uniform: uniform13(1, "uint")
});
var transforms = { a: transformNodes(), b: transformNodes() };
function isUniformScale(m, tolerance = 1e-6) {
  const e = m.elements;
  const cols = [
    [e[0], e[1], e[2]],
    [e[4], e[5], e[6]],
    [e[8], e[9], e[10]]
  ];
  const d = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const s2 = (d(cols[0], cols[0]) + d(cols[1], cols[1]) + d(cols[2], cols[2])) / 3;
  if (!(s2 > 0)) {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = i; j < 3; j += 1) {
      if (Math.abs(d(cols[i], cols[j]) - (i === j ? s2 : 0)) > tolerance * s2) {
        return false;
      }
    }
  }
  return m.determinant() > 0;
}
function setTransform(t, m) {
  t.matrix.value.copy(m);
  const uniformScale = isUniformScale(m);
  t.uniform.value = uniformScale ? 1 : 0;
  if (uniformScale) {
    m.decompose(scratch3.position, scratch3.quaternion, scratch3.scale);
    const q = scratch3.quaternion;
    t.quat.value.set(q.x, q.y, q.z, q.w);
    t.scale.value = Math.cbrt(Math.abs(m.determinant()));
  }
}
function setTransforms(object, space) {
  const head = SplatCamera.head;
  const { a, b } = scratch3;
  if (space === void 0 || space === "view") {
    a.multiplyMatrices(head, object);
    b.identity();
  } else if (space === "object") {
    a.identity();
    b.multiplyMatrices(head, object);
  } else if (space === "world") {
    a.copy(object);
    b.copy(head);
  } else {
    a.copy(space).invert().multiply(object);
    b.multiplyMatrices(head, space);
  }
  setTransform(transforms.a, a);
  setTransform(transforms.b, b);
  if (space === void 0) {
    SplatGenerator.setContext(object, head);
    return;
  }
  if (!scratch3.head.equals(head)) {
    scratch3.head.copy(head);
    scratch3.headToWorld.copy(head).invert();
  }
  SplatGenerator.setContext(object, head, {
    toWorld: scratch3.spaceToWorld.multiplyMatrices(scratch3.headToWorld, b),
    toHead: b
  });
}
var scratch3 = {
  a: new THREE10.Matrix4(),
  b: new THREE10.Matrix4(),
  spaceToWorld: new THREE10.Matrix4(),
  head: new THREE10.Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
  headToWorld: new THREE10.Matrix4(),
  position: new THREE10.Vector3(),
  quaternion: new THREE10.Quaternion(),
  scale: new THREE10.Vector3()
};
function transformCov(c, t) {
  const out = GpuSplats.CovSplat().toVar();
  const M = GpuSplatMath.mat3FromMat4(t.matrix).toVar();
  const cov = M.mul(GpuSplatMath.covMatrix(c.get("xxyyzz"), c.get("xyxzyz"))).mul(transpose4(M)).toVar();
  out.get("center").assign(t.matrix.mul(vec49(c.get("center"), 1)).xyz);
  out.get("xxyyzz").assign(vec310(cov.element(0).x, cov.element(1).y, cov.element(2).z));
  out.get("xyxzyz").assign(vec310(cov.element(0).y, cov.element(0).z, cov.element(1).z));
  out.get("rgb").assign(c.get("rgb"));
  out.get("opacity").assign(c.get("opacity"));
  out.get("index").assign(c.get("index"));
  const c0 = M.element(0).toVar();
  const c1 = M.element(1).toVar();
  const c2 = M.element(2).toVar();
  const n = c.get("normal").toVar();
  const cofactor = cross4(c1, c2).mul(n.x).add(cross4(c2, c0).mul(n.y)).add(cross4(c0, c1).mul(n.z)).toVar();
  const signed = cofactor.mul(select12(dot4(c0, cross4(c1, c2)).lessThan(0), float10(-1), float10(1))).toVar();
  out.get("normal").assign(
    select12(length4(signed).greaterThan(0), normalize7(signed), vec310(0))
  );
  return out;
}
function transformUniform(s, t) {
  const out = GpuSplats.Splat().toVar();
  out.get("center").assign(t.matrix.mul(vec49(s.get("center"), 1)).xyz);
  out.get("quaternion").assign(GpuSplatMath.quatMul(t.quat, normalize7(s.get("quaternion"))));
  out.get("scales").assign(s.get("scales").mul(t.scale));
  out.get("rgb").assign(s.get("rgb"));
  out.get("opacity").assign(s.get("opacity"));
  out.get("index").assign(s.get("index"));
  return out;
}
function transformSplat(s, t) {
  const out = GpuSplats.Splat().toVar();
  If10(t.uniform.equal(uint15(1)), () => {
    out.assign(transformUniform(s, t));
  }).Else(() => {
    out.assign(GpuSplats.fromCov(transformCov(GpuSplats.toCov(s), t)));
  });
  return out;
}
function transformForm(node, form, t, next) {
  if (form === "cov") {
    return { node: transformCov(node, t), form: "cov" };
  }
  if (next === "cov") {
    return {
      node: transformCov(GpuSplats.toCov(node), t),
      form: "cov"
    };
  }
  return { node: transformSplat(node, t), form: "splat" };
}
function convertForm(node, from, to) {
  if (from === to) {
    return node;
  }
  return to === "cov" ? GpuSplats.toCov(node) : GpuSplats.fromCov(node);
}

// src/render/SplatProjector.ts
var Program = class {
  writer;
  id;
  // Takes the program out of its generator's cache
  forget;
  ref = new WeakRef(this);
  constructor(writer, id, forget) {
    this.writer = writer;
    this.id = id;
    this.forget = () => forget(this);
  }
};
var NONE = {};
var cache3 = /* @__PURE__ */ new WeakMap();
var byId = /* @__PURE__ */ new Map();
SplatProjectionProgram.onRelease((id) => {
  for (const ref of byId.get(id) ?? []) {
    const program = ref.deref();
    program?.writer.dispose();
    program?.forget();
  }
  byId.delete(id);
});
var SplatProjector = class {
  /** The number of programs built. */
  static programs = 0;
  /** Frees a generator's programs, once no live collection holds it. */
  static dispose(generator) {
    const programs = cache3.get(generator);
    if (programs) {
      programs.all.forEach(({ writer, id, ref }) => {
        writer.dispose();
        byId.get(id)?.delete(ref);
      });
      cache3.delete(generator);
    }
  }
};
function programOf(generator, key) {
  let programs = cache3.get(generator);
  if (!programs) {
    programs = { all: /* @__PURE__ */ new Set(), byModifier: /* @__PURE__ */ new WeakMap() };
    cache3.set(generator, programs);
  }
  let byCov = programs.byModifier.get(key.modifier ?? NONE);
  if (!byCov) {
    byCov = /* @__PURE__ */ new WeakMap();
    programs.byModifier.set(key.modifier ?? NONE, byCov);
  }
  let byKey = byCov.get(key.covModifier ?? NONE);
  if (!byKey) {
    byKey = /* @__PURE__ */ new Map();
    byCov.set(key.covModifier ?? NONE, byKey);
  }
  const projection = SplatProjectionProgram.of(key.method);
  const id = key.pass === "keys" ? projection.keysId : projection.programId;
  const name = key.pass === "keys" ? `${id}:${key.webgpu}` : `${id}:${key.eyes}:${key.webgpu}`;
  let writer = byKey.get(name);
  if (!writer) {
    writer = build(generator, projection, key);
    byKey.set(name, writer);
    const all2 = programs.all;
    const program = new Program(writer, id, (made) => {
      byKey.delete(name);
      all2.delete(made);
    });
    all2.add(program);
    remember(program);
    SplatProjector.programs += 1;
  }
  return writer;
}
function remember(program) {
  let refs = byId.get(program.id);
  if (!refs) {
    refs = /* @__PURE__ */ new Set();
    byId.set(program.id, refs);
  }
  if (refs.size >= 256) {
    refs.forEach((ref) => ref.deref() ?? refs.delete(ref));
  }
  refs.add(program.ref);
}
function projectCollection({
  renderer,
  settings,
  collection,
  arrays,
  pass,
  cullKeys: cullKeys2 = false
}) {
  const webgpu = isWebGPUBackend(renderer);
  if (webgpu && !arrays.hasStorage()) {
    throw new Error("SplatProjector: on WebGPU the output needs storage: true");
  }
  arrays.ensureCapacity(collection.count);
  arrays.count = 0;
  const { method, modifier, covModifier, modifierSpace } = settings;
  const bind = SplatProjectionProgram.of(method).def.bind;
  SplatParams.setView(settings.params);
  SplatProjectionProgram.setKeys(
    settings.sortBits,
    cullKeys2,
    settings.sortRadial,
    settings.sortDepthBias
  );
  const modified = modifier !== void 0 || covModifier !== void 0;
  const key = {
    pass,
    method,
    eyes: SplatCamera.eyes,
    modifier,
    covModifier,
    webgpu
  };
  for (const { object, offset } of collection.objects) {
    if (object.count <= 0) {
      continue;
    }
    setTransforms(
      SplatCollection.matrixWorldOf(object),
      modified ? modifierSpace : void 0
    );
    SplatParams.setObject(settings.objectParams, object.params);
    if (object.data !== void 0) {
      object.generator.bind?.(object.data, generatorContext.values);
    }
    bind?.(object.projectionData, generatorContext.values);
    arrays.write(programOf(object.generator, key), {
      at: offset,
      count: object.count
    });
  }
  arrays.count = collection.count;
}
async function readSortKeys(arrays, count = arrays.count) {
  const data = await arrays.read({ bundles: ["sortKeys"], count });
  const bytes2 = data.bundles.sortKeys.channels.key.data;
  return new Uint32Array(bytes2.buffer, bytes2.byteOffset, count);
}
function build(generator, projection, { pass, eyes, modifier, covModifier, webgpu }) {
  const want = pass === "full" ? projection.input : void 0;
  const modified = modifier !== void 0 || covModifier !== void 0;
  const modifierForm = modifier && covModifier ? void 0 : modifier ? "splat" : covModifier ? "cov" : void 0;
  const wantFirst = modified ? modifierForm ?? want : want;
  const has = {
    splat: generator.generateSplat !== void 0,
    cov: generator.generateCovSplat !== void 0
  };
  const start = wantFirst && has[wantFirst] ? wantFirst : has.splat ? "splat" : "cov";
  const after = (form2, next) => form2 === "cov" || next === "cov" ? "cov" : "splat";
  let form = after(start, wantFirst);
  if (modified) {
    form = after(modifierForm ?? form, want);
  }
  const end = want ?? form;
  const splatOf = (index) => {
    const context = generatorContext.nodes;
    let node = start === "splat" ? generator.generateSplat(index, context) : generator.generateCovSplat(index, context);
    let f = start;
    ({ node, form: f } = transformForm(node, f, transforms.a, wantFirst));
    if (modified) {
      const use = modifierForm ?? f;
      node = convertForm(node, f, use);
      node = use === "splat" ? modifier(node, modifierContext.nodes) : covModifier(node, modifierContext.nodes);
      ({ node, form: f } = transformForm(node, use, transforms.b, want));
    }
    return convertForm(node, f, end);
  };
  if (pass === "keys") {
    const outputs2 = { sortKeys: SortKeys.KEYS };
    const write2 = projection.writeKeys(splatOf, end);
    const label2 = "radix_splatKeys";
    return webgpu ? new WgpuArrayWriter({ outputs: outputs2, write: write2, label: label2 }) : new GpuArrayWriter({ outputs: outputs2, write: write2, label: label2 });
  }
  const outputs = projection.outputs(eyes);
  const write = projection.write(splatOf, eyes);
  const label = `radix_project_${projection.name}`;
  return webgpu ? new WgpuArrayWriter({ outputs, write, label }) : new GpuArrayWriter({ outputs, write, label });
}

// src/render/SplatRenderer.ts
import * as THREE13 from "three/webgpu";
import {
  BlendMode,
  NodeMaterial as NodeMaterial3
} from "three/webgpu";

// src/wgpu/WgpuBuffer.ts
import {
  IndirectStorageBufferAttribute,
  StorageBufferAttribute
} from "three/webgpu";
var { storage } = TSL;
var WgpuBuffer = class {
  renderer;
  format;
  atomic;
  /** Whether the buffer holds indirect dispatch arguments. */
  indirect;
  /** Whether the GPU storage is allocated zeroed, without uploading the CPU array. */
  gpuOnly;
  /** three's attribute for the buffer, replaced when it grows or swaps. */
  attribute;
  node;
  /** The size in elements. */
  capacity;
  /**
   * Makes the buffer.
   *
   * @param options.renderer The renderer to make it on, with the WebGPU
   *   backend.
   * @param options.format A 32-bit format with 1, 2 or 4 components.
   * @param options.count The size in elements.
   * @param [options.atomic=false] Makes the elements atomic<u32> or
   *   atomic<i32>.
   * @param [options.indirect=false] Holds dispatch arguments, 3 uint32 each.
   * @param [options.gpuOnly=false] Allocates zeroed GPU storage without
   *   uploading the attribute's CPU array.
   * @param [options.label=""] The GPU buffer's name in WebGPU errors and
   *   debuggers.
   */
  constructor({
    renderer,
    format,
    count,
    atomic = false,
    indirect = false,
    gpuOnly = false,
    label = ""
  }) {
    requireWebGPU(renderer, "WgpuBuffer");
    if (ArrayFormats.info(format).scalarBytes !== 4 || !ArrayFormats.info(format).gpu) {
      throw new Error(
        `WgpuBuffer needs a 32-bit format with 1, 2 or 4 components, not ${format}`
      );
    }
    this.renderer = renderer;
    this.format = format;
    this.atomic = atomic;
    this.indirect = indirect;
    this.gpuOnly = gpuOnly;
    this.capacity = Math.max(1, count);
    this.checkSize(this.capacity);
    this.attribute = this.makeAttribute(this.capacity, label);
    this.node = storage(
      this.attribute,
      gpuFormatInfo(format).node,
      this.capacity
    );
    if (atomic) {
      this.node = this.node.toAtomic();
    }
  }
  get components() {
    return ArrayFormats.info(this.format).components;
  }
  get byteLength() {
    return this.capacity * ArrayFormats.info(this.format).bytes;
  }
  element(index) {
    return this.node.element(index);
  }
  /** The GPU buffer, made if three has not made it yet. */
  gpuBuffer() {
    const backend = this.backend();
    if (!backend.get(this.attribute).buffer) {
      if (this.indirect) {
        backend.createIndirectStorageAttribute(this.attribute);
      } else {
        backend.createStorageAttribute(this.attribute);
      }
    }
    return backend.get(this.attribute).buffer;
  }
  /**
   * Resizes the buffer.
   *
   * @param count The size in elements.
   * @param [options.keep=false] Copies the old contents over.
   * @return Whether the size changed.
   */
  setCapacity(count, { keep = false } = {}) {
    const capacity = Math.max(1, count);
    if (capacity === this.capacity) {
      return false;
    }
    this.checkSize(capacity);
    const backend = this.backend();
    const previous = this.attribute;
    const previousBuffer = backend.get(previous).buffer;
    this.attribute = this.makeAttribute(capacity, previous.name);
    this.capacity = capacity;
    this.node.value = this.attribute;
    if (keep && previousBuffer) {
      this.copyBuffer(
        previousBuffer,
        0,
        this.gpuBuffer(),
        0,
        Math.min(previousBuffer.size, this.byteLength)
      );
    }
    if (previousBuffer) {
      this.release(previous);
    }
    return true;
  }
  /**
   * Grows the buffer to fit count, doubling up to the binding limit.
   *
   * @param count The size needed, in elements.
   * @param [options.keep=false] Copies the old contents over.
   * @return Whether the size changed.
   */
  ensureCapacity(count, options) {
    if (count <= this.capacity) {
      return false;
    }
    const limit = Math.floor(
      this.backend().device.limits.maxStorageBufferBindingSize / ArrayFormats.info(this.format).bytes
    );
    return this.setCapacity(
      Math.max(count, Math.min(this.capacity * 2, limit)),
      options
    );
  }
  /** Trades GPU buffers and capacities with a buffer of the same format and kind. */
  swap(other) {
    if (other.format !== this.format || other.atomic !== this.atomic || other.indirect !== this.indirect) {
      throw new Error("WgpuBuffer.swap: the buffers differ in format or kind");
    }
    [this.attribute, other.attribute] = [other.attribute, this.attribute];
    [this.capacity, other.capacity] = [other.capacity, this.capacity];
    this.node.value = this.attribute;
    other.node.value = other.attribute;
  }
  /**
   * Writes elements from the CPU.
   *
   * @param [offset=0] The first element to write.
   */
  upload(data, offset = 0) {
    const bytes2 = ArrayFormats.info(this.format).bytes;
    this.backend().device.queue.writeBuffer(
      this.gpuBuffer(),
      offset * bytes2,
      data.buffer,
      data.byteOffset,
      data.byteLength
    );
  }
  /**
   * Zeroes elements.
   *
   * @param [offset=0] The first element.
   * @param [count=capacity-offset] The elements to zero.
   */
  clear(offset = 0, count = this.capacity - offset) {
    const bytes2 = ArrayFormats.info(this.format).bytes;
    const device = this.backend().device;
    const encoder = device.createCommandEncoder({ label: "radix_clearBuffer" });
    encoder.clearBuffer(this.gpuBuffer(), offset * bytes2, count * bytes2);
    device.queue.submit([encoder.finish()]);
  }
  /**
   * Copies elements on the GPU from a buffer of the same format.
   *
   * @param [options.srcStart=0] The first element to read.
   * @param [options.dstStart=0] The first element to write.
   * @param [options.count=src.capacity-srcStart] The elements to copy.
   */
  copyFrom(src, {
    srcStart = 0,
    dstStart = 0,
    count = src.capacity - srcStart
  } = {}) {
    if (src.format !== this.format || srcStart + count > src.capacity || dstStart + count > this.capacity) {
      throw new Error(
        "WgpuBuffer.copyFrom: formats differ or the range is out of bounds"
      );
    }
    const bytes2 = ArrayFormats.info(this.format).bytes;
    this.copyBuffer(
      src.gpuBuffer(),
      srcStart * bytes2,
      this.gpuBuffer(),
      dstStart * bytes2,
      count * bytes2
    );
  }
  /**
   * Reads elements back from the GPU.
   *
   * @param [offset=0] The first element.
   * @param [count=capacity-offset] The elements to read.
   */
  async read(offset = 0, count = this.capacity - offset) {
    const { bytes: bytes2, components, array } = ArrayFormats.info(this.format);
    this.gpuBuffer();
    const buffer = await this.renderer.getArrayBufferAsync(
      this.attribute,
      null,
      offset * bytes2,
      count * bytes2
    );
    return new array(buffer, 0, count * components);
  }
  dispose() {
    this.release(this.attribute);
    this.capacity = 0;
  }
  // From 0.187 three frees the buffer on the dispose event, so destroy it only if three has not
  release(attribute) {
    attribute.dispose();
    if (this.backend().get(attribute).buffer) {
      this.backend().destroyAttribute(attribute);
    }
  }
  // Shaders bind the whole buffer, so it must fit the device's binding limit
  checkSize(capacity) {
    const bytes2 = capacity * ArrayFormats.info(this.format).bytes;
    const limit = this.backend().device.limits.maxStorageBufferBindingSize;
    if (bytes2 > limit) {
      throw new Error(
        `WgpuBuffer: ${capacity.toLocaleString("en-US")} elements take ${bytes2.toLocaleString("en-US")} bytes, past this device's maxStorageBufferBindingSize of ${limit.toLocaleString("en-US")}; createRenderer({ limits: { maxStorageBufferBindingSize: "adapter" } }) asks for all the adapter has`
      );
    }
  }
  // Three labels the GPU buffer with the attribute's name
  makeAttribute(capacity, name) {
    const { components, array } = ArrayFormats.info(this.format);
    const attribute = this.indirect ? new IndirectStorageBufferAttribute(
      new Uint32Array(capacity * components),
      components
    ) : new StorageBufferAttribute(
      new array(capacity * components),
      components
    );
    attribute.name = name;
    if (this.gpuOnly) {
      const backend = this.backend();
      const kind = this.indirect ? GPUBufferUsage.INDIRECT : GPUBufferUsage.VERTEX;
      backend.get(attribute).buffer = backend.device.createBuffer({
        label: name,
        size: attribute.array.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | kind
      });
    }
    return attribute;
  }
  copyBuffer(src, srcOffset, dst, dstOffset, size) {
    const device = this.backend().device;
    const encoder = device.createCommandEncoder({ label: "radix_copyBuffer" });
    encoder.copyBufferToBuffer(src, srcOffset, dst, dstOffset, size);
    device.queue.submit([encoder.finish()]);
  }
  backend() {
    return backendOf(this.renderer);
  }
};

// src/wgpu/WgpuCompact.ts
var { If: If11, Loop: Loop3, select: select13, uint: uint16, uniform: uniform14, workgroupArray } = TSL;
var KEYS_PER_THREAD = 8;
var BLOCK2 = SCAN_WORKGROUP * KEYS_PER_THREAD;
var WgpuCompact = class {
  renderer;
  tier;
  /** The keys that are not invalid, at the front in input order. */
  keys;
  /** The index of each key in keys. */
  values;
  /** Element 0 holds the count that the latest compact wrote. */
  count;
  /**
   * The key to drop, a uint uniform.
   *
   * @default 0xffffffff
   */
  invalid = uniform14(4294967295, "uint");
  blockOffsets;
  n = uniform14(0, "uint");
  numBlocks = uniform14(0, "uint");
  kernels;
  /**
   * Builds the kernels.
   *
   * @param options.key The key of an index, in TSL.
   * @param [options.tier="auto"] The scan tier, where "auto" picks "subgroup"
   *   if the device has subgroups.
   */
  constructor({
    renderer,
    key,
    tier = "auto"
  }) {
    requireWebGPU(renderer, "WgpuCompact");
    this.renderer = renderer;
    this.tier = scanTier(renderer, tier);
    const scratch5 = (label) => new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 1,
      gpuOnly: true,
      label
    });
    this.keys = scratch5("radix_compactKeys");
    this.values = scratch5("radix_compactValues");
    this.count = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 1,
      label: "radix_compactCount"
    });
    this.blockOffsets = scratch5("radix_compactBlockOffsets");
    const { n, numBlocks, blockOffsets, count, keys, values, invalid } = this;
    const tierOf = this.tier;
    const valid = (i) => i.lessThan(n).and(key(i).notEqual(invalid));
    const threadCount = (base) => {
      const sum = uint16(0).toVar();
      for (let j = 0; j < KEYS_PER_THREAD; j += 1) {
        sum.addAssign(select13(valid(base.add(uint16(j))), uint16(1), uint16(0)));
      }
      return sum;
    };
    const threadBase = (workgroupId2, rank) => workgroupId2.x.mul(uint16(BLOCK2)).add(rank.mul(uint16(KEYS_PER_THREAD))).toVar();
    const blockCounts = new WgpuCompute({
      label: "radix_compactBlockCounts",
      workgroupSize: [SCAN_WORKGROUP],
      body: ({ localId: localId2, workgroupId: workgroupId2 }) => {
        const rank = threadRank(tierOf, localId2);
        const scratch6 = workgroupArray("uint", SCAN_WORKGROUP);
        const { total } = workgroupExclusiveScan(
          tierOf,
          scratch6,
          rank,
          threadCount(threadBase(workgroupId2, rank)).toVar()
        );
        If11(rank.equal(uint16(0)), () => {
          blockOffsets.element(workgroupId2.x).assign(total);
        });
      }
    });
    const scan = new WgpuCompute({
      label: "radix_compactScan",
      workgroupSize: [SCAN_WORKGROUP],
      body: ({ localId: localId2 }) => {
        const rank = threadRank(tierOf, localId2);
        const scratch6 = workgroupArray("uint", SCAN_WORKGROUP);
        const carry = uint16(0).toVar();
        Loop3(
          {
            start: uint16(0),
            end: numBlocks,
            type: "uint",
            condition: "<",
            update: SCAN_WORKGROUP
          },
          ({ i }) => {
            const index = i.add(rank).toVar();
            const inRange = index.lessThan(numBlocks).toVar();
            const value = select13(
              inRange,
              blockOffsets.element(index),
              uint16(0)
            ).toVar();
            const { exclusive, total } = workgroupExclusiveScan(
              tierOf,
              scratch6,
              rank,
              value
            );
            If11(inRange, () => {
              blockOffsets.element(index).assign(carry.add(exclusive));
            });
            carry.addAssign(total);
          }
        );
        If11(rank.equal(uint16(0)), () => {
          count.element(uint16(0)).assign(carry);
        });
      }
    });
    const scatter = new WgpuCompute({
      label: "radix_compactScatter",
      workgroupSize: [SCAN_WORKGROUP],
      body: ({ localId: localId2, workgroupId: workgroupId2 }) => {
        const rank = threadRank(tierOf, localId2);
        const scratch6 = workgroupArray("uint", SCAN_WORKGROUP);
        const base = threadBase(workgroupId2, rank);
        const { exclusive } = workgroupExclusiveScan(
          tierOf,
          scratch6,
          rank,
          threadCount(base).toVar()
        );
        const at = blockOffsets.element(workgroupId2.x).add(exclusive).toVar();
        for (let j = 0; j < KEYS_PER_THREAD; j += 1) {
          const i = base.add(uint16(j)).toVar();
          const k = key(i).toVar();
          If11(i.lessThan(n).and(k.notEqual(invalid)), () => {
            keys.element(at).assign(k);
            values.element(at).assign(i);
            at.addAssign(uint16(1));
          });
        }
      }
    });
    this.kernels = [blockCounts, scan, scatter];
  }
  /** Compacts the first n indices. */
  compact(n) {
    const blocks = Math.max(1, Math.ceil(n / BLOCK2));
    this.keys.ensureCapacity(n);
    this.values.ensureCapacity(n);
    this.blockOffsets.ensureCapacity(blocks);
    this.n.value = n;
    this.numBlocks.value = blocks;
    const [blockCounts, scan, scatter] = this.kernels;
    new WgpuComputeBatch(this.renderer).add(blockCounts, [blocks]).add(scan, [1]).add(scatter, [blocks]).submit();
  }
  dispose() {
    this.kernels.forEach((kernel) => kernel.dispose());
    [this.keys, this.values, this.count, this.blockOffsets].forEach(
      (buffer) => buffer.dispose()
    );
  }
};

// src/wgpu/WgpuRadixSort.ts
var {
  If: If12,
  Loop: Loop4,
  atomicAdd,
  atomicLoad,
  atomicStore,
  max: max10,
  min: min6,
  select: select14,
  uint: uint17,
  uniform: uniform15,
  workgroupArray: workgroupArray2,
  workgroupBarrier: workgroupBarrier2
} = TSL;
var RADIX_BITS = 8;
var BINS = 1 << RADIX_BITS;
var MAX_PASSES = 4;
var PACK_SHIFT = 12;
var PAD_DIGIT = BINS - 1;
function scatterWorkgroupBytes(block) {
  return block * 4 + 3 * BINS * 4;
}
var WgpuRadixSort = class {
  renderer;
  tier;
  keysPerThread;
  /** The keys per workgroup. */
  blockSize;
  /** The keys, sorted in place. */
  keys;
  /** The values, sorted in place with their keys. */
  values;
  keysB;
  valuesB;
  // At digit * numBlocks + block: digit counts, then offsets within the digit
  blockHistograms;
  digitTotals;
  count = uniform15(0, "uint");
  numBlocks = uniform15(0, "uint");
  // Bounds of an indirect sort
  capacity = uniform15(0, "uint");
  maxBlocks = uniform15(0, "uint");
  direct;
  indirect;
  /**
   * Builds the sort over the caller's buffers.
   *
   * @param [options.tier="auto"] The scan tier, where "auto" picks "subgroup"
   *   if the device has subgroups.
   * @param [options.keysPerThread=8] The keys each thread sorts.
   */
  constructor({
    renderer,
    keys,
    values,
    tier = "auto",
    keysPerThread = 8
  }) {
    requireWebGPU(renderer, "WgpuRadixSort");
    this.renderer = renderer;
    this.tier = scanTier(renderer, tier);
    const limit = getGpuCaps(renderer).maxWorkgroupStorage;
    this.keysPerThread = keysPerThread;
    this.blockSize = SCAN_WORKGROUP * this.keysPerThread;
    if (scatterWorkgroupBytes(this.blockSize) > limit) {
      throw new Error(
        `WgpuRadixSort: ${this.keysPerThread} keys per thread need ${scatterWorkgroupBytes(this.blockSize)} bytes of workgroup memory (limit ${limit})`
      );
    }
    this.keys = keys;
    this.values = values;
    const scratch5 = (count, label) => new WgpuBuffer({
      renderer,
      format: "uint32",
      count,
      gpuOnly: true,
      label
    });
    this.keysB = scratch5(keys.capacity, "radix_sortKeysB");
    this.valuesB = scratch5(values.capacity, "radix_sortValuesB");
    this.blockHistograms = scratch5(
      BINS * this.blocksFor(keys.capacity),
      "radix_sortBlockHistograms"
    );
    this.digitTotals = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: BINS,
      label: "radix_sortDigitTotals"
    });
  }
  /** Grows the scratch buffers to the capacity of keys and values. */
  ensureCapacity() {
    this.keysB.ensureCapacity(this.keys.capacity);
    this.valuesB.ensureCapacity(this.values.capacity);
    this.blockHistograms.ensureCapacity(
      BINS * this.blocksFor(this.keys.capacity)
    );
  }
  /**
   * Sorts the first count keys and their values in place, ascending and stable.
   *
   * @param [options.bits=32] The key width. Keys must be below 2^bits.
   */
  sort(count, { bits = 32 } = {}) {
    if (count <= 0) {
      return;
    }
    this.ensureCapacity();
    const numBlocks = this.blocksFor(count);
    this.count.value = count;
    this.numBlocks.value = numBlocks;
    this.direct ??= this.makeKernels({
      count: this.count,
      numBlocks: this.numBlocks,
      loopBlocks: this.numBlocks
    });
    this.run(this.direct, bits, [numBlocks]);
  }
  /**
   * Sorts keys and values in place, with the count read on the GPU.
   *
   * @param countBuffer Element 0 holds the count, at most the capacity.
   * @param [options.bits=32] The key width. Keys must be below 2^bits.
   */
  sortIndirect(countBuffer, { bits = 32 } = {}) {
    this.ensureCapacity();
    this.capacity.value = this.keys.capacity;
    this.maxBlocks.value = this.blocksFor(this.keys.capacity);
    if (this.indirect?.countBuffer !== countBuffer) {
      this.indirect?.dispose();
      this.indirect = this.makeIndirectKernels(countBuffer);
    }
    this.run(
      this.indirect,
      bits,
      this.indirect.argsBuffer.attribute,
      this.indirect.args
    );
  }
  dispose() {
    this.direct?.dispose();
    this.indirect?.dispose();
    [this.keysB, this.valuesB, this.blockHistograms, this.digitTotals].forEach(
      (buffer) => buffer.dispose()
    );
  }
  run(kernels, bits, blocks, args) {
    if (bits !== 16 && bits !== 24 && bits !== 32) {
      throw new Error(
        `WgpuRadixSort: bits must be 16, 24 or 32 (got ${String(bits)})`
      );
    }
    const passes = bits / RADIX_BITS;
    const batch = new WgpuComputeBatch(this.renderer);
    if (args) {
      batch.add(args, [1]);
    }
    for (let pass = 0; pass < passes; pass += 1) {
      batch.add(kernels.histogram[pass], blocks).add(kernels.scanBlocks, [BINS]).add(kernels.scatter[pass], blocks);
    }
    batch.submit();
    if (passes % 2 === 1) {
      this.keys.swap(this.keysB);
      this.values.swap(this.valuesB);
    }
  }
  blocksFor(count) {
    return Math.max(1, Math.ceil(count / this.blockSize));
  }
  // Per pass a histogram, block scan and scatter with the shift built in, so a sort is one batch
  makeKernels(counts) {
    const { keys, values, keysB, valuesB } = this;
    const histogram = [];
    const scatter = [];
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const forward = pass % 2 === 0;
      const shift = pass * RADIX_BITS;
      histogram.push(this.makeHistogram(counts, shift, forward ? keys : keysB));
      scatter.push(
        forward ? this.makeScatter(counts, shift, keys, values, keysB, valuesB) : this.makeScatter(counts, shift, keysB, valuesB, keys, values)
      );
    }
    const scanBlocks = this.makeScanBlocks(counts);
    return {
      histogram,
      scanBlocks,
      scatter,
      dispose: () => [...histogram, ...scatter, scanBlocks].forEach(
        (kernel) => kernel.dispose()
      )
    };
  }
  makeIndirectKernels(countBuffer) {
    const count = min6(countBuffer.element(uint17(0)), this.capacity);
    const numBlocks = max10(
      count.add(uint17(this.blockSize - 1)).div(uint17(this.blockSize)),
      uint17(1)
    );
    const kernels = this.makeKernels({
      count,
      numBlocks,
      loopBlocks: this.maxBlocks
    });
    const argsBuffer = new WgpuBuffer({
      renderer: this.renderer,
      format: "uint32",
      count: 3,
      indirect: true,
      label: "radix_sortIndirectArgs"
    });
    const args = new WgpuCompute({
      label: "radix_sortIndirectArgs",
      workgroupSize: [1],
      body: () => {
        argsBuffer.element(uint17(0)).assign(numBlocks);
        argsBuffer.element(uint17(1)).assign(uint17(1));
        argsBuffer.element(uint17(2)).assign(uint17(1));
      }
    });
    return {
      ...kernels,
      countBuffer,
      args,
      argsBuffer,
      dispose: () => {
        kernels.dispose();
        args.dispose();
        argsBuffer.dispose();
      }
    };
  }
  // One workgroup per block
  makeHistogram({ count, numBlocks }, shift, keys) {
    const { tier, keysPerThread, blockSize, blockHistograms } = this;
    return new WgpuCompute({
      label: `radix_sortHistogram_${shift}`,
      workgroupSize: [SCAN_WORKGROUP],
      body: ({ localId: localId2, workgroupId: workgroupId2 }) => {
        const rank = threadRank(tier, localId2);
        const block = workgroupId2.x;
        const counts = workgroupArray2("uint", BINS).setAtomic(true);
        atomicStore(counts.element(rank), uint17(0));
        workgroupBarrier2();
        const base = block.mul(uint17(blockSize)).add(rank.mul(uint17(keysPerThread))).toVar();
        for (let j = 0; j < keysPerThread; j += 1) {
          const i = base.add(uint17(j));
          If12(i.lessThan(count), () => {
            atomicAdd(
              counts.element(
                keys.element(i).shiftRight(uint17(shift)).bitAnd(uint17(BINS - 1))
              ),
              uint17(1)
            );
          });
        }
        workgroupBarrier2();
        blockHistograms.element(rank.mul(numBlocks).add(block)).assign(atomicLoad(counts.element(rank)));
      }
    });
  }
  // One workgroup per digit, scanning its block counts with a carry
  makeScanBlocks({ numBlocks, loopBlocks }) {
    const { tier, blockHistograms, digitTotals } = this;
    return new WgpuCompute({
      label: "radix_sortScanBlocks",
      workgroupSize: [SCAN_WORKGROUP],
      body: ({ localId: localId2, workgroupId: workgroupId2 }) => {
        const rank = threadRank(tier, localId2);
        const digit = workgroupId2.x;
        const scratch5 = workgroupArray2("uint", SCAN_WORKGROUP);
        const carry = uint17(0).toVar();
        const rowBase = digit.mul(numBlocks).toVar();
        const blocks = numBlocks.toVar();
        Loop4(
          {
            start: uint17(0),
            end: loopBlocks,
            type: "uint",
            condition: "<",
            update: SCAN_WORKGROUP
          },
          ({ i }) => {
            const index = i.add(rank).toVar();
            const inRange = index.lessThan(blocks).toVar();
            const value = select14(
              inRange,
              blockHistograms.element(rowBase.add(index)),
              uint17(0)
            ).toVar();
            const { exclusive, total } = workgroupExclusiveScan(
              tier,
              scratch5,
              rank,
              value
            );
            If12(inRange, () => {
              blockHistograms.element(rowBase.add(index)).assign(carry.add(exclusive));
            });
            carry.addAssign(total);
          }
        );
        If12(rank.equal(uint17(0)), () => {
          digitTotals.element(digit).assign(carry);
        });
      }
    });
  }
  // One workgroup per block. Each repeats the digit totals' scan, which saves a
  // dispatch, sorts the block by digit locally, then scatters.
  makeScatter({ count, numBlocks }, shift, srcKeys, srcValues, dstKeys, dstValues) {
    const { tier, keysPerThread, blockSize, blockHistograms, digitTotals } = this;
    const posMask = (1 << PACK_SHIFT) - 1;
    return new WgpuCompute({
      label: `radix_sortScatter_${shift}`,
      workgroupSize: [SCAN_WORKGROUP],
      body: ({ localId: localId2, workgroupId: workgroupId2 }) => {
        const rank = threadRank(tier, localId2);
        const block = workgroupId2.x;
        const packedWords = workgroupArray2("uint", blockSize);
        const scratch5 = workgroupArray2("uint", SCAN_WORKGROUP);
        const digitStart = workgroupArray2("uint", BINS);
        const binOffsets = workgroupArray2("uint", BINS);
        const n = count.toVar();
        const { exclusive: binOffset } = workgroupExclusiveScan(
          tier,
          scratch5,
          rank,
          digitTotals.element(rank).toVar()
        );
        binOffsets.element(rank).assign(binOffset);
        const blockBase = block.mul(uint17(blockSize)).toVar();
        const blockCount = select14(
          n.sub(blockBase).lessThan(uint17(blockSize)),
          n.sub(blockBase),
          uint17(blockSize)
        ).toVar();
        const threadBase = rank.mul(uint17(keysPerThread)).toVar();
        for (let j = 0; j < keysPerThread; j += 1) {
          const p = threadBase.add(uint17(j)).toVar();
          const i = blockBase.add(p);
          const digit = select14(
            i.lessThan(n),
            srcKeys.element(i).shiftRight(uint17(shift)).bitAnd(uint17(BINS - 1)),
            uint17(PAD_DIGIT)
          );
          packedWords.element(p).assign(digit.shiftLeft(uint17(PACK_SHIFT)).bitOr(p));
        }
        for (let bit = 0; bit < RADIX_BITS; bit += 1) {
          workgroupBarrier2();
          const words = [];
          const bits = [];
          const ones = uint17(0).toVar();
          for (let j = 0; j < keysPerThread; j += 1) {
            words.push(packedWords.element(threadBase.add(uint17(j))).toVar());
            bits.push(
              words[j].shiftRight(uint17(PACK_SHIFT + bit)).bitAnd(uint17(1)).toVar()
            );
            ones.addAssign(bits[j]);
          }
          const { exclusive: onesBefore, total: totalOnes } = workgroupExclusiveScan(tier, scratch5, rank, ones);
          const totalZeros = uint17(blockSize).sub(totalOnes).toVar();
          const onesSoFar = onesBefore.toVar();
          for (let j = 0; j < keysPerThread; j += 1) {
            const p = threadBase.add(uint17(j));
            const dst = select14(
              bits[j].equal(uint17(1)),
              totalZeros.add(onesSoFar),
              p.sub(onesSoFar)
            ).toVar();
            packedWords.element(dst).assign(words[j]);
            onesSoFar.addAssign(bits[j]);
          }
        }
        workgroupBarrier2();
        for (let j = 0; j < keysPerThread; j += 1) {
          const p = threadBase.add(uint17(j));
          const digit = packedWords.element(p).shiftRight(uint17(PACK_SHIFT)).toVar();
          const previous = select14(
            p.equal(uint17(0)),
            digit.add(uint17(1)),
            packedWords.element(p.sub(uint17(1))).shiftRight(uint17(PACK_SHIFT))
          );
          If12(digit.notEqual(previous), () => {
            digitStart.element(digit).assign(p);
          });
        }
        workgroupBarrier2();
        for (let j = 0; j < keysPerThread; j += 1) {
          const p = threadBase.add(uint17(j));
          If12(p.lessThan(blockCount), () => {
            const word = packedWords.element(p).toVar();
            const digit = word.shiftRight(uint17(PACK_SHIFT)).toVar();
            const src = blockBase.add(word.bitAnd(uint17(posMask))).toVar();
            const dst = binOffsets.element(digit).add(blockHistograms.element(digit.mul(numBlocks).add(block))).add(p.sub(digitStart.element(digit))).toVar();
            dstKeys.element(dst).assign(srcKeys.element(src));
            dstValues.element(dst).assign(srcValues.element(src));
          });
        }
      }
    });
  }
};

// src/wgpu/WgpuSplatSorter.ts
var { uint: uint18 } = TSL;
var WgpuSplatSorter = class _WgpuSplatSorter {
  /** The splats per instance of the indirect draw. */
  static QUADS_PER_INSTANCE = 1024;
  renderer;
  /** The sorted splat indices, in draw order. */
  values;
  /** The visible count, as a TSL node. */
  count;
  /** The drawIndexedIndirect arguments for the visible splats. */
  indirect;
  keys = new GpuArrayReader(SortKeys.KEYS);
  compact;
  radix;
  args;
  constructor(renderer) {
    requireWebGPU(renderer, "WgpuSplatSorter");
    this.renderer = renderer;
    this.compact = new WgpuCompact({
      renderer,
      key: (i) => GpuSortKeys.unpack(this.keys.load("key", i))
    });
    this.radix = new WgpuRadixSort({
      renderer,
      keys: this.compact.keys,
      values: this.compact.values
    });
    this.values = this.compact.values;
    const indirect = this.indirect = new WgpuBuffer({
      renderer,
      format: "uint32",
      count: 5,
      indirect: true,
      label: "radix_splatDrawArgs"
    });
    const count = this.count = this.compact.count.element(uint18(0));
    const quads = _WgpuSplatSorter.QUADS_PER_INSTANCE;
    this.args = new WgpuCompute({
      label: "radix_splatDrawArgs",
      workgroupSize: [1],
      body: () => {
        indirect.element(uint18(0)).assign(uint18(quads * 6));
        indirect.element(uint18(1)).assign(count.add(uint18(quads - 1)).div(uint18(quads)));
        indirect.element(uint18(2)).assign(uint18(0));
        indirect.element(uint18(3)).assign(uint18(0));
        indirect.element(uint18(4)).assign(uint18(0));
      }
    });
  }
  /**
   * Sorts the first count splats back to front.
   *
   * @param projected Arrays with a sortKeys bundle.
   */
  sort(projected, count, bits) {
    this.keys.bind(projected, "sortKeys");
    this.compact.invalid.value = SortKeys.invalid(bits);
    this.compact.compact(count);
    this.radix.sortIndirect(this.compact.count, { bits });
    this.args.dispatch(this.renderer, [1]);
  }
  /** Reads back the visible count of the latest sort. */
  async readCount() {
    return (await this.compact.count.read(0, 1))[0];
  }
  dispose() {
    this.compact.dispose();
    this.radix.dispose();
    this.args.dispose();
    this.indirect.dispose();
  }
};

// inline-worker:src/worker/coreModule
var coreModule_default = 'var dn={uint8:{bytes:1,array:Uint8Array},sint8:{bytes:1,array:Int8Array},unorm8:{bytes:1,array:Uint8Array},snorm8:{bytes:1,array:Int8Array},uint16:{bytes:2,array:Uint16Array},sint16:{bytes:2,array:Int16Array},float16:{bytes:2,array:Uint16Array},uint32:{bytes:4,array:Uint32Array},sint32:{bytes:4,array:Int32Array},float32:{bytes:4,array:Float32Array}},Kt=new Map,ce=class{static info(e){let t=Kt.get(e);if(!t){let[n,a]=e.split("x"),o=dn[n],s=a===void 0?1:Number(a);if(!o||!Number.isInteger(s)||s<1)throw new Error(`Invalid array format "${e}"`);t={format:e,scalar:n,components:s,scalarBytes:o.bytes,bytes:o.bytes*s,array:o.array,gpu:s===1||s===2||s===4},Kt.set(e,t)}return t}static make(e,t){return t===1?e:`${e}x${t}`}};function te(r,{packing:e=1,serialize:t=!0}={}){for(let n of Object.values(r)){let a=ce.info(n).components*e;if(e>1&&![1,2,4].includes(a))throw new Error(`Format ${n} cannot be packed ${e} per texel`)}return{channels:r,packing:e,serialize:t}}var ie=class r{static WIDTH=1024;static MAX_PACKING=4;static ROW_ELEMENTS=r.WIDTH*r.MAX_PACKING;static MAX_HEIGHT=4096;static MAX_LAYERS=512;width;height;layers;xBits;yBits;texels;constructor(e,t){this.width=r.WIDTH,this.height=e,this.layers=t,this.xBits=Math.log2(this.width),this.yBits=Math.log2(e),this.texels=this.width*e*t}static for(e){let t=Math.max(1,Math.ceil(e/r.WIDTH)),n=Math.min(r.MAX_HEIGHT,2**Math.max(0,Math.floor(Math.log2(t/2)))),a=Math.max(2,Math.ceil(t/n));if(a>r.MAX_LAYERS)throw new Error(`${e} texels do not fit in an array texture`);return new r(n,a)}static alignCapacity(e){return Math.max(1,Math.ceil(e/r.ROW_ELEMENTS))*r.ROW_ELEMENTS}spans(e,t){let{width:n,height:a}=this,o=n*a,s=[],i=e+t,c=e;for(;c<i;){let l=Math.floor(c/o),u=c-l*o,f=Math.floor(u/n),d=u-f*n;if(d>0||i-c<n){let y=Math.min(n-d,i-c);s.push({x:d,y:f,layer:l,width:y,rows:1,offset:c-e}),c+=y}else{let y=Math.min(Math.floor((i-c)/n),a-f);s.push({x:0,y:f,layer:l,width:n,rows:y,offset:c-e}),c+=y*n}}return s}static copySpans(e,t,n,a,o){let s=r.WIDTH,i=(u,f)=>{let d=s*u.height,y=Math.floor(f/d),p=Math.floor((f-y*d)/s);return{x:f%s,y:p,layer:y}},c=[],l=0;for(;l<o;){let u=i(e,t+l),f=i(n,a+l),d=o-l,y;if(u.x===0&&f.x===0&&d>=s){let p=Math.min(Math.floor(d/s),e.height-u.y,n.height-f.y);y={src:u,dst:f,width:s,rows:p}}else y={src:u,dst:f,width:Math.min(d,s-u.x,s-f.x),rows:1};c.push(y),l+=y.width*y.rows}return c}};var Z=class r{static INDICES=te({index:"uint32"},{packing:4});count;capacity;bundles;meta;constructor({bundles:e,count:t=0,capacity:n,meta:a={}}={}){if(this.count=t,this.capacity=n??ie.alignCapacity(t),this.capacity<t)throw new Error(`Capacity ${this.capacity} is below count ${t}`);this.bundles={},this.meta=a;for(let[o,s]of Object.entries(e??{}))this.addBundle(o,s)}addBundle(e,t,n={}){let a={};for(let[o,s]of Object.entries(t.channels)){let i=ce.info(s),c=this.capacity*i.components,l=n.data?.[o];if(l&&l.constructor!==i.array)throw new Error(`Channel ${e}.${o}: ${l.constructor.name} does not hold ${s}`);if(!l||l.length<c){let u=new i.array(c);l&&u.set(l),l=u}a[o]={format:s,data:l}}return this.anyBundles[e]={def:t,channels:a,meta:{...n.meta}},this}removeBundle(e){return e in this.bundles?(delete this.anyBundles[e],!0):!1}setCapacity(e){if(e===this.capacity)return!1;for(let t of Object.values(this.anyBundles))for(let n of Object.values(t.channels)){let a=ce.info(n.format),o=new a.array(e*a.components);o.set(n.data.subarray(0,o.length)),n.data=o}return this.capacity=e,this.count=Math.min(this.count,e),!0}ensureCapacity(e){return e<=this.capacity?!1:this.setCapacity(ie.alignCapacity(Math.max(e,this.capacity*2)))}copyFrom(e,{bundles:t,srcStart:n=0,dstStart:a=0,count:o=e.count-n}={}){if(n<0||o<0||n+o>e.capacity)throw new Error(`Copy of ${o} elements from ${n} exceeds the source capacity ${e.capacity}`);this.ensureCapacity(a+o);let s=t??Object.keys(this.bundles).filter(i=>i in e.bundles);for(let i of s){let c=e.anyBundles[i],l=this.anyBundles[i];if(!c||!l)throw new Error(`Bundle ${i} missing`);for(let[u,f]of Object.entries(l.channels)){let d=c.channels[u];if(d?.format!==f.format)throw new Error(`Channel ${i}.${u} missing or of another format`);let y=ce.info(f.format).components,p=d.data.subarray(n*y,(n+o)*y);f.data.set(p,a*y)}}this.count=Math.max(this.count,a+o)}clone(){let e=new r({count:this.count,capacity:this.capacity,meta:structuredClone(this.meta)});for(let[t,n]of Object.entries(this.anyBundles)){let a=Object.fromEntries(Object.entries(n.channels).map(([o,s])=>[o,s.data.slice()]));e.addBundle(t,n.def,{data:a,meta:structuredClone(n.meta)})}return e}swap(e){[this.count,e.count]=[e.count,this.count],[this.capacity,e.capacity]=[e.capacity,this.capacity],[this.bundles,e.bundles]=[e.bundles,this.bundles],[this.meta,e.meta]=[e.meta,this.meta]}toTransferable(){let e={};for(let[t,n]of Object.entries(this.anyBundles)){let a=Object.fromEntries(Object.entries(n.channels).map(([o,s])=>[o,s.data]));e[t]={def:n.def,meta:n.meta,channels:a}}return{count:this.count,capacity:this.capacity,meta:this.meta,bundles:e}}setFromTransferable(e){this.count=e.count,this.capacity=e.capacity,this.meta=e.meta;let t={};for(let[n,a]of Object.entries(e.bundles)){let o=this.anyBundles[n],s=Object.keys(a.def.channels);if(o&&o.def.packing===a.def.packing&&s.length===Object.keys(o.channels).length&&s.every(c=>o.channels[c]?.format===a.def.channels[c])){for(let c of s)o.channels[c].data=a.channels[c];o.def=a.def,o.meta=a.meta,t[n]=o}else{let c=Object.fromEntries(s.map(l=>[l,{format:a.def.channels[l],data:a.channels[l]}]));t[n]={def:a.def,channels:c,meta:a.meta}}}return this.bundles=t,this}static fromTransferable(e){return new r().setFromTransferable(e)}static transferables(e){let t=new Set,n=new Set,a=o=>{!o||typeof o!="object"||n.has(o)||(n.add(o),o instanceof ArrayBuffer?t.add(o):ArrayBuffer.isView(o)?o.buffer instanceof ArrayBuffer&&t.add(o.buffer):Object.values(o).forEach(a))};return a(e),[...t]}get anyBundles(){return this.bundles}};function Ne(r,e,t){return r&&((n,a)=>r(e+(t-e)*Math.min(1,Math.max(0,n)),a))}function ae(r,e,t){return r?n=>(n&65535)===0&&r(n/Math.max(1,e),t):()=>{}}async function Yt(r,e){let t=Number(r.headers.get("content-length")??0);if(!e||!r.body||!(t>0))return new Uint8Array(await r.arrayBuffer());let n=[],a=0,o=r.body.getReader();for(;;){let{done:c,value:l}=await o.read();if(c)break;n.push(l),a+=l.byteLength,e(Math.min(1,a/t),"downloading")}let s=new Uint8Array(a),i=0;for(let c of n)s.set(c,i),i+=c.byteLength;return s}var Zt=new WeakMap,St=new Float32Array(1),yn=new Uint32Array(St.buffer),Wt=globalThis.Float16Array,at=Wt?new Wt(1):void 0,Gt=at?new Uint16Array(at.buffer):void 0;function nr(r){if(r<1||r>16)throw new Error(`Octahedral codes take 1 to 16 bits per axis, not ${r}`);let e=2**r-1,t=(e|e<<r)>>>0;return{encode(n){let a=Math.abs(n.x)+Math.abs(n.y)+Math.abs(n.z);if(!(a>0))return 0;let o=n.x/a,s=n.y/a;if(n.z<0){let c=Math.abs(o);o=(1-Math.abs(s))*(o>=0?1:-1),s=(1-c)*(s>=0?1:-1)}let i=(Math.round((o*.5+.5)*e)|Math.round((s*.5+.5)*e)<<r)>>>0;return i===0?t:i},decode(n,a){if(n===0)return a.x=0,a.y=0,a.z=0,a;let o=(n&e)/e*2-1,s=(n>>>r&e)/e*2-1,i=1-Math.abs(o)-Math.abs(s),c=Math.max(-i,0);o+=o>=0?-c:c,s+=s>=0?-c:c;let l=Math.sqrt(o*o+s*s+i*i);return a.x=o/l,a.y=s/l,a.z=i/l,a}}}function pn(r,e){let t=2*r;if(t+e>32)throw new Error(`Quaternion codes hold at most 32 bits, not ${t+e}`);let n=nr(r),a=2**t-1,o=2**e-1,s={x:0,y:0,z:0};return{encode(i){let c=Math.sqrt(i.x*i.x+i.y*i.y+i.z*i.z+i.w*i.w);if(!(c>0))return 0;let l=(i.w<0?-1:1)/c;s.x=i.x*l,s.y=i.y*l,s.z=i.z*l;let u=2*Math.acos(Math.min(1,i.w*l)),f=Math.round(u/Math.PI*o);return(n.encode(s)|f<<t)>>>0},decode(i,c){n.decode(i&a,c);let l=(i>>>t&o)/o*Math.PI,u=Math.sin(l/2);return c.x*=u,c.y*=u,c.z*=u,c.w=Math.cos(l/2),c}}}var Xt=new Map,Jt=new Map;function wt(r){let e=Xt.get(r);return e||(e=nr(r),Xt.set(r,e)),e}function ot(r,e){let t=`${r}:${e}`,n=Jt.get(t);return n||(n=pn(r,e),Jt.set(t,n)),n}var er=wt(12),tr=ot(10,12),rr=ot(8,8),T=class{static floatView(e){let t=Zt.get(e);return t||(t=new Float32Array(e.buffer,e.byteOffset,e.length),Zt.set(e,t)),t}static encodeHalf(e){if(at&&Gt)return at[0]=e,Gt[0];St[0]=e;let t=yn[0],n=t>>>16&32768,a=t>>>23&255,o=t&8388607;if(a===255)return n|31744|(o?512:0);let s=a-127+15;if(s>=31)return n|31744;if(s<=0){let l=Math.abs(St[0])*16777216,u=Math.floor(l),f=l-u;return(f>.5||f===.5&&u&1)&&(u+=1),n|u}let i=n|s<<10|o>>13,c=o&8191;return c>4096||c===4096&&i&1?i+1:i}static decodeHalf(e){let t=e&32768?-1:1,n=e>>10&31,a=e&1023;return n===0?t*a*2**-24:n===31?a?Number.NaN:t*Number.POSITIVE_INFINITY:t*(1+a/1024)*2**(n-15)}static encodeUnorm8(e){return Math.max(0,Math.min(255,Math.round(e*255)))}static encodeLodOpacity(e){return Math.max(0,Math.min(255,Math.round(e*128)))}static decodeLodOpacity(e){return e/128}static encodeExtRgb({r:e,g:t,b:n}){let a=Math.max(Math.abs(e),Math.abs(t),Math.abs(n)),o=Math.max(0,Math.min(31,(a>0?Math.ceil(Math.log2(a)):0)+15)),s=255*2**(15-o),i=Math.min(255,Math.round(Math.abs(e)*s)),c=Math.min(255,Math.round(Math.abs(t)*s)),l=Math.min(255,Math.round(Math.abs(n)*s)),u=(e<0?1:0)|(t<0?2:0)|(n<0?4:0);return(i|c<<8|l<<16|(o<<3|u)<<24)>>>0}static decodeExtRgb(e,t){let n=2**((e>>>27&31)-15)/255;return t.r=(e&255)*n*(e&16777216?-1:1),t.g=(e>>>8&255)*n*(e&33554432?-1:1),t.b=(e>>>16&255)*n*(e&67108864?-1:1),t}static encodeOct(e,t){return wt(t).encode(e)}static decodeOct(e,t,n){return wt(t).decode(e,n)}static encodeQuatOct(e,t,n){return ot(t,n).encode(e)}static decodeQuatOct(e,t,n,a){return ot(t,n).decode(e,a)}static encodeOct24=er.encode;static decodeOct24=er.decode;static encodeQuatOct32=tr.encode;static decodeQuatOct32=tr.decode;static encodeQuatOct24=rr.encode;static decodeQuatOct24=rr.decode};var oe=[0,3,8,15,24],Me=4,Ve=oe[Me]*3,mn=[10,16,22,28],hn=[0,10,26,48,76],bn={1:["A"],2:["A","B"],3:["A","B","C","D"],4:["A","B","C","D","E","F"]},gn={1:["A"],2:["A","B"],3:["A","B","C"],4:["A","B","C","D","E"]},lr=192,fr=16;function ur(r){if(!(r>0))return 0;let e=Math.max(1,Math.min(255,Math.ceil(Math.log2(r)*fr)+lr));for(;e<255&&ct(e)<r;)e+=1;return e}function ct(r){return r===0?0:2**((r-lr)/fr)}var ar=(r,e,t)=>r[e+(t>>2)]>>>(t&3)*8&255,X={out:new Uint32Array(0),at:0,word:0,shift:0},xn=(r,e)=>{X.out=r,X.at=e,X.word=0,X.shift=0},or=r=>{X.word|=(r&255)<<X.shift,X.shift+=8,X.shift===32&&(X.out[X.at++]=X.word>>>0,X.word=0,X.shift=0)},An=()=>{X.shift>0&&(X.out[X.at++]=X.word>>>0)},de={r:0,g:0,b:0},Sn={name:"ext",words:r=>oe[r],channels:r=>bn[r],encode(r,e,t,n){for(let a=0;a<oe[e];a+=1)de.r=r[a*3],de.g=r[a*3+1],de.b=r[a*3+2],t[n+a]=T.encodeExtRgb(de)},decode(r,e,t,n){for(let a=0;a<oe[t];a+=1)T.decodeExtRgb(r[e+a],de),n[a*3]=de.r,n[a*3+1]=de.g,n[a*3+2]=de.b;return n}},wn={name:"packed",words:r=>Math.ceil(hn[r]/4),channels:r=>gn[r],encode(r,e,t,n){xn(t,n);for(let a=0;a<e;a+=1){let o=oe[a]*3,s=oe[a+1]*3,i=0;for(let u=o;u<s;u+=1)i=Math.max(i,Math.abs(r[u]));let c=ur(i),l=ct(c);or(c);for(let u=o;u<s;u+=1)or(l>0?Math.max(-127,Math.min(127,Math.round(r[u]/l*127))):0)}An()},decode(r,e,t,n){let a=0;for(let o=0;o<t;o+=1){let s=oe[o]*3,i=oe[o+1]*3,c=ct(ar(r,e,a))/127;for(let l=s;l<i;l+=1)n[l]=(ar(r,e,a+1+l-s)<<24>>24)*c;a+=mn[o]}return n}},dr={ext:Sn,packed:wn},Et=new Map,Ut={};for(let r of Object.values(dr)){Ut[r.name]=[0,0,0,0,0];for(let e of[1,2,3,4]){let t=r.channels(e);Ut[r.name][e]=t.length;for(let n of t){let a=`${r.name}Sh${n}`,o=Et.get(a);o?o.degrees|=1<<e:Et.set(a,{codec:r.name,degrees:1<<e})}}}var sr=r=>r===1||r===2||r===3||r===4?r:void 0,P=class r{static COEFFICIENTS=oe;static MAX_DEGREE=Me;static VALUES=Ve;static LABEL=te({label:"uint16"});static codec(e){let t=dr[e];if(!t)throw new Error(`Unknown SH codec ${e}`);return t}static texels(e,t){return Math.ceil(r.codec(e).words(t)/4)}static degreeOf(e){return sr(oe.indexOf(e))}static bundleName(e){return`${r.codec(e).name}Sh`}static bundle(e,t){return te(Object.fromEntries(r.codec(e).channels(t).map(n=>[`${e}Sh${n}`,"uint32x4"])))}static add(e,t,n){return e.addBundle(r.bundleName(t),r.bundle(t,n),{meta:{codec:t,degree:n}}),e.bundles[r.bundleName(t)]}static find(e){for(let t in e){let n=e[t],a,o=30,s=0;for(let c in n.channels){let l=Et.get(c);if(!l||n.channels[c]?.format!=="uint32x4"||a!==void 0&&l.codec!==a){a=void 0;break}a=l.codec,o&=l.degrees,s+=1}if(a===void 0)continue;let i=Ut[a];for(let c=Me;c>=1;c-=1)if((o&1<<c)!==0&&i[c]===s)return{name:t,codec:a,degree:c}}}static prepare(e,t,n="ext"){let a=sr(t);if(e.meta.ignoredShDegree=a&&n===!1?a:0,!(!a||n===!1))return r.add(e,n,a),r.encoder(e)}static encoder(e,t=r.find(e.bundles)){if(!t)throw new Error("No SH bundle");let{degree:n}=t,a=r.codec(t.codec),o=cr(e.bundles[t.name]),s=new Uint32Array(o.length*4);return(i,c)=>{a.encode(c,n,s,0);let l=i*4;for(let u=0;u<o.length;u+=1){let f=o[u],d=u*4;f[l]=s[d],f[l+1]=s[d+1],f[l+2]=s[d+2],f[l+3]=s[d+3]}}}static decoder(e,t=r.find(e.bundles)){if(!t)throw new Error("No SH bundle");let{degree:n}=t,a=r.codec(t.codec),o=cr(e.bundles[t.name]),s=new Uint32Array(o.length*4);return(i,c)=>{let l=i*4;for(let u=0;u<o.length;u+=1){let f=o[u],d=u*4;s[d]=f[l],s[d+1]=f[l+1],s[d+2]=f[l+2],s[d+3]=f[l+3]}return a.decode(s,0,n,c)}}static convert(e,t,{degree:n}={}){let a=r.find(e.bundles);if(!a)return e;let o=Math.min(n??a.degree,a.degree);if(a.codec===t&&o===a.degree)return e;let s=yr(e,a.name);r.add(s,t,o);let i=r.decoder(e,a),c=r.encoder(s),l=new Float32Array(Ve);for(let u=0;u<e.count;u+=1)c(u,i(u,l));return s}static evaluate(e,t,n,a=[0,0,0]){r.basis(t,st),a[0]=0,a[1]=0,a[2]=0;for(let o=0;o<oe[Math.max(0,Math.min(Me,n))];o+=1)a[0]+=e[o*3]*st[o],a[1]+=e[o*3+1]*st[o],a[2]+=e[o*3+2]*st[o];return a}static basis(e,t=new Float64Array(oe[Me])){let{x:n,y:a,z:o}=e,s=n*n,i=a*a,c=o*o;return t[0]=-.4886025*a,t[1]=.4886025*o,t[2]=-.4886025*n,t[3]=1.0925484*n*a,t[4]=-1.0925484*a*o,t[5]=.3153916*(2*c-s-i),t[6]=-1.0925484*n*o,t[7]=.5462742*(s-i),t[8]=-.5900436*a*(3*s-i),t[9]=2.8906114*n*a*o,t[10]=-.4570458*a*(4*c-s-i),t[11]=.3731763*o*(2*c-3*s-3*i),t[12]=-.4570458*n*(4*c-s-i),t[13]=1.4453057*o*(s-i),t[14]=-.5900436*n*(s-3*i),t[15]=2.5033429*n*a*(s-i),t[16]=-1.7701308*a*o*(3*s-i),t[17]=.9461747*n*a*(7*c-1),t[18]=-.6690465*a*o*(7*c-3),t[19]=.1057855*(c*(35*c-30)+3),t[20]=-.6690465*n*o*(7*c-3),t[21]=.4730873*(s-i)*(7*c-1),t[22]=-1.7701308*n*o*(s-3*i),t[23]=.6258357*(s*(s-3*i)-i*(3*s-i)),t}},st=new Float64Array(oe[Me]),cr=r=>Object.values(r.channels).map(e=>e.data),En=r=>Object.fromEntries(Object.entries(r.channels).map(([e,t])=>[e,t.data]));function yr(r,e){let t=new Z({count:r.count,capacity:r.capacity,meta:{...r.meta}});for(let[n,a]of Object.entries(r.bundles))n!==e&&t.addBundle(n,a.def,{data:En(a),meta:a.meta});return t}var ir=te({shEntries:"uint32x4"}),ge=class r{static BUNDLE=ir;data;constructor(e){if(e.bundles.shPalette?.channels.shEntries?.format!=="uint32x4")throw new Error("Not an SH palette: no shPalette.shEntries channel");this.data=e}static strideOf(e,t){return 2**Math.ceil(Math.log2(P.texels(e,t)))}static create({codec:e,degree:t,size:n,stride:a}){let o=a??r.strideOf(e,t);if(o<P.texels(e,t))throw new Error(`Palette stride ${o} below the codec\'s ${P.texels(e,t)} texels`);let s=new Z({count:n*o,meta:{}});return s.addBundle("shPalette",ir,{meta:{codec:e,degree:t,size:n,stride:o}}),new r(s)}get meta(){return this.data.bundles.shPalette.meta}get codec(){return P.codec(this.meta.codec).name}get degree(){return this.meta.degree}get size(){return this.meta.size}get stride(){return this.meta.stride}get words(){return this.data.bundles.shPalette.channels.shEntries.data}set(e,t){P.codec(this.codec).encode(t,this.degree,this.words,e*this.stride*4)}get(e,t=new Float32Array(Ve)){return P.codec(this.codec).decode(this.words,e*this.stride*4,this.degree,t)}convert(e,{stride:t}={}){let n=r.create({codec:e,degree:this.degree,size:this.size,stride:t}),a=new Float32Array(Ve);for(let o=0;o<this.size;o+=1)n.set(o,this.get(o,a));return n}expand(e,t,n=this.codec){P.add(e,n,this.degree);let a=P.encoder(e),o=new Float32Array(Ve);for(let s=0;s<t.length;s+=1)a(s,this.get(t[s],o));return e}expanded(e,t=this.codec){let n=e.bundles.shLabel?.channels.label?.data;return n?this.expand(yr(e,"shLabel"),n.subarray(0,e.count),t):e}};var J=class r{static normalizeQuat(e,t){let n=Math.sqrt(e.x*e.x+e.y*e.y+e.z*e.z+e.w*e.w);return n>0?(t.x=e.x/n,t.y=e.y/n,t.z=e.z/n,t.w=e.w/n,t):(t.x=0,t.y=0,t.z=0,t.w=1,t)}static covFromScaleQuat(e,t,n){let{x:a,y:o,z:s,w:i}=r.normalizeQuat(t,{x:0,y:0,z:0,w:1}),c=[e.x*(1-2*(o*o+s*s)),e.x*2*(a*o+i*s),e.x*2*(a*s-i*o),e.y*2*(a*o-i*s),e.y*(1-2*(a*a+s*s)),e.y*2*(o*s+i*a),e.z*2*(a*s+i*o),e.z*2*(o*s-i*a),e.z*(1-2*(a*a+o*o))],l=(u,f)=>c[u]*c[f]+c[u+3]*c[f+3]+c[u+6]*c[f+6];return n.xx=l(0,0),n.yy=l(1,1),n.zz=l(2,2),n.xy=l(0,1),n.xz=l(0,2),n.yz=l(1,2),n}static symEigens(e){let t=[e.xx,e.xy,e.xz,e.xy,e.yy,e.yz,e.xz,e.yz,e.zz],n=[1,0,0,0,1,0,0,0,1],a=(f,d)=>f*3+d,o=1e-9*(Math.abs(e.xx)+Math.abs(e.yy)+Math.abs(e.zz));for(let f=0;f<16;f+=1){let d=0,y=1,p=Math.abs(t[a(0,1)]);if(Math.abs(t[a(0,2)])>p&&(p=Math.abs(t[a(0,2)]),y=2),Math.abs(t[a(1,2)])>p&&(p=Math.abs(t[a(1,2)]),d=1,y=2),p<=o)break;let m=.5*Math.atan2(2*t[a(d,y)],t[a(y,y)]-t[a(d,d)]),x=Math.cos(m),g=Math.sin(m);for(let h=0;h<3;h+=1){let w=t[a(h,d)],M=t[a(h,y)];t[a(h,d)]=x*w-g*M,t[a(h,y)]=g*w+x*M}for(let h=0;h<3;h+=1){let w=t[a(d,h)],M=t[a(y,h)];t[a(d,h)]=x*w-g*M,t[a(y,h)]=g*w+x*M}t[a(d,y)]=0,t[a(y,d)]=0;for(let h=0;h<3;h+=1){let w=n[a(h,d)],M=n[a(h,y)];n[a(h,d)]=x*w-g*M,n[a(h,y)]=g*w+x*M}}let s=[0,1,2].map(f=>{let d=[n[a(0,f)],n[a(1,f)],n[a(2,f)]],y=Math.max(Math.hypot(d[0],d[1],d[2]),1e-30);return{value:t[a(f,f)],vector:d.map(p=>p/y)}});s.sort((f,d)=>d.value-f.value);let[i,c,l]=s.map(f=>f.vector);return i[0]*(c[1]*l[2]-c[2]*l[1])-c[0]*(i[1]*l[2]-i[2]*l[1])+l[0]*(i[1]*c[2]-i[2]*c[1])<0&&(l[0]=-l[0],l[1]=-l[1],l[2]=-l[2]),{values:{x:s[0].value,y:s[1].value,z:s[2].value},basis:[...i,...c,...l]}}static basisToQuat(e,t){let[n,a,o,s,i,c,l,u,f]=e,d,y,p,m;if(f<=0){let g=i-n,h=1-f;if(g<=0){let w=h-g,M=.5/Math.sqrt(Math.max(w,1e-30));[d,y,p,m]=[w*M,(a+s)*M,(o+l)*M,(c-u)*M]}else{let w=h+g,M=.5/Math.sqrt(Math.max(w,1e-30));[d,y,p,m]=[(a+s)*M,w*M,(c+u)*M,(l-o)*M]}}else{let g=i+n,h=1+f;if(g<=0){let w=h-g,M=.5/Math.sqrt(Math.max(w,1e-30));[d,y,p,m]=[(o+l)*M,(c+u)*M,w*M,(a-s)*M]}else{let w=h+g,M=.5/Math.sqrt(Math.max(w,1e-30));[d,y,p,m]=[(c-u)*M,(l-o)*M,(a-s)*M,w*M]}}let x=m<0?-1:1;return r.normalizeQuat({x:d*x,y:y*x,z:p*x,w:m*x},t)}};var Ar=te({extA:"uint32x4",extB:"uint32x4"}),Sr=te({covA:"uint32x4",covB:"uint32x4"}),wr=te({packed:"uint32x4"}),Un=te({node:"uint32x2"}),qe={extSplats:Ar,covSplats:Sr,packedSplats:wr},vt={rgbMin:0,rgbMax:1,lnScaleMin:-12,lnScaleMax:9};function it(r,e){let t=qe[e].channels,n=Object.keys(t);return n.length===Object.keys(r.channels).length&&n.every(a=>r.channels[a]?.format===t[a])}var He=r=>"extA"in r.channels,je=r=>"covA"in r.channels,Le=r=>T.encodeHalf(Math.log(r)),Be=r=>Math.exp(T.decodeHalf(r));function Er(r,e,t,n,a){e[t]=n.x,e[t+1]=n.y,e[t+2]=n.z,r[t+3]=(r[t+3]&16777215|T.encodeLodOpacity(a)<<24)>>>0}function Ur(r,e,t){r[e+3]=(r[e+3]&4278190080|T.encodeOct24(t))>>>0}function ft(r,e,t){return t.x=r[e],t.y=r[e+1],t.z=r[e+2],t}function vr(r,e,t,n,a){Er(r,e,n,a.center,a.opacity),t[n]=T.encodeExtRgb(a.rgb),t[n+1]=(Le(a.scales.x)|Le(a.scales.y)<<16)>>>0,t[n+2]=(t[n+2]&4294901760|Le(a.scales.z))>>>0,t[n+3]=T.encodeQuatOct32(a.quaternion)}function Mr(r,e,t,n){Ur(r,t,n.normal),e[t+2]=(e[t+2]&65535|T.encodeUnorm8(n.roughness)<<16|T.encodeUnorm8(n.metallic)<<24)>>>0}function Cr(r,e,t,n,a){return ft(e,n,a.center),a.opacity=T.decodeLodOpacity(r[n+3]>>>24),T.decodeExtRgb(t[n],a.rgb),a.scales.x=Be(t[n+1]&65535),a.scales.y=Be(t[n+1]>>>16),a.scales.z=Be(t[n+2]&65535),T.decodeQuatOct32(t[n+3],a.quaternion),a}function Lr(r,e,t,n){return T.decodeOct24(r[t+3]&16777215,n.normal),n.roughness=(e[t+2]>>>16&255)/255,n.metallic=(e[t+2]>>>24)/255,n}function pr(r,e,t,n,a){r[n+3]=0,t[n+2]=0,vr(r,e,t,n,a),Mr(r,t,n,a)}function mr(r,e,t,n,a){return Cr(r,e,t,n,a),Lr(r,t,n,a),a}function Mt(r,e,t){let n=Math.max(-1,Math.min(1,r/Math.sqrt(e*t)));return n===0||!Number.isFinite(n)?0:Math.sign(n)*Math.max(-100,Math.min(-1e-7,Math.log(Math.abs(n))))}function Ct(r){return r===0?0:-Math.sign(r)*Math.exp(-Math.abs(r))}function Br(r,e,t,n,a,o,s,i){let{xx:c,yy:l,zz:u,xy:f,xz:d,yz:y}=o;Er(r,e,n,a,i),t[n]=T.encodeExtRgb(s),t[n+1]=(Le(c)|Le(l)<<16)>>>0,t[n+2]=(Le(u)|T.encodeHalf(Mt(f,c,l))<<16)>>>0,t[n+3]=(T.encodeHalf(Mt(d,c,u))|T.encodeHalf(Mt(y,l,u))<<16)>>>0}function hr(r,e,t,n,a){r[n+3]=0,Br(r,e,t,n,a.center,a.cov,a.rgb,a.opacity),Ur(r,n,a.normal)}function br(r,e,t,n,a){ft(e,n,a.center),T.decodeOct24(r[n+3]&16777215,a.normal),a.opacity=T.decodeLodOpacity(r[n+3]>>>24),T.decodeExtRgb(t[n],a.rgb);let o=Be(t[n+1]&65535),s=Be(t[n+1]>>>16),i=Be(t[n+2]&65535);return a.cov.xx=o,a.cov.yy=s,a.cov.zz=i,a.cov.xy=Ct(T.decodeHalf(t[n+2]>>>16))*Math.sqrt(o*s),a.cov.xz=Ct(T.decodeHalf(t[n+3]&65535))*Math.sqrt(o*i),a.cov.yz=Ct(T.decodeHalf(t[n+3]>>>16))*Math.sqrt(s*i),a}function lt({rgbMin:r,rgbMax:e,lnScaleMin:t,lnScaleMax:n}){let a=e-r,o=(n-t)/254,s=u=>T.encodeUnorm8((u-r)/a),i=u=>u<=0?0:Math.max(1,Math.min(255,Math.round((Math.log(u)-t)/o)+1)),c=u=>r+u/255*a,l=u=>u===0?0:Math.exp(t+(u-1)*o);return{encode(u,f,d){let y=T.encodeQuatOct24(d.quaternion);u[f]=(s(d.rgb.r)|s(d.rgb.g)<<8|s(d.rgb.b)<<16|T.encodeUnorm8(d.opacity)<<24)>>>0,u[f+1]=(T.encodeHalf(d.center.x)|T.encodeHalf(d.center.y)<<16)>>>0,u[f+2]=(T.encodeHalf(d.center.z)|(y&65535)<<16)>>>0,u[f+3]=(i(d.scales.x)|i(d.scales.y)<<8|i(d.scales.z)<<16|y>>>16<<24)>>>0},decode(u,f,d){let y=u[f],p=u[f+1],m=u[f+2],x=u[f+3];return d.rgb.r=c(y&255),d.rgb.g=c(y>>>8&255),d.rgb.b=c(y>>>16&255),d.opacity=(y>>>24)/255,d.center.x=T.decodeHalf(p&65535),d.center.y=T.decodeHalf(p>>>16),d.center.z=T.decodeHalf(m&65535),d.scales.x=l(x&255),d.scales.y=l(x>>>8&255),d.scales.z=l(x>>>16&255),T.decodeQuatOct24(m>>>16|x>>>24<<16,d.quaternion),d}}}var Ce=r=>{let e=r.channels.extA.data;return{a:e,f:T.floatView(e),b:r.channels.extB.data}},Qe=r=>{let e=r.channels.covA.data;return{a:e,f:T.floatView(e),b:r.channels.covB.data}},gr=r=>Object.fromEntries(Object.entries(r.channels).map(([e,t])=>[e,t.data])),xr={center:{x:0,y:0,z:0},cov:{xx:1,yy:1,zz:1,xy:0,xz:0,yz:0},rgb:{r:1,g:1,b:1},opacity:1,normal:{x:0,y:0,z:0}},N=class r{static EXT=Ar;static COV=Sr;static PACKED=wr;static LOD_TREE=Un;static LAYOUTS=qe;static DEFAULT_PACKED_ENCODING=vt;static makeSplat(){return{center:{x:0,y:0,z:0},scales:{x:1,y:1,z:1},quaternion:{x:0,y:0,z:0,w:1},rgb:{r:1,g:1,b:1},opacity:1}}static makePbr(){return{normal:{x:0,y:0,z:0},roughness:1,metallic:0}}static makeExtSplat(){return{...r.makeSplat(),...r.makePbr()}}static makeCovSplat(){return{center:{x:0,y:0,z:0},cov:{xx:1,yy:1,zz:1,xy:0,xz:0,yz:0},rgb:{r:1,g:1,b:1},opacity:1,normal:{x:0,y:0,z:0}}}static packedEncodingOf(e){return{...vt,...e.meta.encoding}}static isExt(e){return it(e,"extSplats")}static isCov(e){return it(e,"covSplats")}static isPacked(e){return it(e,"packedSplats")}static layoutOf(e){return Object.keys(qe).find(t=>it(e,t))}static findBundle(e,t){let n=t!==void 0?[t]:[...Object.keys(qe),...Object.keys(e)];for(let a of n){let o=e[a],s=o&&r.layoutOf(o);if(s)return{name:a,layout:s}}}static find(e,t){let n=r.findBundle(e.bundles,t);return n&&{...n,bundle:e.bundles[n.name]}}static get(e,t){let n=r.find(e,t);if(!n)throw new Error(t!==void 0?`Bundle ${t} is not a splat bundle`:"No extSplats, covSplats or packedSplats bundle");return n}static findLodTree(e){let t=e.bundles.lodTree;return t?.channels.node?.format==="uint32x2"?t:void 0}static add(e,{layout:t="extSplats",encoding:n}={}){let a=t==="packedSplats"?{encoding:{...vt,...n}}:{};return e.addBundle(t,qe[t],{meta:a}),e.bundles[t]}static make(e,{meta:t,...n}={}){let a=new Z({count:e,meta:t});return r.add(a,n),a}static convert(e,{layout:t,encoding:n}){let a=r.get(e),o=a.layout==="packedSplats"?r.packedEncodingOf(a.bundle):void 0,s=!n||t!=="packedSplats"||o!==void 0&&Object.entries(n).every(([f,d])=>o[f]===d);if(a.layout===t&&a.name===t&&s)return e;let i=new Z({count:e.count,capacity:e.capacity,meta:{...e.meta}});for(let[f,d]of Object.entries(e.bundles))f!==a.name&&i.addBundle(f,d.def,{data:gr(d),meta:d.meta});if(a.layout===t&&s)return i.addBundle(t,a.bundle.def,{data:gr(a.bundle),meta:a.bundle.meta}),i;let c=r.decoder(a.bundle),l=r.encoder(r.add(i,{layout:t,encoding:{...o,...n}})),u=r.makeExtSplat();for(let f=0;f<e.count;f+=1)l(f,c(f,u));return i}static encodeExt(e,t,n){let{a,f:o,b:s}=Ce(e);pr(a,o,s,t*4,n)}static decodeExt(e,t,n){let{a,f:o,b:s}=Ce(e);return mr(a,o,s,t*4,n)}static encodeCov(e,t,n){let{a,f:o,b:s}=Qe(e);hr(a,o,s,t*4,n)}static decodeCov(e,t,n){let{a,f:o,b:s}=Qe(e);return br(a,o,s,t*4,n)}static encodePacked(e,t,n,a=r.packedEncodingOf(e)){lt(a).encode(e.channels.packed.data,t*4,n)}static decodePacked(e,t,n,a=r.packedEncodingOf(e)){return lt(a).decode(e.channels.packed.data,t*4,n)}static load(e,t,n){if(He(e)){let{a,f:o,b:s}=Ce(e);return Cr(a,o,s,t*4,n)}return je(e)?r.fromCov(r.decodeCov(e,t,xr),n):r.decodePacked(e,t,n)}static store(e,t,n){if(He(e)){let{a,f:o,b:s}=Ce(e);vr(a,o,s,t*4,n)}else if(je(e)){let{a,f:o,b:s}=Qe(e);Br(a,o,s,t*4,n.center,J.covFromScaleQuat(n.scales,n.quaternion,xr.cov),n.rgb,n.opacity)}else r.encodePacked(e,t,n)}static loadPbr(e,t,n){return Lr(e.channels.extA.data,e.channels.extB.data,t*4,n)}static storePbr(e,t,n){Mr(e.channels.extA.data,e.channels.extB.data,t*4,n)}static loadCenter(e,t,n){if(He(e))return ft(T.floatView(e.channels.extA.data),t*4,n);if(je(e))return ft(T.floatView(e.channels.covA.data),t*4,n);let a=e.channels.packed.data;return n.x=T.decodeHalf(a[t*4+1]&65535),n.y=T.decodeHalf(a[t*4+1]>>>16),n.z=T.decodeHalf(a[t*4+2]&65535),n}static encoder(e){if(He(e)){let{a,f:o,b:s}=Ce(e);return(i,c)=>pr(a,o,s,i*4,c)}if(je(e)){let{a,f:o,b:s}=Qe(e),i=r.makeCovSplat();return(c,l)=>{r.toCov(l,i),i.normal.x=l.normal.x,i.normal.y=l.normal.y,i.normal.z=l.normal.z,hr(a,o,s,c*4,i)}}let t=e.channels.packed.data,n=lt(r.packedEncodingOf(e));return(a,o)=>n.encode(t,a*4,o)}static decoder(e){if(He(e)){let{a:o,f:s,b:i}=Ce(e);return(c,l)=>mr(o,s,i,c*4,l)}let t=(o,s)=>(o.normal.x=s?.x??0,o.normal.y=s?.y??0,o.normal.z=s?.z??0,o.roughness=1,o.metallic=0,o);if(je(e)){let{a:o,f:s,b:i}=Qe(e),c=r.makeCovSplat();return(l,u)=>(r.fromCov(br(o,s,i,l*4,c),u),t(u,c.normal))}let n=e.channels.packed.data,a=lt(r.packedEncodingOf(e));return(o,s)=>t(a.decode(n,o*4,s))}static toCov(e,t){return t.center.x=e.center.x,t.center.y=e.center.y,t.center.z=e.center.z,t.rgb.r=e.rgb.r,t.rgb.g=e.rgb.g,t.rgb.b=e.rgb.b,t.opacity=e.opacity,J.covFromScaleQuat(e.scales,e.quaternion,t.cov),t}static fromCov(e,t){let{values:n,basis:a}=J.symEigens(e.cov);return t.center.x=e.center.x,t.center.y=e.center.y,t.center.z=e.center.z,t.rgb.r=e.rgb.r,t.rgb.g=e.rgb.g,t.rgb.b=e.rgb.b,t.opacity=e.opacity,t.scales.x=Math.sqrt(Math.max(n.x,0)),t.scales.y=Math.sqrt(Math.max(n.y,0)),t.scales.z=Math.sqrt(Math.max(n.z,0)),J.basisToQuat(a,t.quaternion),t}};var Dr=["LDB","RDB","LUB","RUB","LDF","RDF","LUF","RUF","LFD","RFD","LFU","RFU","LBD","RBD","LBU","RBU"],vn={R:[1,0,0],L:[-1,0,0],U:[0,1,0],D:[0,-1,0],B:[0,0,1],F:[0,0,-1]};function zr(r){if(!Dr.includes(r))throw new Error(`Unknown coordinate system ${String(r)}`);return[...r].map(e=>vn[e])}var Mn=Array.from({length:32},(r,e)=>{let t=1-(2*e+1)/32,n=Math.sqrt(1-t*t),a=e*2.399963229728653+.5;return{x:n*Math.cos(a),y:n*Math.sin(a),z:t}});function Cn(r,e){let t=2*e+1,n=P.COEFFICIENTS[e-1],a=new Float64Array(t*t),o=new Float64Array(t*t),s=new Float64Array(P.COEFFICIENTS[P.MAX_DEGREE]),i=new Float64Array(P.COEFFICIENTS[P.MAX_DEGREE]);for(let c of Mn){P.basis(c,s),P.basis({x:r[0]*c.x+r[3]*c.y+r[6]*c.z,y:r[1]*c.x+r[4]*c.y+r[7]*c.z,z:r[2]*c.x+r[5]*c.y+r[8]*c.z},i);for(let l=0;l<t;l+=1)for(let u=0;u<t;u+=1)a[l*t+u]+=s[n+l]*s[n+u],o[l*t+u]+=s[n+l]*i[n+u]}for(let c=0;c<t;c+=1){let l=c;for(let f=c+1;f<t;f+=1)Math.abs(a[f*t+c])>Math.abs(a[l*t+c])&&(l=f);for(let f=0;f<t;f+=1)[a[c*t+f],a[l*t+f]]=[a[l*t+f],a[c*t+f]],[o[c*t+f],o[l*t+f]]=[o[l*t+f],o[c*t+f]];let u=1/a[c*t+c];for(let f=0;f<t;f+=1)if(f!==c){let d=a[f*t+c]*u;for(let y=0;y<t;y+=1)a[f*t+y]-=d*a[c*t+y],o[f*t+y]-=d*o[c*t+y]}}for(let c=0;c<t;c+=1){let l=1/a[c*t+c];for(let u=0;u<t;u+=1)o[c*t+u]*=l}return o.map(c=>Math.abs(c-Math.round(c))<1e-9?Math.round(c):c)}var Lt=class{matrix;identity;det;bands=[];scratch=new Float64Array(9);constructor(e){this.matrix=e,this.identity=e.every((f,d)=>f===(d%4===0?1:0));let[t,n,a,o,s,i,c,l,u]=e;this.det=t*(s*u-i*l)-n*(o*u-i*c)+a*(o*l-s*c)}vec(e){let t=this.matrix,{x:n,y:a,z:o}=e;return e.x=t[0]*n+t[1]*a+t[2]*o,e.y=t[3]*n+t[4]*a+t[5]*o,e.z=t[6]*n+t[7]*a+t[8]*o,e}quat(e){let t=this.matrix,n=this.det,{x:a,y:o,z:s}=e;return e.x=n*(t[0]*a+t[1]*o+t[2]*s),e.y=n*(t[3]*a+t[4]*o+t[5]*s),e.z=n*(t[6]*a+t[7]*o+t[8]*s),e}scales(e){let t=this.matrix,{x:n,y:a,z:o}=e;return e.x=Math.abs(t[0])*n+Math.abs(t[1])*a+Math.abs(t[2])*o,e.y=Math.abs(t[3])*n+Math.abs(t[4])*a+Math.abs(t[5])*o,e.z=Math.abs(t[6])*n+Math.abs(t[7])*a+Math.abs(t[8])*o,e}cov(e){let t=this.matrix,n=[e.xx,e.xy,e.xz,e.xy,e.yy,e.yz,e.xz,e.yz,e.zz],a=this.scratch;for(let s=0;s<3;s+=1)for(let i=0;i<3;i+=1)a[s*3+i]=t[s*3]*n[i]+t[s*3+1]*n[3+i]+t[s*3+2]*n[6+i];let o=(s,i)=>a[s*3]*t[i*3]+a[s*3+1]*t[i*3+1]+a[s*3+2]*t[i*3+2];return e.xx=o(0,0),e.yy=o(1,1),e.zz=o(2,2),e.xy=o(0,1),e.xz=o(0,2),e.yz=o(1,2),e}splat(e){return this.vec(e.center),this.quat(e.quaternion),this.scales(e.scales),"normal"in e&&this.vec(e.normal),e}sh(e,t){if(this.identity)return e;let n=this.scratch;for(let a=1;a<=t;a+=1){let o=this.bands[a]??=Cn(this.matrix,a),s=2*a+1,i=P.COEFFICIENTS[a-1];for(let c=0;c<3;c+=1){for(let l=0;l<s;l+=1){let u=0;for(let f=0;f<s;f+=1)u+=o[l*s+f]*e[(i+f)*3+c];n[l]=u}for(let l=0;l<s;l+=1)e[(i+l)*3+c]=n[l]}}return e}},ye=class r{static SYSTEMS=Dr;static matrix(e,t){let n=zr(e),a=zr(t),o=[];for(let s=0;s<3;s+=1)for(let i=0;i<3;i+=1)o.push(a[s][0]*n[i][0]+a[s][1]*n[i][1]+a[s][2]*n[i][2]);return o}static converter(e,t){return new Lt(r.matrix(e,t))}static convert(e,t,{from:n=e.meta.coordinateSystem,shPalette:a,progress:o}={}){if(!n)throw new Error("Axes.convert: the data\'s coordinate system is unknown (pass `from`)");let s=r.converter(n,t);if(!s.identity){let{bundle:i}=N.get(e),c=P.find(e.bundles),l=c&&P.decoder(e,c),u=c&&P.encoder(e,c),f=new Float32Array(P.VALUES),d=ae(o,e.count,"encoding");if(N.isCov(i)){let y=N.makeCovSplat();for(let p=0;p<e.count;p+=1)d(p),N.decodeCov(i,p,y),s.vec(y.center),s.cov(y.cov),s.vec(y.normal),N.encodeCov(i,p,y)}else{let y=N.decoder(i),p=N.encoder(i),m=N.makeExtSplat();for(let x=0;x<e.count;x+=1)d(x),p(x,s.splat(y(x,m)))}if(c)for(let y=0;y<e.count;y+=1)u(y,s.sh(l(y,f),c.degree));if(a)for(let y=0;y<a.size;y+=1)a.set(y,s.sh(a.get(y,f),a.degree))}return e.meta.coordinateSystem=t,e}};function kr(r,e){if(r.byteLength%e!==0)throw new Error("Data length must be divisible by the byte stride");let t=new Uint8Array(r.byteLength),n=0;for(let a=0;a<e;a+=1)for(let o=a;o<r.byteLength;o+=e)t[n++]=r[o];return t}async function xe(r,e){let t=new Blob([r]).stream().pipeThrough(e);return new Uint8Array(await new Response(t).arrayBuffer())}var ze=class{position=0;chunks=[];head=0;offset=0;buffered=0;reader;done=!1;label;constructor(e,t="Data"){if(this.label=t,e instanceof ReadableStream){this.reader=e.getReader();return}let n=e instanceof ArrayBuffer?new Uint8Array(e):e;n.byteLength>0&&this.chunks.push(n),this.buffered=n.byteLength,this.done=!0}async fill(e){for(;this.buffered<e&&!this.done;){let{done:t,value:n}=await this.reader.read();t?this.done=!0:n.byteLength>0&&(this.chunks.push(n),this.buffered+=n.byteLength)}return this.buffered}take(e,t){let n=this.chunks[this.head],a;if(e===0)a=new Uint8Array(0);else if(n.byteLength-this.offset>=e)a=n.subarray(this.offset,this.offset+e);else{a=new Uint8Array(e);let o=0;for(let s=this.head,i=this.offset;o<e;s+=1,i=0){let c=this.chunks[s].subarray(i,i+e-o);a.set(c,o),o+=c.byteLength}}return t&&this.drop(e),a}drop(e){for(this.position+=e,this.buffered-=e;e>0;){let t=this.chunks[this.head].byteLength-this.offset;if(e<t){this.offset+=e;break}e-=t,this.head+=1,this.offset=0}this.head>64&&this.head*2>this.chunks.length&&(this.chunks=this.chunks.slice(this.head),this.head=0)}async read(e){if(await this.fill(e)<e)throw new Error(`${this.label} ended unexpectedly`);return this.take(e,!0)}async peek(e){return this.take(Math.min(e,await this.fill(e)),!1)}async skip(e){for(;e>0;){let t=await this.fill(1);if(t===0)throw new Error(`${this.label} ended unexpectedly`);let n=Math.min(e,t);this.drop(n),e-=n}}async rest(){return this.take(await this.fill(1/0),!0)}async atEnd(){return await this.fill(1)===0}stream(){return new ReadableStream({pull:async e=>{if(await this.fill(1)===0){e.close();return}e.enqueue(this.take(this.chunks[this.head].byteLength-this.offset,!0))},cancel:()=>this.cancel()})}cancel(){this.reader?.cancel().catch(()=>{}),this.done=!0,this.chunks=[],this.head=0,this.buffered=0,this.offset=0}},se=class{static gzip(e){return xe(e,new CompressionStream("gzip"))}static gunzip(e){return xe(e,new DecompressionStream("gzip"))}static async readBytes(e){return e instanceof ArrayBuffer?new Uint8Array(e):e instanceof Uint8Array?e:new Uint8Array(await new Response(e).arrayBuffer())}static async compressTransposed(e,t){let n=new Uint8Array(e.buffer,e.byteOffset,e.byteLength);return xe(kr(n,t),new CompressionStream("gzip"))}static async decompressTransposed(e,t){let n=await xe(e,new DecompressionStream("gzip"));if(n.byteLength%t!==0)throw new Error("Decompressed length must be divisible by the element size");return n.byteLength===0?n:kr(n,n.byteLength/t)}};var pe=.28209479177387814,Ln=64*1024,Bt=.001,ke=256,De=["min_x","min_y","min_z","max_x","max_y","max_z","min_scale_x","min_scale_y","min_scale_z","max_scale_x","max_scale_y","max_scale_z","min_r","min_g","min_b","max_r","max_g","max_b"],Ke=["packed_position","packed_rotation","packed_scale","packed_color"],Rr=12,Bn=[0,0,0,1,1,1],kt={char:{bytes:1,scale:127},uchar:{bytes:1,scale:255},short:{bytes:2,scale:32767},ushort:{bytes:2,scale:65535},int:{bytes:4,scale:2147483647},uint:{bytes:4,scale:4294967295},float:{bytes:4,scale:1},double:{bytes:8,scale:1}};async function zn(r,{progress:e,sh:t,...n}={}){let a=await se.readBytes(r),o=Tn(a),{headerLength:s,littleEndian:i,elements:c,comments:l}=o,u=c.find(V=>V.name==="vertex");if(!u)throw new Error("PLY has no vertex element");let f=V=>u.properties.find(H=>H.name===V&&!H.countType),d=V=>f(V)!==void 0,y=c.find(V=>V.name==="chunk");if(y&&Ke.every(d))return{splats:Dn({bytes:a,header:o,vertex:u,chunk:y,target:n,sh:t,progress:e})};let p=["x","y","z","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3","opacity","f_dc_0","f_dc_1","f_dc_2"],m=["x","y","z","red","green","blue"],x=p.every(d);if(!x&&!m.every(d))throw new Error(`PLY vertex lacks ${(p.some(d)?p:m).filter(V=>!d(V)).join(", ")}`);if(u.properties.some(V=>V.countType))throw new Error("PLY vertex list properties are not supported");let g=0;for(;d(`f_rest_${g}`);)g+=1;let h=d("nx")&&d("ny")&&d("nz"),w=f("metallic")??f("metalness"),M=f("roughness"),v=new Z({count:u.count,meta:{format:"ply",comments:l}}),S=N.encoder(N.add(v,n)),I=Tr(g),k=P.prepare(v,I,t),U=ut(a,s,c,u),R=new DataView(a.buffer,a.byteOffset,a.byteLength),b=(V,H=!1)=>V&&Dt(R,V,i,H),A=(V,H=!1)=>b(f(V),H),[C,L,D]=[A("x"),A("y"),A("z")],E=h?[A("nx"),A("ny"),A("nz")]:void 0,_=b(w,!0),Q=b(M,!0),z=x?["scale_0","scale_1","scale_2"].map(V=>A(V)):[],j=x?["rot_1","rot_2","rot_3","rot_0"].map(V=>A(V)):[],O=x?A("opacity"):b(f("alpha"),!0),K=x?["f_dc_0","f_dc_1","f_dc_2"].map(V=>A(V)):["red","green","blue"].map(V=>A(V,!0)),Y=g/3,$=P.COEFFICIENTS[I]*3,B=Array.from({length:$},(V,H)=>A(`f_rest_${H%3*Y+Math.floor(H/3)}`)),q=new Float32Array(P.VALUES),F=N.makeExtSplat(),ee={x:0,y:0,z:0,w:1},ne=ae(e,u.count,"decoding");for(let V=0;V<u.count;V+=1){ne(V);let H=U+V*u.recordSize;if(F.center.x=C(H),F.center.y=L(H),F.center.z=D(H),F.normal.x=E?E[0](H):0,F.normal.y=E?E[1](H):0,F.normal.z=E?E[2](H):0,F.roughness=Q?Q(H):1,F.metallic=_?_(H):0,x?(F.scales.x=Math.exp(z[0](H)),F.scales.y=Math.exp(z[1](H)),F.scales.z=Math.exp(z[2](H)),ee.x=j[0](H),ee.y=j[1](H),ee.z=j[2](H),ee.w=j[3](H),J.normalizeQuat(ee,F.quaternion),F.opacity=1/(1+Math.exp(-O(H))),F.rgb.r=.5+pe*K[0](H),F.rgb.g=.5+pe*K[1](H),F.rgb.b=.5+pe*K[2](H)):(F.scales.x=Bt,F.scales.y=Bt,F.scales.z=Bt,F.opacity=O?O(H):1,F.rgb.r=K[0](H),F.rgb.g=K[1](H),F.rgb.b=K[2](H)),S(V,F),k){for(let re=0;re<$;re+=1)q[re]=B[re](H);k(V,q)}}return{splats:v}}function Dn({bytes:r,header:{headerLength:e,littleEndian:t,elements:n,comments:a},vertex:o,chunk:s,target:i,sh:c,progress:l}){for(let z of[s,o])if(z.properties.some(j=>j.countType))throw new Error(`PLY ${z.name} list properties are not supported`);let u=z=>s.properties.find(j=>j.name===z),f=De.slice(0,Rr).filter(z=>!u(z));if(f.length>0)throw new Error(`PLY chunk lacks ${f.join(", ")}`);let d=Math.ceil(o.count/ke);if(s.count<d)throw new Error(`PLY has ${s.count} chunks for ${o.count} splats`);let y=new DataView(r.buffer,r.byteOffset,r.byteLength),p=De.length,m=new Float32Array(d*p),x=ut(r,e,n,s);De.forEach((z,j)=>{let O=u(z),K=O&&Dt(y,O,t);for(let Y=0;Y<d;Y+=1)m[Y*p+j]=K?K(x+Y*s.recordSize):Bn[j-Rr]});let g=n.find(z=>z.name==="sh"),h=0;for(;g?.properties.some(z=>z.name===`f_rest_${h}`);)h+=1;let w=new Z({count:o.count,meta:{format:"ply",compressed:!0,comments:a}}),M=N.encoder(N.add(w,i)),v=Tr(h),S=P.prepare(w,g&&g.count>=o.count?v:0,c),I=P.COEFFICIENTS[v]*3,k=g&&S?ut(r,e,n,g):0,U=Uint8Array.from({length:I},(z,j)=>g.properties.find(O=>O.name===`f_rest_${j%3*(h/3)+Math.floor(j/3)}`)?.offset??0),R=new Float32Array(P.VALUES),b=ut(r,e,n,o),[A,C,L,D]=Ke.map(z=>Dt(y,o.properties.find(j=>j.name===z),t)),E=N.makeExtSplat(),_={x:0,y:0,z:0,w:1},Q=ae(l,o.count,"decoding");for(let z=0;z<o.count;z+=1){Q(z);let j=b+z*o.recordSize,O=Math.floor(z/ke)*p,K=A(j);E.center.x=m[O]+(m[O+3]-m[O])*((K>>>21&2047)/2047),E.center.y=m[O+1]+(m[O+4]-m[O+1])*((K>>>11&1023)/1023),E.center.z=m[O+2]+(m[O+5]-m[O+2])*((K&2047)/2047);let Y=L(j);E.scales.x=Math.exp(m[O+6]+(m[O+9]-m[O+6])*((Y>>>21&2047)/2047)),E.scales.y=Math.exp(m[O+7]+(m[O+10]-m[O+7])*((Y>>>11&1023)/1023)),E.scales.z=Math.exp(m[O+8]+(m[O+11]-m[O+8])*((Y&2047)/2047));let $=C(j),B=(($>>>20&1023)/1023-.5)*Math.SQRT2,q=(($>>>10&1023)/1023-.5)*Math.SQRT2,F=(($&1023)/1023-.5)*Math.SQRT2,ee=Math.sqrt(Math.max(0,1-B*B-q*q-F*F)),ne=$>>>30;_.w=ne===0?ee:B,_.x=ne===0?B:ne===1?ee:q,_.y=ne<=1?q:ne===2?ee:F,_.z=ne<=2?F:ee,J.normalizeQuat(_,E.quaternion);let V=D(j);if(E.rgb.r=m[O+12]+(m[O+15]-m[O+12])*((V>>>24&255)/255),E.rgb.g=m[O+13]+(m[O+16]-m[O+13])*((V>>>16&255)/255),E.rgb.b=m[O+14]+(m[O+17]-m[O+14])*((V>>>8&255)/255),E.opacity=(V&255)/255,M(z,E),S){let H=k+z*g.recordSize;for(let re=0;re<I;re+=1)R[re]=Rn[r[H+U[re]]];S(z,R)}}return w}function kn(r){return((r===0?0:r===255?1:(r+.5)/256)-.5)*8}var Rn=Float64Array.from({length:256},(r,e)=>kn(e));function Pr(r){return Math.max(0,Math.min(255,Math.trunc((r/8+.5)*256)))}function Pn(r,{pbr:e=!1,compatibility:t=!1,sh:n=!0,progress:a}={}){let o=N.decoder(N.get(r).bundle),s=n?P.find(r.bundles):void 0,i=s&&P.decoder(r,s),c=s?P.COEFFICIENTS[s.degree]:0,l=new Float32Array(P.VALUES),u=e||t,f=["x","y","z",...u?["nx","ny","nz"]:[],"scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3","opacity","f_dc_0","f_dc_1","f_dc_2",...Array.from({length:c*3},(M,v)=>`f_rest_${v}`),...e?["roughness","metallic"]:[]],d=new TextEncoder().encode(["ply","format binary_little_endian 1.0",`element vertex ${r.count}`,...f.map(M=>`property float ${M}`),"end_header",""].join(`\n`)),y=new Uint8Array(d.byteLength+r.count*f.length*4);y.set(d);let p=new DataView(y.buffer,d.byteLength),m=N.makeExtSplat(),x={x:0,y:0,z:0,w:1},g=0,h=M=>{p.setFloat32(g,M,!0),g+=4},w=ae(a,r.count,"encoding");for(let M=0;M<r.count;M+=1){w(M),o(M,m),h(m.center.x),h(m.center.y),h(m.center.z),u&&(h(e?m.normal.x:0),h(e?m.normal.y:0),h(e?m.normal.z:0)),h(Math.log(Math.max(m.scales.x,1e-12))),h(Math.log(Math.max(m.scales.y,1e-12))),h(Math.log(Math.max(m.scales.z,1e-12))),J.normalizeQuat(m.quaternion,x),h(x.w),h(x.x),h(x.y),h(x.z);let v=Math.max(1e-12,Math.min(1-1e-12,m.opacity));if(h(Math.max(-100,Math.min(100,Math.log(v/(1-v))))),h((m.rgb.r-.5)/pe),h((m.rgb.g-.5)/pe),h((m.rgb.b-.5)/pe),i){i(M,l);for(let S=0;S<3;S+=1)for(let I=0;I<c;I+=1)h(l[I*3+S])}e&&(h(m.roughness),h(m.metallic))}return y}var me=class{static read=zn;static write=Pn};function Tn(r){let e=new TextDecoder().decode(r.subarray(0,Math.min(r.byteLength,Ln))),t=e.search(/end_header\\r?\\n/);if(!e.startsWith("ply")||t<0)throw new Error("Invalid PLY header");let n=new TextEncoder().encode(e.slice(0,t)).byteLength+e.slice(t).match(/end_header\\r?\\n/)[0].length,a,o=[],s=[];for(let i of e.slice(0,t).split(/\\r?\\n/).slice(1)){let c=i.trim().split(/\\s+/);if(c[0]==="format"){if(c[1]!=="binary_little_endian"&&c[1]!=="binary_big_endian")throw new Error(`Unsupported PLY format ${c[1]}`);a=c[1]==="binary_little_endian"}else if(c[0]==="comment")s.push(i.trim().slice(8));else if(c[0]==="element")o.push({name:c[1],count:Number.parseInt(c[2],10),properties:[],recordSize:0});else if(c[0]==="property"){let l=o.at(-1);if(!l)throw new Error("PLY property outside an element");if(c[1]==="list")l.properties.push({name:c[4],type:zt(c[3]),countType:zt(c[2]),offset:-1});else{let u=zt(c[1]);l.properties.push({name:c[2],type:u,offset:l.recordSize}),l.recordSize+=kt[u].bytes}}}if(a===void 0)throw new Error("PLY header has no format line");return{headerLength:n,littleEndian:a,elements:o,comments:s}}function zt(r){let t={int8:"char",uint8:"uchar",int16:"short",uint16:"ushort",int32:"int",uint32:"uint",float32:"float",float64:"double"}[r]??r;if(!kt[t])throw new Error(`Unsupported PLY property type ${r}`);return t}function Tr(r){return r>=72?4:r>=45?3:r>=24?2:r>0?1:0}function ut(r,e,t,n){let a=e;for(let o of t){if(o===n)break;if(o.properties.some(s=>s.countType))throw new Error(`PLY element ${o.name} before ${n.name} has list properties`);a+=o.count*o.recordSize}if(a+n.count*n.recordSize>r.byteLength)throw new Error("PLY file ended unexpectedly");return a}function Dt(r,{offset:e,type:t},n,a=!1){if(t==="float")return s=>r.getFloat32(s+e,n);if(t==="uint"&&!a)return s=>r.getUint32(s+e,n);let o=a?kt[t].scale:1;return s=>On(r,s+e,t,n)/o}function On(r,e,t,n){switch(t){case"char":return r.getInt8(e);case"uchar":return r.getUint8(e);case"short":return r.getInt16(e,n);case"ushort":return r.getUint16(e,n);case"int":return r.getInt32(e,n);case"uint":return r.getUint32(e,n);case"float":return r.getFloat32(e,n);case"double":return r.getFloat64(e,n)}}var Fn=2139095040,Or=new Float32Array(1),In=new Uint32Array(Or.buffer),Rt=new Uint32Array(65536),Fr=new Uint32Array(65536),Re=new Uint32Array(0),Ye=new Uint16Array(0),Ae=class r{static KEY16_LO=95<<23;static KEY16_HI=(159<<23)-1;static KEYS=te({key:"unorm8x4"},{serialize:!1});static invalid(e){return 2**e-1}static validMax(e){return 255*2**(e-8)-1}static compute(e,t){let n=r.invalid(t);Or[0]=e;let a=In[0];if(!(a<Fn))return n;let o=t===32?a:t===24?a>>>7:Math.min(Math.max(a,r.KEY16_LO),r.KEY16_HI)-r.KEY16_LO>>>13;return Math.min((n^o)>>>0,r.validMax(t))}static sort({keys:e,count:t,bits:n,ordering:a=new Uint32Array(ie.alignCapacity(t))}){if(a.length<t)throw new Error(`SortKeys.sort: ordering holds ${a.length} of ${t} indices`);Re.length<t&&(Re=new Uint32Array(t),Ye=new Uint16Array(t));let o=n===16?_n(e,t,a):n===24?$n(e,t,a):Nn(e,t,a);return{ordering:a,visible:o}}};function Ze(r,e){let t=0;for(let n=0;n<=e;n+=1){let a=r[n];r[n]=t,t+=a}}function _n(r,e,t){let n=Rt;n.fill(0);for(let o=0;o<e;o+=1)n[r[o]&65535]+=1;let a=e-n[65535];Ze(n,65535);for(let o=0;o<e;o+=1)t[n[r[o]&65535]++]=o;return a}function $n(r,e,t){let n=Rt,a=Fr;n.fill(0,0,2048),a.fill(0,0,8192);for(let s=0;s<e;s+=1){let i=r[s];n[i&2047]+=1,a[i>>>11]+=1}let o=e-a[8191];Ze(n,2047),Ze(a,8191);for(let s=0;s<e;s+=1){let i=r[s],c=n[i&2047]++;Re[c]=s,Ye[c]=i>>>11}for(let s=0;s<e;s+=1)t[a[Ye[s]]++]=Re[s];return o}function Nn(r,e,t){let n=Rt,a=Fr;n.fill(0),a.fill(0);for(let s=0;s<e;s+=1){let i=r[s];n[i&65535]+=1,a[i>>>16]+=1}let o=e-a[65535];Ze(n,65535),Ze(a,65535);for(let s=0;s<e;s+=1){let i=r[s],c=n[i&65535]++;Re[c]=s,Ye[c]=i>>>16}for(let s=0;s<e;s+=1)t[a[Ye[s]]++]=Re[s];return o}var Se=14,Ir=20;function Vn(r,{sort:e=!0,sh:t=!0,progress:n}={}){let{count:a}=r,o=N.decoder(N.get(r).bundle),s=t?P.find(r.bundles):void 0,i=s&&P.decoder(r,s),c=s?P.COEFFICIENTS[Math.min(s.degree,3)]:0,l=c*3,u=ae(n,2*a,"encoding"),f=new Float32Array(a*Se),d=N.makeExtSplat(),y={x:0,y:0,z:0,w:1};for(let k=0;k<a;k+=1){u(k),o(k,d),J.normalizeQuat(d.quaternion,y);let U=k*Se;f[U]=d.center.x,f[U+1]=d.center.y,f[U+2]=d.center.z,f[U+3]=Pt(d.scales.x),f[U+4]=Pt(d.scales.y),f[U+5]=Pt(d.scales.z),f[U+6]=y.w,f[U+7]=y.x,f[U+8]=y.y,f[U+9]=y.z,f[U+10]=d.rgb.r,f[U+11]=d.rgb.g,f[U+12]=d.rgb.b,f[U+13]=d.opacity}let p=e?Qn(f,a):void 0,m=Math.ceil(a/ke),x=new TextEncoder().encode(["ply","format binary_little_endian 1.0","comment Generated by Radix",`element chunk ${m}`,...De.map(k=>`property float ${k}`),`element vertex ${a}`,...Ke.map(k=>`property uint ${k}`),...l>0?[`element sh ${a}`,...Array.from({length:l},(k,U)=>`property uchar f_rest_${U}`)]:[],"end_header",""].join(`\n`)),g=De.length,h=x.byteLength+m*g*4,w=h+a*Ke.length*4,M=new Uint8Array(w+a*l);M.set(x);let v=new DataView(M.buffer),S=new Float32Array(g),I=(k,U)=>{S[k]=Math.min(S[k],U),S[k+3]=Math.max(S[k+3],U)};for(let k=0;k<m;k+=1){let U=k*ke,R=Math.min(a,U+ke);for(let b=0;b<g;b+=6)S.fill(1/0,b,b+3),S.fill(-1/0,b+3,b+6);for(let b=U;b<R;b+=1){let A=(p?p[b]:b)*Se;for(let C=0;C<3;C+=1)I(C,f[A+C]),I(6+C,f[A+3+C]),I(12+C,f[A+10+C])}for(let b=0;b<g;b+=1)v.setFloat32(x.byteLength+(k*g+b)*4,S[b],!0);for(let b=U;b<R;b+=1){u(a+b);let A=(p?p[b]:b)*Se,C=h+b*16;v.setUint32(C,_r(f,A,S,0),!0),v.setUint32(C+4,jn(f,A+6),!0),v.setUint32(C+8,_r(f,A+3,S,6),!0),v.setUint32(C+12,Hn(f,A+10,S),!0)}}if(i){let k=new Float32Array(P.VALUES);for(let U=0;U<a;U+=1){i(p?p[U]:U,k);let R=w+U*l;for(let b=0;b<3;b+=1)for(let A=0;A<c;A+=1)M[R+b*c+A]=Pr(k[A*3+b])}}return M}var We=class{static read=me.read;static write=Vn};function Pt(r){return Math.max(-Ir,Math.min(Ir,Math.log(r)))}function he(r,e,t,n){let a=2**n-1,o=t>e?(r-e)/(t-e):0;return Math.max(0,Math.min(a,Math.floor(o*a+.5)))}function _r(r,e,t,n){return he(r[e],t[n],t[n+3],11)*2**21+he(r[e+1],t[n+1],t[n+4],10)*2**11+he(r[e+2],t[n+2],t[n+5],11)}function Hn(r,e,t){return he(r[e],t[12],t[15],8)*2**24+he(r[e+1],t[13],t[16],8)*2**16+he(r[e+2],t[14],t[17],8)*2**8+he(r[e+3],0,1,8)}function jn(r,e){let t=0;for(let o=1;o<4;o+=1)Math.abs(r[e+o])>Math.abs(r[e+t])&&(t=o);let n=r[e+t]<0?-1:1,a=t;for(let o=0;o<4;o+=1)o!==t&&(a=a*1024+he(n*r[e+o]*Math.SQRT1_2+.5,0,1,10));return a}function Qn(r,e){let t=[1/0,1/0,1/0],n=[-1/0,-1/0,-1/0];for(let s=0;s<e;s+=1)for(let i=0;i<3;i+=1)t[i]=Math.min(t[i],r[s*Se+i]),n[i]=Math.max(n[i],r[s*Se+i]);let a=(s,i)=>n[i]>t[i]?Math.min(1023,Math.floor(1024*(s-t[i])/(n[i]-t[i]))):0,o=new Uint32Array(e);for(let s=0;s<e;s+=1){let i=s*Se;o[s]=(Tt(a(r[i+2],2))<<2|Tt(a(r[i+1],1))<<1|Tt(a(r[i],0)))>>>0}return Ae.sort({keys:o,count:e,bits:32}).ordering}function Tt(r){let e=(r^r<<16)&4278190335;return e=(e^e<<8)&50393103,e=(e^e<<4)&51130563,(e^e<<2)&153391689}var Pe=[["sh1",9],["sh2",15],["sh3",21]],yt=809779538,Ge=1128546642,qn=65536,Ot=T.decodeHalf,we=r=>r+7&-8;async function Kn(r,{progress:e,sh:t,...n}={}){let a=await se.readBytes(r),o=new DataView(a.buffer,a.byteOffset,a.byteLength),s=(v,S)=>JSON.parse(new TextDecoder().decode(a.subarray(v,v+S))),i=o.getUint32(0,!0),c=s(8,o.getUint32(4,!0)),l;if(i===yt){if(c.version!==1||c.type!=="gsplat")throw new Error(`Unsupported RAD version ${String(c.version)} or type ${String(c.type)}`);let v=8+we(o.getUint32(4,!0));l=c.chunks.map(S=>{if(S.filename)throw new Error("RAD external chunk files are not supported");return{at:v+S.offset,standalone:!1}})}else if(i===Ge)l=[{at:0,standalone:!0}];else throw new Error(`Invalid RAD magic 0x${i.toString(16)}`);let u=c.count,f=(c.lodTree??c.lod_tree)===!0,d=Number(c.maxSh??c.max_sh??0),y=Number(c.shCodeCount??c.sh_code_count??0),p=new Z({count:u,meta:{format:"rad"}}),m=N.encoder(N.add(p,n)),x,g;y>0&&t!==!1&&d>=1&&d<=3?(p.meta.ignoredShDegree=0,x={palette:ge.create({codec:t??"ext",degree:d,size:y}),labels:new Uint32Array(u),read:!1}):g=P.prepare(p,d,t);let h=f?p.addBundle("lodTree",N.LOD_TREE).bundles.lodTree.channels.node.data:void 0;for(let[v,{at:S,standalone:I}]of l.entries()){if(e?.(v/l.length,"decoding"),o.getUint32(S,!0)!==Ge)throw new Error("Invalid RAD chunk");let k=o.getUint32(S+4,!0),U=s(S+8,k),R={base:I?0:U.base,count:U.count,payloadBytes:U.payloadBytes??U.payload_bytes,lodTree:(U.lodTree??U.lod_tree)===!0,properties:U.properties},b=S+8+we(k)+8;await Yn(R,a.subarray(b,b+R.payloadBytes),m,h,g&&{encode:g,degree:d},x)}if(e?.(1,"decoding"),!x)return{splats:p};let{palette:w,labels:M}=x;if(!x.read)throw new Error("RAD file with shCodeCount misses sh1_code");for(let v=0;v<u;v+=1)if(M[v]>=w.size)throw new Error(`RAD sh_label ${M[v]} past shCodeCount ${w.size}`);return w.size>65536?(w.expand(p,M),{splats:p}):(p.addBundle("shLabel",P.LABEL).bundles.shLabel.channels.label.data.set(M),{splats:p,shPalette:w})}async function Yn(r,e,t,n,a,o){let s=r.count,i={},c={};for(let g of r.properties){let h=e.subarray(g.offset,g.offset+g.bytes);switch(g.compression&&(h=await Xn(h)),g.property){case"center":case"alpha":case"rgb":case"scales":i[g.property]=dt(g,h,g.property==="alpha"?1:3,s);break;case"orientation":i.orientation=Gn(g,h,s);break;case"child_count":case"child_start":i[g.property]=Nr(g,h,s);break;case"sh1":case"sh2":case"sh3":a&&(i[g.property]=dt(g,h,Pe.find(([w])=>w===g.property)[1],s));break;case"sh1_code":case"sh2_code":case"sh3_code":if(o){let w=g.property.slice(0,3);c[w]=dt(g,h,Pe.find(([M])=>M===w)[1],o.palette.size)}break;case"sh_label":o&&o.labels.set(Nr(g,h,s),r.base);break}}for(let g of["center","alpha","rgb","scales","orientation"])if(s>0&&!i[g])throw new Error(`RAD chunk misses ${g}`);let{center:l,alpha:u,rgb:f,scales:d,orientation:y,child_count:p,child_start:m}=i,x=N.makeExtSplat();for(let g=0;g<s;g+=1)x.center.x=l[g*3],x.center.y=l[g*3+1],x.center.z=l[g*3+2],x.opacity=u[g],x.rgb.r=f[g*3],x.rgb.g=f[g*3+1],x.rgb.b=f[g*3+2],x.scales.x=d[g*3],x.scales.y=d[g*3+1],x.scales.z=d[g*3+2],x.quaternion.x=y[g*4],x.quaternion.y=y[g*4+1],x.quaternion.z=y[g*4+2],x.quaternion.w=y[g*4+3],t(r.base+g,x);if(a&&$r(s,a.degree,i,(g,h)=>a.encode(r.base+g,h)),o&&c.sh1){let{palette:g}=o;$r(g.size,g.degree,c,(h,w)=>g.set(h,w)),o.read=!0}if(n&&r.lodTree){if(!p||!m)throw new Error("RAD chunk misses child_count or child_start");for(let g=0;g<s;g+=1)n[(r.base+g)*2]=p[g],n[(r.base+g)*2+1]=m[g]}}function $r(r,e,t,n){let a=new Float32Array(P.VALUES),o=Pe.slice(0,e).map(([s,i])=>({values:i,column:t[s]}));for(let s=0;s<r;s+=1){let i=0;for(let c=0;c<o.length;c+=1){let{values:l,column:u}=o[c];for(let f=0;f<l;f+=1)a[i+f]=u?u[s*l+f]:0;i+=l}n(s,a)}}var Vr=new Float32Array(1),Zn=new Uint32Array(Vr.buffer),Wn=r=>(Zn[0]=r,Vr[0]);function dt(r,e,t,n){let a=new Float32Array(t*n),o=new DataView(e.buffer,e.byteOffset,e.byteLength),s=t*n,i=r.min??0,c=r.max??1,l=u=>(u<<24>>24)/127*c;for(let u=0;u<t;u+=1){let f=0;for(let d=0;d<n;d+=1){let y=u*n+d,p;switch(r.encoding){case"f32":p=o.getFloat32(y*4,!0);break;case"f16":p=Ot(o.getUint16(y*2,!0));break;case"f32_lebytes":p=Wn((e[y]|e[y+s]<<8|e[y+s*2]<<16|e[y+s*3]<<24)>>>0);break;case"f16_lebytes":p=Ot(e[y]|e[y+s]<<8);break;case"r8":p=e[y]/255*(c-i)+i;break;case"r8_delta":f=f+e[y]&255,p=f/255*(c-i)+i;break;case"s8":p=l(e[y]);break;case"s8_delta":f=f+e[y]&255,p=l(f);break;case"ln_0r8":p=e[y]===0?0:Math.exp(i+(e[y]-1)*((c-i)/254));break;case"ln_f16":p=Math.exp(Ot(o.getUint16(y*2,!0)));break;default:throw new Error(`Unsupported RAD ${r.property} encoding ${r.encoding}`)}a[d*t+u]=p}}return a}function Gn(r,e,t){let n=new Float32Array(t*4);if(r.encoding==="oct88r8"){let o={x:0,y:0,z:0};for(let s=0;s<t;s+=1){let i=e[s*3]|e[s*3+1]<<8;i===0?Object.assign(o,{x:0,y:0,z:-1}):T.decodeOct(i,8,o);let c=e[s*3+2]/255*Math.PI,l=Math.sin(c/2);n[s*4]=o.x*l,n[s*4+1]=o.y*l,n[s*4+2]=o.z*l,n[s*4+3]=Math.cos(c/2)}return n}let a=dt(r,e,3,t);for(let o=0;o<t;o+=1){let s=a[o*3],i=a[o*3+1],c=a[o*3+2];n[o*4]=s,n[o*4+1]=i,n[o*4+2]=c,n[o*4+3]=Math.sqrt(Math.max(0,1-s*s-i*i-c*c))}return n}function Nr(r,e,t){if(r.encoding!=="u16"&&r.encoding!=="u32")throw new Error(`Unsupported RAD ${r.property} encoding ${r.encoding}`);let n=new DataView(e.buffer,e.byteOffset,e.byteLength),a=new Uint32Array(t);for(let o=0;o<t;o+=1)a[o]=r.encoding==="u16"?n.getUint16(o*2,!0):n.getUint32(o*4,!0);return a}async function Xn(r){for(let e of["deflate","deflate-raw","gzip"])try{let t=new Blob([r.slice()]).stream().pipeThrough(new DecompressionStream(e));return new Uint8Array(await new Response(t).arrayBuffer())}catch{}return r}var Te=class{static read=Kn;static write=Jn},le=r=>new Uint8Array(r.buffer,r.byteOffset,r.byteLength);async function Jn(r,{chunkSize:e=qn,sh:t=!0,radSh:n="s8",shPalette:a,progress:o}={}){let s=N.decoder(N.get(r).bundle),i=N.findLodTree(r),c=t&&a?r.bundles.shLabel?.channels.label?.data:void 0,l=t&&!c?P.find(r.bundles):void 0,u=l&&P.decoder(r,l),f=Math.min(c?a.degree:l?.degree??0,3),d=[0,0,0],y=new TextEncoder,p=N.makeExtSplat(),m=(U,R,b)=>{let A=new Float32Array(P.VALUES),C=Pe.slice(0,f).map(([,L])=>new Float32Array(L*U));for(let L=0;L<U;L+=1){b(L,A);let D=0;for(let E=0;E<C.length;E+=1){let _=C[E],Q=Pe[E][1];for(let z=0;z<Q;z+=1)_[z*U+L]=A[D+z];D+=Q}}return C.map((L,D)=>{let E=Pe[D][0]+R;if(n==="f32")return[E,"f32",le(L)];if(n==="f16"){let z=new Uint16Array(L.length);for(let j=0;j<L.length;j+=1)z[j]=T.encodeHalf(L[j]);return[E,"f16",le(z)]}let _=0;for(let z=0;z<L.length;z+=1)_=Math.max(_,Math.abs(L[z]));_||=1,d[D]=Math.max(d[D],_);let Q=new Uint8Array(L.length);for(let z=0;z<L.length;z+=1)Q[z]=Math.max(-127,Math.min(127,Math.round(L[z]/_*127)))&255;return[E,"s8",Q,{min:-_,max:_}]})},x=[],g=[],h=0,w=ae(o,r.count,"encoding");for(let U=0;U<r.count;U+=e){let R=Math.min(e,r.count-U),b=new Float32Array(R*3),A=new Float32Array(R),C=new Float32Array(R*3),L=new Float32Array(R*3),D=new Float32Array(R*3);for(let $=0;$<R;$+=1){w(U+$),s(U+$,p);let B=p.quaternion,q=B.w<0?-1:1;b[$]=p.center.x,b[R+$]=p.center.y,b[2*R+$]=p.center.z,C[$]=p.rgb.r,C[R+$]=p.rgb.g,C[2*R+$]=p.rgb.b,L[$]=p.scales.x,L[R+$]=p.scales.y,L[2*R+$]=p.scales.z,D[$]=B.x*q,D[R+$]=B.y*q,D[2*R+$]=B.z*q,A[$]=p.opacity}let E=[["center","f32",le(b)],["alpha","f32",le(A)],["rgb","f32",le(C)],["scales","f32",le(L)],["orientation","f32",le(D)]];if(u&&E.push(...m(R,"",($,B)=>u(U+$,B))),c&&(U===0&&E.push(...m(a.size,"_code",($,B)=>a.get($,B))),E.push(["sh_label","u16",le(Uint16Array.from(c.subarray(U,U+R)))])),i){let $=i.channels.node.data,B=new Uint32Array(R),q=new Uint32Array(R);for(let F=0;F<R;F+=1)B[F]=$[(U+F)*2],q[F]=$[(U+F)*2+1];E.push(["child_count","u32",le(B)],["child_start","u32",le(q)])}let _=await Promise.all(E.map(([,,$])=>se.gzip($))),Q=[],z=0;E.forEach(([$,B,,q],F)=>{Q.push({offset:z,bytes:_[F].byteLength,property:$,encoding:B,compression:"gz",...q}),z+=we(_[F].byteLength)});let j=y.encode(JSON.stringify({version:1,base:U,count:R,payloadBytes:z,maxSh:f,lodTree:i!==void 0,properties:Q})),O=new Uint8Array(8+we(j.byteLength)+8+z),K=new DataView(O.buffer);K.setUint32(0,Ge,!0),K.setUint32(4,j.byteLength,!0),O.set(j,8);let Y=8+we(j.byteLength);K.setUint32(Y,z,!0),Q.forEach(($,B)=>O.set(_[B],Y+8+$.offset)),x.push(O),g.push({offset:h,bytes:O.byteLength}),h+=O.byteLength}let M=f>0&&n==="s8"?{sh1Max:d[0]||1,sh2Max:d[1]||1,sh3Max:d[2]||1}:void 0,v=y.encode(JSON.stringify({version:1,type:"gsplat",count:r.count,maxSh:f,lodTree:i!==void 0,chunkSize:e,chunks:g,splatEncoding:M,shCodeCount:c?a.size:void 0})),S=new Uint8Array(8+we(v.byteLength)+h),I=new DataView(S.buffer);I.setUint32(0,yt,!0),I.setUint32(4,v.byteLength,!0),S.set(v,8);let k=8+we(v.byteLength);for(let U of x)S.set(U,k),k+=U.byteLength;return o?.(1,"encoding"),S}function Oe(r){return r.replace(/[?#].*$/,"").replace(/\\/+$/,"").split("/").pop()}var It=1,jr=65536,pt=1213744210,Qr=1129858130,ea=64*1024,be=r=>Math.ceil(r/16)*16;function Hr(r,e,t){let n=new TextEncoder().encode(JSON.stringify(e)),a=16+be(n.byteLength),o=a+be(t.length*4),s=o+t.reduce((u,f)=>u+be(f.byteLength),0),i=new Uint8Array(s),c=new DataView(i.buffer);c.setUint32(0,r,!0),c.setUint32(4,n.byteLength,!0),c.setUint32(8,t.length,!0),i.set(n,16);let l=o;return t.forEach((u,f)=>{c.setUint32(a+f*4,u.byteLength,!0),i.set(u,l),l+=be(u.byteLength)}),i}function qr(r,e){let t=new DataView(r.buffer,r.byteOffset,r.byteLength);if(r.byteLength<16||t.getUint32(0,!0)!==e)throw new Error("Not an RDX piece of the expected type");let n=t.getUint32(4,!0),a=t.getUint32(8,!0),o=JSON.parse(new TextDecoder().decode(r.subarray(16,16+n))),s=16+be(n),i=s+be(a*4),c=Array.from({length:a},(l,u)=>{let f=t.getUint32(s+u*4,!0),d=r.subarray(i,i+f);return i+=be(f),d});return{meta:o,payloads:c,byteLength:i}}async function _t(r,{chunkSize:e=jr,progress:t}={}){if(e<=0||e%ie.ROW_ELEMENTS!==0)throw new Error(`Chunk size ${e} is not a positive multiple of ${ie.ROW_ELEMENTS}`);let n=Object.entries(r.bundles).filter(([,i])=>i.def.serialize),a=Math.ceil(r.count/e),o=[];for(let i=0;i<a;i+=1){t?.(i/a,"encoding");let c=i*e,l=Math.min(e,r.count-c),u=[];for(let[,f]of n)for(let d of Object.values(f.channels)){let y=ce.info(d.format);u.push(await se.compressTransposed(d.data.subarray(c*y.components,(c+l)*y.components),y.bytes))}o.push(Hr(Qr,{start:c,count:l},u))}t?.(1,"encoding");let s={version:It,count:r.count,chunkSize:e,meta:r.meta,bundles:Object.fromEntries(n.map(([i,c])=>[i,{def:c.def,meta:c.meta}])),chunks:o.map(i=>i.byteLength)};return{header:Hr(pt,s,[]),chunks:o}}function $t(r,e){let t=r.search(/\\.rdx($|[?#])/);if(t<0)throw new Error(`${Oe(r)} does not end in .rdx`);return`${r.slice(0,t)}-${e}${r.slice(t)}`}async function ta(r,e,t={}){let{header:n,chunks:a}=await _t(r,t),o={[e]:n};return a.forEach((s,i)=>o[$t(e,i)]=s),o}async function ra(r,e={}){let{header:t,chunks:n}=await _t(r,e),a=new Uint8Array(t.byteLength+n.reduce((s,i)=>s+i.byteLength,0));a.set(t);let o=t.byteLength;for(let s of n)a.set(s,o),o+=s.byteLength;return a}function mt(r){let{meta:e,byteLength:t}=qr(r,pt),n=e;if(n.version!==It)throw new Error(`RDX version ${n.version} is not ${It}`);return{header:n,byteLength:t}}function Kr(r){let e=new Z({count:r.count,meta:r.meta});for(let[t,{def:n,meta:a}]of Object.entries(r.bundles))e.addBundle(t,te(n.channels,{packing:n.packing,serialize:n.serialize}),{meta:a});return e}async function ht(r,e,t){let{meta:n,payloads:a}=qr(e,Qr),{start:o,count:s}=n;t.ensureCapacity(o+s);let i=0;for(let[c,{def:l}]of Object.entries(r.bundles))for(let[u,f]of Object.entries(l.channels)){let d=ce.info(f),y=await se.decompressTransposed(a[i++],d.bytes);if(y.byteLength!==s*d.bytes)throw new Error(`Chunk at ${o}: ${c}.${u} holds ${y.byteLength} bytes, expected ${s*d.bytes}`);let p=t.bundles[c]?.channels[u];if(p?.format!==f)throw new Error(`Channel ${c}.${u} missing from the target or of another format`);p.data.set(new d.array(y.buffer,y.byteOffset,s*d.components),o*d.components)}t.count=Math.max(t.count,o+s)}async function na(r,{progress:e}={}){let{header:t,byteLength:n}=mt(r),a=Kr(t),o=n;for(let[s,i]of t.chunks.entries())e?.(s/t.chunks.length,"decoding"),await ht(t,r.subarray(o,o+i),a),o+=i;return e?.(1,"decoding"),a}async function Yr(r){let e=await r(0,ea);if(e.byteLength<16)throw new Error("Not an RDX file");let t=new DataView(e.buffer,e.byteOffset,e.byteLength).getUint32(4,!0),n=16+be(t);e.byteLength<n&&(e=await r(0,n));let{header:a,byteLength:o}=mt(e.subarray(0,n)),s=[],i=o;for(let c of a.chunks)s.push(i),i+=c;return{header:a,async readChunk(c,l){if(!(c>=0&&c<s.length))throw new Error(`No chunk ${c} (the file has ${s.length})`);await ht(a,await r(s[c],s[c]+a.chunks[c]),l)}}}async function Ft(r,e){let t=await fetch(r,e);if(!t.ok)throw new Error(`Failed to load ${Oe(r)}: ${t.status}`);return{status:t.status,bytes:new Uint8Array(await t.arrayBuffer())}}async function aa(r,{chunked:e=!1,init:t={}}={}){if(e){let{header:a}=mt((await Ft(r,t)).bytes);return{header:a,async readChunk(o,s){await ht(a,(await Ft($t(r,o),t)).bytes,s)}}}let n;return Yr(async(a,o)=>{if(!n){let s=new Headers(t.headers);s.set("Range",`bytes=${a}-${o-1}`);let{status:i,bytes:c}=await Ft(r,{...t,headers:s});if(i===206)return c;n=c}return n.subarray(a,o)})}var Fe=class{static CHUNK_SIZE=jr;static encode=ra;static decode=na;static encodeChunks=_t;static encodeFiles=ta;static chunkName=$t;static decodeHeader=mt;static makeData=Kr;static decodeChunk=ht;static open=Yr;static load=aa};var oa=ArrayBuffer,W=Uint8Array,bt=Uint16Array,sa=Int16Array;var gt=Int32Array,Nt=function(r,e,t){if(W.prototype.slice)return W.prototype.slice.call(r,e,t);(e==null||e<0)&&(e=0),(t==null||t>r.length)&&(t=r.length);var n=new W(t-e);return n.set(r.subarray(e,t)),n},Je=function(r,e,t,n){if(W.prototype.fill)return W.prototype.fill.call(r,e,t,n);for((t==null||t<0)&&(t=0),(n==null||n>r.length)&&(n=r.length);t<n;++t)r[t]=e;return r},ca=function(r,e,t,n){if(W.prototype.copyWithin)return W.prototype.copyWithin.call(r,e,t,n);for((t==null||t<0)&&(t=0),(n==null||n>r.length)&&(n=r.length);t<n;)r[e++]=r[t++]};var ia=["invalid zstd data","window size too large (>2046MB)","invalid block type","FSE accuracy too high","match distance too far back","unexpected EOF"],G=function(r,e,t){var n=new Error(e||ia[r]);if(n.code=r,Error.captureStackTrace&&Error.captureStackTrace(n,G),!t)throw n;return n},Zr=function(r,e,t){for(var n=0,a=0;n<t;++n)a|=r[e++]<<(n<<3);return a},la=function(r,e){return(r[e]|r[e+1]<<8|r[e+2]<<16|r[e+3]<<24)>>>0},fa=function(r,e){var t=r[0]|r[1]<<8|r[2]<<16;if(t==3126568&&r[3]==253){var n=r[4],a=n>>5&1,o=n>>2&1,s=n&3,i=n>>6;n&8&&G(0);var c=6-a,l=s==3?4:s,u=Zr(r,c,l);c+=l;var f=i?1<<i:a,d=Zr(r,c,f)+(i==1&&256),y=d;if(!a){var p=1<<10+(r[5]>>3);y=p+(p>>3)*(r[5]&7)}y>2145386496&&G(1);var m=new W((e==1?d||y:e?0:y)+12);return m[0]=1,m[4]=4,m[8]=8,{b:c+f,y:0,l:0,d:u,w:e&&e!=1?e:m.subarray(12),e:y,o:new gt(m.buffer,0,3),u:d,c:o,m:Math.min(131072,y)}}else if((t>>4|r[3]<<20)==25481893)return la(r,4)+8;G(0)},Ee=function(r){for(var e=0;1<<e<=r;++e);return e-1},et=function(r,e,t){var n=(e<<3)+4,a=(r[e]&15)+5;a>t&&G(3);for(var o=1<<a,s=o,i=-1,c=-1,l=-1,u=o,f=new oa(512+(o<<2)),d=new sa(f,0,256),y=new bt(f,0,256),p=new bt(f,512,o),m=512+(o<<1),x=new W(f,m,o),g=new W(f,m+o);i<255&&s>0;){var h=Ee(s+1),w=n>>3,M=(1<<h+1)-1,v=(r[w]|r[w+1]<<8|r[w+2]<<16)>>(n&7)&M,S=(1<<h)-1,I=M-s-1,k=v&S;if(k<I?(n+=h,v=k):(n+=h+1,v>S&&(v-=I)),d[++i]=--v,v==-1?(s+=v,x[--u]=i):s-=v,!v)do{var U=n>>3;c=(r[U]|r[U+1]<<8)>>(n&7)&3,n+=2,i+=c}while(c==3)}(i>255||s)&&G(0);for(var R=0,b=(o>>1)+(o>>3)+3,A=o-1,C=0;C<=i;++C){var L=d[C];if(L<1){y[C]=-L;continue}for(l=0;l<L;++l){x[R]=C;do R=R+b&A;while(R>=u)}}for(R&&G(0),l=0;l<o;++l){var D=y[x[l]]++,E=g[l]=a-Ee(D);p[l]=(D<<E)-o}return[n+7>>3,{b:a,s:x,n:g,t:p}]},ua=function(r,e){var t=0,n=-1,a=new W(292),o=r[e],s=a.subarray(0,256),i=a.subarray(256,268),c=new bt(a.buffer,268);if(o<128){var l=et(r,e+1,6),u=l[0],f=l[1];e+=o;var d=u<<3,y=r[e];y||G(0);for(var p=0,m=0,x=f.b,g=x,h=(++e<<3)-8+Ee(y);h-=x,!(h<d);){var w=h>>3;if(p+=(r[w]|r[w+1]<<8)>>(h&7)&(1<<x)-1,s[++n]=f.s[p],h-=g,h<d)break;w=h>>3,m+=(r[w]|r[w+1]<<8)>>(h&7)&(1<<g)-1,s[++n]=f.s[m],x=f.n[p],p=f.t[p],g=f.n[m],m=f.t[m]}++n>255&&G(0)}else{for(n=o-127;t<n;t+=2){var M=r[++e];s[t]=M>>4,s[t+1]=M&15}++e}var v=0;for(t=0;t<n;++t){var S=s[t];S>11&&G(0),v+=S&&1<<S-1}var I=Ee(v)+1,k=1<<I,U=k-v;for(U&U-1&&G(0),s[n++]=Ee(U)+1,t=0;t<n;++t){var S=s[t];++i[s[t]=S&&I+1-S]}var R=new W(k<<1),b=R.subarray(0,k),A=R.subarray(k);for(c[I]=0,t=I;t>0;--t){var C=c[t];Je(A,t,C,c[t-1]=C+i[t]*(1<<I-t))}for(c[0]!=k&&G(0),t=0;t<n;++t){var L=s[t];if(L){var D=c[L];Je(b,t,D,c[L]=D+(1<<I-L))}}return[e,{n:A,b:I,s:b}]},da=et(new W([81,16,99,140,49,198,24,99,12,33,196,24,99,102,102,134,70,146,4]),0,6)[1],ya=et(new W([33,20,196,24,99,140,33,132,16,66,8,33,132,16,66,8,33,68,68,68,68,68,68,68,68,36,9]),0,6)[1],pa=et(new W([32,132,16,66,102,70,68,68,68,68,36,73,2]),0,5)[1],Wr=function(r,e){for(var t=r.length,n=new gt(t),a=0;a<t;++a)n[a]=e,e+=1<<r[a];return n},Vt=new W(new gt([0,0,0,0,16843009,50528770,134678020,202050057,269422093]).buffer,0,36),ma=Wr(Vt,0),Ht=new W(new gt([0,0,0,0,0,0,0,0,16843009,50528770,117769220,185207048,252579084,16]).buffer,0,53),ha=Wr(Ht,3),Xe=function(r,e,t){var n=r.length,a=e.length,o=r[n-1],s=(1<<t.b)-1,i=-t.b;o||G(0);for(var c=0,l=t.b,u=(n<<3)-8+Ee(o)-l,f=-1;u>i&&f<a;){var d=u>>3,y=(r[d]|r[d+1]<<8|r[d+2]<<16)>>(u&7);c=(c<<l|y)&s,e[++f]=t.s[c],u-=l=t.n[c]}(u!=i||f+1!=a)&&G(0)},ba=function(r,e,t){var n=6,a=e.length,o=a+3>>2,s=o<<1,i=o+s;Xe(r.subarray(n,n+=r[0]|r[1]<<8),e.subarray(0,o),t),Xe(r.subarray(n,n+=r[2]|r[3]<<8),e.subarray(o,s),t),Xe(r.subarray(n,n+=r[4]|r[5]<<8),e.subarray(s,i),t),Xe(r.subarray(n),e.subarray(i),t)},ga=function(r,e,t){var n,a=e.b,o=r[a],s=o>>1&3;e.l=o&1;var i=o>>3|r[a+1]<<5|r[a+2]<<13,c=(a+=3)+i;if(s==1)return a>=r.length?void 0:(e.b=a+1,t?(Je(t,r[a],e.y,e.y+=i),t):Je(new W(i),r[a]));if(!(c>r.length)){if(s==0)return e.b=c,t?(t.set(r.subarray(a,c),e.y),e.y+=i,t):Nt(r,a,c);if(s==2){var l=r[a],u=l&3,f=l>>2&3,d=l>>4,y=0,p=0;u<2?f&1?d|=r[++a]<<4|(f&2&&r[++a]<<12):d=l>>3:(p=f,f<2?(d|=(r[++a]&63)<<4,y=r[a]>>6|r[++a]<<2):f==2?(d|=r[++a]<<4|(r[++a]&3)<<12,y=r[a]>>2|r[++a]<<6):(d|=r[++a]<<4|(r[++a]&63)<<12,y=r[a]>>6|r[++a]<<2|r[++a]<<10)),++a;var m=t?t.subarray(e.y,e.y+e.m):new W(e.m),x=m.length-d;if(u==0)m.set(r.subarray(a,a+=d),x);else if(u==1)Je(m,r[a++],x);else{var g=e.h;if(u==2){var h=ua(r,a);y+=a-(a=h[0]),e.h=g=h[1]}else g||G(0);(p?ba:Xe)(r.subarray(a,a+=y),m.subarray(x),g)}var w=r[a++];if(w){w==255?w=(r[a++]|r[a++]<<8)+32512:w>127&&(w=w-128<<8|r[a++]);var M=r[a++];M&3&&G(0);for(var v=[ya,pa,da],S=2;S>-1;--S){var I=M>>(S<<1)+2&3;if(I==1){var k=new W([0,0,r[a++]]);v[S]={s:k.subarray(2,3),n:k.subarray(0,1),t:new bt(k.buffer,0,1),b:0}}else I==2?(n=et(r,a,9-(S&1)),a=n[0],v[S]=n[1]):I==3&&(e.t||G(0),v[S]=e.t[S])}var U=e.t=v,R=U[0],b=U[1],A=U[2],C=r[c-1];C||G(0);var L=(c<<3)-8+Ee(C)-A.b,D=L>>3,E=0,_=(r[D]|r[D+1]<<8)>>(L&7)&(1<<A.b)-1;D=(L-=b.b)>>3;var Q=(r[D]|r[D+1]<<8)>>(L&7)&(1<<b.b)-1;D=(L-=R.b)>>3;var z=(r[D]|r[D+1]<<8)>>(L&7)&(1<<R.b)-1;for(++w;--w;){var j=A.s[_],O=A.n[_],K=R.s[z],Y=R.n[z],$=b.s[Q],B=b.n[Q];D=(L-=$)>>3;var q=1<<$,F=q+((r[D]|r[D+1]<<8|r[D+2]<<16|r[D+3]<<24)>>>(L&7)&q-1);D=(L-=Ht[K])>>3;var ee=ha[K]+((r[D]|r[D+1]<<8|r[D+2]<<16)>>(L&7)&(1<<Ht[K])-1);D=(L-=Vt[j])>>3;var ne=ma[j]+((r[D]|r[D+1]<<8|r[D+2]<<16)>>(L&7)&(1<<Vt[j])-1);if(D=(L-=O)>>3,_=A.t[_]+((r[D]|r[D+1]<<8)>>(L&7)&(1<<O)-1),D=(L-=Y)>>3,z=R.t[z]+((r[D]|r[D+1]<<8)>>(L&7)&(1<<Y)-1),D=(L-=B)>>3,Q=b.t[Q]+((r[D]|r[D+1]<<8)>>(L&7)&(1<<B)-1),F>3)e.o[2]=e.o[1],e.o[1]=e.o[0],e.o[0]=F-=3;else{var V=F-(ne!=0);V?(F=V==3?e.o[0]-1:e.o[V],V>1&&(e.o[2]=e.o[1]),e.o[1]=e.o[0],e.o[0]=F):F=e.o[0]}for(var S=0;S<ne;++S)m[E+S]=m[x+S];E+=ne,x+=ne;var H=E-F;if(H<0){var re=-H,un=e.e+H;re>ee&&(re=ee);for(var S=0;S<re;++S)m[E+S]=e.w[un+S];E+=re,ee-=re,H=0}for(var S=0;S<ee;++S)m[E+S]=m[H+S];E+=ee}if(E!=x)for(;x<m.length;)m[E++]=m[x++];else E=m.length;t?e.y+=E:m=Nt(m,0,E)}else if(t){if(e.y+=d,x)for(var S=0;S<d;++S)m[S]=m[x+S]}else x&&(m=Nt(m,x));return e.b=c,m}G(2)}},xa=function(r,e){if(r.length==1)return r[0];for(var t=new W(e),n=0,a=0;n<r.length;++n){var o=r[n];t.set(o,a),a+=o.length}return t};function Gr(r,e){for(var t=[],n=+!e,a=0,o=0;r.length;){var s=fa(r,n||e);if(typeof s=="object"){for(n?(e=null,s.w.length==s.u&&(t.push(e=s.w),o+=s.u)):(t.push(e),s.e=0);!s.l;){var i=ga(r,s,e);i||G(5),e?s.e=s.y:(t.push(i),o+=i.length,ca(s.w,0,i.length),s.w.set(i,s.w.length-i.length))}a=s.b+s.c*4}else a=s;r=r.subarray(a)}return xa(t,o)}var Aa=12,jt;function Xr(){if(jt===void 0){let e=globalThis.process?.getBuiltinModule?.("node:zlib");jt=e?.zstdCompressSync&&e.zstdDecompressSync?e:null}return jt}var xt={};function Jr(r){if(xt[r]===void 0)try{r==="compress"?new CompressionStream("zstd"):new DecompressionStream("zstd"),xt[r]=!0}catch{xt[r]=!1}return xt[r]}function en(r){return r.byteOffset===0&&r.byteLength===r.buffer.byteLength&&r.buffer instanceof ArrayBuffer?new Uint8Array(r.buffer):new Uint8Array(r)}var Ie=class{static async decompress(e,t,{native:n=!0}={}){let a=n?Xr():null,o;try{o=a?a.zstdDecompressSync(e):n&&Jr("decompress")?await xe(new Uint8Array(e),new DecompressionStream("zstd")):Gr(e)}catch(s){throw new Error(`Invalid zstd stream: ${s instanceof Error?s.message:String(s)}`,{cause:s})}if(o.byteLength!==t)throw new Error(`zstd stream decoded to ${o.byteLength} bytes, not ${t}`);return en(o)}static async compress(e,{native:t=!0,level:n=Aa}={}){let a=t?Xr():null;return a?en(a.zstdCompressSync(e,{params:{[a.constants.ZSTD_c_compressionLevel]:n}})):t&&Jr("compress")?xe(new Uint8Array(e),new CompressionStream("zstd")):Ca(e)}},tt=1<<17,At=11,Ue=6,Sa=64,rt=class{bytes;pos;acc=0;n=0;constructor(e,t=0){this.bytes=e,this.pos=t}add(e,t){for(this.acc|=e<<this.n,this.n+=t;this.n>=8;)this.bytes[this.pos++]=this.acc&255,this.acc>>>=8,this.n-=8}flush(){return this.n>0&&(this.bytes[this.pos++]=this.acc&255),this.acc=0,this.n=0,this.pos}close(){return this.add(1,1),this.flush()}};function wa(r,e){e.fill(0);let t=[];for(let p=0;p<256;p+=1)r[p]>0&&t.push(p);t.sort((p,m)=>r[p]-r[m]||p-m);let n=t.length,a=new Float64Array(2*n-1),o=new Int32Array(2*n-1),s=new Uint8Array(2*n-1);for(let p=0;p<n;p+=1)a[p]=r[t[p]];let i=0,c=n,l=p=>i<n&&(c>=p||a[i]<=a[c])?i++:c++;for(let p=n;p<2*n-1;p+=1){let m=l(p),x=l(p);a[p]=a[m]+a[x],o[m]=p,o[x]=p}let u=new Uint32Array(257),f=0;for(let p=2*n-3;p>=0;p-=1)s[p]=s[o[p]]+1,p<n&&(u[s[p]]+=1,f=Math.max(f,s[p]));for(let p=f;p>At;p-=1)for(;u[p]>0;){let m=p-2;for(;u[m]===0;)m-=1;u[p]-=2,u[p-1]+=1,u[m+1]+=2,u[m]-=1}let d=n-1,y=0;for(let p=1;p<=Math.min(f,At);p+=1)for(let m=0;m<u[p];m+=1)e[t[d--]]=p,y=p;return y}function Ea(r,e,t){let n=0;for(let a=e;a>=1;a-=1){let o=1<<e-a;for(let s=0;s<256;s+=1)r[s]===a&&(t[s]=n>>e-a,n+=o)}}var Ua=r=>31-Math.clz32(r);function va(r,e,t,n){let a=1<<Ue,o=new Uint32Array(At+1);for(let b=0;b<e;b+=1)o[r[b]]+=1;let s=0,i=0;for(let b=0;b<=At;b+=1)o[b]>0&&(s=b,i+=1);if(i<2||e<=2)return;let c=new Int32Array(s+1),l=0;for(let b=0;b<=s;b+=1)o[b]>0&&(c[b]=Math.max(1,Math.floor(o[b]*a/e)),l+=c[b]);for(;l!==a;){let b=-1;for(let A=0;A<=s;A+=1)(l>a?c[A]>1&&(b<0||c[A]>c[b]):o[A]>0&&(b<0||o[A]>o[b]))&&(b=A);c[b]+=l>a?-1:1,l+=l>a?-1:1}let u=new Uint8Array(256),f=new rt(u);f.add(Ue-5,4);let d=a+1,y=a,p=Ue+1,m=!1;for(let b=0;b<=s&&d>1;){if(m){let L=b;for(;c[b]===0;)b+=1;for(;b>=L+3;)L+=3,f.add(3,2);f.add(b-L,2)}let A=c[b++],C=2*y-1-d;for(d-=A,A+=1,A>=y&&(A+=C),f.add(A,A<C?p-1:p),m=A===1;d<y;)p-=1,y>>=1}let x=f.flush(),g=new Uint8Array(a),h=0;for(let b=0;b<=s;b+=1)for(let A=0;A<c[b];A+=1)g[h]=b,h=h+(a>>1)+(a>>3)+3&a-1;let w=new Int32Array(s+2);for(let b=0;b<=s;b+=1)w[b+1]=w[b]+c[b];let M=new Uint16Array(a);for(let b=0;b<a;b+=1)M[w[g[b]]++]=a+b;let v=new Int32Array(s+1),S=new Int32Array(s+1),I=0;for(let b=0;b<=s;b+=1)if(c[b]===1)v[b]=(Ue<<16)-a,S[b]=I-1,I+=1;else if(c[b]>1){let A=Ue-Ua(c[b]-1);v[b]=(A<<16)-(c[b]<<A),S[b]=I-c[b],I+=c[b]}let k=new rt(u,x),U=[0,0],R=[!1,!1];for(let b=e-1;b>=0;b-=1){let A=r[b],C=b&1;if(R[C]){let L=U[C],D=L+v[A]>>16;k.add(L&(1<<D)-1,D),U[C]=M[(L>>D)+S[A]]}else{let L=v[A]+32768>>16,D=(L<<16)-v[A];U[C]=M[(D>>L)+S[A]],R[C]=!0}}if(k.add(U[1]&a-1,Ue),k.add(U[0]&a-1,Ue),x=k.close(),!(x>127))return t.set(u.subarray(0,x),n),x}function Ma(r,e,t,n){let a=255;for(;r[a]===0;)a-=1;let o=new Uint8Array(256);for(let l=0;l<a;l+=1)o[l]=r[l]?e+1-r[l]:0;let s=new Uint8Array(128),i=va(o,a,s,0),c=a<=128?1+(a+1>>1):1/0;if(i!==void 0&&i+1<c)return t[n]=i,t.set(s.subarray(0,i),n+1),i+1;if(c!==1/0){t[n]=127+a;for(let l=0;l<a;l+=2)t[n+1+(l>>1)]=o[l]<<4|(l+1<a?o[l+1]:0);return c}}function ue(r,e,t,n){for(let a=0;a<n;a+=1)r[e+a]=t%256,t=Math.floor(t/256)}function Ca(r){let e=Math.max(1,Math.ceil(r.byteLength/tt)),t=new Uint8Array(14+r.byteLength+e*3);ue(t,0,4247762216,4);let n=r.byteLength>=2**32;t[4]=(n?3:2)<<6,t[5]=56,ue(t,6,r.byteLength,n?8:4);let a=n?14:10,o=new Uint32Array(256),s=new Uint8Array(256),i=new Uint16Array(256),c=new Uint8Array(256),l=new Uint16Array(256),u=!1,f=new Uint8Array(2*tt);for(let d=0;d<e;d+=1){let y=d*tt,p=Math.min(tt,r.byteLength-y),m=d===e-1?1:0,x=r.subarray(y,y+p);o.fill(0);for(let w=0;w<p;w+=1)o[x[w]]+=1;if(p>0&&o[x[0]]===p){ue(t,a,m|2|p<<3,3),t[a+3]=x[0],a+=4;continue}let[g,h]=p>=Sa?La(x,o,s,i,c,l,u,f):[0,!1];g>0&&g<p?(ue(t,a,m|4|g<<3,3),t.set(f.subarray(0,g),a+3),a+=3+g,h&&(c.set(s),l.set(i)),u=!0):(ue(t,a,m|p<<3,3),t.set(x,a+3),a+=3+p)}return t.slice(0,a)}function La(r,e,t,n,a,o,s,i){let c=r.byteLength,l=wa(e,t),u=new Uint8Array(256),f=Ma(t,l,u,0),d=0,y=s?0:1/0;for(let C=0;C<256;C+=1)e[C]>0&&(d+=e[C]*t[C],y+=a[C]>0?e[C]*a[C]:1/0);let p=f===void 0?1/0:d+f*8;if(p===1/0&&y===1/0)return[0,!1];let m=y<=p;m||Ea(t,l,n);let x=m?a:t,g=m?o:n,h=5,w=h;m||(i.set(u.subarray(0,f),w),w+=f);let M=w;w+=6;let v=Math.ceil(c/4),S=[0,0,0];for(let C=0;C<4;C+=1){let L=Math.min(c,C*v),D=Math.min(c,L+v),E=new rt(i,w);for(let Q=D-1;Q>=L;Q-=1){let z=r[Q];E.add(g[z],x[z])}let _=E.close();if(C<3&&(S[C]=_-w),w=_,w>tt)return[0,!1]}ue(i,M,S[0],2),ue(i,M+2,S[1],2),ue(i,M+4,S[2],2);let I=w-h,k=Math.max(c,I)<=1023?1:Math.max(c,I)<=16383?2:3,U=k+2,b=(m?3:2)+(k<<2)+c*16+I*2**(k===1?14:k===2?18:22),A=h-U;return ue(i,A,b,U),i[w]=0,w+=1,i.copyWithin(0,A,w),[w-A,!m]}var _e=1347635022,Ba=4,Qt=4,nn=1,qt=2,an=2914910210,on=2914910211,sn=pe/.15,nt={0:0,1:3,2:8,3:15,4:24},fe=(r,e)=>(r[e]|r[e+1]<<8|r[e+2]<<16|r[e+3]<<24)>>>0;function cn(r){let e=[],t=0;for(;t+8<=r.byteLength;){let n=fe(r,t),a=fe(r,t+4);if(t+8+a>r.byteLength)throw new Error(`SPZ extension record 0x${n.toString(16)} runs past its end`);e.push({type:n,data:r.subarray(t+8,t+8+a)}),t+=8+a}return e}function ln(r,e,t){if(r<1||r>t||!(e in nt))throw new Error(`Unsupported SPZ version ${r} or SH degree ${e}`)}async function za(r,e){let t=await r.read(16);if(fe(t,0)!==_e)throw new Error("Invalid SPZ file");let n=fe(t,4),a=fe(t,8),[o,s,i]=[t[12],t[13],t[14]];ln(n,o,Ba);let c=a*nt[o]*3,l={container:"gzip",version:n,count:a,shDegree:o,fractionalBits:s,flags:i,centers:await r.read(a*(n===1?6:9)),alphas:await r.read(a),colors:await r.read(a*3),scales:await r.read(a*3),rotations:await r.read(a*(n>=3?4:3)),extensions:[]};e&&c>0?l.sh=await r.read(c):await r.skip(c);let u=await r.rest();return i&qt&&(l.extensions=cn(u)),l}async function Da(r,e){let t=await r.read(32),n=fe(t,4),a=fe(t,8),[o,s,i,c]=[t[12],t[13],t[14],t[15]],l=fe(t,16);if(n!==Qt)throw new Error(`Unsupported SPZ version ${n} in the NGSP container`);if(ln(n,o,Qt),a>2147483647)throw new Error(`Invalid SPZ point count ${a}`);if(l<32)throw new Error("SPZ 4 table of contents inside the header");let u=await r.read(l-32),f=[9,1,3,3,4,nt[o]*3].map(h=>a*h),d=f.flatMap((h,w)=>h>0?[w]:[]);if(c!==d.length)throw new Error(`SPZ 4 file with ${c} streams, ${d.length} expected`);let y=await r.read(c*16),p=[],m=l+y.byteLength;for(let h=0;h<c;h+=1){let[w,M,v,S]=[0,4,8,12].map(I=>fe(y,h*16+I));if(M>=1<<21||S!==0||v!==f[d[h]])throw new Error(`SPZ 4 stream ${h} sizes don\'t match its header`);p.push(M*2**32+w),m+=p[h]}if(a*9>m*1024)throw new Error(`Invalid SPZ point count ${a} for ${m} bytes`);let x=f.map(()=>new Uint8Array(0)),g=!0;for(let h=0;h<c;h+=1){if(d[h]===5&&!e){r.cancel(),g=!1;break}x[d[h]]=await Ie.decompress(await r.read(p[h]),f[d[h]])}if(g&&!await r.atEnd())throw new Error("SPZ 4 file has bytes after its last stream");return{container:"ngsp",version:n,count:a,shDegree:o,fractionalBits:s,flags:i,centers:x[0],alphas:x[1],colors:x[2],scales:x[3],rotations:x[4],sh:e&&x[5].byteLength>0?x[5]:void 0,extensions:i&qt?cn(u):[]}}async function fn(r,{sh:e=!0}={}){let t=new ze(r,"SPZ file"),n=await t.peek(4);if(n.byteLength===4&&fe(n,0)===_e)return Da(t,e);if(n[0]!==31||n[1]!==139)throw t.cancel(),new Error("Invalid SPZ file");return za(new ze(t.stream().pipeThrough(new DecompressionStream("gzip")),"SPZ file"),e)}async function ka(r,{progress:e,sh:t,coordinateSystem:n,...a}={}){let o=await fn(r,{sh:t!==!1}),{version:s,count:i,shDegree:c}=o,l={format:"spz",version:s,container:o.container,flags:o.flags,antialiased:(o.flags&nn)!==0},u="RUB",f=[];for(let{type:E,data:_}of o.extensions){let Q=new DataView(_.buffer,_.byteOffset,_.byteLength);if(E===an&&_.byteLength>=12)l.safeOrbitCamera={elevationMin:Q.getFloat32(0,!0),elevationMax:Q.getFloat32(4,!0),radiusMin:Q.getFloat32(8,!0)};else if(E===on&&_.byteLength>=4){let z=Q.getUint32(0,!0);if(z>ye.SYSTEMS.length)throw new Error(`Unknown SPZ coordinate system ${z}`);u=z===0?"RUB":ye.SYSTEMS[z-1]}else f.push(E)}f.length>0&&(l.skippedExtensions=f),l.coordinateSystem=n??u;let d=n&&n!==u?ye.converter(u,n):void 0,y=new Z({count:i,meta:l}),p=N.encoder(N.add(y,a)),m=P.prepare(y,c,t),x=nt[c]*3,g=new Float32Array(P.VALUES),{centers:h,alphas:w,colors:M,scales:v,rotations:S,sh:I}=o,k=new DataView(h.buffer,h.byteOffset,h.byteLength),U=new DataView(S.buffer,S.byteOffset,S.byteLength),R=1/(1<<o.fractionalBits),b=E=>(h[E]|h[E+1]<<8|h[E+2]<<16)<<8>>8,A=N.makeExtSplat(),C=E=>(E/255-.5)*sn+.5,L=E=>Math.exp(E/16-10),D=ae(e,i,"decoding");for(let E=0;E<i;E+=1){if(D(E),s===1?(A.center.x=T.decodeHalf(k.getUint16(E*6,!0)),A.center.y=T.decodeHalf(k.getUint16(E*6+2,!0)),A.center.z=T.decodeHalf(k.getUint16(E*6+4,!0))):(A.center.x=b(E*9)*R,A.center.y=b(E*9+3)*R,A.center.z=b(E*9+6)*R),A.opacity=w[E]/255,A.rgb.r=C(M[E*3]),A.rgb.g=C(M[E*3+1]),A.rgb.b=C(M[E*3+2]),A.scales.x=L(v[E*3]),A.scales.y=L(v[E*3+1]),A.scales.z=L(v[E*3+2]),s>=3)Ta(U.getUint32(E*4,!0),A.quaternion);else{let _=S[E*3]/127.5-1,Q=S[E*3+1]/127.5-1,z=S[E*3+2]/127.5-1;A.quaternion.x=_,A.quaternion.y=Q,A.quaternion.z=z,A.quaternion.w=Math.sqrt(Math.max(0,1-_*_-Q*Q-z*z))}if(p(E,d?d.splat(A):A),m&&I){for(let _=0;_<x;_+=1)g[_]=(I[E*x+_]-128)/128;m(E,d?d.sh(g,c):g)}}return{splats:y}}function tn(r,e){let t=new Uint8Array(8+e.byteLength),n=new DataView(t.buffer);return n.setUint32(0,r,!0),n.setUint32(4,e.byteLength,!0),t.set(e,8),t}var rn=r=>{let e=new Uint8Array(r.reduce((n,a)=>n+a.byteLength,0)),t=0;for(let n of r)e.set(n,t),t+=n.byteLength;return e};async function Ra(r,{version:e=3,fractionalBits:t=12,antialiased:n=!0,sh:a=!0,coordinateSystem:o,zstdLevel:s,progress:i}={}){if(e!==2&&e!==3&&e!==4)throw new Error(`SPZ version ${String(e)} cannot be written (2, 3 or 4)`);let c=N.decoder(N.get(r).bundle),l=a?P.find(r.bundles):void 0,u=l&&P.decoder(r,l),f=l?nt[l.degree]*3:0,d=new Float32Array(P.VALUES),y=r.count,p=e===2?3:4,m=16+y*9,x=m+y,g=x+y*3,h=g+y*3,w=h+y*p,M=w+y*f,v=new Uint8Array(M),S=new DataView(v.buffer),I=n?nn:0;S.setUint32(0,_e,!0),S.setUint32(4,e,!0),S.setUint32(8,y,!0),S.setUint8(12,l?.degree??0),S.setUint8(13,t),S.setUint8(14,I);let k=1<<t,U=B=>Math.round(Math.max(0,Math.min(255,B))),R=B=>U(((B-.5)/sn+.5)*255),b=B=>U((Math.log(Math.max(B,Number.MIN_VALUE))+10)*16),A=(B,q)=>{let F=Math.max(-8388607,Math.min(8388607,Math.round(q*k)));v[B]=F&255,v[B+1]=F>>8&255,v[B+2]=F>>16&255},C=N.makeExtSplat(),L={x:0,y:0,z:0,w:1},D=ae(Ne(i,0,.8),y,"encoding");for(let B=0;B<y;B+=1){if(D(B),c(B,C),A(16+B*9,C.center.x),A(16+B*9+3,C.center.y),A(16+B*9+6,C.center.z),v[x+B*3]=R(C.rgb.r),v[x+B*3+1]=R(C.rgb.g),v[x+B*3+2]=R(C.rgb.b),v[g+B*3]=b(C.scales.x),v[g+B*3+1]=b(C.scales.y),v[g+B*3+2]=b(C.scales.z),v[m+B]=U(C.opacity*255),e===2){J.normalizeQuat(C.quaternion,L);let q=L.w<0?-1:1;v[h+B*3]=U((L.x*q+1)*127.5),v[h+B*3+1]=U((L.y*q+1)*127.5),v[h+B*3+2]=U((L.z*q+1)*127.5)}else S.setUint32(h+B*4,Pa(C.quaternion),!0);if(u){u(B,d);for(let q=0;q<f;q+=1)v[w+B*f+q]=U(d[q]*128+128)}}if(i?.(.8,"compressing"),e<4){let B=await se.gzip(v);return i?.(1,"compressing"),B}let E=[],_=r.meta.safeOrbitCamera;_&&E.push(tn(an,new Uint8Array(Float32Array.of(_.elevationMin,_.elevationMax,_.radiusMin).buffer)));let Q=o??r.meta.coordinateSystem;if(Q&&Q!=="RUB"){let B=ye.SYSTEMS.indexOf(Q)+1;if(B===0)throw new Error(`Unknown coordinate system ${Q}`);E.push(tn(on,new Uint8Array(Uint32Array.of(B).buffer)))}let z=[],j=[],O=[16,m,x,g,h,w,M];for(let B=0;B<6;B+=1)O[B+1]>O[B]&&(z.push(await Ie.compress(v.subarray(O[B],O[B+1]),{level:s})),j.push(O[B+1]-O[B]));let K=rn(E),Y=new Uint8Array(32+K.byteLength+z.length*16),$=new DataView(Y.buffer);$.setUint32(0,_e,!0),$.setUint32(4,Qt,!0),$.setUint32(8,y,!0),Y[12]=l?.degree??0,Y[13]=t,Y[14]=I|(E.length>0?qt:0),Y[15]=z.length,$.setUint32(16,32+K.byteLength,!0),Y.set(K,32);for(let B=0;B<z.length;B+=1){let q=32+K.byteLength+B*16;$.setUint32(q,z[B].byteLength%2**32,!0),$.setUint32(q+4,Math.floor(z[B].byteLength/2**32),!0),$.setUint32(q+8,j[B],!0)}return i?.(1,"compressing"),rn([Y,...z])}var $e=class{static read=ka;static write=Ra;static unpack=fn};function Pa(r){let e=J.normalizeQuat(r,{x:0,y:0,z:0,w:1}),t=[e.x,e.y,e.z,e.w],n=0;for(let s=1;s<4;s+=1)Math.abs(t[s])>Math.abs(t[n])&&(n=s);let a=t[n]<0?1:0,o=n;for(let s=0;s<4;s+=1)if(s!==n){let i=(t[s]<0?1:0)^a,c=Math.max(0,Math.min(511,Math.round(511*Math.abs(t[s])/Math.SQRT1_2)));o=o<<10|i<<9|c}return o>>>0}function Ta(r,e){let t=r>>>30,n=[0,0,0,0],a=r,o=0;for(let s=3;s>=0;s-=1)if(s!==t){let i=Math.SQRT1_2*((a&511)/511)*(a>>>9&1?-1:1);a>>>=10,n[s]=i,o+=i*i}n[t]=Math.sqrt(Math.max(1-o,0)),[e.x,e.y,e.z,e.w]=n}var ve=class r{static detectFormat(e,t=""){let n=e.byteLength>=4?new DataView(e.buffer,e.byteOffset,e.byteLength).getUint32(0,!0):0;if(n===pt)return"rdx";if(n===yt||n===Ge)return"rad";if(e[0]===112&&e[1]===108&&e[2]===121)return"ply";let a=t.toLowerCase().replace(/[?#].*$/,"").split(".").pop();if(e[0]===31&&e[1]===139||n===_e||a==="spz")return"spz";throw new Error(`Unknown splat file format${t?`: ${t}`:""}`)}static async decode(e,{name:t="",progress:n,layout:a="extSplats",encoding:o,sh:s,coordinateSystem:i}={}){let c={progress:n,layout:a,encoding:o,sh:s,coordinateSystem:i};switch(r.detectFormat(e,t)){case"rdx":return{splats:r.withSh(N.convert(await Fe.decode(e,{progress:n}),{layout:a,encoding:o}),s)};case"rad":return Te.read(e,c);case"ply":case"compressed-ply":return me.read(e,c);case"spz":return $e.read(e,c)}}static withSh(e,t){let n=e,a=P.find(n.bundles);return t===void 0||!a?e:t===!1?(n.removeBundle(a.name),n.meta.ignoredShDegree=a.degree,e):P.convert(n,t)}static async encode(e,t,n={}){switch(n.shPalette&&t!=="rad"&&n.sh!==!1&&(e=n.shPalette.expanded(e)),t){case"ply":return me.write(e,n);case"compressed-ply":return We.write(e,n);case"spz":return $e.write(e,n);case"rad":return Te.write(e,n);case"rdx":return Fe.encode(e,n)}}static async fetch(e,{init:t,progress:n,...a}={}){let o=await fetch(e,t);if(!o.ok)throw new Error(`Failed to load ${Oe(e)}: ${o.status}`);let s=await Yt(o,Ne(n,0,.4));return r.decode(s,{...a,name:Oe(e),progress:Ne(n,.4,1)})}};var Oa={async loadSplats({url:r,bytes:e,name:t,layout:n,encoding:a,sh:o,coordinateSystem:s,palette:i=!0,request:c},{progress:l,signal:u}){let f={progress:l,layout:n,encoding:a,sh:o,coordinateSystem:s},{splats:d,shPalette:y}=e?await ve.decode(e,{...f,name:t}):await ve.fetch(r,{...f,init:{...c,signal:u}});return y&&!i?{splats:y.expanded(d).toTransferable()}:{splats:d.toTransferable(),shPalette:y?.data.toTransferable()}},async writeSplats({data:r,shPalette:e,format:t,options:n},{progress:a}){let o=Z.fromTransferable(r),s=e&&new ge(Z.fromTransferable(e)),i=()=>({data:o.toTransferable(),shPalette:s?.data.toTransferable()});try{return{bytes:await ve.encode(o,t,{...n,shPalette:s,progress:a}),error:void 0,...i()}}catch(c){return{bytes:void 0,error:c instanceof Error?c.message:String(c),...i()}}},sortKeys({keys:r,count:e,bits:t,ordering:n}){return{...Ae.sort({keys:r,count:e,bits:t,ordering:n}),keys:r}}};function Fa(r){let e=0,t,n=0;return(a,o)=>{n=Math.max(n,a);let s=performance.now();(s-e>=50||o!==t||n>=1)&&(e=s,t=o,self.postMessage({id:r,progress:[n,o]}))}}function Ia(){let r=new Map;self.onmessage=async e=>{let{id:t,name:n,args:a,cancel:o}=e.data;if(o){r.get(t)?.abort();return}let s=new AbortController;r.set(t,s);let i=Fa(t),c=(l,u)=>{s.signal.throwIfAborted(),i(l,u)};try{let l=Oa[n];if(!l)throw new Error(`Unknown worker call ${n}`);let u=await l(a,{progress:c,signal:s.signal});self.postMessage({id:t,result:u},{transfer:Z.transferables(u)})}catch(l){self.postMessage({id:t,error:l instanceof Error?l.message:String(l)})}finally{r.delete(t)}}}export{Z as ArrayData,ce as ArrayFormats,ye as Axes,ze as ByteReader,We as CompressedPlyFile,se as Compression,T as Encoding,me as PlyFile,Te as RadFile,Fe as RdxFile,P as Sh,ge as ShPalette,Ae as SortKeys,ve as SplatFiles,J as SplatMath,N as Splats,$e as SpzFile,ie as TextureLayout,Ie as Zstd,ct as decodeShScale,te as defineBundle,ur as encodeShScale,Ia as serveWorker};\n/*!\n * The FSE encoder below translates Zstandard\'s fse_compress.c and fse.h\n * (https://github.com/facebook/zstd), used under its BSD license:\n *\n * BSD License\n *\n * For Zstandard software\n *\n * Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.\n *\n * Redistribution and use in source and binary forms, with or without modification,\n * are permitted provided that the following conditions are met:\n *\n *  * Redistributions of source code must retain the above copyright notice, this\n *    list of conditions and the following disclaimer.\n *\n *  * Redistributions in binary form must reproduce the above copyright notice,\n *    this list of conditions and the following disclaimer in the documentation\n *    and/or other materials provided with the distribution.\n *\n *  * Neither the name Facebook, nor Meta, nor the names of its contributors may\n *    be used to endorse or promote products derived from this software without\n *    specific prior written permission.\n *\n * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND\n * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED\n * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE\n * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR\n * ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES\n * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;\n * LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON\n * ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT\n * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS\n * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.\n */\n';

// src/worker/WorkerPool.ts
var coreUrl;
var shimUrl;
var blobUrl = (code) => URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
var nextId = 1;
var PooledWorker = class {
  worker = new Worker(
    shimUrl ??= blobUrl(
      `import { serveWorker } from ${JSON.stringify(WorkerPool.coreUrl)}; serveWorker();`
    ),
    { type: "module" }
  );
  // Set once the worker failed or was terminated
  dead;
  pending = /* @__PURE__ */ new Map();
  constructor(onDeath) {
    this.worker.onmessage = (event) => {
      const { id, result, error, progress } = event.data;
      const entry = this.pending.get(id);
      if (progress) {
        entry?.onProgress?.(progress[0], progress[1]);
        return;
      }
      this.pending.delete(id);
      if (error !== void 0) {
        entry?.reject(new Error(error));
      } else {
        entry?.resolve(result);
      }
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.terminate(
        new Error(`Worker failed: ${event.message || "uncaught error"}`)
      );
      onDeath(this);
    };
    this.worker.onmessageerror = () => {
      this.terminate(new Error("Worker message could not be deserialized"));
      onDeath(this);
    };
  }
  call(name, args, { onProgress, signal } = {}) {
    if (this.dead) {
      return Promise.reject(this.dead);
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    const id = nextId++;
    return new Promise((resolve2, reject) => {
      const abort = () => {
        this.pending.delete(id);
        this.worker.postMessage({ id, cancel: true });
        reject(signal.reason);
      };
      const settle = (finish) => (value) => {
        signal?.removeEventListener("abort", abort);
        finish(value);
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: settle(resolve2),
        reject: settle(reject),
        onProgress
      });
      this.worker.postMessage(
        { id, name, args },
        { transfer: ArrayData.transferables(args) }
      );
    });
  }
  terminate(reason = new Error("Worker terminated")) {
    this.dead ??= reason;
    this.worker.terminate();
    this.pending.forEach(({ reject }) => reject(reason));
    this.pending.clear();
  }
};
var WorkerLease = class {
  worker;
  pool;
  /** Leases a worker, made by WorkerPool.acquire. */
  constructor(worker, pool) {
    this.worker = worker;
    this.pool = pool;
  }
  /**
   * Runs a handler on the leased worker. It throws after release.
   *
   * @param args The handler's argument. Its arrays are transferred.
   */
  call(name, args, options) {
    if (!this.worker) {
      throw new Error("WorkerLease already released");
    }
    return this.worker.call(name, args, options);
  }
  release() {
    if (this.worker) {
      this.pool.give(this.worker);
      this.worker = void 0;
    }
  }
};
var WorkerPool = class _WorkerPool {
  /**
   * The most workers the pool makes.
   *
   * @default 4
   */
  size;
  static shared;
  workers = [];
  idle = [];
  waiting = [];
  disposed = false;
  /**
   * Makes a pool without workers.
   *
   * @param [options.size=4] The most workers.
   */
  constructor({ size = 4 } = {}) {
    this.size = size;
  }
  /** The shared pool, made on first use. */
  static get default() {
    return _WorkerPool.shared ??= new _WorkerPool();
  }
  /**
   * A blob URL of the core module the workers run, made on first use, for an
   * app's own module workers to import.
   */
  static get coreUrl() {
    return coreUrl ??= blobUrl(coreModule_default);
  }
  /** Whether this context can make workers, which a page can and Node and workers cannot. */
  static get available() {
    return typeof Worker !== "undefined" && typeof window !== "undefined";
  }
  /** The workers made so far that are alive. */
  get workerCount() {
    return this.workers.length;
  }
  /**
   * Runs a handler on the next free worker, in the order of the calls.
   *
   * @param args The handler's argument. Its arrays are transferred.
   */
  async call(name, args, options) {
    const lease = await this.acquire({ signal: options?.signal });
    try {
      return await lease.call(name, args, options);
    } finally {
      lease.release();
    }
  }
  /**
   * Leases a worker once one is free. A disposed pool rejects.
   *
   * @param [options.signal] Stops the wait.
   */
  async acquire({
    signal
  } = {}) {
    if (this.disposed) {
      throw new Error("WorkerPool disposed");
    }
    signal?.throwIfAborted();
    const worker = this.idle.pop() ?? this.spawn() ?? await this.wait(signal);
    return new WorkerLease(worker, this);
  }
  /** Takes a worker back, called by WorkerLease.release. */
  give(worker) {
    if (this.disposed) {
      worker.terminate(new Error("WorkerPool disposed"));
      return;
    }
    if (worker.dead) {
      const replacement = this.waiting.length > 0 ? this.spawn() : void 0;
      if (replacement) {
        this.waiting.shift().resolve(replacement);
      }
      return;
    }
    const waiter = this.waiting.shift();
    if (waiter) {
      waiter.resolve(worker);
    } else {
      this.idle.push(worker);
    }
  }
  /** Terminates the workers, and rejects their pending calls and the calls waiting for one. */
  dispose() {
    this.disposed = true;
    this.workers.forEach(
      (worker) => worker.terminate(new Error("WorkerPool disposed"))
    );
    this.workers = [];
    this.idle = [];
    this.waiting.splice(0).forEach(({ reject }) => reject(new Error("WorkerPool disposed")));
  }
  wait(signal) {
    return new Promise((resolve2, reject) => {
      const abort = () => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(signal.reason);
      };
      const waiter = {
        resolve: (worker) => {
          signal?.removeEventListener("abort", abort);
          resolve2(worker);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        }
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.waiting.push(waiter);
    });
  }
  spawn() {
    if (this.workers.length >= this.size) {
      return void 0;
    }
    const worker = new PooledWorker((dead) => this.remove(dead));
    this.workers.push(worker);
    return worker;
  }
  // A leased worker is replaced when it is given back
  remove(worker) {
    this.workers = this.workers.filter((w) => w !== worker);
    this.idle = this.idle.filter((w) => w !== worker);
  }
};

// src/worker/splatFiles.ts
function workerTarget(worker) {
  if (worker === false || worker === void 0 && !WorkerPool.available) {
    return void 0;
  }
  if (worker === true || worker === void 0) {
    if (!WorkerPool.available) {
      throw new Error("Workers are unavailable here");
    }
    return WorkerPool.default;
  }
  return worker;
}
async function loadSplats(source, options = {}) {
  return (await load(source, options, false)).splats;
}
async function loadSplatFile(source, options = {}) {
  return load(source, options, true);
}
async function load(source, {
  name,
  worker,
  onProgress,
  layout = "extSplats",
  encoding,
  sh,
  coordinateSystem,
  request,
  signal
}, palette) {
  signal?.throwIfAborted();
  const target = workerTarget(worker);
  let url;
  let bytes2;
  if (typeof source === "string" || source instanceof URL) {
    url = typeof location !== "undefined" ? new URL(source, location.href).href : String(source);
  } else if (source instanceof Blob) {
    bytes2 = new Uint8Array(await source.arrayBuffer());
    name ??= source.name;
  } else {
    bytes2 = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
  }
  if (!target) {
    const progress = signal ? (fraction, stage) => {
      signal.throwIfAborted();
      onProgress?.(fraction, stage);
    } : onProgress;
    const into = { layout, encoding, sh, coordinateSystem, progress };
    const loaded = bytes2 ? await SplatFiles.decode(bytes2, { ...into, name }) : await SplatFiles.fetch(url, { ...into, init: { ...request, signal } });
    signal?.throwIfAborted();
    return palette || !loaded.shPalette ? loaded : {
      splats: loaded.shPalette.expanded(
        loaded.splats
      )
    };
  }
  const sent = request?.headers ? { ...request, headers: Object.fromEntries(new Headers(request.headers)) } : request;
  const result = await target.call(
    "loadSplats",
    {
      url,
      bytes: bytes2,
      name,
      layout,
      encoding,
      sh,
      coordinateSystem,
      palette,
      request: sent
    },
    { onProgress, signal }
  );
  return {
    splats: ArrayData.fromTransferable(
      result.splats
    ),
    shPalette: result.shPalette && new ShPalette(ArrayData.fromTransferable(result.shPalette))
  };
}
async function writeSplats(data, format, {
  worker,
  onProgress,
  shPalette,
  ...options
} = {}) {
  const target = workerTarget(worker);
  if (!target) {
    return SplatFiles.encode(data, format, {
      ...options,
      shPalette,
      progress: onProgress
    });
  }
  const result = await target.call(
    "writeSplats",
    {
      data: data.toTransferable(),
      shPalette: shPalette?.data.toTransferable(),
      format,
      options
    },
    { onProgress }
  );
  data.setFromTransferable(result.data);
  if (shPalette && result.shPalette) {
    shPalette.data.setFromTransferable(result.shPalette);
  }
  if (result.error !== void 0) {
    throw new Error(result.error);
  }
  return result.bytes;
}

// src/worker/splatSort.ts
async function sortSplatKeys(keys, {
  bits,
  ordering,
  worker
}) {
  const count = keys.length;
  const reuse = ordering && ordering.length >= TextureLayout.alignCapacity(count) ? ordering : void 0;
  const target = workerTarget(worker);
  if (!target) {
    return { ...SortKeys.sort({ keys, count, bits, ordering: reuse }), keys };
  }
  return target.call("sortKeys", { keys, count, bits, ordering: reuse });
}

// src/render/splatDraw.ts
import * as THREE11 from "three/webgpu";
import {
  NodeMaterial as NodeMaterial2,
  OutputStructNode as OutputStructNode2
} from "three/webgpu";
var { Fn: Fn7, If: If13, instanceIndex: instanceIndex2, select: select15, uint: uint19, vec2: vec24, vec4: vec410, vertexIndex } = TSL;
var quadCorner = (v) => vec24(v.bitAnd(uint19(1)), v.shiftRight(uint19(1)).bitAnd(uint19(1))).mul(2).sub(1);
function quadIndices(quads) {
  const indices = new Uint16Array(quads * 6);
  for (let q = 0; q < quads; q += 1) {
    indices.set(
      [0, 1, 2, 2, 1, 3].map((corner) => q * 4 + corner),
      q * 6
    );
  }
  return indices;
}
function makeDrawMaterial(options) {
  const material = new NodeMaterial2();
  setDrawNodes(material, options, true);
  return material;
}
var fresh;
function setDrawState(material) {
  material.copy(fresh ??= new NodeMaterial2());
  material.name = "radix_splatDraw";
  material.transparent = true;
  material.blending = THREE11.CustomBlending;
  material.blendSrc = THREE11.OneFactor;
  material.blendDst = THREE11.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = THREE11.OneFactor;
  material.blendDstAlpha = THREE11.OneMinusSrcAlphaFactor;
  material.depthWrite = false;
  material.side = THREE11.DoubleSide;
  material.forceSinglePass = true;
  material.fog = false;
}
function setDrawNodes(material, options, reset) {
  const { vertexNode, fragmentNode } = drawNodes(options);
  if (reset) {
    setDrawState(material);
  }
  material.vertexNode = vertexNode;
  material.fragmentNode = fragmentNode;
  if (reset) {
    const { name, material: callback } = options.projection.def;
    callback?.(material);
    if (material.vertexNode !== vertexNode || material.fragmentNode !== fragmentNode) {
      throw new Error(
        `SplatProjection "${name}": its material callback replaced vertexNode or fragmentNode, which come from the vertex and fragment stages`
      );
    }
  }
  const key = `splatDraw:${nextDrawKey++}`;
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
}
var nextDrawKey = 0;
var warnedNoOutput = false;
var SplatOutputNode = class extends OutputStructNode2 {
  static get type() {
    return "RadixSplatOutputNode";
  }
  fragment;
  constructor(fragment) {
    super();
    this.fragment = fragment;
  }
  // The stage's statements go on a stack of their own, generated before the members that read it
  setup(builder) {
    const b = builder;
    const stack = b.addStack();
    let outputs;
    try {
      outputs = this.fragment();
    } finally {
      b.removeStack();
    }
    const target = b.renderer.getRenderTarget();
    const names = target !== null && b.renderer.getMRT() !== null ? target.textures.map((texture) => texture.name) : ["output"];
    if (!names.includes("output") && !warnedNoOutput) {
      warnedNoOutput = true;
      console.warn(
        `SplatRenderer: the pass has no target named "output" (${names.join(", ")}), so the splats' color is not drawn`
      );
    }
    this.members = names.map(
      (name, i) => TSL.nodeObject(
        name === "output" ? outputs.output : outputs.named[name] ?? vec410(0)
      ).convert(b.getOutputType(i))
    );
    b.getNodeProperties(this).fragmentStack = stack;
    return super.setup(builder);
  }
  generate(builder) {
    builder.getNodeProperties(this).fragmentStack.build(builder, "void");
    return super.generate(builder);
  }
};
function drawNodes({
  projection,
  eyes,
  projected,
  order,
  count,
  quads
}) {
  const params = SplatParams.nodes;
  const v = eyes === 1 ? uint19(0) : splatViewIndex;
  const Vertex = projection.vertexStruct();
  const varyings = projection.varyingNodes();
  const vertex = Fn7(() => {
    const out = projection.vertexOutputs(Vertex().toVar());
    for (const [name, type] of Object.entries(projection.vertexFields())) {
      out.get(name).assign(
        name === "position" ? vec410(0, 0, 2, 1) : TSL[type](0)
      );
    }
    const i = instanceIndex2.mul(uint19(quads)).add(vertexIndex.shiftRight(uint19(2))).toVar();
    const index = select15(i.lessThan(count), order(i), projected.count).toVar();
    If13(index.lessThan(projected.count), () => {
      const words = projection.loadWords(projected, eyes, index);
      const head = words.slice(0, projection.headWords);
      const eye = words.slice(head.length, head.length + projection.eyeWords).map(
        (word, k) => eyes === 1 ? word : select15(
          v.equal(uint19(0)),
          word,
          words[head.length + projection.eyeWords + k]
        ).toVar()
      );
      projection.vertexStage({
        head,
        eye,
        view: SplatCamera.eye(v),
        corner: quadCorner(vertexIndex),
        params,
        out
      });
    });
    for (const name of Object.keys(varyings)) {
      varyings[name].assign(out.get(name));
    }
    return out.get("position");
  });
  const fragment = new SplatOutputNode(
    () => projection.fragmentStage({ varyings, params, view: SplatCamera.eye(v) })
  );
  return { vertexNode: vertex(), fragmentNode: TSL.nodeObject(fragment) };
}
function outputIsLinear(renderer) {
  const target = renderer.getRenderTarget();
  if (target === null) {
    if (renderer.xr.isPresenting && renderer.backend.isWebGPUBackend) {
      const binding = renderer.xr.getWebGPUBinding?.();
      return binding?.getPreferredColorFormat().endsWith("-srgb") === true;
    }
    return renderer.needsFrameBufferTarget === true && !hdrToneMappingActive(renderer);
  }
  if (target.isPostProcessingRenderTarget && hdrToneMappingActive(renderer)) {
    return false;
  }
  const texture = renderer.getMRT() !== null && target.textures.find(({ name }) => name === "output") || target.texture;
  return texture.colorSpace === THREE11.SRGBColorSpace || texture.type !== THREE11.UnsignedByteType;
}

// src/render/SplatView.ts
import * as THREE12 from "three/webgpu";
var SplatView = class {
  /** The renderer this view belongs to. */
  splats;
  key;
  params = {};
  objectParams = {};
  /** A modifier over the renderer's, or null for none. */
  modifier;
  /** A covariance modifier over the renderer's, or null for none. */
  covModifier;
  modifierSpace;
  /** The sort key width in bits, over the renderer's. */
  sortBits;
  /** Whether splats sort by their distance from the head, over the renderer's. */
  sortRadial;
  /** What the depth sort adds to each depth, over the renderer's. */
  sortDepthBias;
  /** When the CPU sort re-sorts, over the renderer's, or false for only on request. */
  autoSort;
  _collection;
  _order;
  orderArrays;
  sorts = 0;
  // cpu mode: collections of sorts in flight and of the newest unapplied order, by version
  pending = /* @__PURE__ */ new Map();
  landed = 0;
  keyArrays = [];
  disposed = false;
  autoSorting = false;
  sortRequested = false;
  // sort is what the keys depend on beside the camera: the key width, the sort settings and the projection's keys program
  sortedFrom;
  /** @internal Made by SplatRenderer.viewFor */
  constructor(splats, key) {
    this.splats = splats;
    this.key = key;
  }
  /** What this view draws instead of the renderer's collection. */
  get collection() {
    return this._collection;
  }
  set collection(collection) {
    this._collection = collection;
    this.collectionSet();
    this.splats.updateLive();
  }
  /** The applied order, whose collection is drawn. */
  get order() {
    return this._order;
  }
  /** Sorts again at the next render, for changes autoSort can't see. */
  requestSort() {
    this.wantSort();
    if (!this.autoSorting) {
      this.splats.onInvalidate?.(this);
    }
  }
  /**
   * Sorts the view's collection from a camera, on a worker. In gpu mode it needs
   * the renderer's sortWorker.
   */
  async sort(camera2) {
    this.checkDisposed();
    if (this.splats.sortMode === "gpu" && !this.splats.sortWorker) {
      throw new Error(
        'SplatView.sort: a CPU sort needs sortMode "cpu" or a sortWorker'
      );
    }
    const settings = this.splats.settingsOf(this);
    const { collection, sortBits: bits } = settings;
    const version = this.sorts += 1;
    if (this.splats.sortMode === "cpu") {
      this.pending.set(version, collection);
      this.splats.updateLive();
    }
    try {
      let ordering = new Uint32Array(0);
      let visible = 0;
      const timing = { keysMs: 0, sortMs: 0 };
      if (collection.count > 0) {
        const renderer = this.splats.renderer;
        const keys = this.keyArrays.pop() ?? new GpuArrays({
          renderer,
          bundles: { sortKeys: SortKeys.KEYS },
          storage: isWebGPUBackend(renderer)
        });
        const start = performance.now();
        let read;
        try {
          SplatCamera.set(renderer, camera2);
          projectCollection({
            renderer,
            settings,
            collection,
            arrays: keys,
            pass: "keys"
          });
          this.checkDisposed();
          read = await readSortKeys(keys, collection.count);
        } finally {
          if (this.disposed) {
            keys.dispose();
          } else {
            this.keyArrays.push(keys);
          }
        }
        this.checkDisposed();
        const sorting = performance.now();
        ({ ordering, visible } = await this.splats.sortKeys(read, bits));
        this.checkDisposed();
        timing.keysMs = sorting - start;
        timing.sortMs = performance.now() - sorting;
      }
      this.land(version);
      return { collection, version, ordering, visible, ...timing };
    } catch (error) {
      if (this.pending.delete(version)) {
        this.splats.updateLive();
      }
      throw error;
    }
  }
  /**
   * Draws an order from now on, in cpu mode.
   *
   * @param order An order from this view's sort.
   * @return Whether it was applied, false once a later sort's order landed or was
   *   applied, or the view's collection was set to an empty one after its sort started.
   */
  apply(order) {
    if (this.disposed || this.splats.sortMode !== "cpu" || !this.pending.has(order.version)) {
      return false;
    }
    const data = new ArrayData({ count: order.visible }).addBundle(
      "indices",
      ArrayData.INDICES,
      { data: { index: order.ordering } }
    );
    this.orderArrays ??= new GpuArrays({
      renderer: this.splats.renderer,
      bundles: { indices: ArrayData.INDICES },
      capacity: 1
    });
    this.orderArrays.upload(data);
    this._order = order;
    for (const version of [...this.pending.keys()]) {
      if (version <= order.version) {
        this.pending.delete(version);
      }
    }
    this.landed = this.landed > order.version ? this.landed : 0;
    this.splats.updateLive();
    return true;
  }
  /** Frees the view and takes it off its renderer. */
  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.orderArrays?.dispose();
    this.keyArrays.forEach((keys) => keys.dispose());
    this.keyArrays = [];
    this._order = void 0;
    this.pending.clear();
    this.splats.forget(this);
  }
  /**
   * @internal SplatRenderer's, before a render in cpu mode, after
   * autoSort's step: the applied order's collection, with its indices
   */
  drawn(camera2) {
    this.autoSortStep(camera2);
    return this._order && this.orderArrays && {
      collection: this._order.collection,
      arrays: this.orderArrays,
      visible: this._order.visible
    };
  }
  /** @internal The collections this view holds live: its own, and in cpu mode its orders' */
  collections() {
    const collections = this._collection ? [this._collection] : [];
    if (this._order) {
      collections.push(this._order.collection);
    }
    this.pending.forEach((collection) => collections.push(collection));
    return collections;
  }
  /** @internal requestSort without onInvalidate (cpu mode only) */
  wantSort() {
    if (this.splats.sortMode === "cpu") {
      this.sortRequested = true;
    }
  }
  /** @internal The renderer switched to gpu: the orders go */
  dropOrders() {
    this.forgetOrders();
    this.sortRequested = false;
  }
  /**
   * @internal The view's collection or the renderer's was set: an empty one
   * has no sort to wait for, so the orders of earlier collections go
   */
  collectionSet() {
    if (this.splats.settingsOf(this).collection.count === 0) {
      this.forgetOrders();
    }
  }
  // The orders of sorts in flight can then no longer be applied
  forgetOrders() {
    this._order = void 0;
    this.pending.clear();
    this.landed = 0;
  }
  // Older landed orders, or this one after a later one, can no longer be applied
  land(version) {
    if (!this.pending.has(version)) {
      return;
    }
    if (version < this.landed || this._order && version <= this._order.version) {
      this.pending.delete(version);
    } else {
      this.pending.delete(this.landed);
      this.landed = version;
    }
    this.splats.updateLive();
  }
  checkDisposed() {
    if (this.disposed) {
      throw new Error("SplatView.sort: the view is disposed");
    }
  }
  autoSortStep(camera2) {
    if (this.autoSorting) {
      return;
    }
    const settings = this.splats.settingsOf(this);
    if (settings.collection.count === 0 || !(this.sortRequested || settings.autoSort && this.needsSort(camera2, settings, settings.autoSort))) {
      return;
    }
    this.sortRequested = false;
    camera2.updateMatrixWorld();
    const position = new THREE12.Vector3();
    const quaternion = new THREE12.Quaternion();
    camera2.matrixWorld.decompose(position, quaternion, new THREE12.Vector3());
    this.sortedFrom = {
      collection: settings.collection,
      sort: sortOf(settings),
      position,
      quaternion,
      projection: [...lensOf(camera2).elements],
      matrices: matrices(settings.collection)
    };
    this.autoSorting = true;
    this.sort(camera2).then((order) => {
      this.autoSorting = false;
      if (this.apply(order) || this.unsorted()) {
        this.splats.onInvalidate?.(this);
      }
    }).catch((error) => {
      this.autoSorting = false;
      if (!this.disposed) {
        console.error("SplatView autoSort:", error);
      }
    });
  }
  unsorted() {
    return !this.disposed && !this._order && this.splats.sortMode === "cpu" && this.splats.settingsOf(this).collection.count > 0;
  }
  needsSort(camera2, settings, auto) {
    const { collection, objectParams } = settings;
    const from = this.sortedFrom;
    if (!this._order || !from || from.collection !== collection || from.sort !== sortOf(settings)) {
      return true;
    }
    camera2.updateMatrixWorld();
    const position = scratch4.position;
    const quaternion = scratch4.quaternion;
    camera2.matrixWorld.decompose(position, quaternion, scratch4.scale);
    if (position.distanceTo(from.position) > auto.distance) {
      return true;
    }
    const turns = !settings.sortRadial || !SplatProjectionProgram.of(settings.method).hasDefaultSort || objectParams.sortGuard > 0 || collection.objects.some(
      ({ object }) => (object.params?.sortGuard ?? 0) > 0
    );
    if (turns && (quaternion.angleTo(from.quaternion) > auto.angle || lensOf(camera2).elements.some(
      (value, k) => value !== from.projection[k]
    ))) {
      return true;
    }
    return collection.objects.some(
      ({ object }, i) => SplatCollection.matrixWorldOf(object).elements.some(
        (value, k) => value !== from.matrices[i][k]
      )
    );
  }
};
function sortOf({ method, sortBits: sortBits2, sortRadial: sortRadial2, sortDepthBias: sortDepthBias2 }) {
  return `${SplatProjectionProgram.of(method).keysId}:${sortBits2}:${sortRadial2}:${sortDepthBias2}`;
}
function matrices(collection) {
  return collection.objects.map(({ object }) => [
    ...SplatCollection.matrixWorldOf(object).elements
  ]);
}
function lensOf(camera2) {
  const array = camera2;
  return (array.isArrayCamera && array.cameras.length > 0 ? array.cameras[0] : camera2).projectionMatrix;
}
var scratch4 = {
  position: new THREE12.Vector3(),
  quaternion: new THREE12.Quaternion(),
  scale: new THREE12.Vector3()
};

// src/render/SplatRenderer.ts
var { uniform: uniform16 } = TSL;
var QUADS = WgpuSplatSorter.QUADS_PER_INSTANCE;
var QUAD_INDEX = new THREE13.BufferAttribute(quadIndices(QUADS), 1);
QUAD_INDEX.name = "radix_splatQuadIndex";
var MANY_VIEWS = 32;
var sharedSortPool;
var SplatRenderer = class _SplatRenderer extends THREE13.Mesh {
  // Undisposed renderers, and objects with a release not yet released
  static renderers = /* @__PURE__ */ new Set();
  static watched = /* @__PURE__ */ new Set();
  static lost = new FinalizationRegistry(
    (token) => {
      console.warn(
        "SplatRenderer: a renderer was garbage-collected without dispose(); its objects are released now"
      );
      _SplatRenderer.renderers.delete(token.ref);
      _SplatRenderer.sweep();
    }
  );
  /**
   * The size of the shared sort pool, read at the first CPU sort.
   *
   * @default 4
   */
  static sortWorkers = 4;
  /** The worker pool for CPU sorts of renderers without a sortWorker. */
  static get sortPool() {
    return sharedSortPool ??= new WorkerPool({
      size: _SplatRenderer.sortWorkers
    });
  }
  renderer;
  /** The sort key width, in bits. */
  sortBits;
  /** Whether splats sort by their distance from the head, or by depth along its viewing direction. */
  sortRadial;
  /** What the depth sort adds to each depth. */
  sortDepthBias;
  /** View params, changed in place. */
  params;
  /** Object param defaults, changed in place. */
  objectParams;
  modifier;
  covModifier;
  modifierSpace;
  /** When views re-sort on the CPU, or false for only on request. */
  autoSort;
  /**
   * Where CPU sorts run.
   *
   * @default SplatRenderer.sortPool
   */
  sortWorker;
  /**
   * The key of the view a render from a camera draws, when view is unset. Map
   * cameras made anew to stable keys, or the CPU sort makes a view for each.
   *
   * @default (camera) => camera
   */
  viewKey;
  /** Called when an autoSort order or a requested sort needs a render. */
  onInvalidate;
  /** The view every render draws, when set. */
  view;
  /** Called around the "project" and "sort" steps of each render. */
  phase;
  _method = "ewa";
  _collection;
  _sortMode = "gpu";
  _views = /* @__PURE__ */ new Map();
  warnedViews = false;
  live = /* @__PURE__ */ new Set();
  token;
  disposed = false;
  projected;
  sorter;
  // renderer.info.render.calls after the latest prepare()
  preparedAt = -1;
  orderReader = new GpuArrayReader(ArrayData.INDICES);
  orderCount = uniform16(0, "uint");
  drawState;
  // The projection whose callback set the material's state: none after one that threw
  materialFor;
  /** Makes a renderer to add to a scene. */
  constructor({
    renderer,
    collection = SplatCollection.EMPTY,
    method = "ewa",
    sortBits: sortBits2 = 24,
    sortRadial: sortRadial2 = true,
    sortDepthBias: sortDepthBias2 = 1,
    params,
    objectParams,
    modifier,
    covModifier,
    modifierSpace = "view",
    sortMode,
    autoSort = { distance: 0, angle: 0 },
    sortWorker,
    viewKey = (camera2) => camera2,
    onInvalidate
  }) {
    const geometry = new THREE13.InstancedBufferGeometry();
    geometry.setIndex(QUAD_INDEX);
    geometry.instanceCount = 0;
    super(geometry, new NodeMaterial3());
    this.renderer = renderer;
    this._collection = collection;
    this.method = method;
    this.sortBits = sortBits2;
    this.sortRadial = sortRadial2;
    this.sortDepthBias = sortDepthBias2;
    this.params = { ...SplatParams.VIEW, ...params };
    this.objectParams = { ...SplatParams.OBJECT, ...objectParams };
    this.modifier = modifier;
    this.covModifier = covModifier;
    this.modifierSpace = modifierSpace;
    this._sortMode = sortMode ?? (isWebGPUBackend(renderer) ? "gpu" : "cpu");
    this.autoSort = autoSort;
    this.sortWorker = sortWorker;
    this.viewKey = viewKey;
    this.onInvalidate = onInvalidate;
    this.frustumCulled = false;
    this.projected = this.makeProjected(SplatProjectionProgram.of(method), 1);
    this.buildMaterial(void 0);
    this.token = { ref: new WeakRef(this) };
    _SplatRenderer.renderers.add(this.token.ref);
    _SplatRenderer.lost.register(this, this.token, this);
    this.updateLive();
  }
  /**
   * Sets an MRT's outputs to blend as each material does, for a pass that draws
   * splats: an output that does not blend is overwritten under every splat.
   *
   * @param mrtNode The node given to a pass's setMRT. Outputs with a blend mode keep it.
   * @return The same node.
   */
  static blendOutputs(mrtNode) {
    const mrt = mrtNode;
    for (const name of Object.keys(mrt.outputNodes)) {
      mrt.blendModes[name] ??= new BlendMode(THREE13.MaterialBlending);
    }
    return mrtNode;
  }
  /** The projection method: a built-in one, or a name registered with SplatProjection.define. An unregistered name throws. */
  get method() {
    return this._method;
  }
  set method(method) {
    SplatProjectionProgram.of(method);
    this._method = method;
  }
  /** What every viewpoint draws unless its view sets its own. */
  get collection() {
    return this._collection;
  }
  set collection(collection) {
    this._collection = collection;
    this._views.forEach((view) => view.collectionSet());
    this.updateLive();
  }
  /**
   * Whether splats are sorted on the GPU every render or on a worker per view.
   *
   * @default "gpu" on WebGPU, else "cpu"
   */
  get sortMode() {
    return this._sortMode;
  }
  set sortMode(mode) {
    this._sortMode = mode;
    if (mode === "gpu") {
      this._views.forEach((view) => view.dropOrders());
      this.updateLive();
    }
  }
  get views() {
    return this._views;
  }
  /**
   * Returns the view of a key, made on first use.
   *
   * @param key A camera, or any value.
   */
  viewFor(key, options = {}) {
    if (this.disposed) {
      throw new Error("SplatRenderer.viewFor: the renderer is disposed");
    }
    let view = this._views.get(key);
    if (!view) {
      view = new SplatView(this, key);
      this._views.set(key, view);
    }
    const { collection, params, objectParams, ...rest } = options;
    Object.assign(view.params, params);
    Object.assign(view.objectParams, objectParams);
    Object.assign(view, rest);
    if ("collection" in options) {
      view.collection = collection;
    }
    return view;
  }
  /** Sorts every view again at its next render, and calls onInvalidate. */
  requestSort() {
    this._views.forEach((view) => view.wantSort());
    this.onInvalidate?.();
  }
  /**
   * Reads back the GPU sort's visible count of the latest render.
   *
   * @return The visible count, or 0 without a GPU sort.
   */
  async readSortedCount() {
    return this.sorter && !this.disposed ? this.sorter.readCount() : 0;
  }
  /** Projects and sorts for the render's camera, called by three. */
  onBeforeRender(_renderer, _scene, camera2) {
    if (this.disposed) {
      this.geometry.instanceCount = 0;
      return;
    }
    if (this.renderer.info.render.calls === this.preparedAt + 1) {
      SplatCamera.set(this.renderer, camera2);
      SplatParams.setView(this.settingsOf(this.viewOf(camera2)).params);
      outputLinear.value = outputIsLinear(this.renderer) ? 1 : 0;
      return;
    }
    this.update(camera2);
  }
  /**
   * Projects and sorts now, outside a render, for the next render to draw.
   *
   * @param camera The camera of the next render.
   */
  prepare(camera2) {
    if (this.disposed) {
      this.geometry.instanceCount = 0;
      return;
    }
    this.update(camera2);
    this.preparedAt = this.renderer.info.render.calls;
  }
  /** Frees the renderer's GPU resources and views, and releases objects only it held. */
  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    _SplatRenderer.lost.unregister(this);
    [...this._views.values()].forEach((view) => view.dispose());
    this.view = void 0;
    this.live = /* @__PURE__ */ new Set();
    _SplatRenderer.renderers.delete(this.token.ref);
    _SplatRenderer.sweep();
    this.projected.arrays.dispose();
    this.sorter?.dispose();
    this.sorter = void 0;
    this.material.dispose();
    this.geometry.setIndex(null);
    this.geometry.instanceCount = 0;
    this.geometry.dispose();
    this.visible = false;
  }
  /** @internal The settings `view` draws with: its own over this renderer's */
  settingsOf(view) {
    const own2 = {
      collection: this._collection,
      method: this._method,
      sortBits: this.sortBits,
      sortRadial: this.sortRadial,
      sortDepthBias: this.sortDepthBias,
      params: this.params,
      objectParams: this.objectParams,
      modifier: this.modifier,
      covModifier: this.covModifier,
      modifierSpace: this.modifierSpace,
      autoSort: this.autoSort
    };
    if (!view) {
      return own2;
    }
    return {
      collection: view.collection ?? own2.collection,
      method: own2.method,
      sortBits: view.sortBits ?? own2.sortBits,
      sortRadial: view.sortRadial ?? own2.sortRadial,
      sortDepthBias: view.sortDepthBias ?? own2.sortDepthBias,
      params: over(own2.params, view.params),
      objectParams: over(own2.objectParams, view.objectParams),
      modifier: view.modifier === null ? void 0 : view.modifier ?? own2.modifier,
      covModifier: view.covModifier === null ? void 0 : view.covModifier ?? own2.covModifier,
      modifierSpace: view.modifierSpace ?? own2.modifierSpace,
      autoSort: view.autoSort ?? own2.autoSort
    };
  }
  /** @internal Sort keys on the app's sortWorker, else the shared sort pool */
  async sortKeys(keys, bits) {
    if (this.disposed) {
      throw new Error("SplatRenderer.sortKeys: the renderer is disposed");
    }
    return sortSplatKeys(keys, {
      bits,
      worker: this.sortWorker ?? _SplatRenderer.sortPool
    });
  }
  /** @internal A view was disposed */
  forget(view) {
    if (this._views.get(view.key) === view) {
      this._views.delete(view.key);
    }
    if (this.view === view) {
      this.view = void 0;
    }
    this.updateLive();
  }
  /** @internal The live collections changed: watch new objects, release retired ones */
  updateLive() {
    if (this.disposed) {
      return;
    }
    const next = /* @__PURE__ */ new Set([this._collection]);
    this._views.forEach(
      (view) => view.collections().forEach((collection) => next.add(collection))
    );
    const retired = [...this.live].some((collection) => !next.has(collection));
    for (const collection of next) {
      for (const { object } of this.live.has(collection) ? [] : collection.objects) {
        if (object.release) {
          _SplatRenderer.watched.add(object);
        }
      }
    }
    this.live = next;
    if (retired) {
      _SplatRenderer.sweep();
    }
  }
  // Runs after the bookkeeping, so a release may change renderers and views
  static sweep() {
    if (_SplatRenderer.watched.size === 0) {
      return;
    }
    const live = /* @__PURE__ */ new Set();
    for (const ref of _SplatRenderer.renderers) {
      for (const collection of ref.deref()?.live ?? []) {
        collection.objects.forEach(({ object }) => live.add(object));
      }
    }
    const done = [..._SplatRenderer.watched].filter(
      (object) => !live.has(object)
    );
    done.forEach((object) => _SplatRenderer.watched.delete(object));
    done.forEach((object) => object.release?.());
  }
  // cpu mode makes a view per key, since each viewpoint needs its own order
  viewOf(camera2) {
    if (this.view) {
      if (this.view.splats !== this) {
        throw new Error(
          "SplatRenderer: its view belongs to another SplatRenderer"
        );
      }
      return this.view;
    }
    const key = this.viewKey(camera2);
    const view = this._views.get(key);
    if (view || this._sortMode === "gpu") {
      return view;
    }
    if (this._views.size >= MANY_VIEWS && !this.warnedViews) {
      this.warnedViews = true;
      console.warn(
        `SplatRenderer: renders have made ${this._views.size} views, one per camera; for cameras made anew, set viewKey (or view)`
      );
    }
    return this.viewFor(key);
  }
  update(camera2) {
    const gpu = this._sortMode === "gpu";
    if (gpu && !isWebGPUBackend(this.renderer)) {
      throw new Error('SplatRenderer: sortMode "gpu" needs WebGPU (use "cpu")');
    }
    const view = this.viewOf(camera2);
    const settings = this.settingsOf(view);
    const drawn = gpu ? { collection: settings.collection } : view.drawn(camera2);
    SplatCamera.set(this.renderer, camera2);
    if (!drawn || drawn.collection.count === 0) {
      this.geometry.instanceCount = 0;
      return;
    }
    const phase = this.phase ?? ((_name, run) => run());
    const projection = SplatProjectionProgram.of(this._method);
    if (this.projected.projection !== projection || this.projected.eyes !== SplatCamera.eyes) {
      this.projected.arrays.dispose();
      this.projected = this.makeProjected(projection, SplatCamera.eyes);
    }
    const arrays = this.projected.arrays;
    phase(
      "project",
      () => projectCollection({
        renderer: this.renderer,
        settings,
        collection: drawn.collection,
        arrays,
        pass: "full",
        cullKeys: gpu
      })
    );
    let sorter;
    let visible = arrays.count;
    if (gpu) {
      sorter = this.sorter ??= new WgpuSplatSorter(this.renderer);
      phase(
        "sort",
        () => sorter.sort(arrays, arrays.count, settings.sortBits)
      );
    } else {
      const order = drawn;
      this.orderReader.bind(order.arrays, "indices");
      this.orderCount.value = order.visible;
      visible = Math.min(order.visible, arrays.count);
    }
    if (this.drawState.for !== this.projected || this.drawState.sorter !== sorter) {
      this.buildMaterial(sorter);
    }
    this.drawState.projected.bind(arrays, "projected");
    outputLinear.value = outputIsLinear(this.renderer) ? 1 : 0;
    this.geometry.setIndirect(
      sorter ? sorter.indirect.attribute : null
    );
    this.geometry.instanceCount = Math.ceil(visible / QUADS);
  }
  makeProjected(projection, eyes) {
    const arrays = new GpuArrays({
      renderer: this.renderer,
      bundles: projection.outputs(eyes),
      capacity: 1,
      storage: isWebGPUBackend(this.renderer)
    });
    return { projection, eyes, arrays };
  }
  buildMaterial(sorter) {
    const { projection, eyes, arrays } = this.projected;
    const projected = projection.reader(eyes).bind(arrays, "projected");
    const order = sorter ? (i) => sorter.values.element(i) : (i) => this.orderReader.load("index", i);
    const count = sorter ? sorter.count : this.orderCount;
    const options = { projection, eyes, projected, order, count, quads: QUADS };
    if (this.drawState) {
      const reset = this.materialFor !== projection;
      this.materialFor = void 0;
      setDrawNodes(this.material, options, reset);
    } else {
      this.material.dispose();
      this.material = makeDrawMaterial(options);
    }
    this.materialFor = projection;
    this.drawState = { for: this.projected, projected, sorter };
  }
};
function over(base, top) {
  const out = { ...base };
  for (const key of Object.keys(top)) {
    if (top[key] !== void 0) {
      out[key] = top[key];
    }
  }
  return out;
}
export {
  ArrayData,
  ArrayFormats,
  Axes,
  ByteReader,
  CameraControls,
  CompressedPlyFile,
  Compression,
  Encoding,
  GpuArrayReader,
  GpuArrayWriter,
  GpuArrays,
  GpuCovSplatReader,
  GpuEncoding,
  GpuExtSplatReader,
  GpuPackedSplatReader,
  GpuProfiler,
  GpuSh,
  GpuShPalette,
  GpuShReader,
  GpuSortKeys,
  GpuSplatMath,
  GpuSplatReader,
  GpuSplats,
  Hdr,
  PlyFile,
  RadFile,
  RdxFile,
  Sh,
  ShPalette,
  SortKeys,
  SplatCollection,
  SplatFiles,
  SplatGenerator,
  SplatMath,
  SplatProjection,
  SplatProjector,
  SplatRenderer,
  SplatView,
  Splats,
  SpzFile,
  TSL,
  TextureLayout,
  WgpuArrayStore,
  WgpuArrayWriter,
  WgpuBuffer,
  WgpuCompact,
  WgpuCompute,
  WgpuComputeBatch,
  WgpuRadixSort,
  WgpuSplatSorter,
  WorkerLease,
  WorkerPool,
  Zstd,
  createRenderer,
  decodeShScale,
  defineBundle,
  encodeShScale,
  getGpuCaps,
  loadSplatFile,
  loadSplats,
  sortSplatKeys,
  writeSplats
};
/*!
 * The FSE encoder below translates Zstandard's fse_compress.c and fse.h
 * (https://github.com/facebook/zstd), used under its BSD license:
 *
 * BSD License
 *
 * For Zstandard software
 *
 * Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 *  * Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 *
 *  * Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the documentation
 *    and/or other materials provided with the distribution.
 *
 *  * Neither the name Facebook, nor Meta, nor the names of its contributors may
 *    be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
 * ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
 * LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
 * ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
//# sourceMappingURL=radix.module.js.map
