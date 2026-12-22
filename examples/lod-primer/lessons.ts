// The lessons in order: the title (with why level of detail exists as its second part), nine lessons and the recap
import type { Lesson } from "./lesson.js";
import { budget } from "./lessons/budget.js";
import { build } from "./lessons/build.js";
import { cut } from "./lessons/cut.js";
import { loop } from "./lessons/loop.js";
import { many } from "./lessons/many.js";
import { pool } from "./lessons/pool.js";
import { recap } from "./lessons/recap.js";
import { scenarios } from "./lessons/scenarios.js";
import { streaming } from "./lessons/streaming.js";
import { title } from "./lessons/title.js";
import { tree } from "./lessons/tree.js";

export const LESSONS: Lesson[] = [
  title,
  tree,
  cut,
  budget,
  loop,
  streaming,
  pool,
  many,
  scenarios,
  build,
  recap,
];
