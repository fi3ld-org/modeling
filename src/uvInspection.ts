import { check, only, record } from './checks.ts';
import { islandAtTriangle } from './geometry/atlas.ts';
import { count } from './geometry/validation.ts';
import type { Mesh } from './geometry/types.ts';
import {
    probeUV,
    probeUVs,
    validateUVQuery,
    validateUVBatch,
    type UVQuery,
    type UVBatch,
} from './uvProbe.ts';

export type UVInspection = UVQuery | UVBatch | { triangle: number };

export function validateUVInspection(query: unknown): asserts query is UVInspection {
    record(query, 'UV inspection');
    if ('triangle' in query) {
        only(query, 'triangle', 'island selection');
        count(query.triangle as number, 0, 131071);
    } else if ('points' in query) validateUVBatch(query);
    else validateUVQuery(query);
}

/** Find all the places that sample a coordinate, or move a brush along with a packed island. */
export function inspectUV(mesh: Mesh, query: UVInspection) {
    validateUVInspection(query);
    if ('triangle' in query) {
        const island = islandAtTriangle(mesh, query.triangle);
        check(island, 'mesh has no packed UV atlas');
        return { island };
    }
    if ('points' in query) return probeUVs(mesh, query);
    const page = probeUV(mesh, query);
    if (!mesh.atlas) return page;
    const { islandByFace } = mesh.atlas;
    return {
        ...page,
        hits: page.hits.map((hit) => ({ ...hit, island: islandByFace[hit.triangle] })),
    };
}
