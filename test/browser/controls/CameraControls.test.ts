import * as THREE from "three";
import { CameraControls } from "@sparkjsdev/radix";
import { expect, test, vi } from "vitest";

const frame = () => new Promise((resolve) => setTimeout(resolve, 16));

function make() {
  const canvas = document.createElement("canvas");
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 5);
  const controls = new CameraControls({ canvas, object: camera });
  controls.settings = {
    ...CameraControls.DEFAULTS,
    invertLookX: false,
    invertLookY: false,
    inertia: { look: 0, move: 0, pointerLook: 0, pointerMove: 0 },
  };
  controls.lookAt(new THREE.Vector3());
  return { canvas, camera, controls };
}

function pointer(
  canvas: HTMLCanvasElement,
  type: string,
  x: number,
  y: number,
  button = 0,
) {
  const event = new PointerEvent(type, {
    pointerId: 1,
    pointerType: "mouse",
    button,
    clientX: x,
    clientY: y,
    bubbles: true,
  });
  // Event times follow performance.now(), which the glide test stubs
  Object.defineProperty(event, "timeStamp", { value: performance.now() });
  canvas.dispatchEvent(event);
}

test("CameraControls lookAt and getTarget agree", () => {
  const { camera, controls } = make();
  try {
    const target = new THREE.Vector3(1, 2, -3);
    controls.lookAt(target);
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const expected = target.clone().sub(camera.position).normalize();
    expect(controls.getTarget().distanceTo(target), "target").toBeLessThan(
      1e-4,
    );
    expect(forward.distanceTo(expected), "forward").toBeLessThan(1e-4);
  } finally {
    controls.dispose();
  }
});

test("CameraControls switching fly / orbit keeps the pose", async () => {
  const { camera, controls } = make();
  try {
    controls.update();
    const position = camera.position.clone();
    const quaternion = camera.quaternion.clone();
    controls.settings.mode = "orbit";
    await frame();
    controls.update();
    controls.settings.mode = "fly";
    await frame();
    controls.update();
    expect(camera.position.distanceTo(position), "position").toBeLessThan(1e-4);
    expect(camera.quaternion.angleTo(quaternion), "rotation").toBeLessThan(
      1e-5,
    );
  } finally {
    controls.dispose();
  }
});

test("CameraControls keys move, drags turn and orbit, a double press slides", async () => {
  const { canvas, camera, controls } = make();
  try {
    controls.update();
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    for (let i = 0; i < 5; i += 1) {
      await frame();
      controls.update();
    }
    document.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    expect(camera.position.z, "W").toBeLessThan(4.99);
    expect(Math.abs(camera.position.x), "W").toBeLessThanOrEqual(1e-6);

    const position = camera.position.clone();
    const quaternion = camera.quaternion.clone();
    pointer(canvas, "pointerdown", 100, 100);
    pointer(canvas, "pointermove", 200, 100);
    await frame();
    controls.update();
    pointer(canvas, "pointerup", 200, 100);
    const yaw = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ").y;
    expect(camera.position.distanceTo(position), "fly drag").toBeLessThan(1e-4);
    expect(yaw, "fly drag").toBeLessThan(-0.2);

    // A second press soon after the first slides forward on an upward drag
    const turned = camera.quaternion.clone();
    const before = camera.position.clone();
    pointer(canvas, "pointerdown", 100, 200);
    pointer(canvas, "pointermove", 100, 100);
    await frame();
    controls.update();
    pointer(canvas, "pointerup", 100, 100);
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const step = camera.position.clone().sub(before);
    expect(camera.quaternion.angleTo(turned), "slide").toBeLessThanOrEqual(
      1e-6,
    );
    expect(step.dot(forward), "slide").toBeGreaterThan(0.1);

    // Past the double press, so the next press is not a second one
    await new Promise((resolve) =>
      setTimeout(resolve, controls.settings.doublePressMs + 50),
    );
    camera.quaternion.copy(quaternion);
    controls.settings.mode = "orbit";
    const target = controls.getTarget();
    const distance = controls.distance;
    pointer(canvas, "pointerdown", 100, 100);
    pointer(canvas, "pointermove", 180, 140);
    await frame();
    controls.update();
    pointer(canvas, "pointerup", 180, 140);
    const radius = camera.position.distanceTo(target);
    expect(controls.getTarget().distanceTo(target), "orbit").toBeLessThan(1e-4);
    expect(Math.abs(radius - distance), "orbit radius").toBeLessThan(1e-4);
    expect(camera.quaternion.angleTo(quaternion), "orbit").toBeGreaterThan(0.1);
  } finally {
    controls.dispose();
  }
});

test("CameraControls a released orbit drag glides, also after a short pause, not after a long one", () => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const { canvas, camera, controls } = make();
  try {
    controls.settings = {
      ...controls.settings,
      mode: "orbit",
      inertia: { ...controls.settings.inertia, pointerLook: 0.15 },
    };
    controls.update();
    const frames = (ms: number) => {
      for (let t = 0; t < ms; t += 16) {
        now += 16;
        controls.update();
      }
    };
    const glide = (pause: number) => {
      pointer(canvas, "pointerdown", 100, 100);
      for (let i = 1; i <= 5; i += 1) {
        now += 16;
        pointer(canvas, "pointermove", 100 + i * 20, 100);
        controls.update();
      }
      frames(pause);
      pointer(canvas, "pointerup", 200, 100);
      const released = camera.quaternion.clone();
      frames(150);
      now += controls.settings.doublePressMs;
      return camera.quaternion.angleTo(released);
    };
    const [quick, short, long] = [glide(0), glide(40), glide(250)];
    expect(quick, "no pause").toBeGreaterThan(0.05);
    expect(short, "40 ms").toBeGreaterThan(0.02);
    expect(long, "250 ms").toBeLessThan(1e-6);
  } finally {
    controls.dispose();
    clock.mockRestore();
  }
});

test("CameraControls orbit zoom stays within the distance limits", async () => {
  const { canvas, camera, controls } = make();
  try {
    controls.settings = {
      ...controls.settings,
      mode: "orbit",
      minDistance: 1,
      maxDistance: 10,
    };
    const target = controls.getTarget();
    controls.update();
    const zoom = async (deltaY: number) => {
      canvas.dispatchEvent(
        new WheelEvent("wheel", { deltaY, cancelable: true }),
      );
      await frame();
      controls.update();
      return camera.position.distanceTo(target);
    };
    const nearest = await zoom(-100000);
    const farthest = await zoom(100000);
    expect(Math.abs(nearest - 1), "nearest").toBeLessThan(1e-4);
    expect(Math.abs(farthest - 10), "farthest").toBeLessThan(1e-4);
    expect(controls.getTarget().distanceTo(target), "target").toBeLessThan(
      1e-4,
    );
  } finally {
    controls.dispose();
  }
});
