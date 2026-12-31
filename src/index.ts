export * from './geometry/index.ts';
export * from './types.ts';
export * from './project.ts';
export * from './validate.ts';
export * from './compile.ts';
export * from './pack.ts';
export * from './levels.ts';
export * from './skin.ts';
export * from './take.ts';
export type { Stroke } from './ink.ts';
export { surfaceAtHit, type SurfaceHit } from './surface.ts';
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
