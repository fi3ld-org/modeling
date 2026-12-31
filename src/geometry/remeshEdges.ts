import { offset } from './math.ts';
import { aligned, attach, detach, edge, normal, quality, sign } from './remeshNet.ts';
import { closest, distance2 } from './remeshProjection.ts';
import { requireValue } from './validation.ts';
import type { Face, Net, Point, Slot, Triangle } from './remeshNet.ts';
import type { Point3 } from './types.ts';

type Edge = { a: Slot; b: Slot; d: number; key: number };

function candidates(state: Net, limit = Infinity) {
    const edges = new Map<number, Edge>();
    for (const { tri } of state.faces)
        for (let j = 0; j < 3; j++) {
            const a = tri[j],
                b = tri[(j + 1) % 3];
            const d = distance2(a.point.p, b.point.p);
            if (d > limit) continue;
            const key = edge(a, b);
            if (!state.locked.has(key) && !edges.has(key)) edges.set(key, { a, b, d, key });
        }
    return [...edges.values()];
}

function visit(state: Net, steps: number) {
    state.visits += steps;
    requireValue(
        state.visits <= 16_777_216,
        'Remesh neighborhood budget exceeded. Reduce iterations or simplify dense fans'
    );
}

const smaller = (a: Point, b: Point) => (a.star.size <= b.star.size ? a.star : b.star);

/** Re-read both incident faces after every preceding collapse or diagonal flip.
 * A protected edge is never considered, so both sides must use the same slots. */
function pairAt(state: Net, a: Slot, b: Slot) {
    const star = smaller(a.point, b.point);
    visit(state, star.size);
    let left: Face | undefined, right: Face | undefined;
    let c: Slot | undefined, d: Slot | undefined;
    for (const face of star) {
        const tri = face.tri;
        const i = tri.indexOf(a);
        if (i < 0) continue;
        if (tri[(i + 1) % 3] === b) {
            left = face;
            c = tri[(i + 2) % 3];
        }
        if (tri[(i + 2) % 3] === b) {
            right = face;
            d = tri[(i + 1) % 3];
        }
    }
    if (left && right && c && d && c.point !== d.point) return { left, right, c, d };
}

function adjacent(state: Net, a: Point, b: Point) {
    const star = smaller(a, b);
    visit(state, star.size);
    const other = star === a.star ? b : a;
    for (const { tri } of star) if (tri.some((s) => s.point === other)) return true;
    return false;
}

// Check the common neighbors just once for all three possible contractions.
// A third shared neighbor pinches the surface, even if all new faces have area.
function linked(state: Net, a: Point, b: Point, c: Point, d: Point) {
    visit(state, a.star.size + b.star.size);
    const ring = new Set<Point>();
    for (const { tri } of a.star)
        for (const { point } of tri) {
            if (point !== a && point !== b && point !== c && point !== d) ring.add(point);
        }
    for (const { tri } of b.star) for (const { point } of tri) if (ring.has(point)) return false;
    return true;
}

function gap(p: Point3, [a, b, c]: Triangle) {
    return closest(p, a.point.p, b.point.p, c.point.p).d;
}

// Removing an interior edge costs its two opposite vertices one face each.
// Retaining at least three faces on a closed fan also excludes the tetrahedron.
const removable = (v: Point) => v.star.size > (v.open ? 1 : 3);

/** Each contraction must keep oriented geometry,
 * signed UVs and the discarded point close to its replacement patch. */
function cost(state: Net, from: Slot, to: Slot, length: number, target = to) {
    const v = from.point,
        w = to.point;
    if (v.pinned) return Infinity;
    visit(state, v.star.size);
    let before = 1,
        after = 1,
        dist = Infinity;
    for (const { tri } of v.star) {
        const i = tri.indexOf(from);
        const neighbor = tri[(i + 1) % 3].point;
        if (neighbor !== w && distance2(target.point.p, neighbor.p) > ((length * 4) / 3) ** 2)
            return Infinity;
        if (tri.includes(to)) continue;
        const replacement: Triangle = [target, tri[(i + 1) % 3], tri[(i + 2) % 3]];
        const m = normal(tri),
            n = normal(replacement);
        if (!aligned(m, n) || sign(tri) !== sign(replacement)) return Infinity;
        before = Math.min(before, quality(tri, m));
        after = Math.min(after, quality(replacement, n));
        dist = Math.min(dist, gap(v.p, replacement));
    }
    if (
        after < Math.min(0.125, 0.6 * before) ||
        dist > Math.min((length * 0.08) ** 2, 0.04 * distance2(v.p, w.p))
    )
        return Infinity;
    return 1 - after + (50 * dist) / (length * length);
}

