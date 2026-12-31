import { surface, vertex } from './surface.ts';
import type { Point2 } from './types.ts';
import { list, requireValue, tuple } from './validation.ts';

function turn(a: Point2, b: Point2, c: Point2): number {
    return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
}

export function intersects(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
    for (let k = 0; k < 2; k++) {
        if (
            Math.max(a[k], b[k]) < Math.min(c[k], d[k]) ||
            Math.max(c[k], d[k]) < Math.min(a[k], b[k])
        )
            return false;
    }
    return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

/** One simple border. Reverse the copy when necessary so that top triangles face +Z. */
export function border(points: Point2[]): Point2[] {
    const n = list(points, 3, 256);
    for (const p of points) tuple(p, 2);
    const copy: Point2[] = points.map(([x, y]) => [Math.fround(x), Math.fround(y)]);
    let area = 0;
    for (let i = 0; i < n; i++) {
        const a = copy[i],
            b = copy[(i + 1) % n];
        requireValue(turn(a, b, copy[(i + 2) % n]) !== 0, 'Duplicate or collinear polygon corner');
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            requireValue(
                !intersects(a, b, copy[j], copy[(j + 1) % n]),
                'Self-intersecting polygon'
            );
        }
        area += turn(copy[0], a, b);
    }
    requireValue(area !== 0, 'Zero-area polygon');
    return area > 0 ? copy : copy.reverse();
}

// Clip one empty convex ear at a time. A corner on a diagonal also blocks that ear.
export function triangulate(points: Point2[]): number[] {
    const loop = points.map((_, i) => i);
    const result: number[] = [];
    while (loop.length >= 3) {
        const n = loop.length;
        for (let i = 0; i < n; i++) {
            const a = loop[(i + n - 1) % n],
                b = loop[i],
                c = loop[(i + 1) % n];
            const p = points[a],
                q = points[b],
                r = points[c];
            if (turn(p, q, r) <= 0) continue;
            const occupied = loop.some(
                (j) =>
                    j !== a &&
                    j !== b &&
                    j !== c &&
                    turn(p, q, points[j]) >= 0 &&
                    turn(q, r, points[j]) >= 0 &&
                    turn(r, p, points[j]) >= 0
            );
            if (occupied) continue;
            result.push(a, b, c);
            loop.splice(i, 1);
            break;
        }
        requireValue(n !== loop.length, 'Could not triangulate polygon');
    }
    return result;
}

export function extrude(points: Point2[], depth: number) {
    const out = surface();
    const half = depth / 2;
    const n = points.length;
    const x = points.map((p) => p[0]),
        y = points.map((p) => p[1]);
    const left = Math.min(...x),
        bottom = Math.min(...y);
    const width = Math.max(...x) - left,
        height = Math.max(...y) - bottom;
    for (const z of [-half, half]) {
        for (const [a, b] of points)
            vertex(out, [a, b, z], (a - left) / width, (b - bottom) / height);
    }
    const faces = triangulate(points);
    for (let i = 0; i < faces.length; i += 3) {
        const a = faces[i],
            b = faces[i + 1],
            c = faces[i + 2];
        out.indices.push(c, b, a, n + a, n + b, n + c);
    }
    const distances = [0];
    points.forEach(([a, b], i) => {
        const next = points[(i + 1) % n];
        distances.push(distances[i] + Math.hypot(next[0] - a, next[1] - b));
    });
    points.forEach((p, i) => {
        const q = points[(i + 1) % n];
        const u = distances[i] / distances[n],
            v = distances[i + 1] / distances[n];
        const j = vertex(out, [...p, -half], u, 0);
        vertex(out, [...q, -half], v, 0);
        vertex(out, [...q, half], v, 1);
        vertex(out, [...p, half], u, 1);
        out.indices.push(j, j + 1, j + 2, j, j + 2, j + 3);
    });
    return out;
}
