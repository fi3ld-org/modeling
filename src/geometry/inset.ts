import { cross, dot, normalize, offset } from './math.ts';
import { requireValue } from './validation.ts';
import type { Point3 } from './types.ts';

/**
 * Mean-value coordinates reproduce affine transforms exactly. Reuse the same triangulation and
 * UV samples when shrinking even a heavily subdivided face with unevenly spaced vertices.
 */
function transfer(p: Point3, corners: number[], points: Point3[], moved: Point3[]): Point3 {
    let total = 0;
    const target: Point3 = [0, 0, 0];
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i],
            b = corners[(i + 1) % corners.length];
        const u = offset(points[a], p, -1),
            v = offset(points[b], p, -1);
        const lengthU = Math.hypot(...u),
            lengthV = Math.hypot(...v);
        const area = Math.hypot(...cross(u, v)),
            product = lengthU * lengthV,
            inner = dot(u, v);
        // Equivalent half-angle forms avoid cancellation close to either 0 or pi.
        const half = inner >= 0 ? area / (product + inner) : (product - inner) / area;
        const wa = half / lengthU,
            wb = half / lengthV;
        for (let k = 0; k < 3; k++) target[k] += moved[a][k] * wa + moved[b][k] * wb;
        total += wa + wb;
    }
    requireValue(total > 0 && Number.isFinite(total), 'Invalid interior point in region');
    for (let k = 0; k < 3; k++) target[k] /= total;
    return target;
}

/** Intersect adjacent inward-offset lines, redistributing collinear points on each edge. */
export function insetRegion(
    points: Point3[],
    region: Set<number>,
    loops: number[][],
    normal: Point3,
    amount: number
) {
    requireValue(loops.length === 1, 'Inset requires a single convex contour');
    const loop = loops[0],
        n = loop.length;
    const moved = points.slice();
    const tangents = loop.map((id, i) =>
        normalize(offset(points[loop[(i + 1) % n]], points[id], -1))
    );
    const stops: number[] = [];
    let rotation = 0;
    for (let i = 0; i < n; i++) {
        const a = tangents[(i + n - 1) % n],
            b = tangents[i];
        const sin = dot(normal, cross(a, b)),
            cos = dot(a, b);
        requireValue(sin >= -1e-5 && cos > -1 + 1e-10, 'Inset requires a convex contour');
        if (sin <= 1e-5) continue;
        rotation += Math.atan2(sin, cos);
        stops.push(i);
        const bisector = cross(normal, offset(a, b));
        moved[loop[i]] = offset(points[loop[i]], bisector, amount / (1 + cos));
    }
    requireValue(
        stops.length >= 3 && Math.abs(rotation - Math.PI * 2) < 0.01,
        'Invalid inset contour'
    );
    for (let i = 0; i < stops.length; i++) {
        const start = stops[i],
            end = stops[(i + 1) % stops.length];
        const a = loop[start],
            b = loop[end];
        const edge = offset(points[b], points[a], -1),
            target = offset(moved[b], moved[a], -1);
        requireValue(dot(edge, target) > 0, 'Inset collapses the region');
        for (let j = (start + 1) % n; j !== end; j = (j + 1) % n) {
            const ratio = dot(offset(points[loop[j]], points[a], -1), edge) / dot(edge, edge);
            moved[loop[j]] = offset(moved[a], target, ratio);
        }
    }
    const corners = stops.map((i) => loop[i]);
    requireValue(
        (region.size - loop.length) * corners.length <= 2_000_000,
        'Inset interpolation budget exceeded'
    );
    const boundary = new Set(loop);
    for (const id of region) {
        if (!boundary.has(id)) moved[id] = transfer(points[id], corners, points, moved);
    }
    return moved;
}
