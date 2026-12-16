// The lessons in order: the title (with why projections exist as its second step), eight lessons and the recap
                                          
import { dataPerObject } from "./lessons/dataPerObject.js";
import { fragmentParts } from "./lessons/fragmentParts.js";
import { moreThanColor } from "./lessons/moreThanColor.js";
import { oneSplatLesson } from "./lessons/oneSplat.js";
import { orderAndBlend } from "./lessons/orderAndBlend.js";
import { ownWords } from "./lessons/ownWords.js";
import { ownThePixel } from "./lessons/ownThePixel.js";
import { remix } from "./lessons/remix.js";
import { title } from "./lessons/title.js";
import { vertexParts } from "./lessons/vertexParts.js";

export const LESSONS           = [
  title,
  oneSplatLesson,
  fragmentParts,
  vertexParts,
  ownWords,
  ownThePixel,
  dataPerObject,
  orderAndBlend,
  moreThanColor,
  remix,
];


//# sourceURL=examples/projection-primer/lessons.ts