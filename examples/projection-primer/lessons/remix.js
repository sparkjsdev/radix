// The recap: every member of a projection by name, over the galaxy, then the remixes
// one at a time, each with the source that draws it: first those under a vote
// (remixes/fresh.ts), which can be voted up or down, then those kept from earlier
// votes (remixes/kept.ts) in an order drawn anew on every visit. A button in the
// page's corner swaps the projection they extend, and while a vote is on another
// lists the votes as text to copy.
import {
  lightGalaxy,
  lightRemix,
  stageGalaxy,
  stageRemix,
               
              
} from "../lesson.js";
import { BASES, based, fieldsOf, shuffled, sourceOver } from "../remixes.js";
import { FRESH } from "../remixes/fresh.js";
import { KEPT } from "../remixes/kept.js";

const DOCS = "https://github.com/sparkjsdev/radix/blob/main/docs/projection.md";
const HUE = 285;
// The remixes under a vote, the vote and the corner's buttons show only when the page is opened with ?review=1
const REVIEW = new URLSearchParams(location.search).get("review") === "1";
const NEW = REVIEW ? FRESH : [];
const REMIXES = [...NEW, ...shuffled(KEPT)];
// The vote's round is part of the key, so an earlier round's votes do not count
const ROUND = 5;
const STORE = `radix-primer-remix-votes-${ROUND}`;
                          

// The remix shown, or -1 for the recap before the first
let at = -1;
let failed = "";
// The lesson's context while it shows, for the page's buttons
let shown                     ;
const votes                       = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}")           
             
          
     ;
  } catch {
    return {};
  }
})();

const cast = () => NEW.filter(({ name }) => votes[name]).length;

// The votes as text: the remixes voted up, those voted down, and the rest
function report() {
  const names = (vote       ) =>
    NEW.filter(({ name }) => votes[name] === vote)
      .map(({ name }) => name)
      .join(", ") || "none";
  return `Remix votes, round ${ROUND}, ${cast()} of ${NEW.length}\nup: ${names("up")}\ndown: ${names("down")}\nnot voted: ${names()}`;
}

// The page's corner, for a review (?review=1): a button that swaps the base, and while a vote is
// on one that opens the votes as text, with a button that copies them
const panel = (() => {
  const make =                                        (tag   , text = "") =>
    Object.assign(document.createElement(tag), { textContent: text });
  const root = Object.assign(make("div"), { id: "review", hidden: true });
  const base = Object.assign(make("button"), {
    title: "The projection the remixes extend",
  });
  const open = Object.assign(make("button"), { hidden: NEW.length === 0 });
  const box = Object.assign(make("div"), { className: "box", hidden: true });
  const text = Object.assign(make("textarea"), { readOnly: true, rows: 7 });
  const copy = make("button", "Copy");
  const close = make("button", "Close");
  box.append(text, copy, close);
  root.append(base, open, box);
  document.body.append(root);
  base.onclick = () =>
    shown &&
    setRemixBase(BASES[(BASES.indexOf(based.base) + 1) % BASES.length], shown);
  open.onclick = () => (box.hidden = !box.hidden);
  close.onclick = () => (box.hidden = true);
  copy.onclick = () => {
    text.select();
    void navigator.clipboard?.writeText(text.value).then(
      () => (copy.textContent = "Copied"),
      () => document.execCommand("copy"),
    );
  };
  return {
    show(on         ) {
      root.hidden = !on || !REVIEW;
    },
    update() {
      base.textContent = `base: ${based.base}`;
      open.textContent = `votes ${cast()}/${NEW.length}`;
      text.value = report();
      copy.textContent = "Copy";
      // Once every remix under the vote has one, the text shows by itself
      if (NEW.length > 0 && cast() === NEW.length) {
        box.hidden = false;
      }
    },
  };
})();

function show({ stage }         ) {
  failed = "";
  if (at < 0) {
    stageGalaxy(stage, HUE);
    return;
  }
  failed = stageRemix(stage, REMIXES[at], based.base);
}

// Shows the remix at a place in the list, which goes around
function stepTo(index        , ctx         ) {
  at = ((index % REMIXES.length) + REMIXES.length) % REMIXES.length;
  show(ctx);
}

// Shows a remix by its number from 1 in the list or its name, and returns its name. Without such a remix it changes nothing.
export function showRemix(which                 , ctx         ) {
  const index =
    typeof which === "number"
      ? which - 1
      : REMIXES.findIndex(({ name }) => name === which);
  if (!Number.isInteger(index) || index < 0 || index >= REMIXES.length) {
    return undefined;
  }
  stepTo(index, ctx);
  return REMIXES[at].name;
}

// Swaps the projection the remixes extend, and returns the one in use
export function setRemixBase(to        , ctx         ) {
  const base = BASES.find((each) => each === to);
  if (base && base !== based.base) {
    based.base = base;
    panel.update();
    if (shown && at >= 0) {
      show(ctx);
      ctx.refresh();
    }
  }
  return based.base;
}

