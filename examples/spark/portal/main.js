// Spark's portal: a cottage and four characters, with two linked disks that
// move. Each disk shows the view from the other, and crossing one carries the
// camera through. Spark's custom splat fragment shader, the disk clip, is here
// a projection that extends ewa with an alpha part. Radix has no SplatSkinning,
// so the characters stand still where Spark sways them, nothing fades in, and
// the LoD files draw their leaves. Radix reads no LoD tree from SPZ, so this
// loads each scan's RAD file where Spark loads its LoD SPZ file. One
// SplatRenderer draws both views, where Spark has a second renderer for the
// second viewpoint's sort.
import GUI from "lil-gui";
import * as THREE from "three";
import {
  CameraControls,
  SplatCollection,
  SplatProjection,
  SplatRenderer,
  TSL,
                      
} from "@sparkjsdev/radix";
import { asset } from "../js/assets.js";
import { examplePage, windowRenderer } from "../js/page.js";
import { fileObject, loadSplatFile } from "../js/files.js";

const {
  Discard,
  If,
  abs,
  bool,
  dot,
  float,
  length,
  max,
  normalize,
  select,
  uint,
  uniform,
} = TSL;

const RENDER_TIMEOUT_MS = 120 * 1000;
const PORTAL_RADIUS = 1.0;
const PORTAL_CROSS_EPS = 1e-6;

const UNIVERSE   
               
               
                     
                       
    = [
  {
    name: "cozy cottage",
    file: "cozy-cottage-lod.rad",
    position: [0, -1, 0],
    quaternion: [0, 0, 0, 1],
  },
  {
    name: "toad",
    file: "toad-lod.rad",
    position: [0.5, 0, -0.5],
    quaternion: [
      0.15645282834721824, -0.04146967440804525, 0.9867925564627197,
      0.00657488527784835,
    ],
  },
  {
    name: "turkey",
    file: "turkey-lod.rad",
    position: [0, 0, -2],
    quaternion: [
      -0.443958268524857, -0.050133086580300315, 0.8942976756110581,
      -0.02488768440417606,
    ],
  },
  {
    name: "butterfly",
    file: "butterfly-ai-lod.rad",
    position: [-1, 0, -4.5],
    quaternion: [
      -0.28968658389767193, -0.00646881131936965, 0.9570976983098036,
      -0.0019579274470059634,
    ],
  },
  {
    name: "snowbot",
    file: "snowbot-lod.rad",
    position: [-3.5, 0, -5],
    quaternion: [1, 0, 0, 0],
  },
];

const page = examplePage("portal", {
  note: "no skinning: the characters stand still",
});
page.legend(
  "WASD + mouse to move, go through a portal to come out of the other",
);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  90,
  innerWidth / innerHeight,
  0.1,
  1000,
);
// The view through the portal, from the camera carried to the other disk
const camera2 = camera.clone();
scene.add(camera2);

// The controls move the camera in this frame, and a teleport moves the frame
const localFrame = new THREE.Group();
localFrame.add(camera);
scene.add(localFrame);

const renderer = await windowRenderer(camera);
const controls = new CameraControls({
  canvas: renderer.domElement,
  object: camera,
});
addEventListener("resize", () => {
  camera2.aspect = camera.aspect;
  camera2.updateProjectionMatrix();
});

// The disk in the view space of the camera being rendered. A radius above 0
// keeps only what shows through the disk behind its plane, one below 0 drops
// what lies behind the disk, and 0 clips nothing.
const disk = {
  center: uniform(new THREE.Vector3()),
  normal: uniform(new THREE.Vector3(0, 0, 1)),
  radius: uniform(0),
  twoSided: uniform(0, "uint"),
};
const ewa = SplatProjection.get("ewa");

