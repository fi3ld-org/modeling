import { intersects, triangulate } from './extrude.ts';
import { X, Y, cross, dot, normalize, offset } from './math.ts';
import { indexed } from './selection.ts';
import { triangleNormal, walls } from './shell.ts';
import { vertex } from './surface.ts';
import { verifyTopology } from './topology.ts';
import { count, requireValue } from './validation.ts';
import type { IndexedTopology } from './selection.ts';
import type { Surface } from './surface.ts';
import type { Point2, Point3 } from './types.ts';

export const MAX_FILL = 256;
export const MAX_BRIDGE = 512;

function openLoop(t: IndexedTopology, id: number) {
    count(id, 0, t.loops.length - 1);
    return t.loops[id];
}

function checkJoin(t: IndexedTopology, v: number, normal: Point3) {
    const neighbor = triangleNormal(t.points, t.corners, 3 * Math.floor(t.first[v] / 3));
    requireValue(
        dot(normal, normalize(neighbor)) > -1 + 1e-8,
        'New surface overlaps an adjacent face'
    );
}

/** Use the winding opposite the open edges. Project into an orthonormal frame for ear clipping
 * and keep collinear boundary samples so no T junctions are introduced. */
export function fillBoundary(mesh: Surface, id: number) {
    const t = indexed(mesh);
    const loop = openLoop(t, id).slice().reverse();
    const n = count(loop.length, 3, MAX_FILL);
    const origin = t.points[loop[0]];
    const points = loop.map((i) => offset(t.points[i], origin, -1));
    let area: Point3 = [0, 0, 0],
        extent = 0;
    for (let i = 0; i < n; i++) {
        area = offset(area, cross(points[i], points[(i + 1) % n]));
        extent = Math.max(extent, Math.hypot(...points[i]));
    }
    const normal = normalize(area);
    const u = normalize(cross(Math.abs(normal[1]) < 0.9 ? Y : X, normal));
    const v = cross(normal, u);
    const epsilon = extent * 1e-5 + Math.hypot(...origin) * 2e-7;
    const projected: Point2[] = points.map((p, i) => {
        requireValue(Math.abs(dot(normal, p)) <= epsilon, 'Fill requires a planar boundary');
        checkJoin(t, loop[i], normal);
        return [dot(p, u), dot(p, v)];
    });
    for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
            if (!i && j === n - 1) continue;
            requireValue(
                !intersects(
                    projected[i],
                    projected[(i + 1) % n],
                    projected[j],
                    projected[(j + 1) % n]
                ),
                'Boundary intersects itself'
            );
        }
    }
    const faces = triangulate(projected);
    const xs = projected.map((p) => p[0]),
        ys = projected.map((p) => p[1]);
    const left = Math.min(...xs),
        bottom = Math.min(...ys);
    const width = Math.max(...xs) - left,
        height = Math.max(...ys) - bottom;
    requireValue(width > 0 && height > 0, 'Collapsed boundary');
    const start = mesh.positions.length / 3;
    for (let i = 0; i < n; i++)
        vertex(mesh, t.points[loop[i]], (xs[i] - left) / width, (ys[i] - bottom) / height);
    for (const i of faces) mesh.indices.push(start + i);
    verifyTopology(mesh, t.points.length, t.boundary.length - n);
}

/** Reverse the second winding and minimize the sum of squared cross-edge lengths. */
function align(points: Point3[], a: number[], b: number[]) {
    let best = Infinity,
        shift = 0;
    for (let j = 0; j < a.length; j++) {
        let cost = 0;
        for (let i = 0; i < a.length; i++) {
            const p = points[a[i]],
                q = points[b[(j - i + a.length) % a.length]];
            for (let k = 0; k < 3; k++) cost += (p[k] - q[k]) ** 2;
            if (cost >= best) break;
        }
        if (cost < best) {
            best = cost;
            shift = j;
        }
    }
    return shift;
}

export function bridgeBoundaries(mesh: Surface, boundaries: [number, number], twist = 0) {
    const t = indexed(mesh);
    const a = openLoop(t, boundaries[0]),
        b = openLoop(t, boundaries[1]);
    requireValue(
        a !== b && a.length === b.length,
        'Bridge requires two distinct boundaries of equal size'
    );
    const n = count(a.length, 3, MAX_BRIDGE);
    const shift = align(t.points, a, b) + (twist % n) + 2 * n;
    const from = t.points.slice();
    for (let i = 0; i < n; i++) from[a[i]] = t.points[b[(shift - i) % n]];
    for (let i = 0; i < n; i++) {
        const s = a[i],
            d = a[(i + 1) % n];
        const span = offset(t.points[d], from[s], -1);
        const first = normalize(cross(offset(from[d], from[s], -1), span));
        const second = normalize(cross(span, offset(t.points[s], from[s], -1)));
        requireValue(dot(first, second) > 0, 'Bridge folds a face. Reduce the offset.');
        checkJoin(t, b[(shift - i - 1) % n], first);
        checkJoin(t, s, second);
    }
    walls(mesh, [a], from, t.points);
    verifyTopology(mesh, t.points.length, t.boundary.length - 2 * n);
}
