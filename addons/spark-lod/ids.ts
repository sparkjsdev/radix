// Ids unique across a page's pagers and selectors: a tree's, and an object's and its claim's
let trees = 0;
let objects = 0;

export const nextTreeId = () => (trees += 1);
export const nextObjectId = () => (objects += 1);
