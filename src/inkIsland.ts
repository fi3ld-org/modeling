import { check } from './checks.ts';
import { edgeKey } from './geometry/math.ts';
import { next } from './geometry/topology.ts';
import type { Mesh, Point2 } from './geometry/types.ts';
import type { Stroke } from './ink.ts';

const LIMIT = 2_097_152;
const OUTSIDE = 'paint must fit inside the selected UV island';

/** In a non-overlapping packed chart every interior edge occurs twice.
 * Weld at the stored UVs, even when a normal seam split the render indices. */
function boundary({ atlas, indices, uvs }: Mesh, island: number) {
    check(atlas && atlas.islandByFace.length * 3 === indices.length, 'missing packed UV islands');
    const ids = new Int32Array(uvs.length / 2).fill(-1);
    const welded = new Map<string, number>();
    function vertex(i: number) {
        if (ids[i] < 0) {
            const key = uvs[2 * i] + ',' + uvs[2 * i + 1];
            const found = welded.get(key);
            if (found === undefined) welded.set(key, i);
            ids[i] = found ?? i;
        }
        return ids[i];
    }
    const open = new Map<number, number>();
    for (let i = 0; i < indices.length; i += 3) {
        if (atlas.islandByFace[i / 3] !== island) continue;
        for (let j = i; j < i + 3; j++) {
            const key = edgeKey(vertex(indices[j]), vertex(indices[next(j)]));
            if (!open.delete(key)) open.set(key, j);
        }
    }
    check(open.size, 'missing UV island boundary');
    function point(i: number): Point2 {
        const at = 2 * indices[i];
        return [uvs[at], uvs[at + 1]];
    }
    return Array.from(open.values(), (i) => ({ a: point(i), b: point(next(i)) }));
}

// Check a point against a finite segment, including both round end caps.
// Return its side of the supporting line for the crossing test.
function side(a: Point2, b: Point2, p: Point2, r2: number) {
    const dx = b[0] - a[0],
        dy = b[1] - a[1];
    const x = p[0] - a[0],
        y = p[1] - a[1];
    const length2 = dx * dx + dy * dy,
        along = x * dx + y * dy;
    const cross = dx * y - dy * x;
    let distance2;
    if (along <= 0) distance2 = x * x + y * y;
    else if (along >= length2) {
        const u = p[0] - b[0],
            v = p[1] - b[1];
        distance2 = u * u + v * v;
    } else distance2 = (cross * cross) / length2;
    check(distance2 > 0 && distance2 >= r2, OUTSIDE);
    return cross > 0;
}

/** Called after packUV and ink validation, in normalized atlas coordinates.
 * A stroke stays inside iff it starts inside and its swept disk never leaves
 * through a boundary. This also handles holes, concave corners and erasers. */
export function checkInkIsland(mesh: Mesh, island: number, strokes: readonly Stroke[]): void {
    const edges = boundary(mesh, island);
    const work = strokes.reduce((n, s) => n + Math.max(2, s.points.length), 0) * edges.length;
    check(
        work <= LIMIT,
        'UV island boundary check budget exceeded. Simplify the stroke paths or island contour.'
    );
    for (const { points, radius, wrap } of strokes) {
        check(!wrap && points.length && radius > 0, 'expected a non-wrapping UV island stroke');
        const segments = Math.max(1, points.length - 1);
        // Half-open horizontal ray test counts a shared vertex just once.
        const [u, v] = points[0];
        let inside = false;
        for (const { a, b } of edges) {
            if (v < Math.min(a[1], b[1]) || v >= Math.max(a[1], b[1])) continue;
            const cross = (b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]);
            if (a[1] < b[1] ? cross > 0 : cross < 0) inside = !inside;
        }
        check(inside, OUTSIDE);
        const r2 = radius * radius;
        for (let i = 0; i < segments; i++) {
            const p = points[i],
                q = points[i + 1] ?? p;
            const x0 = Math.min(p[0], q[0]) - radius,
                x1 = Math.max(p[0], q[0]) + radius;
            const y0 = Math.min(p[1], q[1]) - radius,
                y1 = Math.max(p[1], q[1]) + radius;
            for (const { a, b } of edges) {
                if (
                    (a[0] < x0 && b[0] < x0) ||
                    (a[0] > x1 && b[0] > x1) ||
                    (a[1] < y0 && b[1] < y0) ||
                    (a[1] > y1 && b[1] > y1)
                )
                    continue;
                // Disjoint segments achieve their minimum at an endpoint.
                // Proper crossings may have all four endpoints far apart.
                const through = side(a, b, p, r2) !== side(a, b, q, r2);
                const across = side(p, q, a, r2) !== side(p, q, b, r2);
                check(!(through && across), OUTSIDE);
            }
        }
    }
}
