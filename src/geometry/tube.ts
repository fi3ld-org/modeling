import { axes, cross, dot, normalize, offset } from './math.ts';
import { radialSurface } from './rings.ts';
import type { Ring } from './rings.ts';
import type { Point3 } from './types.ts';
import { requireValue } from './validation.ts';

function direction(a: Point3, b: Point3): Point3 {
    return normalize(offset(b, a, -1));
}

/** A turn without torsion. Parallel transport avoids the Frenet frame's flips at inflections. */
function transport(u: Point3, from: Point3, to: Point3): Point3 {
    const axis = cross(from, to);
    const denominator = 1 + dot(from, to);
    requireValue(denominator > 1e-8, 'Tube path doubles back');
    const v = cross(axis, u);
    const next = offset(offset(u, v), cross(axis, v), 1 / denominator);
    return normalize(offset(next, to, -dot(next, to)));
}

function length(a: Point3, b: Point3): number {
    return Math.hypot(...offset(a, b, -1));
}

function pointAt(path: Point3[], i: number, t: number, closed: boolean): Point3 {
    const n = path.length;
    const a = path[i];
    if (t === 0) return a;
    const b = path[(i + 1) % n];
    const prev = i === 0 && !closed ? a : path[(i + n - 1) % n];
    const next = i + 2 === n && !closed ? b : path[(i + 2) % n];
    const d = length(a, b);
    const start = (d * t * (1 - t) ** 2) / (d + length(prev, a));
    const end = (-d * (1 - t) * t ** 2) / (d + length(b, next));
    const p = offset(a, offset(b, a, -1), t * t * (3 - 2 * t));
    return offset(offset(p, offset(b, prev, -1), start), offset(next, a, -1), end);
}

export function tube(
    path: Point3[],
    radii: number[],
    segments: number,
    steps: number,
    capped: boolean,
    closed: boolean
) {
    const centers: Point3[] = [];
    const radius: number[] = [];
    for (let i = 0; i < path.length; i++) {
        const count = i === path.length - 1 && !closed ? 1 : steps;
        for (let j = 0; j < count; j++) {
            centers.push(pointAt(path, i, j / steps, closed));
            radius.push(radii[i] + ((radii[(i + 1) % path.length] - radii[i]) * j) / steps);
        }
    }

    const n = centers.length;
    const arc = [0];
    const tangents = centers.map((p, i) => {
        if (i > 0) arc.push(arc[i - 1] + length(p, centers[i - 1]));
        if (!closed && i === 0) return direction(p, centers[1]);
        if (!closed && i === n - 1) return direction(centers[n - 2], p);
        const incoming = direction(centers[(i + n - 1) % n], p);
        const outgoing = direction(p, centers[(i + 1) % n]);
        requireValue(dot(incoming, outgoing) > -1 + 1e-8, 'Tube path doubles back');
        return normalize(offset(incoming, outgoing));
    });

    const first = tangents[0];
    const seed = axes.reduce((a, b) => (Math.abs(dot(first, a)) < Math.abs(dot(first, b)) ? a : b));
    const frames = [normalize(cross(first, seed))];
    for (let i = 1; i < n; i++) {
        frames.push(transport(frames[i - 1], tangents[i - 1], tangents[i]));
    }

    // Distribute a closed loop's accumulated rotation by arc length. The duplicated
    // last ring then has exactly the same geometry and normal as the first.
    let rotation = 0;
    if (closed) {
        const end = transport(frames[n - 1], tangents[n - 1], first);
        const delta = Math.atan2(dot(first, cross(end, frames[0])), dot(end, frames[0]));
        rotation = delta / (arc[n - 1] + length(centers[n - 1], centers[0]));
    }

    const rings: Ring[] = centers.map((center, i) => {
        const t = tangents[i],
            a = frames[i],
            b = cross(t, a);
        const angle = rotation * arc[i];
        const c = radius[i] * Math.cos(angle),
            s = radius[i] * Math.sin(angle);
        return {
            center,
            u: [a[0] * c + b[0] * s, a[1] * c + b[1] * s, a[2] * c + b[2] * s],
            v: [b[0] * c - a[0] * s, b[1] * c - a[1] * s, b[2] * c - a[2] * s],
        };
    });
    if (closed) rings.push(rings[0]);
    return radialSurface(rings, segments, capped, closed);
}
