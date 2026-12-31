import type { Point2 } from '../types.ts';
import { requireValue } from '../validation.ts';

const ambiguous = 'Outline Bézier curves cross, touch or cannot be separated. Increase clearance';
const budget = 'Outline Bézier intersection budget exceeded. Reduce path complexity';

function bounds(p: Point2[]) {
    const x = p.map((a) => a[0]),
        y = p.map((a) => a[1]);
    const left = Math.min(...x),
        right = Math.max(...x),
        bottom = Math.min(...y),
        top = Math.max(...y);
    return { p, left, right, bottom, top, size: Math.max(right - left, top - bottom) };
}
type Arc = ReturnType<typeof bounds>;

/** Subdivision preserves the shared endpoint by identity. Equal positions
 * belonging to unrelated arcs must still be rejected as a contact. */
function halves(controls: Point2[]): [Point2[], Point2[]] {
    const left = [controls[0]],
        right = [controls[controls.length - 1]];
    let row = controls;
    while (row.length > 1) {
        const next: Point2[] = [];
        for (let i = 1; i < row.length; i++)
            next.push([(row[i - 1][0] + row[i][0]) / 2, (row[i - 1][1] + row[i][1]) / 2]);
        left.push(next[0]);
        right.push(next[next.length - 1]);
        row = next;
    }
    return [left, right.reverse()];
}

function monotone(points: Point2[], axis: number) {
    const sign = Math.sign(points[points.length - 1][axis] - points[0][axis]);
    return sign !== 0 && points.every((p, i) => !i || sign * (p[axis] - points[i - 1][axis]) >= 0);
}

/** At a join, prove disjointness with a supporting line through that
 * endpoint. The opposite endpoints must be strictly on their own sides.
 * Then so are both interiors by positivity of the Bernstein basis. */
function joined(a: Point2[], b: Point2[]) {
    const q = b[0],
        p = a[0],
        r = b[b.length - 1];
    if (a[a.length - 1] !== q) return false;
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]),
        m = Math.hypot(r[0] - q[0], r[1] - q[1]);
    const x = (q[0] - p[0]) / l + (r[0] - q[0]) / m;
    const y = (q[1] - p[1]) / l + (r[1] - q[1]) / m;
    const side = ([u, v]: Point2) => (u - q[0]) * x + (v - q[1]) * y;
    return (
        side(p) < 0 && side(r) > 0 && a.every((t) => side(t) <= 0) && b.every((t) => side(t) >= 0)
    );
}

/** The mesh itself is checked at render precision. Also reject authored
 * contacts between samples, independently of the requested step count.
 * Split any arc that may intersect itself into injective monotone pieces.
 * Control hulls bound each piece and shrink under further subdivision. */
export function checkCurves(paths: Point2[][][]) {
    if (!paths.some((path) => path.some((p) => p.length > 2))) return;
    const arcs: Arc[] = [];
    function append(points: Point2[], depth: number) {
        requireValue(arcs.length < 8192, budget);
        if (monotone(points, 0) || monotone(points, 1)) arcs.push(bounds(points));
        else {
            requireValue(depth < 24, ambiguous);
            for (const h of halves(points)) append(h, depth + 1);
        }
    }
    for (const path of paths) for (const points of path) append(points, 0);
    let work = 0;
    function separate(a: Arc, b: Arc, depth: number) {
        if (a.right < b.left || b.right < a.left || a.top < b.bottom || b.top < a.bottom) return;
        requireValue(++work <= 131072, budget);
        if (joined(a.p, b.p) || joined(b.p, a.p)) return;
        requireValue(depth < 56, ambiguous);
        const first = a.size >= b.size ? a : b,
            second = first === a ? b : a;
        for (const h of halves(first.p)) separate(bounds(h), second, depth + 1);
    }
    arcs.sort((a, b) => a.left - b.left);
    let visits = 0;
    for (let i = 0; i < arcs.length; i++) {
        const a = arcs[i];
        for (let j = i + 1; j < arcs.length && arcs[j].left <= a.right; j++) {
            requireValue(++visits <= 4_194_304, budget);
            const b = arcs[j];
            if (a.p.length > 2 || b.p.length > 2) separate(a, b, 0);
        }
    }
}
