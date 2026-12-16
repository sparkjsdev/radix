// The walk check, radixLcc.checkWalk(), which npm run test:e2e runs once the
// scene shows: the walker stands on the ground with the eye at its height,
// and driven 2 m/s toward the nearest wall around it stops in front of it
// (its knee and chest spheres never sink into the mesh)
import * as THREE from "three";
                                                            
                                        

export async function checkWalk(
  camera              ,
  model                ,
  walker        ,
  collision                                   ,
)                                           {
  const wait = (ms        ) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  for (let i = 0; i < 300 && walker.state !== "grounded"; i += 1) {
    await wait(100);
  }
  const c = collision();
  if (walker.state !== "grounded" || !c) {
    return {
      ok: false,
      reason: `walker ${walker.state}, collision ${c ? "loaded" : "none"}`,
    };
  }
  const scale = model.scale.x;
  const toFile = model.matrixWorld.clone().invert();
  const eye = camera.position.clone().applyMatrix4(toFile);
  const ground = c.set.raycast(eye, walker.up.clone().negate(), 100 / scale);
  const height = ground ? ground.t * scale : Infinity;
  if (Math.abs(height - walker.settings.eyeHeight) > 0.05) {
    return {
      ok: false,
      reason: `eye ${height.toFixed(3)} above the ground, not ${walker.settings.eyeHeight}`,
    };
  }
  const radius = walker.settings.radius / scale;
  const knee = (walker.settings.stepHeight + walker.settings.radius) / scale;
  let wall                                               ;
  for (let k = 0; k < 16; k += 1) {
    const a = (k / 16) * Math.PI * 2;
    const side =
      Math.abs(walker.up.z) > 0.9
        ? new THREE.Vector3(1, 0, 0)
        : new THREE.Vector3(0, 0, 1);
    const s = side.clone().cross(walker.up).normalize();
    const t = walker.up.clone().cross(s).normalize();
    const dir = s
      .multiplyScalar(Math.cos(a))
      .add(t.multiplyScalar(Math.sin(a)));
    const hit = c.set.raycast(
      walker.feet.clone().addScaledVector(walker.up, knee),
      dir,
      6 / scale,
    );
    if (hit && hit.t > radius * 2 && (!wall || hit.t < wall.t)) {
      wall = { dir, t: hit.t };
    }
  }
  if (!wall) {
    return {
      ok: true,
      reason: `eye ${height.toFixed(3)} above the ground (no wall within 6 m)`,
    };
  }
  const start = walker.feet.clone();
  let closest = Infinity;
  walker.driveFor(
    wall.dir.clone().transformDirection(model.matrixWorld).multiplyScalar(2),
    (wall.t * scale) / 2 + 1,
  );
  const end = performance.now() + ((wall.t * scale) / 2 + 1.3) * 1000;
  while (performance.now() < end) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    for (const h of [knee, walker.settings.eyeHeight / scale - radius]) {
      const center = walker.feet.clone().addScaledVector(walker.up, h);
      c.set.sphere(
        center,
        radius * 2,
        (p) =>
          (closest = Math.min(
            closest,
            Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z),
          )),
      );
    }
  }
  const moved = walker.feet.clone().sub(start).dot(wall.dir);
  const ok = closest >= radius * 0.95;
  return {
    ok,
    reason: `eye ${height.toFixed(3)} m up; toward a wall ${(wall.t * scale).toFixed(2)} m away, moved ${(moved * scale).toFixed(2)} m, closest ${(closest * scale).toFixed(3)} m (radius ${walker.settings.radius})`,
  };
}


//# sourceURL=examples/lcc/walkCheck.ts