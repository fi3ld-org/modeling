import { applyModifier, axisIndex, estimateModifiers } from './modifiers.ts';
import { captureLayer } from './multires.ts';
import { availableOffsets, MAX_LAYERS } from './multiresPlan.ts';
import { planShape } from './recipes.ts';
import { brushWork, MAX_BRUSH_WORK } from './sculpt.ts';
import { count, fields, finite, requireValue } from './validation.ts';
import type { Geometry, MultiresModifier, SculptLayerInput } from './types.ts';

function stack(recipe: Geometry) {
    const shape = planShape(recipe);
    const { modifiers = [] } = recipe;
    estimateModifiers(shape.estimate, recipe, modifiers, shape);
    const index = modifiers.findIndex((m) => m.kind === 'multires');
    const m = modifiers[index];
    requireValue(m?.kind === 'multires', 'Add a multires modifier before editing sculpt layers');
    function replace(value: MultiresModifier): Geometry {
        const edited = modifiers.slice();
        edited[index] = value;
        estimateModifiers(shape.estimate, recipe, edited, shape);
        return structuredClone({ ...recipe, modifiers: edited });
    }
    return { shape, m, replace, layers: m.layers ?? [], before: modifiers.slice(0, index) };
}

/** Author at any resolution, independently of preview. Later modifiers are
 * retained but deliberately excluded from the sculpting coordinates. */
export function appendSculptLayer(recipe: Geometry, input: SculptLayerInput): Geometry {
    fields(input, 'level strokes symmetry strength');
    const { shape, m, layers, before, replace } = stack(recipe);
    const { level, strokes, symmetry, strength } = input;
    count(level, 0, m.levels);
    if (strength !== undefined) finite(strength, -2, 2);
    const axis = symmetry === undefined ? undefined : axisIndex(symmetry);
    requireValue(
        layers.length < MAX_LAYERS && availableOffsets(layers) > 0,
        'Multires layer budget exceeded'
    );
    const size = estimateModifiers(
        shape.estimate,
        recipe,
        [...before, { ...m, preview: level }],
        shape
    );
    requireValue(
        brushWork(strokes, size, symmetry !== undefined) <= MAX_BRUSH_WORK,
        'Sculpt work budget exceeded'
    );
    const mesh = shape.create();
    delete mesh.analytic;
    for (const modifier of before) applyModifier(mesh, modifier, recipe);
    const layer = captureLayer(mesh, m, input, axis);
    return replace({ ...m, layers: [...layers, layer] });
}

export function setSculptLevel(recipe: Geometry, preview: number): Geometry {
    const { m, replace } = stack(recipe);
    return replace({ ...m, preview: count(preview, 0, m.levels) });
}

export function setSculptStrength(recipe: Geometry, index: number, strength: number): Geometry {
    const { m, layers, replace } = stack(recipe);
    requireValue(layers.length, 'No sculpt layers to change');
    count(index, 0, layers.length - 1);
    const edited = layers.slice();
    edited[index] = { ...edited[index], strength: finite(strength, -2, 2) };
    return replace({ ...m, layers: edited });
}

export function removeSculptLayer(recipe: Geometry, index: number): Geometry {
    const { m, layers, replace } = stack(recipe);
    requireValue(layers.length, 'No sculpt layers to remove');
    count(index, 0, layers.length - 1);
    const next: MultiresModifier = { ...m, layers: layers.filter((_, i) => i !== index) };
    if (layers.length === 1) delete next.layers;
    return replace(next);
}
