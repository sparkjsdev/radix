# Add-on conventions

- An add-on imports the library by its package names, as an app does, and three
  as `three/webgpu`.
- Its `core/` and worker modules import only `@sparkjsdev/radix/core` from the
  library, so they run without three and the DOM.
