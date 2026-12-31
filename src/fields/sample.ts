import type { Vec3 } from '../types.ts';
import type { FieldHeight, FieldSource } from './types.ts';

type Site = { position: Vec3; pitch?: number; yaw?: number };

/** Source order is also the persistent local ID order. A forward cursor gives
 * O(path points + sites) sampling even for very uneven segments. */
export function* sites(source: FieldSource): Generator<Site> {
    if (source.kind === 'grid') {
        const [nx, nz] = source.count,
            [dx, dz] = source.spacing;
        const [x, y, z] = source.origin ?? [0, 0, 0];
        for (let j = 0; j < nz; j++)
            for (let i = 0; i < nx; i++) yield { position: [x + i * dx, y, z + j * dz] };
        return;
    }
    if (source.kind === 'points') {
        for (const point of source.points) yield { position: [...point] };
        return;
    }
    const { points, count, closed, align = true } = source;
    const n = points.length;
    const last = closed ? n : n - 1;
    const distance = new Float64Array(last + 1);
    for (let i = 1; i <= last; i++) {
        const a = points[i - 1],
            b = points[i % n];
        distance[i] = distance[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const length = distance[last];
    // Keep an exact knot on its outgoing edge if its normalized sample
    // distance is a few ulps short (for example 22 * (15 / 22)).
    const tolerance = 4 * Number.EPSILON * length;
    const divisions = closed || count === 1 ? count : count - 1;
    let end = 1;
    for (let i = 0; i < count; i++) {
        // The last open point uses the incoming tangent. At an interior
        // corner use the outgoing edge. A loop never emits its seam twice.
        const d = length * (i / divisions);
        while (end < last && d >= distance[end] - tolerance) end++;
        const a = points[end - 1],
            b = points[end % n];
        const dx = b[0] - a[0],
            dy = b[1] - a[1],
            dz = b[2] - a[2];
        const along = d - distance[end - 1];
        const t = along <= tolerance ? 0 : along / (distance[end] - distance[end - 1]);
        const position: Vec3 = t === 1 ? [...b] : [a[0] + t * dx, a[1] + t * dy, a[2] + t * dz];
        const horizontal = Math.hypot(dx, dz);
        yield {
            position,
            pitch: align ? Math.atan2(dy, horizontal) : 0,
            yaw: align && horizontal ? Math.atan2(-dx, -dz) : 0,
        };
    }
}

/** Independent, addressable samples keep masks, transforms and prototype
 * selection stable when other attributes or nearby sites change. */
export function sample(seed: number, x: number, z: number) {
    let h = seed + Math.imul(x, 0x9e3779b9);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d) + Math.imul(z, 0x85ebca77);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function bilinear(a: number, b: number, c: number, d: number, u: number, v: number) {
    const top = a + u * (b - a);
    return top + v * (c + u * (d - c) - top);
}

function fade(t: number) {
    return t * t * (3 - 2 * t);
}

export function elevation(height: FieldHeight, seed: number, x: number, z: number) {
    if (height.kind === 'map') {
        const { origin, size, rows } = height;
        const w = rows[0].length - 1,
            h = rows.length - 1;
        const u = Math.max(0, Math.min(1, (x - origin[0]) / size[0])) * w;
        const v = Math.max(0, Math.min(1, (z - origin[1]) / size[1])) * h;
        const i = Math.min(w - 1, Math.floor(u)),
            j = Math.min(h - 1, Math.floor(v));
        return bilinear(
            rows[j][i],
            rows[j][i + 1],
            rows[j + 1][i],
            rows[j + 1][i + 1],
            u - i,
            v - j
        );
    }
    let value = 0,
        weight = 0,
        f = height.frequency,
        gain = 1;
    for (let octave = 0; octave < (height.octaves ?? 3); octave++) {
        const u = x * f,
            v = z * f,
            i = Math.floor(u),
            j = Math.floor(v);
        const key = seed + Math.imul(octave + 1, 0x27d4eb2d);
        value +=
            gain *
            bilinear(
                sample(key, i, j),
                sample(key, i + 1, j),
                sample(key, i, j + 1),
                sample(key, i + 1, j + 1),
                fade(u - i),
                fade(v - j)
            );
        weight += gain;
        f *= 2;
        gain *= 0.5;
    }
    return height.amplitude * ((2 * value) / weight - 1);
}
