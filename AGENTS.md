# Conventions

How to write code in Radix. The API is described in its doc comments, and
commands are in `package.json`.

## API

- Each task has one way through the API.
- The app owns what it makes, and doc comments say when to free it.
- Argument types accept only valid values.
- Every type in a public signature is exported.
- Functions are static methods of the class they belong to. Free functions are
  the one-call entry points, such as `loadSplats`.
- A layer's `index.ts` exports by name only what an app would use. Tests import
  the rest from its file.

## Names

- File, function and script names say what they do.
- `core/` classes have plain names, such as `Splats`. Their TSL twins in `gpu/`
  have the prefix `Gpu` and the same method names.
- WebGPU-only classes live in `wgpu/` and have the prefix `Wgpu`.
- GPU objects are labeled `radix_` and a camelCase name, written out where the
  object is made, so a label in a WebGPU error can be searched for.

## Shaders and WebGL2

- CPU and TSL codecs share their bit layouts and change together.
- Values that change between renders are uniforms, so a change compiles nothing.
- Shaders index matrices with constants, since indices computed at run time are
  slow on WebGL2 on Metal.
- WebGL2 textures and pixel store settings go through three's state, whose cache
  answers reads without waiting for the GPU.

## Code

- Code is simple and direct, in short files with one purpose and plain types.
- A blank line separates groups of related lines.
- Loops over every splat reuse one record and allocate nothing.
- An error names a file by its name alone, since a URL may hold a token.

## Comments

- Every export and public member has a doc comment that a new reader understands
  without the code: what it is for, its unit, range and lifetime, and what null
  or unset means. Plain fields such as `x` and `y` need none.
- A doc comment explains its own terms, and puts several conditions in a list.
- Doc comments use three.js's JSDoc tags, `@param`, `@return` and `@default`,
  and leave types to the signature.
- Code is made clear first. An inline comment is for what code cannot show: a
  constraint, a workaround or a bit layout.
- Each comment stands on its own, and is as short as it can be while still
  clear.
- An example's `main.ts` and a script open with what they do and their usage.

## Docs

- Each fact has one home. What an export does is in its doc comment, and how the
  parts work together is on one docs page. A change updates that place.
- Docs are written in plain technical English, in whole sentences, with facts
  checked against the code.

## Pull requests

- A pull request says when a change to the drawn images is meant.
