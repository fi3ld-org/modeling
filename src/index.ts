export * from './geometry/index.ts';
export * from './types.ts';
export * from './fabric.ts';
export * from './fields/index.ts';
export { inspectGenerator, type Generator } from './generators.ts';
export { bakeSurf, validateSurf, type Surf } from './surf/index.ts';
export * from './pbr/index.ts';
export {
    encodeRaster,
    decodeRaster,
    validateRaster,
    type Raster,
    type RasterMaps,
    type RasterOptions,
} from './pbr/raster/index.ts';
export * from './particles/index.ts';
export {
    emptyProject,
    readExpandedProject,
    readProject,
    collections,
    editProject,
} from './project.ts';
export * from './projectSurface.ts';
export * from './contact.ts';
export * from './pbr/photo/index.ts';
export * from './pbr/photoSource.ts';
export {
    wrapTexture,
    validateWrapOptions,
    type WrapOptions,
    type WrapReport,
} from './pbr/wrap/index.ts';
export type { PixelMaps } from './texture.ts';
export * from './pbr/bake/index.ts';
export { SurfaceIndex, type SurfaceHit as ClosestSurfaceHit } from './geometry/proximity.ts';
export * from './geometry/conform.ts';
export {
    MAX_EXTRA_TRIANGLES,
    MAX_SHAPE_VERTICES,
    validateProject,
    checkedProject,
} from './validate.ts';
export * from './compile.ts';
export * from './pack.ts';
export * from './levels.ts';
export * from './skin.ts';
export * from './skin/transfer.ts';
export * from './take.ts';
export type { LocalModelEdit } from './instances.ts';
export { inspectUsage, validateUsageQuery, type UsageQuery } from './usage.ts';
export {
    inspectNurbs,
    validateNurbsQuery,
    pullSurface,
    type SurfacePull,
    type NurbsQuery,
} from './nurbsControl.ts';
export { nurbsAtHit } from './nurbsHit.ts';
export { applyNurbsEdit, type NurbsEdit } from './geometry/nurbsEdit.ts';
export type { Stroke } from './ink.ts';
export type { PackPaint } from './packPaint.ts';
export { surfaceAtHit, type SurfaceHit } from './surface.ts';
export { probeUV, probeUVs, type UVQuery, type UVBatch } from './uvProbe.ts';
export { inspectUV, validateUVInspection, type UVInspection } from './uvInspection.ts';
export {
    cageAtTriangle,
    inspectCage,
    validateCageSelector,
    type ControlCage,
    type CageSelector,
    type CageEdit,
} from './controlCage.ts';
export type { SolidEngine } from './solid.ts';
export { exportGlb } from './gltf.ts';
export type { ClothFrames, ClothTrack } from './gltf/cloth.ts';
