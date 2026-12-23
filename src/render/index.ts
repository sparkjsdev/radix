// Splat projection and drawing in TSL, for both backends
export type {
  Bound,
  PreparedSplat,
  SplatForm,
  SplatInView,
  SplatNodeOf,
  SplatVaryings,
  VertexOutputs,
  ViewFrame,
} from "./projection.tsl.js";
export type {
  AlphaContext,
  BuiltinProjection,
  BuiltinSplatProjection,
  FragmentContext,
  FragmentParts,
  FragmentResult,
  PlaceCornerContext,
  ProjectContext,
  ProjectedWords,
  ProjectionInputs,
  ProjectionMethod,
  QuadSize,
  QuadSizeContext,
  ResolvedFragmentParts,
  ResolvedSplatProjection,
  ResolvedVertexParts,
  ShadeContext,
  SortDistanceContext,
  SplatLook,
  SplatProjectionDef,
  SplatVaryingType,
  VertexContext,
  VertexParts,
} from "./projections.tsl.js";
export type { EyeNodes } from "./splatCamera.js";
export {
  SplatCollection,
  type AnySplatObject,
  type MappedObject,
  type SplatObject,
} from "./SplatCollection.js";
export type {
  SplatObjectParams,
  SplatParamNodes,
  SplatViewParams,
} from "./splatParams.js";
export { SplatProjection } from "./SplatProjection.js";
export { SplatProjector } from "./SplatProjector.js";
export { SplatRenderer, type SplatRendererOptions } from "./SplatRenderer.js";
export type { ModifierSpace } from "./splatTransform.tsl.js";
export {
  SplatView,
  type AutoSort,
  type SplatOrder,
  type SplatViewOptions,
} from "./SplatView.js";
