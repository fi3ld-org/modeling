import { angleAt, normalize, offset, renderedNormal } from './math.ts';
import { grid, surface, vertex, weldForShading } from './surface.ts';
import { lathe } from './rings.ts';
import { requireValue } from './validation.ts';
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

/** An elliptical patch on +Z. Concentric rings share their closing edge and one center. */
export function dome(
    radius: number,
    [a, b]: Point2,
    [cx, cy]: Point2,
    segments: number,
    rings: number
) {
    const out = surface();
    function add(x: number, y: number) {
        const z = Math.sqrt(Math.max(0, radius * radius - x * x - y * y));
        vertex(out, [x, y, z], 0.5 + (0.5 * x) / radius, 0.5 + (0.5 * y) / radius);
    }
    add(cx, cy);
    for (let i = 1; i <= rings; i++) {
        const start = 1 + (i - 1) * segments;
        for (let j = 0; j < segments; j++) {
            const theta = angleAt(j, segments);
            add(cx + (Math.cos(theta) * a * i) / rings, cy + (Math.sin(theta) * b * i) / rings);
            const u = start + j,
                v = start + ((j + 1) % segments);
            if (i === 1) out.indices.push(0, u, v);
            else out.indices.push(u - segments, u, v, v, v - segments, u - segments);
        }
    }
    // At large offsets a thin face can still have area but fold over in XY.
    for (let i = 0; i < out.indices.length; i += 3)
        requireValue(
            renderedNormal(out.positions, out.indices, i)[2] > 0,
            'Collapsed or inverted dome face ' + i / 3 + ' at render precision'
        );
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