function vote(to      , ctx         ) {
  if (at < 0 || at >= NEW.length) {
    return;
  }
  const { name } = REMIXES[at];
  votes[name] = to;
  try {
    localStorage.setItem(STORE, JSON.stringify(votes));
  } catch {
    // The votes then last as long as the page
  }
  panel.update();
  if (to === "up") {
    ctx.aha();
  }
  // On to the next without a vote, or after the last vote to the remix that follows
  const next = NEW.findIndex(
    (_, k) => !votes[NEW[(at + 1 + k) % NEW.length].name],
  );
  stepTo(next < 0 ? at + 1 : (at + 1 + next) % NEW.length, ctx);
}

export const remix         = {
  heading: "Remixes",
  hue: HUE,
  textured: true,
  enter(ctx) {
    shown = ctx;
    show(ctx);
    panel.update();
    panel.show(true);
  },
  leave({ stage }) {
    shown = undefined;
    stage.backdrop = undefined;
    panel.show(false);
  },
  screen: () => {
    if (at < 0) {
      return {
        heading: "Every field at once",
        next: "Remixes ›",
        caption: `Those are all the fields of a projection. This page uses them too: an \`alpha\` part draws the text, \`projectionData\` colors each chip, and \`material\` adds the glow. Next are ${KEPT.length} short projections with their source, to read and borrow from.`,
        code: "SplatProjection.define(name, {\n  extends,                                    // lesson 2\n  fragment: { distanceSquared, alpha, color,  // 2, 5\n    outputs },                                // 8\n  vertex: { decode, quadSize, placeCorner,    // 3\n    center },\n  input, project, headWords, eyeWords,\n    varyings,                                 // 4\n  bind,                                       // 6\n  sortDistance, material });                  // 7",
        chips: [
          {
            id: "docs",
            label: "Docs",
            name: "The projection docs",
            action: true,
          },
        ],
        prompt: "The full reference:",
        hint: NEW.length
          ? `${NEW.length} new projections to vote on, then the ${KEPT.length} kept so far`
          : undefined,
      };
    }
    const { name, note } = REMIXES[at];
    const fresh = at < NEW.length;
    return {
      caption: `${NEW.length ? (fresh ? "New " : "Kept ") : ""}${fresh ? at + 1 : at - NEW.length + 1} of ${fresh ? NEW.length : KEPT.length}: \`${name}\`. ${failed || `Sets ${fieldsOf(REMIXES[at])}. ${note}`}`,
      code: `SplatProjection.define("${name}", ${sourceOver(REMIXES[at], based.base)});`,
      codeSize: 9.5,
      chips: [
        ...(fresh
          ? [
              {
                id: "down",
                label: "👎",
                name: "Vote this remix down",
                lit: votes[name] === "down",
              },
              {
                id: "up",
                label: "👍",
                name: "Vote this remix up",
                lit: votes[name] === "up",
              },
            ]
          : []),
        { id: "back", label: "‹", name: "The remix before", action: true },
        { id: "next", label: "›", name: "The next remix", action: true },
        {
          id: "docs",
          label: "Docs",
          name: "The projection docs",
          action: true,
        },
      ],
      prompt: fresh ? "Vote, or step through:" : "Step through them:",
      hint: "drag to rotate, scroll or pinch to zoom",
    };
  },
  // The way on leads from the recap to the first remix, and the way back from a remix to the recap
  step(by, ctx) {
    if (by > 0 && at < 0) {
      stepTo(0, ctx);
    } else if (by < 0 && at >= 0) {
      at = -1;
      show(ctx);
    } else {
      return false;
    }
    return true;
  },
  chip(id, ctx) {
    if (id === "docs") {
      window.open(DOCS, "_blank", "noopener");
    } else if (id === "up" || id === "down") {
      vote(id, ctx);
    } else {
      stepTo(at + (id === "next" ? 1 : -1), ctx);
      ctx.stage.pool.ripple(0, 0, 0, 0.8);
    }
  },
  // Up and down vote on a remix under the vote, the comma and the period step through them all, and b swaps the base
  key(key, ctx) {
    if (
      (key === "ArrowUp" || key === "ArrowDown") &&
      at >= 0 &&
      at < NEW.length
    ) {
      vote(key === "ArrowUp" ? "up" : "down", ctx);
    } else if (key === "." || key === ",") {
      stepTo(at + (key === "." ? 1 : -1), ctx);
    } else if (key === "b") {
      setRemixBase(BASES[(BASES.indexOf(based.base) + 1) % BASES.length], ctx);
    } else {
      return false;
    }
    return true;
  },
  frame(_dt, { stage }) {
    if (at >= 0) {
      lightRemix(stage, REMIXES[at]);
    }
    lightGalaxy(stage);
  },
};


//# sourceURL=examples/projection-primer/lessons/remix.ts