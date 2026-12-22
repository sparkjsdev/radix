// Generators with an instance's modifiers after them
import {
  SplatGenerator,
  type SplatModifier,
  type StoredSplats,
} from "@sparkjsdev/radix";

type Generator = SplatGenerator<StoredSplats>;

interface Branch {
  generator: Generator;
  next: WeakMap<SplatModifier, Branch>;
}

// Modifiers past which one made anew at each call is the likely cause
const MANY = 64;
let made = 0;

const roots = new WeakMap<Generator, Branch>();

// The generator followed by the modifiers in turn, in object space. The same
// functions in the same order give the same one, so instances share its
// programs, and a change of modifiers is a change of generator.
export function modifiedGenerator(
  base: Generator,
  modifiers: readonly SplatModifier[],
): Generator {
  if (!base.generateSplat) {
    throw new Error(
      "LodSelector: an instance's modifiers need a generator with a generateSplat",
    );
  }
  let branch: Branch = roots.get(base) ?? {
    generator: base,
    next: new WeakMap(),
  };
  roots.set(base, branch);
  for (const modifier of modifiers) {
    let next: Branch | undefined = branch.next.get(modifier);
    if (!next) {
      next = {
        generator: after(branch.generator, modifier),
        next: new WeakMap(),
      };
      branch.next.set(modifier, next);
      made += 1;
      if (made === MANY) {
        console.warn(
          `LodSelector: instances were given ${MANY} different modifiers, and each compiles programs of its own; make a modifier once and keep it`,
        );
      }
    }
    branch = next;
  }
  return branch.generator;
}

const after = (from: Generator, modifier: SplatModifier): Generator => ({
  generateSplat: (i, context = SplatGenerator.context) =>
    modifier(from.generateSplat!(i, context), context),
  bind: (data, context) => from.bind?.(data, context),
});
