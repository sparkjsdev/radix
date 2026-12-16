// Chips of glass. A chip's edge is drawn by thin splats that each lie along it,
// placed on outlines a little inside the chip, so the edge stays sharp with few
// splats; and since each of them knows which way the edge faces, the pool's
// generator lights it from where the pointer is.
import * as THREE from "three";
import { GpuSplatMath, TSL } from "@sparkjsdev/radix";
import { Rows, quatCode, rasterRows } from "./glyphs.js";
                                       

const { dot, max, normalize, select, uniform, vec3 } = TSL;

// The light over the flat layer: its place, in the layer's units, and its height over the layer
export const glassLight = uniform(new THREE.Vector3(0, 0, 120));

// An edge splat's color is not a color but how it takes light: how much it shows facing
// the light, how much facing away, where glass gathers the light that crossed it, and
// how much in any light, each 0 to 1. Their sum may pass 1, which shows as white over the chip's color.
export const glassLook       = ({ center, worldQuat, scales, rgb }) => {
  const outward = GpuSplatMath.quatRotate(worldQuat, vec3(0, 1, 0)).xy;
  const toLight = normalize(
    vec3(glassLight.xy.sub(center.xy), glassLight.z),
  ).xy;
  const facing = dot(outward, toLight).toVar();
  const toward = max(facing, 0);
  const away = max(facing.negate(), 0);
  const level = rgb.z
    .add(rgb.x.mul(toward.mul(toward)).mul(2.4))
    .add(rgb.y.mul(away.mul(away)).mul(2));
  // Only the long splats are edges
  return {
    rgb: select(scales.x.greaterThan(scales.y.mul(1.2)), vec3(level), rgb),
  };
};

// Splats along a pill's outline, a distance inside it, clockwise from the top left so that
// each one's own y axis points out of the pill. from and to are shares of the way around.
function outline(
  rows      ,
  width        ,
  height        ,
  inset        ,
  along        ,
  across        ,
  z        ,
  light                          ,
  opacity        ,
  from = 0,
  to = 1,
) {
  const radius = height / 2 - inset;
  const half = width / 2 - height / 2;
  const cap = Math.PI * radius;
  const around = 4 * half + 2 * cap;
  const count = Math.max(1, Math.round(((to - from) * around) / (2 * along)));
  for (let k = 0; k < count; k += 1) {
    let s =
      ((((from + ((k + 0.5) / count) * (to - from)) % 1) + 1) % 1) * around;
    let x        ;
    let y        ;
    let angle        ;
    if (s < 2 * half) {
      [x, y, angle] = [s - half, radius, 0];
    } else if ((s -= 2 * half) < cap) {
      const a = Math.PI / 2 - s / radius;
      [x, y, angle] = [
        half + Math.cos(a) * radius,
        Math.sin(a) * radius,
        a - Math.PI / 2,
      ];
    } else if ((s -= cap) < 2 * half) {
      [x, y, angle] = [half - s, -radius, Math.PI];
    } else {
      const a = -Math.PI / 2 - (s - 2 * half) / radius;
      [x, y, angle] = [
        -half + Math.cos(a) * radius,
        Math.sin(a) * radius,
        a - Math.PI / 2,
      ];
    }
    rows.push(
      x,
      y,
      z,
      along,
      across,
      0,
      light[0],
      light[1],
      light[2],
      opacity,
      quatCode(0, 0, Math.sin(angle / 2), Math.cos(angle / 2)),
    );
  }
}

// A chip of a size, in gray levels that the chip's look colors: a shadow, a see-through
// body that is lighter at its top and bottom, and the edges
export function glassRows(width        , height        ) {
  const pill = (g                          , inset        , drop        ) => {
    g.beginPath();
    g.roundRect(
      inset,
      inset + drop,
      width - 2 * inset,
      height - 2 * inset,
      (height - 2 * inset) / 2,
    );
    g.fill();
  };
  const rows = rasterRows(
    width,
    height + 6,
    (g) => {
      g.fillStyle = "#000";
      pill(g, 0, 5);
    },
    { density: 1 / 4, sigma: 0.5, z: -1.2, opacity: 0.32 },
  );
  rasterRows(
    width,
    height,
    (g) => {
      const shade = g.createLinearGradient(0, 0, 0, height);
      shade.addColorStop(0, "#d9d9d9");
      shade.addColorStop(0.45, "#8a8a8a");
      shade.addColorStop(1, "#c6c6c6");
      g.fillStyle = shade;
      pill(g, 1.5, 0);
    },
    { density: 1 / 3, sigma: 0.5, z: -1, opacity: 0.62 },
    rows,
  );

  // The rim catches the light, the bevel inside it glows on the far side, and a gloss sits under the top edge
  outline(rows, width, height, 0.9, 1.6, 0.5, -0.9, [1, 0.3, 0.34], 0.95);
  outline(rows, width, height, 3.6, 2.2, 1.5, -0.9, [0, 1, 0.1], 0.6);
  const top =
    (width - height) /
    (2 * (width - height) + 2 * Math.PI * (height / 2 - 6.2));
  outline(
    rows,
    width,
    height,
    6.2,
    2.4,
    1.1,
    -0.8,
    [0.4, 0, 1],
    0.4,
    -0.03,
    top * 0.8,
  );
  return rows;
}


//# sourceURL=examples/projection-primer/glass.ts