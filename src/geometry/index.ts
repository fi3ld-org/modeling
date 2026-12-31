import { applyModifier, estimateModifiers } from './modifiers.ts';
import { planShape } from './recipes.ts';
import { finish } from './surface.ts';
import type { Geometry, Mesh, MeshEstimate } from './types.ts';

export type {
    Axis,
    Bounds,
    Brush,
    Geometry,
    Mesh,
    MeshEstimate,
    MeshHit,
    MeshReport,
    Modifier,
    Point2,
    Point3,
    Section,
} from './types.ts';
export { MAX_TRIANGLES, MAX_VERTICES } from './validation.ts';
export { inspectMesh } from './inspect.ts';
export { pickMesh } from './pick.ts';

function plan(recipe: Geometry) {
    const { create, estimate } = planShape(recipe);
    const { modifiers = [] } = recipe;
    return { create, modifiers, estimate: estimateModifiers(estimate, recipe, modifiers) };
}

/** Validate the recipe and reserve its worst-case size before allocating mesh buffers. */
export function estimateMesh(recipe: Geometry): MeshEstimate {
    return plan(recipe).estimate;
}

/** Produce an independent indexed mesh. No caller-owned buffers or recipes are modified. */
export function buildMesh(recipe: Geometry): Mesh {
    const { create, modifiers } = plan(recipe);
    const out = create();
    if (modifiers.length) delete out.analytic;
    for (const modifier of modifiers) applyModifier(out, modifier);
    return finish(out);
}