export function collapseShort(state: Net, length: number) {
    const edges = candidates(state, (0.8 * length) ** 2);
    edges.sort((x, y) => x.d - y.d || x.key - y.key);
    for (const { a, b } of edges) {
        if (a.point.pinned && b.point.pinned) continue;
        if (distance2(a.point.p, b.point.p) > (0.8 * length) ** 2) continue;
        const patch = pairAt(state, a, b);
        if (!patch) continue;
        const { c, d } = patch;
        if (!removable(c.point) || !removable(d.point)) continue;
        if (!linked(state, a.point, b.point, c.point, d.point)) continue;
        const ab = cost(state, a, b, length);
        const ba = cost(state, b, a, length);
        if (!Number.isFinite(Math.min(ab, ba))) {
            // On regular scans either endpoint may create a long diagonal. A
            // projected midpoint can satisfy the length bound on both sides.
            if (a.point.pinned || b.point.pinned) continue;
            const hit = state.project(center(a, b), a.point.seed);
            if (hit.d > (0.08 * length) ** 2) continue;
            const mid = { ...b, point: { ...b.point, p: hit.p }, uv: hit.uv };
            if (
                !Number.isFinite(cost(state, a, b, length, mid)) ||
                !Number.isFinite(cost(state, b, a, length, mid))
            )
                continue;
            b.point.p = hit.p;
            b.point.seed = hit.face;
            b.uv = hit.uv;
        }
        const from = ab <= ba ? a : b,
            to = ab <= ba ? b : a;
        for (const face of from.point.star) {
            if (face.tri.includes(to)) detach(state.faces, face);
            else {
                face.tri[face.tri.indexOf(from)] = to;
                from.point.star.delete(face);
                to.point.star.add(face);
            }
        }
        state.expected--;
        state.active--;
    }
}

function degree(v: Point) {
    // Deviation from the ideal triangular lattice valence (six, or four at a rim).
    return v.star.size - (v.open ? 3 : 6);
}

const center = (a: Slot, b: Slot) => offset(a.point.p, offset(b.point.p, a.point.p, -1), 0.5);

export function flipEdges(state: Net, length: number) {
    let changed = false;
    const edges = candidates(state);
    edges.sort((x, y) => y.d - x.d || x.key - y.key);
    for (const { a, b, d: old } of edges) {
        if (!removable(a.point) || !removable(b.point)) continue;
        const pair = pairAt(state, a, b);
        if (!pair) continue;
        const { left, right, c, d } = pair;
        const diagonal = distance2(c.point.p, d.point.p);
        if (diagonal > Math.max(old, ((length * 4) / 3) ** 2)) continue;
        const l: Triangle = [c, d, b],
            r: Triangle = [d, c, a];
        const before = Math.min(quality(left.tri), quality(right.tri));
        const after = Math.min(quality(l), quality(r));
        const betterValence =
            degree(a.point) + degree(b.point) - degree(c.point) - degree(d.point) > 2;
        if (after <= before * 1.02 && !(betterValence && after >= before * 0.95 && diagonal <= old))
            continue;
        if (adjacent(state, c.point, d.point)) continue;
        const uv = sign(left.tri);
        if (sign(right.tri) !== uv || sign(l) !== uv || sign(r) !== uv) continue;
        const m = normal(left.tri),
            n = normal(right.tri),
            s = normal(l),
            t = normal(r);
        if (!aligned(m, s) || !aligned(m, t) || !aligned(n, s) || !aligned(n, t)) continue;
        // A beautiful triangulation in projection can cut straight through a fold.
        // Check the two diagonals in both directions in three dimensions.
        const limit = (length * 0.06) ** 2,
            p = center(a, b),
            q = center(c, d);
        if (
            Math.min(gap(p, l), gap(p, r)) > limit ||
            Math.min(gap(q, left.tri), gap(q, right.tri)) > limit
        )
            continue;
        detach(state.faces, left);
        detach(state.faces, right);
        attach(state.faces, left.source, l);
        attach(state.faces, right.source, r);
        changed = true;
    }
    return changed;
}
