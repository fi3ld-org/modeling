import { quadQuality, uvAt } from './quadMatch.ts';
import type { Mesh, Point2, Point3 } from './types.ts';
import type { Topology } from './topology.ts';

/** Connect two opposite midpoints on a warped pair without crossing its
 * source diagonal. P and Q are samples on that diagonal. The two end quads
 * render along A-P and B-Q, leaving two planar quads on the source triangles.
 * The strip can turn the other way by traversing the original quad in reverse. */
export function stripQuads<T>(corners: T[], axis: number, m: T, n: T, p: T, q: T) {
    const [a, , b] = corners,
        d = corners[axis ? 3 : 1],
        c = corners[axis ? 1 : 3];
    const l = axis ? 2 : 0,
        r = axis ? 0 : 2;
    function piece(x: T, y: T, z: T, w: T, first: number, second: number) {
        return axis
            ? { quad: [x, w, z, y], left: second, right: first }
            : { quad: [x, y, z, w], left: first, right: second };
    }
    return [
        piece(a, m, p, c, l, r),
        piece(b, n, q, d, r, l),
        piece(m, d, q, p, l, l),
        piece(n, c, p, q, r, r),
    ];
}

export function interpolate(a: number[], b: number[], t: number) {
    return a.map((v, k) => v + (b[k] - v) * t);
}

export const FIRST = 0.4,
    LAST = 0.6;

/** Highly skewed scans may leave no suitable room for the center controls.
 * Check every new projected corner before committing to this transition. */
export function canStrip(t: Topology, mesh: Mesh, sides: number[], axis: number) {
    const source = sides.map((i) => ({ p: t.points[t.corners[i]], uv: uvAt(mesh, i) }));
    function sample(i: number, j: number, f: number) {
        const a = source[i],
            b = source[j];
        return {
            p: interpolate(a.p, b.p, f).map(Math.fround) as Point3,
            uv: interpolate(a.uv, b.uv, f) as Point2,
        };
    }
    const m = sample(0, axis ? 3 : 1, 0.5),
        n = sample(2, axis ? 1 : 3, 0.5);
    const pieces = stripQuads(source, axis, m, n, sample(0, 2, FIRST), sample(0, 2, LAST));
    return pieces.every(
        ({ quad }) =>
            quadQuality(
                quad.map((c) => c.p),
                quad.map((c) => c.uv)
            ) > 0.01
    );
}
