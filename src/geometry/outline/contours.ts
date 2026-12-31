import { intersects } from '../extrude.ts';
import { checkCurves } from './curves.ts';
import { count, fields, list, positive, requireValue, tuple } from '../validation.ts';
import type { Contour, Outline, Point2 } from '../types.ts';

const MAX_CONTOURS = 256;
const MAX_POINTS = 4096;

type Span = {
    a: Point2;
    b: Point2;
    start: Point2;
    end: Point2;
    length: number;
    smooth: boolean;
};
export type Loop = { spans: Span[]; perimeter: number; area2: number };
type Budget = { curves: Point2[][][]; points: number };

export function turn(a: Point2, b: Point2, c: Point2) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function dot(a: Point2, b: Point2) {
    return a[0] * b[0] + a[1] * b[1];
}
function reverse([x, y]: Point2): Point2 {
    return [-x, -y];
}
function mix(a: Point2, b: Point2, t: number): Point2 {
    return [(1 - t) * a[0] + t * b[0], (1 - t) * a[1] + t * b[1]];
}
function rounded([x, y]: Point2): Point2 {
    return [Math.fround(x), Math.fround(y)];
}
function normal(a: Point2, b: Point2): Point2 | undefined {
    const x = b[1] - a[1],
        y = a[0] - b[0],
        l = Math.hypot(x, y);
    return l ? [x / l, y / l] : undefined;
}

/** De Casteljau's penultimate segment is tangent to the curve. Use the
 * first non-coincident handle when a repeated handle makes the derivative
 * zero at either end. Steps do not affect the authored tangent there. */
function sample(controls: Point2[], t: number) {
    if (t === 0 || t === 1) {
        const last = controls.length - 1,
            i = t === 0 ? 0 : last;
        for (let k = 1; k <= last; k++) {
            const n =
                t === 0
                    ? normal(controls[0], controls[k])
                    : normal(controls[last - k], controls[last]);
            if (n) return { p: rounded(controls[i]), n };
        }
        throw new RangeError('Outline contains a duplicate point');
    }
    let row = controls;
    while (row.length > 2) {
        const next: Point2[] = [];
        for (let i = 1; i < row.length; i++) next.push(mix(row[i - 1], row[i], t));
        row = next;
    }
    return { p: rounded(mix(row[0], row[1], t)), n: normal(row[0], row[1]) };
}

function loop(path: Contour, steps: number, hole: boolean, budget: Budget): Loop {
    requireValue(budget.curves.length < MAX_CONTOURS, 'Outline exceeds 256 contours');
    list(path, 2, MAX_POINTS + 1);
    tuple(path[0], 2);
    const start: Point2 = [path[0][0], path[0][1]];
    const curves: Point2[][] = [];
    budget.curves.push(curves);
    const spans: Span[] = [];
    let prior = start,
        perimeter = 0;
    function append(points: Point2[]) {
        const n = points.length === 2 ? 1 : steps;
        curves.push(points);
        budget.points += n;
        requireValue(
            budget.points <= MAX_POINTS,
            'Outline exceeds 4096 sampled points. Reduce steps or split the artwork'
        );
        let a = sample(points, 0);
        for (let i = 1; i <= n; i++) {
            const b = sample(points, i / n);
            const outward = normal(a.p, b.p);
            requireValue(outward, 'Outline edge collapsed at render precision');
            const length = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]);
            perimeter += length;
            // Keep coarse samples renderable even at a stationary point or
            // when a tangent would point through a neighboring facet.
            const facing = (v: Point2 | undefined) => (v && dot(outward, v) > 1e-5 ? v : outward);
            spans.push({
                a: a.p,
                b: b.p,
                start: facing(a.n),
                end: facing(b.n),
                smooth: false,
                length,
            });
            a = b;
        }
    }
    for (let i = 1; i < path.length; i++) {
        const point = path[i];
        tuple(point, 2, 6);
        requireValue(point.length % 2 === 0, 'Expected a line, quadratic or cubic outline segment');
        const controls: Point2[] = [prior];
        for (let j = 0; j < point.length; j += 2) controls.push([point[j], point[j + 1]]);
        append(controls);
        prior = controls[controls.length - 1];
    }
    if (prior[0] !== start[0] || prior[1] !== start[1]) append([prior, start]);
    else {
        const last = curves[curves.length - 1];
        last[last.length - 1] = start;
    }
    requireValue(spans.length >= 3, 'Outline needs at least three sampled edges');
    let area2 = 0;
    for (const edge of spans) area2 += turn(spans[0].a, edge.a, edge.b);
    requireValue(area2 !== 0, 'Outline is crossed or has zero area at render precision');
    const clockwise = area2 < 0;
    if (clockwise !== hole) {
        spans.reverse();
        for (const e of spans) {
            [e.a, e.b] = [e.b, e.a];
            [e.start, e.end] = [reverse(e.end), reverse(e.start)];
        }
        area2 = -area2;
    }
    for (let i = 0; i < spans.length; i++) {
        const prev = spans[(i + spans.length - 1) % spans.length],
            curr = spans[i];
        const a = prev.a,
            b = curr.a,
            c = curr.b;
        requireValue(
            turn(a, b, c) !== 0 ||
                (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) > 0,
            'Outline doubles back on itself'
        );
        if (dot(prev.end, curr.start) > 1 - 1e-10) {
            curr.smooth = true;
            const x = prev.end[0] + curr.start[0],
                y = prev.end[1] + curr.start[1];
            const length = Math.hypot(x, y);
            curr.start = prev.end = [x / length, y / length];
        }
    }
    return { spans, perimeter, area2 };
}

