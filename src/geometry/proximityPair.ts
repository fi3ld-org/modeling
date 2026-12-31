import { cross, dot, offset } from './math.ts';
import { bound, pierce, probe, project } from './proximityTree.ts';
import { distance2 } from './remeshProjection.ts';
import type { Branch, Tree, Triangle } from './proximityTree.ts';
import type { Point3 } from './types.ts';

type Sample = { point: Point3; weights: Point3 };
type Witness = { a: Sample; b: Sample; distance: number };

function along(i: number, t: number): Point3 {
    const weights: Point3 = [0, 0, 0];
    weights[i] = 1 - t;
    weights[(i + 1) % 3] = t;
    return weights;
}

/** Skip pairs of leaf triangles outside the current search radius. */
function separated(a: Triangle, b: Triangle, limit: number) {
    for (let k = 0; k < 3; k++) {
        if (
            Math.min(a[0][k], a[1][k], a[2][k]) - Math.max(b[0][k], b[1][k], b[2][k]) > limit ||
            Math.min(b[0][k], b[1][k], b[2][k]) - Math.max(a[0][k], a[1][k], a[2][k]) > limit
        )
            return true;
    }
    return false;
}

function pierced(a: Triangle, b: Triangle): Witness | null {
    for (let i = 0; i < 3; i++) {
        const segment = offset(a[(i + 1) % 3], a[i], -1);
        const contact = pierce(probe(a[i], segment, 0), b, 1);
        if (contact) {
            const point = offset(a[i], segment, contact.t);
            return {
                a: { point, weights: along(i, contact.t) },
                b: { point, weights: contact.weights },
                distance: 0,
            };
        }
    }
    return null;
}

/** Test actual faces, not just vertices. Edge/face piercing is necessary
 * even when none of the six vertices or nine edge pairs touches. Once
 * separated, the minimum is attained at a vertex/face or edge/edge pair. */
function compare(a: Triangle, b: Triangle, limit: number): Witness | null {
    const forward = pierced(a, b);
    if (forward) return forward;
    const reverse = pierced(b, a);
    if (reverse) return { a: reverse.b, b: reverse.a, distance: 0 };
    let best: Witness | null = null;
    for (let i = 0; i < 3; i++) {
        for (let side = 0; side < 2; side++) {
            const vertex = side ? b[i] : a[i],
                tri = side ? a : b;
            const r = project(vertex, tri);
            const distance = Math.sqrt(r.d);
            if (distance > limit) continue;
            const p = { point: vertex, weights: along(i, 0) },
                q = { point: r.p, weights: r.w as Point3 };
            best = side ? { a: q, b: p, distance } : { a: p, b: q, distance };
            if (!distance) return best;
            limit = distance;
        }
    }
    for (let i = 0; i < 3; i++) {
        const u = offset(a[(i + 1) % 3], a[i], -1);
        for (let j = 0; j < 3; j++) {
            const v = offset(b[(j + 1) % 3], b[j], -1);
            const n = cross(u, v),
                scale = dot(n, n);
            // Parallel edges and endpoints were covered by the vertex tests.
            if (!scale) continue;
            const delta = offset(b[j], a[i], -1);
            const s = dot(cross(delta, v), n) / scale;
            if (s < 0 || s > 1) continue;
            const t = dot(cross(delta, u), n) / scale;
            if (t < 0 || t > 1) continue;
            const p = offset(a[i], u, s);
            // In a common plane the segments intersect. Reuse the same
            // witness instead of separating them by interpolation roundoff.
            const q = dot(n, delta) === 0 ? p : offset(b[j], v, t);
            const distance = Math.sqrt(distance2(p, q));
            if (distance > limit) continue;
            best = {
                a: { point: p, weights: along(i, s) },
                b: { point: q, weights: along(j, t) },
                distance,
            };
            if (!distance) return best;
            limit = distance;
        }
    }
    return best;
}

type Pair = Witness & { first: number; second: number };

/** Near-first branch pairs, splitting the larger subtree. A zero-distance
 * witness ends the search. Equal distances keep the first visited pair. */
export function pair(t: Tree, u: Tree, max: number, charge: (amount: number) => void): Pair | null {
    let best: Pair | null = null;
    function search(a: Branch, b: Branch, lower: number) {
        if (lower > max || (best && lower >= best.distance)) return;
        if (a.children || b.children) {
            const splitA = a.children && (!b.children || a.end - a.start >= b.end - b.start);
            const [p, q] = splitA ? a.children! : b.children!;
            const fixed = splitA ? b : a;
            charge(2);
            const x = bound(p, fixed.min, fixed.max),
                y = bound(q, fixed.min, fixed.max);
            const left = x <= y ? p : q,
                right = x <= y ? q : p;
            search(splitA ? left : a, splitA ? b : left, Math.min(x, y));
            if (best?.distance !== 0)
                search(splitA ? right : a, splitA ? b : right, Math.max(x, y));
            return;
        }
        for (let i = a.start; i < a.end; i++)
            for (let j = b.start; j < b.end; j++) {
                const first = t.order[i],
                    second = u.order[j];
                const f = t.faces[first],
                    g = u.faces[second];
                charge(1);
                if (separated(f, g, max)) continue;
                charge(16);
                const witness = compare(f, g, max);
                if (witness && (!best || witness.distance < max)) {
                    best = { first, second, ...witness };
                    max = best.distance;
                    if (!max) return;
                }
            }
    }
    charge(1);
    search(t.root, u.root, bound(t.root, u.root.min, u.root.max));
    return best;
}