SplatProjection.define("portalDisk", {
  extends: "ewa",
  varyings: { viewPosition: "vec3" },
  vertex: {
    placeCorner(ctx) {
      ewa.vertex.placeCorner(ctx);
      // A quad lies at its splat's view depth, so its view-space position interpolates exactly
      const clip = ctx.out.get("position");
      ctx.out
        .get("viewPosition")
        .assign(
          SplatProjection.unproject(
            clip.xy.div(clip.w),
            clip.w.negate(),
            ctx.view.projection,
          ),
        );
    },
  },
  fragment: {
    // After Spark's diskPortalFragment.glsl: the fragment's ray against the disk's plane
    alpha(ctx) {
      const position = ctx.varyings.viewPosition;
      If(disk.radius.notEqual(0.0), () => {
        const direction = normalize(position).toVar();
        const rayT = length(position).toVar();
        const diskNormal = normalize(disk.normal).toVar();
        const denom = dot(direction, diskNormal).toVar();
        const allowed = select(
          disk.twoSided.equal(uint(1)),
          abs(denom).greaterThan(1e-6),
          denom.lessThan(-1e-6),
        );

        const hitsDisk = bool(false).toVar();
        const t = float(0.0).toVar();
        If(allowed, () => {
          t.assign(dot(disk.center, diskNormal).div(denom));
          If(t.greaterThan(0.0), () => {
            const q = direction.mul(t).sub(disk.center).toVar();
            hitsDisk.assign(
              dot(q, q).lessThanEqual(disk.radius.mul(disk.radius)),
            );
          });
        });

        // A small bias against flicker at the plane
        const eps = max(float(1.0), abs(t)).mul(1e-4).toVar();
        If(disk.radius.greaterThan(0.0), () => {
          If(hitsDisk.not().or(rayT.lessThanEqual(t.add(eps))), () => {
            Discard();
          });
        }).Else(() => {
          If(hitsDisk.and(rayT.greaterThanEqual(t.sub(eps))), () => {
            Discard();
          });
        });
      });
      return SplatProjection.gaussianAlpha(ctx);
    },
  },
});

const splats = new SplatRenderer({
  renderer,
  method: "portalDisk",
  params: { maxStdDev: Math.sqrt(4) },
});
scene.add(splats);

const portal1 = new THREE.Object3D();
portal1.position.set(0, 0, -1);
scene.add(portal1);

const portal2 = new THREE.Object3D();
portal2.position.set(-3, 0, -4.5);
scene.add(portal2);

function setDisk(
  from              ,
  portal                ,
  radius        ,
  twoSided         ,
) {
  from.updateMatrixWorld(true);
  portal.updateMatrixWorld(true);
  const portalInCamera = portal.matrixWorld
    .clone()
    .premultiply(from.matrixWorld.clone().invert());
  const turn = new THREE.Quaternion();
  portalInCamera.decompose(
    disk.center.value                 ,
    turn,
    new THREE.Vector3(),
  );
  (disk.normal.value                 ).set(0, 0, 1).applyQuaternion(turn);
  disk.radius.value = radius;
  disk.twoSided.value = twoSided ? 1 : 0;
}

const portal1to2 = () =>
  portal1.matrixWorld.clone().invert().premultiply(portal2.matrixWorld);
const portal2to1 = () =>
  portal2.matrixWorld.clone().invert().premultiply(portal1.matrixWorld);

// Where the camera was a frame ago, to find crossings
const lastCameraWorld = new THREE.Vector3().setScalar(Number.NaN);

function portalPlane(matrixWorld               ) {
  const center = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  matrixWorld.decompose(center, turn, new THREE.Vector3());
  return {
    center,
    normal: new THREE.Vector3(0, 0, 1).applyQuaternion(turn).normalize(),
  };
}

// Where along the camera's step it crossed the disk of a portal that moved meanwhile, or null
function crossing(
  p0               ,
  p1               ,
  before               ,
  after               ,
  radius        ,
)                {
  const [plane0, plane1] = [portalPlane(before), portalPlane(after)];
  const d0 = p0.clone().sub(plane0.center).dot(plane0.normal);
  const d1 = p1.clone().sub(plane1.center).dot(plane1.normal);
  if (
    (d0 > PORTAL_CROSS_EPS && d1 > PORTAL_CROSS_EPS) ||
    (d0 < -PORTAL_CROSS_EPS && d1 < -PORTAL_CROSS_EPS)
  ) {
    return null;
  }
  const denom = d0 - d1;
  if (Math.abs(denom) < PORTAL_CROSS_EPS) {
    return null;
  }
  const t = d0 / denom;
  if (t < 0 || t > 1) {
    return null;
  }

  // The portal's center and normal at the crossing, about
  const hit = p0.clone().lerp(p1, t);
  const center = plane0.center.clone().lerp(plane1.center, t);
  const normal = plane0.normal.clone().lerp(plane1.normal, t).normalize();
  const offset = hit.sub(center);
  offset.addScaledVector(normal, -offset.dot(normal));
  return offset.lengthSq() > radius * radius ? null : t;
}

// Moves the frame so that the camera lands where the portal carries it
function teleport(through               ) {
  camera.updateMatrixWorld(true);
  localFrame.updateMatrixWorld(true);
  const cameraWorld = camera.matrixWorld.clone().premultiply(through);
  cameraWorld
    .multiply(camera.matrix.clone().invert())
    .decompose(localFrame.position, localFrame.quaternion, localFrame.scale);
  localFrame.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
}

