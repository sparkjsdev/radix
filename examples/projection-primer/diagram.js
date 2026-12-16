// Lesson 1's picture, all from uniforms so that every value can change live: one
// splat with its three axes and a ring at one standard deviation in each of its
// planes, and around it an eye or two, a screen, and the ellipse each eye sees on
// it, with rays from the eye through the ellipse to the splat
import * as THREE from "three";
import {
  GpuSplatMath,
  GpuSplats,
  TSL,
                      
                      
               
} from "@sparkjsdev/radix";

const {
  If,
  cos,
  float,
  floor,
  mix,
  select,
  sin,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
} = TSL;
const { quatRotate } = GpuSplatMath;

// Dots per ring, axis, edge of the screen, ellipse, half-axis of an ellipse, and ray
const RING = 120;
const AXIS = 40;
const EDGE = 60;
const OUTLINE = 140;
const HALF = 24;
const RAYS = 8;
const RAY = 36;
const DOT = 0.009;
// Each eye's color
const TINTS = [vec3(1, 0.84, 0.42), vec3(0.42, 0.94, 1)];

// The ellipse an eye sees: its middle on the screen and its two half-axes
const seen = () => ({
  middle: uniform(new THREE.Vector2()),
  major: uniform(new THREE.Vector2(0.1, 0)),
  minor: uniform(new THREE.Vector2(0, 0.1)),
});

export const diagram = {
  // The splat
  center: uniform(new THREE.Vector3()),
  quat: uniform(new THREE.Vector4(0, 0, 0, 1)),
  scales: uniform(new THREE.Vector3(0.5, 0.25, 0.19)),
  rgb: uniform(new THREE.Color(1, 1, 1)),
  opacity: uniform(0),
  // How much of the axes and rings shows, of the eyes, screen and rays, and of the second eye
  wire: uniform(0),
  rig: uniform(0),
  second: uniform(0),
  // The screen: its place along z, facing +z, and half its size
  plane: uniform(0),
  half: uniform(new THREE.Vector2(0.6, 0.4)),
  // The head, between the eyes
  head: uniform(new THREE.Vector3(0, 0, 1.25)),
  eyes: [
    uniform(new THREE.Vector3(0, 0, 1.25)),
    uniform(new THREE.Vector3(0, 0, 1.25)),
  ],
  images: [seen(), seen()],
};

const sigma = new THREE.Matrix3();
const turn = new THREE.Matrix4();
const quat = new THREE.Quaternion();

// Sets the ellipse an eye sees: the splat's covariance through the projection's slope at its center, as ewa's project has it
export function cast(eye        ) {
  const at = diagram.eyes[eye].value                 ;
  const center = diagram.center.value                 ;
  const scales = diagram.scales.value                 ;
  const q = diagram.quat.value                 ;
  const [dx, dy, depth] = [center.x - at.x, center.y - at.y, at.z - center.z];
  const reach = (at.z - (diagram.plane.value          )) / depth;

  // The covariance: the rotation's columns scaled, times their transpose
  const r = sigma.setFromMatrix4(
    turn.makeRotationFromQuaternion(quat.set(q.x, q.y, q.z, q.w)),
  ).elements;
  const cov = (i        , j        ) =>
    r[i] * r[j] * scales.x ** 2 +
    r[3 + i] * r[3 + j] * scales.y ** 2 +
    r[6 + i] * r[6 + j] * scales.z ** 2;
  // A step of the splat along z moves its place on the screen by this much of x and y
  const [sx, sy] = [dx / depth, dy / depth];
  const a =
    (cov(0, 0) + 2 * sx * cov(0, 2) + sx * sx * cov(2, 2)) * reach * reach;
  const d =
    (cov(1, 1) + 2 * sy * cov(1, 2) + sy * sy * cov(2, 2)) * reach * reach;
  const b =
    (cov(0, 1) + sx * cov(1, 2) + sy * cov(0, 2) + sx * sy * cov(2, 2)) *
    reach *
    reach;

  // Its axes
  const [mean, apart] = [(a + d) / 2, Math.hypot((a - d) / 2, b)];
  const angle = 0.5 * Math.atan2(2 * b, a - d);
  const [long, short] = [
    Math.sqrt(mean + apart),
    Math.sqrt(Math.max(mean - apart, 0)),
  ];
  const image = diagram.images[eye];
  (image.middle.value                 ).set(
    at.x + dx * reach,
    at.y + dy * reach,
  );
  (image.major.value                 ).set(
    Math.cos(angle) * long,
    Math.sin(angle) * long,
  );
  (image.minor.value                 ).set(
    -Math.sin(angle) * short,
    Math.cos(angle) * short,
  );
}

const u = diagram;
const PARTS = {
  rings: 3 * RING,
  axes: 3 * AXIS,
  screen: 4 * EDGE,
  image: OUTLINE + 2 * HALF,
  rays: RAYS * RAY,
};
const COUNT =
  1 +
  PARTS.rings +
  PARTS.axes +
  PARTS.screen +
  2 * PARTS.image +
  2 * PARTS.rays +
  3;

