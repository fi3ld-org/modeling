import { check, id, numbers, only, reference, vector } from './checks.ts';
import { SurfaceIndex } from './geometry/proximity.ts';
import type { Mesh, Point3 } from './geometry/types.ts';

export type SurfaceQuery = {
    points?: Point3[];
    other?: string;
    maxDistance?: number;
};

export function validateSurfaceQuery(value: unknown): asserts value is SurfaceQuery {
    only(value, 'points other maxDistance', 'surface query');
    const q = value as SurfaceQuery;
    check('points' in q || 'other' in q, 'use points or another mesh');
    if ('other' in q) id(q.other);
    if ('points' in q) {
        check(
            Array.isArray(q.points) && q.points.length > 0 && q.points.length <= 16,
            'surface points'
        );
        for (const point of q.points) vector(point);
    }
    if ('maxDistance' in q) numbers(q.maxDistance, 0, 100000, 'surface distance');
}

/** Local surfaces in one coordinate system, independent of node transforms.
 * Unsigned distance is not a classification of solid interiors. */
export function inspectSurface(meshes: Record<string, Mesh>, mesh: string, q: SurfaceQuery) {
    validateSurfaceQuery(q);
    const other = q.other && reference(q.other, meshes, 'mesh');
    const index = new SurfaceIndex(reference(mesh, meshes, 'mesh'), { maxWork: 2 ** 25 });
    return {
        ...(q.points && { hits: q.points.map((point) => index.closest(point, q.maxDistance)) }),
        ...(other && {
            other: q.other,
            clearance: index.clearance(new SurfaceIndex(other), q.maxDistance),
        }),
        work: index.work,
    };
}