/** A sorted sweep quickly rejects separate glyphs. At most 4096 spans
 * bound even a worst-case scan; cap the expensive narrow phase separately.
 * Exclude only each span's two direct neighbors, checked above. */
function separate(loops: Loop[]) {
    const segments = loops.flatMap((loop) =>
        loop.spans.map((edge, i) => {
            const { a, b } = edge;
            return {
                edge,
                next: loop.spans[(i + 1) % loop.spans.length],
                x0: Math.min(a[0], b[0]),
                x1: Math.max(a[0], b[0]),
                y0: Math.min(a[1], b[1]),
                y1: Math.max(a[1], b[1]),
            };
        })
    );
    segments.sort((a, b) => a.x0 - b.x0);
    let work = 0;
    for (let i = 0; i < segments.length; i++) {
        const a = segments[i];
        for (let j = i + 1; j < segments.length; j++) {
            const b = segments[j];
            if (b.x0 > a.x1) break;
            if (a.y0 > b.y1 || b.y0 > a.y1 || a.next === b.edge || b.next === a.edge) continue;
            requireValue(
                ++work <= 1_000_000,
                'Outline intersection budget exceeded. Reduce contour complexity'
            );
            requireValue(
                !intersects(a.edge.a, a.edge.b, b.edge.a, b.edge.b),
                'Outline contours cross or touch at render precision'
            );
        }
    }
}

// Boundary hits are excluded by separate. The half-open crossing rule
// counts a vertex once on a crossing, twice or not at all on a tangency.
function contains(loop: Loop, subject: Loop) {
    const p = subject.spans[0].a;
    let inside = false;
    for (const { a, b } of loop.spans) {
        const fromAbove = a[1] > p[1],
            toAbove = b[1] > p[1];
        if (fromAbove === toAbove) continue;
        const side = turn(a, b, p);
        if (toAbove ? side > 0 : side < 0) inside = !inside;
    }
    return inside;
}

function covers([outer, ...holes]: Loop[], subject: Loop) {
    return contains(outer, subject) && !holes.some((h) => contains(h, subject));
}

export function contours({ islands, depth, steps = 6 }: Outline) {
    positive(depth);
    count(steps, 1, 32);
    list(islands, 1, 128);
    const budget: Budget = { curves: [], points: 0 };
    const pieces: Loop[][] = [];
    for (const island of islands) {
        fields(island, 'outer holes');
        const { outer, holes = [] } = island;
        list(holes, 0, MAX_CONTOURS - 1);
        const piece = [loop(outer, steps, false, budget)];
        for (const hole of holes) piece.push(loop(hole, steps, true, budget));
        pieces.push(piece);
    }
    separate(pieces.flat());
    checkCurves(budget.curves);
    for (const [index, piece] of pieces.entries()) {
        for (let i = 1; i < piece.length; i++) {
            requireValue(
                contains(piece[0], piece[i]),
                'Outline hole must be inside its outer contour'
            );
            for (let j = 1; j < i; j++)
                requireValue(
                    !contains(piece[j], piece[i]) && !contains(piece[i], piece[j]),
                    'Nested holes need a separate outline island'
                );
        }
        for (let j = 0; j < index; j++)
            requireValue(
                !covers(piece, pieces[j][0]) && !covers(pieces[j], piece[0]),
                'Outline islands overlap'
            );
    }
    return { pieces, points: budget.points, holes: budget.curves.length - pieces.length };
}
