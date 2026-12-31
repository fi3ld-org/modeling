import { applyModifier, estimateModifiers } from './modifiers.ts';
import { planShape } from './recipes.ts';
import { finish } from './surface.ts';
import type { Geometry, Mesh, MeshEstimate } from './types.ts';

export type {
    Axis,
    Bounds,
    Brush,
    Cage,
    Nurbs,
    CageTopologyEdit,
    Geometry,
    Mesh,
    MeshEstimate,
    MeshHit,
    MeshReport,
    MeshSelection,
    Modifier,
    Point2,
    Point3,
    Section,
    TopologyItem,
    TopologyKind,
    TopologyModifier,
    TopologyPage,
    TopologySelector,
    UVAtlas,
} from './types.ts';
export { MAX_TRIANGLES, MAX_VERTICES } from './validation.ts';
export { applyCageTopologyEdit } from './cageEdit.ts';
export { nurbsLayout, sampleNurbs } from './nurbs.ts';
export { applyCageTransform, type CageTransformEdit } from './cageTransform.ts';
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
    if (modifiers.some((m) => m.kind !== 'projectUV' && m.kind !== 'packUV')) delete out.analytic;
    for (const modifier of modifiers) applyModifier(out, modifier, recipe);
    return finish(out);
}
