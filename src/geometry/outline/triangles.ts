import earcut from 'earcut';
import { edgeKey } from '../math.ts';
import { next, previous } from '../topology.ts';
import { requireValue } from '../validation.ts';
import { turn } from './contours.ts';
import type { Point2 } from '../types.ts';
import type { Loop } from './contours.ts';

/** A bridge between aligned holes or a run of collinear boundary points can
 * leave one long triangle edge opposite several short edges. Restore every
 * intermediate vertex on that edge. An unrelated interior edge always occurs
 * twice and a complete boundary edge needs no scan. */
function conform(faces: number[], points: Point2[], starts: number[], expected: number) {
    const open = new Set<number>();
    for (let i = 0; i < faces.length; i += 3) {
        for (let j = 0; j < 3; j++) {
            const key = edgeKey(faces[i + j], faces[i + ((j + 1) % 3)]);
            if (!open.delete(key)) open.add(key);
        }
    }
    const ends = [...starts, points.length];
    let begin = 0;
    for (const end of ends) {
        for (let j = begin; j < end; j++) open.delete(edgeKey(j, j + 1 === end ? begin : j + 1));
        begin = end;
    }
    requireValue(
        open.size * points.length <= 4_194_304,
        'Outline triangulation repair budget exceeded'
    );
    // Splitting [a,b,c] can leave a second long edge on either child.
    // Revisit this slot and process the appended children in turn.
    for (let i = 0; i < faces.length; ) {
        const old = faces.length;
        for (let j = 0; j < 3; j++) {
            const a = faces[i + j],
                b = faces[i + ((j + 1) % 3)],
                c = faces[i + ((j + 2) % 3)];
            if (!open.delete(edgeKey(a, b))) continue;
            const p = points[a],
                q = points[b],
                axis = p[0] === q[0] ? 1 : 0;
            const min = Math.min(p[axis], q[axis]),
                max = Math.max(p[axis], q[axis]);
            const cuts: number[] = [];
            for (const [k, r] of points.entries()) {
                if (r[axis] > min && r[axis] < max && turn(p, q, r) === 0) cuts.push(k);
            }
            if (!cuts.length) continue;
            requireValue(
                faces.length + 3 * cuts.length <= expected,
                'Unexpected outline triangulation split'
            );
            const sign = p[axis] < q[axis] ? 1 : -1;
            cuts.sort((x, y) => sign * (points[x][axis] - points[y][axis]));
            let start = a;
            for (const k of cuts) {
                faces.push(start, k, c);
                start = k;
            }
            faces[i] = start;
            faces[i + 1] = b;
            faces[i + 2] = c;
            break;
        }
        if (faces.length === old) i += 3;
    }
}

/** Quantizing slanted stems to Float32 can put nearly collinear corners a
 * few ulps apart. Ear clipping sometimes spans those corners with a sliver
 * whose UV projection would invert. Improve the worse of two adjacent
 * triangles by changing only interior diagonals of strictly convex quads.
 * The signed, scale-independent score also tests both new orientations. */
function improve(faces: number[], points: Point2[]) {
    function score(a: Point2, b: Point2, c: Point2) {
        const x = b[0] - a[0],
            y = b[1] - a[1],
            u = c[0] - a[0],
            v = c[1] - a[1];
        return (x * v - y * u) / (x * x + y * y + u * u + v * v + (x - u) ** 2 + (y - v) ** 2);
    }
    const twin = new Int32Array(faces.length).fill(-1);
    function pair(i: number, j: number) {
        twin[i] = j;
        if (j >= 0) twin[j] = i;
    }
    const edges = new Map<number, number>();
    for (let i = 0; i < faces.length; i++) {
        const key = edgeKey(faces[i], faces[next(i)]),
            j = edges.get(key);
        if (j === undefined) edges.set(key, i);
        else pair(i, j);
    }
    for (let pass = 0; pass < 12; pass++) {
        let changed = false;
        for (let i = 0; i < faces.length; i++) {
            const j = twin[i];
            if (j < i) continue;
            const a = points[faces[i]],
                b = points[faces[j]];
            const left = faces[previous(i)],
                right = faces[previous(j)];
            const c = points[left],
                d = points[right];
            const before = Math.min(score(a, b, c), score(b, a, d));
            if (!(before > 0 && before < 0.05)) continue;
            const after = Math.min(score(a, d, c), score(b, c, d));
            if (!(after > before * 1.001)) continue;
            // (a,b,c) and (b,a,d) become (a,d,c) and (b,c,d).
            const u = next(i),
                v = next(j);
            faces[u] = right;
            faces[v] = left;
            pair(i, twin[v]);
            pair(j, twin[u]);
            pair(u, v);
            changed = true;
        }
        if (!changed) break;
    }
}

/** Positive triangle orientation plus an exact closed edge pairing with
 * the walls gives one positive cover inside the outline and none outside.
 * Reject missing triangles and area loss before checking the final topology. */
export function triangulate(piece: Loop[]) {
    const points: Point2[] = [],
        holes: number[] = [];
    let area2 = 0;
    for (const loop of piece) {
        if (points.length) holes.push(points.length);
        for (const span of loop.spans) points.push(span.a);
        area2 += loop.area2;
    }
    const expected = 3 * (points.length + 2 * holes.length - 2);
    const faces = earcut(points.flat(), holes);
    if (faces.length < expected) conform(faces, points, holes, expected);
    requireValue(faces.length === expected, 'Cannot triangulate all outline boundaries');
    improve(faces, points);
    let filled = 0;
    for (let i = 0; i < expected; i += 3) {
        const area = turn(points[faces[i]], points[faces[i + 1]], points[faces[i + 2]]);
        requireValue(area > 0, 'Outline cap contains a collapsed or reversed triangle');
        filled += area;
    }
    requireValue(
        area2 > 0 && Math.abs(area2 - filled) <= area2 * 1e-8,
        'Outline cap area mismatch'
    );
    return { points, faces };
}
