import { applyModifier, estimateModifiers } from './modifiers.ts';
import { planShape } from './recipes.ts';
import { finish } from './surface.ts';
import type { Geometry, Mesh, MeshEstimate } from './types.ts';

export type {
    Axis,
    Bounds,
    Brush,
    Cage,
    Contour,
    CurvePoint,
    Lettering,
    Nurbs,
    Outline,
    OutlineIsland,
    CageTopologyEdit,
    Geometry,
    ImplicitPart,
    ImplicitShape,
    Mesh,
    MeshEstimate,
    MeshHit,
    MeshReport,
    MeshSelection,
    Modifier,
    MultiresModifier,
    Point2,
    Point3,
    Section,
    SculptLayer,
    SculptLayerInput,
    TopologyItem,
    TopologyKind,
    TopologyModifier,
    TopologyPage,
    TopologySelector,
    UVAtlas,
} from './types.ts';
export { MAX_TRIANGLES, MAX_VERTICES } from './validation.ts';
export { applyCageTopologyEdit } from './cageEdit.ts';
export { quadCage } from './quadCage.ts';
export { inspectQuadPlan, type QuadOptions } from './quadPlan.ts';
export { nurbsLayout, sampleNurbs } from './nurbs.ts';
export { implicitLayout, type ImplicitLayout } from './implicit.ts';
export { applyCageTransform, type CageTransformEdit } from './cageTransform.ts';
export {
    appendSculptLayer,
    setSculptLevel,
    setSculptStrength,
    removeSculptLayer,
} from './multiresEdit.ts';
export { inspectMesh } from './inspect.ts';
export { pickMesh } from './pick.ts';
export { inspectTopology, prepareTopology } from './query.ts';
export { validateTopologySelector } from './selection.ts';
export { islandAtTriangle } from './atlas.ts';

function plan(recipe: Geometry) {
    const shape = planShape(recipe);
    const { modifiers = [] } = recipe;
    return {
        create: shape.create,
        modifiers,
        estimate: estimateModifiers(shape.estimate, recipe, modifiers, shape),
    };
}

/** Validate the recipe and reserve its worst-case size before allocating mesh buffers. */
export function estimateMesh(recipe: Geometry): MeshEstimate {
    return plan(recipe).estimate;
}

/** Produce an independent indexed mesh. No caller-owned buffers or recipes are modified. */
export function buildMesh(recipe: Geometry): Mesh {
    const { create, modifiers } = plan(recipe);
    const out = create();
    if (
        modifiers.some((m) => {
            if (m.kind === 'multires' && m.preview === 0)
                return m.layers?.some((layer) => layer.level === 0 && layer.strength !== 0);
            return m.kind !== 'projectUV' && m.kind !== 'packUV';
        })
    )
        delete out.analytic;
    for (const modifier of modifiers) applyModifier(out, modifier, recipe);
    return finish(out);
}