function maybeTeleport(before1               , before2               ) {
  const now = camera.getWorldPosition(new THREE.Vector3());
  if (!Number.isFinite(lastCameraWorld.x)) {
    lastCameraWorld.copy(now);
    return;
  }
  portal1.updateMatrixWorld(true);
  portal2.updateMatrixWorld(true);
  const t1 = crossing(
    lastCameraWorld,
    now,
    before1,
    portal1.matrixWorld,
    PORTAL_RADIUS,
  );
  const t2 = crossing(
    lastCameraWorld,
    now,
    before2,
    portal2.matrixWorld,
    PORTAL_RADIUS,
  );
  if (t1 === null && t2 === null) {
    lastCameraWorld.copy(now);
    return;
  }
  teleport(
    t2 === null || (t1 !== null && t1 <= t2) ? portal1to2() : portal2to1(),
  );
  camera.getWorldPosition(lastCameraWorld);
}

let renderEnabled = true;
let lastMoved = 0;
const lastPosition = new THREE.Vector3().setScalar(Number.NEGATIVE_INFINITY);
const lastDirection = new THREE.Vector3();

const gui = new GUI({ title: "Settings" });
gui
  .add({ disableRender: () => (renderEnabled = false) }, "disableRender")
  .name("Disable render");

// The cottage first, then each character as it arrives
const objects                   = [];
async function load({
  name,
  file,
  position,
  quaternion,
}                           ) {
  const holder = new THREE.Object3D();
  holder.position.fromArray(position);
  holder.quaternion.fromArray(quaternion);
  scene.add(holder);
  holder.updateMatrixWorld(true);
  const loaded = await loadSplatFile(renderer, asset(file), {
    layout: "packedSplats",
    onProgress: page.progress(name),
  });
  objects.push(fileObject(loaded, { matrixWorld: holder.matrixWorld }));
  splats.collection = new SplatCollection(objects);
}

await load(UNIVERSE[0]);
page.ready(renderer);
void (async () => {
  for (const each of UNIVERSE.slice(1)) {
    await load(each);
  }
  page.status("");
})().catch(page.fail);

const before1 = new THREE.Matrix4();
const before2 = new THREE.Matrix4();

renderer.setAnimationLoop((time) => {
  controls.update();

  portal1.updateMatrixWorld(true);
  portal2.updateMatrixWorld(true);
  before1.copy(portal1.matrixWorld);
  before2.copy(portal2.matrixWorld);
  portal1.position.z = -1 + 0.4 * Math.sin(time / 1000);
  portal2.rotation.y = 0.5 * Math.sin(time / 1700);

  // A portal may sweep through the camera as well as the camera through it
  maybeTeleport(before1, before2);

  const now = performance.now();
  const cameraWorld = camera.getWorldPosition(new THREE.Vector3());
  const viewDirection = camera.getWorldDirection(new THREE.Vector3());
  if (
    cameraWorld.distanceTo(lastPosition) > 0.0001 ||
    viewDirection.dot(lastDirection) < 0.9999
  ) {
    lastMoved = now;
    renderEnabled = true;
    lastPosition.copy(cameraWorld);
    lastDirection.copy(viewDirection);
  }
  if (now - lastMoved > RENDER_TIMEOUT_MS) {
    renderEnabled = false;
  }
  if (!renderEnabled) {
    return;
  }

  // The portal nearest the middle of the view is the one looked through
  const toward = [portal1, portal2].map((portal) => {
    const to = portal.getWorldPosition(new THREE.Vector3()).sub(cameraWorld);
    const distance = to.length();
    return to.normalize().dot(viewDirection) / distance;
  });
  const usePortal1 = toward[0] > toward[1];
  const [far, near] = usePortal1 ? [portal2, portal1] : [portal1, portal2];
  camera.matrixWorld
    .clone()
    .premultiply(usePortal1 ? portal1to2() : portal2to1())
    .decompose(camera2.position, camera2.quaternion, camera2.scale);
  camera2.updateMatrixWorld(true);

  // What lies behind the far disk, from the carried camera
  setDisk(camera2, far, 1, true);
  renderer.autoClear = true;
  renderer.render(scene, camera2);

  // Then the main view over it, without what lies behind the near disk
  setDisk(camera, near, -1, true);
  renderer.autoClear = false;
  renderer.render(scene, camera);
});


//# sourceURL=examples/spark/portal/main.ts