import { MAX_BRIDGE, MAX_FILL } from './boundary.ts';
import { estimateBevel } from './bevel.ts';
import { estimateRegion } from './region.ts';
import { checkIds, checkSelection } from './selection.ts';
import { estimateProjection } from './uv.ts';
import { count, fields, finite, list, measure, requireValue, tuple } from './validation.ts';
import type { MeshEstimate, TopologyModifier } from './types.ts';

/** Use conservative counts for connectivity that is not available until the mesh is generated. */
export function estimateEdit(size: MeshEstimate, boundary: number, m: TopologyModifier) {
    const { vertices, triangles } = size;
    switch (m.kind) {
        case 'transformSelection':
            fields(m, 'kind selection translation rotation scale pivot');
            checkSelection(m.selection, size);
            requireValue(
                m.translation !== undefined || m.rotation !== undefined || m.scale !== undefined,
                'Selection transform is missing'
            );
            if (m.translation !== undefined) tuple(m.translation, 3);
            if (m.rotation !== undefined) {
                tuple(m.rotation, 3);
                for (const angle of m.rotation) finite(angle, -16 * Math.PI, 16 * Math.PI);
            }
            if (m.scale !== undefined) {
                tuple(m.scale, 3);
                for (const factor of m.scale) finite(factor, 0.0001, 1000);
            }
            if (m.pivot !== undefined) {
                list(m.pivot, 3, 3);
                for (const v of m.pivot) finite(v, -100_000, 100_000);
            }
            break;
        case 'deleteFaces':
            fields(m, 'kind faces');
            checkIds(m.faces, triangles);
            requireValue(m.faces.length < triangles, 'Cannot delete every face');
            size = measure(vertices, triangles - m.faces.length);
            boundary = Math.min(vertices, 3 * size.triangles, boundary + 3 * m.faces.length);
            break;
        case 'extrudeFaces':
            fields(m, 'kind faces distance inset');
            checkIds(m.faces, triangles);
            size = estimateRegion(size, m.faces[0], m.distance, m.inset, m.faces.length);
            break;
        case 'fillBoundary': {
            fields(m, 'kind boundary');
            requireValue(boundary >= 3, 'Fill requires an open boundary');
            count(m.boundary, 0, Math.floor(boundary / 3) - 1);
            const n = Math.min(MAX_FILL, boundary);
            size = measure(vertices + n, triangles + n - 2);
            boundary -= 3;
            break;
        }
        case 'bridgeBoundaries': {
            fields(m, 'kind boundaries offset');
            requireValue(boundary >= 6, 'Bridge requires two open boundaries');
            list(m.boundaries, 2, 2);
            checkIds(m.boundaries, Math.floor(boundary / 3));
            if (m.offset !== undefined) count(m.offset, -MAX_BRIDGE, MAX_BRIDGE);
            const n = Math.min(MAX_BRIDGE, Math.floor(boundary / 2));
            size = measure(vertices + 4 * n, triangles + 2 * n);
            boundary -= 6;
            break;
        }
        case 'splitEdges':
            fields(m, 'kind edges ratio');
            checkIds(m.edges, triangles * 3);
            if (m.ratio !== undefined) finite(m.ratio, 0.00001, 0.99999);
            size = measure(vertices + 2 * m.edges.length, triangles + 2 * m.edges.length);
            boundary += Math.min(boundary, m.edges.length);
            break;
        case 'projectUV':
            size = estimateProjection(size, m);
            break;
        case 'bevel':
            size = estimateBevel(size, m);
            boundary = 0;
            break;
        default:
            throw new RangeError('Unknown modifier kind');
    }
    return { size, boundary };
}
