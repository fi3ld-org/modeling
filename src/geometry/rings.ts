import { angleAt, offset } from './math.ts';
import { stitch, surface, vertex } from './surface.ts';
import type { Surface } from './surface.ts';
import type { Point2, Point3, Section } from './types.ts';

/** Local axes include the two radii. Their cross product points towards increasing V. */
export type Ring = { center: Point3; u: Point3; v: Point3; pole?: boolean };

function cap(out: Surface, ring: Ring, row: number[], start: boolean): void {
    if (ring.pole) return;
    const center = vertex(out, ring.center, 0.5, 0.5);
    const n = row.length - 1;
    for (let i = 0; i < n; i++) {
        const a = angleAt(i, n);
        const j = row[i] * 3;
        const p = out.positions;
        vertex(out, [p[j], p[j + 1], p[j + 2]], 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
        const b = center + 1 + i;
        const c = center + 1 + ((i + 1) % n);
        if (start) out.indices.push(center, c, b);
        else out.indices.push(center, b, c);
    }
}

export function radialSurface(
    rings: Ring[],
    segments: number,
    capped: boolean,
    closed = false
): Surface {
    const out = surface();
    // Distance along one generator is a good UV approximation even on a sloped profile.
    const distance = [0];
    for (let j = 1; j < rings.length; j++) {
        const current = rings[j],
            previous = rings[j - 1];
        const diff = offset(current.center, previous.center, -1);
        const delta = Math.hypot(...diff, Math.hypot(...current.u) - Math.hypot(...previous.u));
        distance.push(distance[j - 1] + delta);
    }
    const last = rings.length - 1;
    let previous: number[] = [];
    let first: number[] = [];
    for (let j = 0; j <= last; j++) {
        const ring = rings[j];
        const row: number[] = [];
        const v = distance[j] / distance[last];
        if (ring.pole) {
            const tip = vertex(out, ring.center, 0.5, v);
            for (let i = 0; i <= segments; i++) row.push(tip);
        } else {
            for (let i = 0; i <= segments; i++) {
                const a = angleAt(i, segments);
                const p = offset(offset(ring.center, ring.u, Math.cos(a)), ring.v, Math.sin(a));
                const index = vertex(out, p, i / segments, v);
                if (closed && j === last) out.seams.set(index, first[i % segments]);
                else if (i === segments) out.seams.set(index, row[0]);
                row.push(index);
            }
        }
        if (j === 0) first = row;
        else stitch(out, previous, row);
        if (capped && (j === 0 || j === last)) cap(out, ring, row, j === 0);
        previous = row;
    }
    return out;
}

export function lathe(profile: Point2[], segments: number, capped: boolean): Surface {
    return radialSurface(
        profile.map(([r, y]) => ({
            center: [0, y, 0],
            u: [r, 0, 0],
            v: [0, 0, -r],
            pole: r === 0,
        })),
        segments,
        capped
    );
}

// Shape-preserving cubic Hermite interpolation. Zero slopes at extrema avoid negative radii.
function tangent(previous: number, next: number): number {
    return previous * next <= 0 ? 0 : (2 * previous * next) / (previous + next);
}

function sample(sections: Section[], i: number, t: number, axis: number): number {
    const a = sections[i][axis] ?? 0;
    if (t === 0) return a;
    const b = sections[i + 1][axis] ?? 0;
    const dz = sections[i + 1][0] - sections[i][0];
    const slope = (j: number) =>
        ((sections[j + 1][axis] ?? 0) - (sections[j][axis] ?? 0)) /
        (sections[j + 1][0] - sections[j][0]);
    const d = slope(i);
    const m0 = i === 0 ? d : tangent(slope(i - 1), d);
    const m1 = i + 2 === sections.length ? d : tangent(d, slope(i + 1));
    return a + (b - a) * t * t * (3 - 2 * t) + dz * t * (1 - t) * (m0 * (1 - t) - m1 * t);
}

export function loft(
    sections: Section[],
    segments: number,
    steps: number,
    capped: boolean
): Surface {
    const rings: Ring[] = [];
    for (let i = 0; i < sections.length; i++) {
        const count = i === sections.length - 1 ? 1 : steps;
        for (let step = 0; step < count; step++) {
            const t = step / steps;
            const z = sections[i][0] + (t === 0 ? 0 : (sections[i + 1][0] - sections[i][0]) * t);
            const rx = sample(sections, i, t, 1);
            const ry = sample(sections, i, t, 2);
            rings.push({
                center: [sample(sections, i, t, 3), sample(sections, i, t, 4), z],
                u: [rx, 0, 0],
                v: [0, ry, 0],
                pole: rx === 0,
            });
        }
    }
    return radialSurface(rings, segments, capped);
}
