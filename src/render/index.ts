// Splat projection and drawing in TSL, for both backends
export type {
  Bound,
  PreparedSplat,
  SplatForm,
  SplatInView,
  SplatVaryings,
  VertexOutputs,
  ViewFrame,
} from "./projection.tsl";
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
} from "./projections.tsl";
export type { EyeNodes } from "./splatCamera";
export {
  SplatCollection,
  type AnySplatObject,
  type MappedObject,
  type SplatObject,
} from "./SplatCollection";
export type {
  SplatObjectParams,
  SplatParamNodes,
  SplatViewParams,
} from "./splatParams";
export { SplatProjection } from "./SplatProjection";
export { SplatProjector } from "./SplatProjector";
export { SplatRenderer, type SplatRendererOptions } from "./SplatRenderer";
export type { ModifierSpace } from "./splatTransform.tsl";
export {
  SplatView,
  type AutoSort,
  type SplatOrder,
  type SplatViewOptions,
} from "./SplatView";
