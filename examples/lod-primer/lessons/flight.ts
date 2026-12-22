// The world of lessons 2 to 4: a flight of butterflies put together in the page, whose tree
// is built once, when the page starts, and kept, so each lesson gives a selector a copy of its nodes
import type { ArrayData } from "@sparkjsdev/radix";
import {
  buildLod,
  type LodBuilt,
  type LodFoveation,
} from "@sparkjsdev/radix/addons/spark-lod";
import type { Context } from "../lesson.js";
import { Session, levelArrays, look } from "../session.js";
import type { Pose, Stage } from "../stage.js";
import { flight } from "../subjects.js";
import { CutMirror, treeInfo, type TreeInfo } from "../trees.js";

export interface FlightWorld {
  session: Session;
  info: TreeInfo;
  // The cut as made on this thread, for the picture of the tree
  mirror: CutMirror;
  // The splats the tree was built from
  leaves: number;
  // The session's frame, and the picture's cut brought up to date
  frame(time: number): void;
}

// The flight's tree, its levels, and a copy of its nodes for the picture's cuts
let built:
  | Promise<{ tree: LodBuilt; info: TreeInfo; words: Uint32Array }>
  | undefined;

// Puts the flight together and builds its tree, once for the page: ahead of
// the lessons, or by the first of them that is visited
export function prepareFlight({ stage }: Context) {
  if (!built) {
    const phone = stage.tier.phone;
    const mine = flight(phone ? 3 : 4, phone ? 2 : 4)
      .then((splats) => buildLod(splats as ArrayData, { transfer: true }))
      .then(async (tree) => ({
        tree,
        info: await treeInfo(tree.splats),
        // A copy: each selector's worker takes the one it is given
        words: tree.lodNodes.bundles.lodNodes.channels.node.data.slice(),
      }));
    built = mine;
    // One that failed is made again by the next visit
    mine.catch(() => {
      if (built === mine) {
        built = undefined;
      }
    });
  }
  return built;
}

// The foveation of lessons 3 and 4: stronger than the add-on's default of 0.4
// outside 90 and 120 degrees, so that it shows
export const FOVEATION: LodFoveation = {
  coneFov0: 40,
  coneFov: 100,
  coneFoveate: 0.1,
};

// The minPixels of a slider's value: from 1 pixel to 64
export const pixelsOf = (value: number) => 64 ** value;

// At the height of the flight's middle
const START: Pose = { x: 0, y: 1.9, z: 4.6, yaw: 0, pitch: -0.04 };

// Puts the camera before the flight, looking across it, and the overview over its middle
export function standByFlight(stage: Stage) {
  const { viewer, plan } = stage;
  viewer.place(START);
  viewer.speed = 2.5;
  // A slow walk along the near edge, looking from side to side
  viewer.walk = (time) => ({
    ...START,
    x: 3.2 * Math.sin(time / 6),
    z: START.z - 1.6 + 1.6 * Math.cos(time / 9),
    yaw: 0.5 * Math.sin(time / 4.5),
  });
  plan.follow = undefined;
  plan.x.set(0);
  plan.y.set(1.9);
  plan.z.set(-2.6);
  plan.span.set(8.4);
  plan.yaw.set(0.5);
  plan.tilt.set(1);
  stage.marks = { reach: 12 };
  look.fine.value = Math.log2(0.01);
  look.coarse.value = Math.log2(0.6);
}

// A session over the flight's tree, drawn on the overview in the colors of its levels
export async function openFlight(ctx: Context): Promise<FlightWorld> {
  const { stage } = ctx;
  const { tree, info, words } = await prepareFlight(ctx);
  const session = new Session(stage, ctx.sound, { onError: ctx.fail });
  const levels = levelArrays(stage.renderer, info.level);
  session.owned.push(levels);
  const mirror = new CutMirror(words, info);
  const handle = session.selector.addTree({
    splats: tree.splats as ArrayData,
    lodNodes: tree.lodNodes.clone(),
  });
  session.add(handle, {}, { levels, top: info.top });
  // The picture's cut is made on this thread, so not for every cut that lands
  let due = false;
  let last = 0;
  session.onCut = () => {
    due = true;
  };
  return {
    session,
    info,
    mirror,
    leaves: info.leaves.length,
    frame(time) {
      session.frame(time);
      if (due && time - last > 0.15) {
        due = false;
        last = time;
        mirror.update(stage, {
          ...session.options,
          detail: session.instances[0].detail,
        });
      }
    },
  };
}
