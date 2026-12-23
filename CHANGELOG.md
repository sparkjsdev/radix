# Changelog

What changed for apps in each release of `@sparkjsdev/radix`. Changes to the
repo's own tests, scripts and examples are left out. Radix is experimental:
before 1.0, any release may hold breaking changes.

## Unreleased

Nothing yet.

## 0.0.2 (2026-12-16)

[All commits since 0.0.1](https://github.com/sparkjsdev/radix/compare/e36742e...478d746)

### Breaking changes

- **three.js 0.187.0 or later is required** (it was 0.186.0).
- **Radix imports three only as `three/webgpu`.** An import map needs an entry
  for `three/webgpu`, and one for `three` only if the app imports it.
- **`createRenderer` no longer reads the page's URL.** The parameters `gpu`,
  `hdr`, `profile`, `timing`, `multiview` and `direct` have no effect. Pass the
  options `backend`, `hdr`, `profile`, `timing`, `multiview` and `directCanvas`.
- **`CameraControls` no longer saves settings in local storage.** The
  `storageKey` option, `save()` and the `personal` option of `reset()` are gone.
  An app that keeps settings saves `controls.settings` itself.
- **SPZ files no longer hold Radix's LoD tree or PBR data.** The `pbr` and `lod`
  options of `SpzFile.write` are gone, as are `lodTree` and `pbr` in the result
  of `SpzFile.unpack`. SPZ files written by 0.0.1 still load, without that data:
  one with a LoD tree becomes a plain list of all its nodes, coarse ones
  included. Use RDX to keep both.
- **Storage arrays accept only compute writers.** `GpuArrays` made with
  `storage: true` refuse a `GpuArrayWriter`: use a `WgpuArrayWriter`. Their
  storage channels are now three's `StorageArrayTexture`.
- **A splat draw's `fragmentNode` is an output struct.** It was a color, so a
  material change that wraps it as one no longer compiles. To change the color,
  define a projection with `SplatProjection.define` that extends the method in
  use and has its own fragment `color`, and set it as `splatRenderer.method`.

### Added

- Apps can define their own splat projections: `SplatProjection.define`
  registers one under a name, to set as `splatRenderer.method`. A definition can
  extend a built-in projection or stand alone, take data per object
  (`SplatObject.projectionData`) and set the blend and depth state. See
  [Projections](docs/projection.md).
- Splats can be drawn in a pass with multiple render targets, with any method. A
  projection can write named outputs to the targets, and
  `SplatRenderer.blendOutputs` sets their blend modes.
- `sortRadial` and `sortDepthBias`, on renderers and views, sort splats by depth
  instead of by distance from the head.
- The `gpuOnly` option of `WgpuBuffer`, for scratch buffers the CPU never fills.
- `meta.flags` on splats read from SPZ: the flags byte of the file's header.
- CommonJS code can load the package with `require()`, in Node versions that can
  require ES modules.
- The published types document every export and public member.

### Changed

- The GPU sort no longer stalls the calling thread when its scratch buffers
  grow.
- Texture uploads, readbacks and copies on WebGL2 no longer wait for the GPU to
  answer state queries.
- Shaders that decompose covariances run faster on WebGL2 on Metal, and the axes
  they find are more accurate.
- The package includes `THIRD_PARTY_NOTICES.txt`.

### Fixed

- Compute dispatches work with three.js r187.
- Disposing a renderer no longer fails on storage buffers that were already
  destroyed, with three 0.187.
- A `WgpuComputeBatch` no longer gives two dispatches of one kernel the same size
  when their sizes differ.
- With the CPU sort, setting an empty collection clears the view and releases the
  earlier objects.
- WebGL2 uploads and copies no longer log an error in Chrome after a texture is
  deleted.
- Gzip SPZ files with a cut-off end, or with bytes after it, are rejected instead
  of loading without an error.
- Errors about a splat or RDX file show only the file's name, so a signed URL's
  token stays out of logs.
- The error for an invalid zstd stream keeps the decoder's error as its `cause`.
- TypeScript projects that use Node's module resolution find the package's types.
- The library bundle no longer contains the path of the folder it was built in.

### Contributors

Andreas Sundquist, Diego Marcos, Dylan Hu, Kem Chen, MisterE123 and Oscar
Lorentzon.

## 0.0.1 (2026-10-29)

The first release.
