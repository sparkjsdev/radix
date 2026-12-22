// The page's two cameras: each has a part of the canvas that steers it, B
// circles the scene until it is steered, and each is drawn as a marker in the
// other's view
import * as THREE from "three";
import { CameraControls } from "@sparkjsdev/radix";
import type { LodFoveation } from "@sparkjsdev/radix/addons/spark-lod";

export type Side = "A" | "B";
export const SIDE_COLORS: Record<Side, string> = { A: "#66ccff", B: "#ffbb66" };

// Layers that only the other camera draws
const MARKER_LAYER: Record<Side, number> = { A: 3, B: 4 };
const MOVE_KEYS = /^(Key[WASDQE]|Arrow|Page|Insert|Delete|Home|End)/;
const TYPING = /^(INPUT|SELECT|TEXTAREA)$/;
// Segments of a cone's ring, and the vertices of a frustum and two cones
const RING = 48;
const VERTICES = 16 + 2 * 2 * (RING + 4);

type Point = [number, number, number];

// A camera's part of the canvas, in CSS pixels from its top left
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class Cameras {
  readonly A = new THREE.PerspectiveCamera(60, 1, 0.01, 1000);
  readonly B = new THREE.PerspectiveCamera(60, 1, 0.01, 1000);
  readonly controls: Record<Side, CameraControls>;
  // Where each camera is drawn, and the one drawn over the other, if any
  rects: Record<Side, Rect> = {
    A: { x: 0, y: 0, width: 1, height: 1 },
    B: { x: 0, y: 0, width: 1, height: 1 },
  };
  over?: Side;
  // The camera whose view the pointer is in, which the keys and the wheel move
  active: Side = "A";
  // Whether B circles the scene. A press, the wheel or a move key in its half stops it.
  orbiting = true;
  // Radians per second
  orbitSpeed = 0.125;
  // The foveation of a camera that is cut from, drawn as two cones on its marker
  cones: Partial<Record<Side, LodFoveation>> = {};
  // Called when the active camera or the orbiting changes
  onChange?: () => void;

  private readonly markers: Record<Side, THREE.LineSegments>;
  private readonly drawn: Record<Side, string> = { A: "", B: "" };
  private readonly orbit = {
    center: new THREE.Vector3(),
    radius: 1,
    height: 0,
    angle: 0,
  };
  private home = {
    eye: new THREE.Vector3(),
    at: new THREE.Vector3(),
    center: new THREE.Vector3(),
    radius: 1,
    height: 0,
  };
  // The length of a marker, in world units
  private length = 1;
  private easing = false;
  private last = performance.now();

  constructor(canvas: HTMLCanvasElement, scene: THREE.Scene) {
    const side = (event: MouseEvent): Side => {
      const canvasRect = canvas.getBoundingClientRect();
      const [x, y] = [
        event.clientX - canvasRect.left,
        event.clientY - canvasRect.top,
      ];
      const inside = ({ x: left, y: top, width, height }: Rect) =>
        x >= left && x < left + width && y >= top && y < top + height;
      const under = this.over === "A" ? "B" : "A";
      return this.over && inside(this.rects[this.over])
        ? this.over
        : inside(this.rects[under])
          ? under
          : (this.over ?? "B");
    };
    // In the capture phase, so a press picks its view's camera before either
    // camera's controls see it
    const pressed = new Set<number>();
    const release = (event: PointerEvent) => pressed.delete(event.pointerId);
    addEventListener(
      "pointerdown",
      (event) => {
        if (event.target !== canvas) {
          return;
        }
        if (pressed.size === 0) {
          this.activate(side(event), true);
        }
        pressed.add(event.pointerId);
      },
      { capture: true },
    );
    addEventListener("pointerup", release, { capture: true });
    addEventListener("pointercancel", release, { capture: true });
    addEventListener("blur", () => pressed.clear());
    canvas.addEventListener("pointermove", (event) => {
      if (pressed.size === 0) {
        this.activate(side(event), false);
      }
    });
    addEventListener(
      "wheel",
      (event) => {
        if (event.target === canvas && pressed.size === 0) {
          this.activate(side(event), true);
        }
      },
      { capture: true, passive: true },
    );
    addEventListener(
      "keydown",
      (event) => {
        const tag = (event.target as HTMLElement | null)?.tagName ?? "";
        if (
          this.active === "B" &&
          MOVE_KEYS.test(event.code) &&
          !TYPING.test(tag)
        ) {
          this.setOrbiting(false);
        }
      },
      { capture: true },
    );

    const controls = (object: THREE.Object3D) =>
      new CameraControls({ canvas, object, settings: { mode: "fly" } });
    this.controls = { A: controls(this.A), B: controls(this.B) };
    this.markers = { A: marker("A"), B: marker("B") };
    for (const each of ["A", "B"] as const) {
      this[each].add(this.markers[each]);
      this[each === "A" ? "B" : "A"].layers.enable(MARKER_LAYER[each]);
      scene.add(this[each]);
    }
    this.enable();
  }

  // Where the cameras start: A's eye and what it faces, and B's circle
  look(
    eye: Point,
    at: Point,
    around: { center: readonly number[]; radius: number; height: number },
  ) {
    this.home = {
      eye: new THREE.Vector3(...eye),
      at: new THREE.Vector3(...at),
      center: new THREE.Vector3().fromArray(around.center),
      radius: around.radius,
      height: around.height,
    };
    this.length = around.radius * 0.12;
    this.reset();
  }

  reset() {
    const { eye, at, center, radius, height } = this.home;
    this.A.position.copy(eye);
    this.controls.A.lookAt(at);
    Object.assign(this.orbit, { radius, height, angle: 0 });
    this.orbit.center.copy(center);
    this.B.position.set(center.x, center.y + height, center.z + radius);
    this.controls.B.lookAt(center);
    this.easing = false;
  }

  // B goes on from where it is, around the same center
  setOrbiting(on: boolean) {
    if (on === this.orbiting) {
      return;
    }
    this.orbiting = on;
    if (on) {
      const { orbit } = this;
      const from = this.B.position.clone().sub(orbit.center);
      orbit.radius = Math.max(Math.hypot(from.x, from.z), 0.5);
      orbit.height = from.y;
      orbit.angle = Math.atan2(from.x, from.z);
      this.easing = true;
    }
    this.enable();
    this.onChange?.();
  }

  set markersVisible(visible: boolean) {
    this.markers.A.visible = visible;
    this.markers.B.visible = visible;
  }

  // Where each camera is drawn. One that is drawn over the other gets the
  // pointer where they overlap.
  place(rects: Record<Side, Rect>, over?: Side) {
    this.rects = rects;
    this.over = over;
    for (const side of ["A", "B"] as const) {
      this[side].aspect = rects[side].width / rects[side].height;
      this[side].updateProjectionMatrix();
    }
  }

  // Once a frame, before anything reads the cameras
  update() {
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.controls.A.update();
    this.controls.B.update();
    if (this.orbiting) {
      const { orbit, B } = this;
      orbit.angle += this.orbitSpeed * dt;
      B.position.set(
        orbit.center.x + Math.sin(orbit.angle) * orbit.radius,
        orbit.center.y + orbit.height,
        orbit.center.z + Math.cos(orbit.angle) * orbit.radius,
      );
      // Facing the center, which also makes it the point that orbit mode turns about
      const before = B.quaternion.clone();
      this.controls.B.lookAt(orbit.center);
      if (this.easing) {
        const facing = B.quaternion.clone();
        B.quaternion.copy(before).slerp(facing, 1 - Math.exp(-dt * 5));
        this.easing = B.quaternion.angleTo(facing) > 1e-3;
      }
    }
    for (const each of ["A", "B"] as const) {
      this[each].updateMatrixWorld();
      this.draw(each);
    }
  }

  private activate(side: Side, steers: boolean) {
    const stops = steers && side === "B" && this.orbiting;
    if (side === this.active && !stops) {
      return;
    }
    this.active = side;
    if (stops) {
      this.orbiting = false;
    }
    this.enable();
    this.onChange?.();
  }

  private enable() {
    this.controls.A.enabled = this.active === "A";
    this.controls.B.enabled = this.active === "B" && !this.orbiting;
  }

  // A camera's marker: its frustum to the marker's length, and its cones as
  // rings on the sphere of that radius
  private draw(side: Side) {
    const camera = this[side];
    const cone = this.cones[side];
    const { length } = this;
    const key = [
      camera.aspect,
      length,
      cone?.coneFov0,
      cone?.coneFov,
      cone?.coneFoveate,
    ].join();
    if (key === this.drawn[side]) {
      return;
    }
    this.drawn[side] = key;

    const { geometry } = this.markers[side];
    const positions = geometry.getAttribute("position");
    const colors = geometry.getAttribute("color");
    let count = 0;
    const segment = (a: Point, b: Point, color: THREE.Color) => {
      for (const point of [a, b]) {
        positions.setXYZ(count, ...point);
        colors.setXYZ(count, color.r, color.g, color.b);
        count += 1;
      }
    };

    const tint = new THREE.Color(SIDE_COLORS[side]);
    const y = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * length;
    const x = y * camera.aspect;
    const corners: Point[] = [
      [-x, -y, -length],
      [x, -y, -length],
      [x, y, -length],
      [-x, y, -length],
    ];
    corners.forEach((corner, i) => {
      segment([0, 0, 0], corner, tint);
      segment(corner, corners[(i + 1) % 4], tint);
    });

    if (cone && cone.coneFoveate < 1) {
      for (const [degrees, shade] of [
        [cone.coneFov0, 1],
        [cone.coneFov, 0.5],
      ]) {
        const half = THREE.MathUtils.degToRad(Math.min(degrees, 360) / 2);
        const tone = new THREE.Color(shade, shade, shade);
        const at = (i: number): Point => {
          const turn = (i / RING) * Math.PI * 2;
          return [
            Math.cos(turn) * Math.sin(half) * length,
            Math.sin(turn) * Math.sin(half) * length,
            -Math.cos(half) * length,
          ];
        };
        for (let i = 0; i < RING; i += 1) {
          segment(at(i), at(i + 1), tone);
          if (i % (RING / 4) === 0) {
            segment([0, 0, 0], at(i), tone);
          }
        }
      }
    }
    geometry.setDrawRange(0, count);
    positions.needsUpdate = true;
    colors.needsUpdate = true;
  }
}

function marker(side: Side) {
  const geometry = new THREE.BufferGeometry();
  for (const name of ["position", "color"]) {
    geometry.setAttribute(
      name,
      new THREE.BufferAttribute(new Float32Array(VERTICES * 3), 3),
    );
  }
  // Over the splats, which write no depth
  const lines = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({
      vertexColors: true,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  lines.layers.set(MARKER_LAYER[side]);
  lines.frustumCulled = false;
  lines.renderOrder = 10;
  return lines;
}
