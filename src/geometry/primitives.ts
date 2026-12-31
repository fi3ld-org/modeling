import { angleAt, normalize, offset } from './math.ts';
import { grid, surface, weldForShading } from './surface.ts';
import { lathe } from './rings.ts';
import type { Point2, Point3 } from './types.ts';

export function sphere(radius: number, segments: number, rings: number) {
    const profile: Point2[] = [];
    for (let j = 0; j <= rings; j++) {
        const theta = Math.PI * (j / rings - 0.5);
        const r = j === 0 || j === rings ? 0 : radius * Math.cos(theta);
        profile.push([r, radius * Math.sin(theta)]);
    }
    const out = lathe(profile, segments, false);
    out.analytic = (p) => p;
    return out;
}

export function torus(radius: number, tube: number, segments: number, rings: number) {
    const out = surface();
    grid(out, segments, rings, (i, j) => {
        const angle = angleAt(i, segments),
            phi = angleAt(j, rings);
        const r = radius + tube * Math.cos(phi);
        return [r * Math.cos(angle), tube * Math.sin(phi), -r * Math.sin(angle)];
    });
    out.seams = weldForShading(out);
    out.analytic = ([x, y, z]) => {
        const d = 1 - radius / Math.hypot(x, z);
        return [x * d, y, z * d];
    };
    return out;
}

export function plane([x, z]: Point2, columns: number, rows: number) {
    const out = surface();
    grid(out, columns, rows, (i, j) => [(i / columns - 0.5) * x, 0, (0.5 - j / rows) * z]);
    return out;
}

/** Project samples in the edge bands onto the rounded box, leaving a flat center on each face. */
export function box(size: Point3, bevel: number, segments: number) {
    const out = surface();
    const intervals = bevel === 0 ? segments : 2 * segments + 1;
    function coordinate(axis: number, i: number): number {
        if (bevel === 0) return (i / segments - 0.5) * size[axis];
        const inset = (bevel * Math.min(i, intervals - i)) / segments;
        return (i <= segments ? -1 : 1) * (size[axis] / 2 - inset);
    }
    function nearest(p: Point3): Point3 {
        const c: Point3 = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
            const inset = size[k] / 2 - bevel;
            c[k] = Math.max(-inset, Math.min(inset, p[k]));
        }
        return c;
    }
    for (let axis = 0; axis < 3; axis++) {
        for (const sign of [-1, 1]) {
            const u = (axis + 1) % 3,
                v = (axis + 2) % 3;
            grid(
                out,
                intervals,
                intervals,
                (i, j) => {
                    const p: Point3 = [0, 0, 0];
                    p[axis] = (sign * size[axis]) / 2;
                    p[u] = coordinate(u, sign > 0 ? i : intervals - i);
                    p[v] = coordinate(v, j);
                    if (bevel === 0) return p;
                    const c = nearest(p);
                    return offset(c, normalize(offset(p, c, -1)), bevel);
                },
                (i, j) => [coordinate(u, i) / size[u] + 0.5, coordinate(v, j) / size[v] + 0.5]
            );
        }
    }
    if (bevel > 0) {
        out.seams = weldForShading(out);
        out.analytic = (p) => offset(p, nearest(p), -1);
    }
    return out;
}