const generator                 = {
  generateSplat: (index) => {
    const f = float(uint(index)).toVar();
    const center = vec3(0).toVar();
    const scales = vec3(0).toVar();
    const quatNode = vec4(0, 0, 0, 1).toVar();
    const rgb = vec3(1).toVar();
    const opacity = float(0).toVar();
    const dot = (
      place         ,
      size         ,
      color         ,
      alpha                  ,
    ) => {
      center.assign(place);
      scales.assign(vec3(size));
      rgb.assign(color);
      opacity.assign(alpha);
    };
    // A place of the splat's own frame, where 1 is a standard deviation
    const onSplat = (unit         ) =>
      u.center.add(quatRotate(u.quat, unit.mul(u.scales)));
    // Which piece of a part a dot is in, and how far along it, 0 to 1
    const along = (start        , per        ) => {
      const j = f.sub(start).toVar();
      const piece = floor(j.div(per)).toVar();
      return { piece, t: j.sub(piece.mul(per)).div(per).toVar() };
    };
    const pick = (piece         , a         , b         , c         ) =>
      select(piece.lessThan(0.5), a, select(piece.lessThan(1.5), b, c));
    const onImage = (eye        , c         , s         ) => {
      const { middle, major, minor } = u.images[eye];
      return vec3(
        middle.add(major.mul(c)).add(minor.mul(s)),
        u.plane.add(0.004),
      );
    };
    const shown = (eye        ) => (eye === 0 ? u.rig : u.rig.mul(u.second));

    let start = 1;
    let chain = If(f.lessThan(0.5), () => {
      center.assign(u.center);
      scales.assign(u.scales);
      quatNode.assign(u.quat);
      rgb.assign(u.rgb);
      opacity.assign(u.opacity);
    });
    const part = (count        , body                         ) => {
      const from = start;
      start += count;
      chain = chain.ElseIf(f.lessThan(start - 0.5), () => body(from));
    };

    part(PARTS.rings, (from) => {
      const { piece, t } = along(from, RING);
      const [c, s] = [cos(t.mul(Math.PI * 2)), sin(t.mul(Math.PI * 2))];
      dot(
        onSplat(pick(piece, vec3(c, s, 0), vec3(0, c, s), vec3(s, 0, c))),
        u.wire.mul(DOT),
        vec3(0.8, 0.92, 1),
        u.wire.mul(0.85),
      );
    });
    part(PARTS.axes, (from) => {
      const { piece, t } = along(from, AXIS);
      const reach = t.mul(2).sub(1);
      dot(
        onSplat(
          pick(piece, vec3(reach, 0, 0), vec3(0, reach, 0), vec3(0, 0, reach)),
        ),
        u.wire.mul(DOT),
        pick(piece, vec3(1, 0.5, 0.5), vec3(0.55, 1, 0.6), vec3(0.55, 0.72, 1)),
        u.wire,
      );
    });
    part(PARTS.screen, (from) => {
      const { piece, t } = along(from, EDGE);
      const reach = t.mul(2).sub(1);
      const flat = select(
        piece.lessThan(0.5),
        vec2(reach, -1),
        select(
          piece.lessThan(1.5),
          vec2(1, reach),
          select(
            piece.lessThan(2.5),
            vec2(reach.negate(), 1),
            vec2(-1, reach.negate()),
          ),
        ),
      );
      dot(
        vec3(flat.mul(u.half), u.plane),
        u.rig.mul(DOT * 0.8),
        vec3(0.82, 0.82, 1),
        u.rig.mul(0.6),
      );
    });
    for (const eye of [0, 1]) {
      part(PARTS.image, (from) => {
        const j = f.sub(from).toVar();
        const t = j.div(OUTLINE).mul(Math.PI * 2);
        const half = along(from + OUTLINE, HALF);
        const reach = half.t.mul(2).sub(1);
        const place = select(
          j.lessThan(OUTLINE - 0.5),
          onImage(eye, cos(t), sin(t)),
          select(
            half.piece.lessThan(0.5),
            onImage(eye, reach, float(0)),
            onImage(eye, float(0), reach),
          ),
        );
        dot(place, shown(eye).mul(DOT), TINTS[eye], shown(eye));
      });
    }
    for (const eye of [0, 1]) {
      part(PARTS.rays, (from) => {
        const { piece, t } = along(from, RAY);
        const angle = piece.div(RAYS).mul(Math.PI * 2);
        const at = u.eyes[eye];
        // From the eye through the ellipse to the splat's depth
        const through = onImage(eye, cos(angle), sin(angle)).sub(at).toVar();
        const far = at.add(through.mul(u.center.z.sub(at.z).div(through.z)));
        dot(
          mix(at, far, t),
          shown(eye).mul(DOT * 0.5),
          TINTS[eye],
          shown(eye).mul(0.4),
        );
      });
    }
    part(3, (from) => {
      const which = f.sub(from);
      const place = pick(which, u.eyes[0], u.eyes[1], u.head);
      const level = pick(
        which,
        u.rig,
        u.rig.mul(u.second),
        u.rig.mul(u.second),
      );
      dot(
        place,
        level.mul(pick(which, float(0.034), float(0.034), float(0.02))),
        pick(which, TINTS[0], TINTS[1], vec3(1)),
        level,
      );
    });

    return GpuSplats.Splat(center, scales, quatNode, rgb, opacity, uint(index));
  },
};

export const diagramObject                 = { generator, count: COUNT };


//# sourceURL=examples/projection-primer/diagram.ts