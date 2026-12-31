import { estimateRefinement } from './refine.ts';
import { count, fields, finite, list, requireValue } from './validation.ts';
import type { MeshEstimate, MultiresModifier, SculptLayer } from './types.ts';

export const MAX_LAYERS = 16;
const MAX_LAYER_POINTS = 8192,
    MAX_OFFSETS = 16384;

export function availableOffsets(layers: SculptLayer[]) {
    return Math.min(
        MAX_LAYER_POINTS,
        MAX_OFFSETS - layers.reduce((n, layer) => n + layer.offsets.length, 0)
    );
}

function checkLayer(layer: SculptLayer, sizes: MeshEstimate[]) {
    fields(layer, 'level strength topology offsets');
    const size = sizes[count(layer.level, 0, sizes.length - 1)];
    if (layer.strength !== undefined) finite(layer.strength, -2, 2);
    requireValue(
        typeof layer.topology === 'string' &&
            /^v1:[0-9a-f]{16}:[0-4]:[0-9a-f]{16}$/.test(layer.topology),
        'Invalid sculpt layer topology'
    );
    list(layer.offsets, 1, Math.min(MAX_LAYER_POINTS, size.vertices));
    let previous = -1;
    for (const entry of layer.offsets) {
        list(entry, 5, 5);
        const [id, along, x, y, z] = entry;
        count(id, 0, size.vertices - 1);
        count(along, 0, size.vertices - 1);
        requireValue(
            id > previous && id !== along,
            'Expected distinct ordered sculpt points and a tangent neighbor'
        );
        previous = id;
        for (const value of [x, y, z]) finite(value, -400_000, 400_000);
        requireValue(x !== 0 || y !== 0 || z !== 0, 'Expected a nonzero sculpt offset');
    }
    // Unique point IDs bound the sum of incident fan sizes by the corner count.
    return size.vertices + 3 * size.triangles;
}

/** Reserve even hidden levels before an allocation. Only the active level
 * contributes to subsequent modifiers and exported render buffers. */
export function estimateMultires(
    size: MeshEstimate,
    renderEdges: number | undefined,
    m: MultiresModifier
) {
    fields(m, 'kind levels preview scheme layers');
    const { levels, preview = levels, scheme = 'loop', layers = [] } = m;
    count(levels, 1, 4);
    count(preview, 0, levels);
    requireValue(
        scheme === 'linear' || scheme === 'loop',
        'Expected multires scheme loop or linear'
    );
    list(layers, 0, MAX_LAYERS);
    const sizes = [size],
        edges = [renderEdges];
    for (let i = 0; i < levels; i++) {
        const next = estimateRefinement(sizes[i], edges[i]);
        sizes.push(next.size);
        edges.push(next.renderEdges);
    }
    let work = 0,
        offsets = 0;
    for (const layer of layers) {
        work += checkLayer(layer, sizes);
        offsets += layer.offsets.length;
        requireValue(offsets <= MAX_OFFSETS, 'Multires offset budget exceeded');
    }
    return { size: sizes[preview], renderEdges: edges[preview], preview, work };
}
