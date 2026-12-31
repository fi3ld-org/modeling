import { bounds, edgeKey } from './math.ts';
import { normals, vertex, weldForShading } from './surface.ts';
import type { Surface } from './surface.ts';
import type { Axis, MeshEstimate, Modifier } from './types.ts';
import {
    checkPositions,
    count,
    fields,
    finite,
    list,
    measure,
    requireValue,
} from './validation.ts';

function axisIndex(axis: Axis): number {
    requireValue(axis === 'x' || axis === 'y' || axis === 'z', 'Invalid modifier axis');
    return 'xyz'.indexOf(axis);
}

function bendAxis(axis: number, towards?: Axis): number {
    const target = towards === undefined ? (axis === 0 ? 1 : 0) : axisIndex(towards);
    requireValue(target !== axis, 'Bend direction must be transverse to its axis');
    return target;
}

export function estimateModifiers(size: MeshEstimate, modifiers: Modifier[]): MeshEstimate {
    list(modifiers, 0, 8);
    for (const modifier of modifiers) {
        requireValue(modifier && typeof modifier === 'object', 'Expected a modifier');
        switch (modifier.kind) {
            case 'subdivide':
                fields(modifier, 'kind levels');
                count(modifier.levels, 1, 4);
                for (let i = 0; i < modifier.levels; i++) {
                    // There can be three previously unseen edge midpoints per face.
                    size = measure(size.vertices + 3 * size.triangles, 4 * size.triangles);
                }
                break;
            case 'mirror':
                fields(modifier, 'kind axis');
                axisIndex(modifier.axis);
                break;
            case 'taper':
            case 'twist':
            case 'bend': {
                const { axis = 'y' } = modifier;
                const k = axisIndex(axis);
                if (modifier.kind === 'taper') {
                    fields(modifier, 'kind factor axis');
                    finite(modifier.factor, 0.001, 100);
                } else if (modifier.kind === 'twist') {
                    fields(modifier, 'kind angle axis');
                    finite(modifier.angle, -16 * Math.PI, 16 * Math.PI);
                } else {
                    fields(modifier, 'kind angle axis towards');
                    bendAxis(k, modifier.towards);
                    finite(modifier.angle, -2 * Math.PI, 2 * Math.PI);
                }
                break;
            }
            case 'displace':
                fields(modifier, 'kind amplitude frequency seed');
                finite(modifier.amplitude);
                finite(modifier.frequency, 0.00001, 1000);
                if (modifier.seed !== undefined)
                    count(modifier.seed, -2_147_483_648, 2_147_483_647);
                break;
            default:
                throw new RangeError('Unknown modifier kind');
        }
    }
    return size;
}

function subdivide(out: Surface) {
    const { indices, positions, uvs, seams } = out;
    const cache = new Map<number, number>();
    const shared = new Map<number, number>();
    function midpoint(a: number, b: number): number {
        const key = edgeKey(a, b);
        const existing = cache.get(key);
        if (existing !== undefined) return existing;
        const p = 3 * a,
            q = 3 * b;
        const index = vertex(
            out,
            [
                (positions[p] + positions[q]) / 2,
                (positions[p + 1] + positions[q + 1]) / 2,
                (positions[p + 2] + positions[q + 2]) / 2,
            ],
            (uvs[2 * a] + uvs[2 * b]) / 2,
            (uvs[2 * a + 1] + uvs[2 * b + 1]) / 2
        );
        cache.set(key, index);
        const seam = edgeKey(seams.get(a) ?? a, seams.get(b) ?? b);
        const first = shared.get(seam);
        if (first === undefined) shared.set(seam, index);
        else seams.set(index, first);
        return index;
    }
    out.indices = [];
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
            b = indices[i + 1],
            c = indices[i + 2];
        const ab = midpoint(a, b),
            bc = midpoint(b, c),
            ca = midpoint(c, a);
        out.indices.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
}

function fade(t: number): number {
    return t * t * (3 - 2 * t);
}

/** Deterministic trilinear value noise sampled in object space. */
function noise(x: number, y: number, z: number, seed: number): number {
    const a = Math.floor(x),
        b = Math.floor(y),
        c = Math.floor(z);
    const u = fade(x - a),
        v = fade(y - b),
        w = fade(z - c);
    let sum = 0;
    for (let k = 0; k < 8; k++) {
        const i = k & 1,
            j = (k >> 1) & 1,
            l = k >> 2;
        let h =
            seed ^
            Math.imul(a + i, 73856093) ^
            Math.imul(b + j, 19349663) ^
            Math.imul(c + l, 83492791);
        h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
        h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
        const s = (h ^ (h >>> 16)) / 0x80000000;
        sum += s * (i ? u : 1 - u) * (j ? v : 1 - v) * (l ? w : 1 - w);
    }
    return sum;
}

function displace(out: Surface, amplitude: number, frequency: number, seed = 0) {
    // All copies of a hard edge move together, even though its final shading stays sharp.
    const n = normals(out, weldForShading(out));
    const p = out.positions;
    for (let i = 0; i < p.length; i += 3) {
        const d =
            amplitude * noise(p[i] * frequency, p[i + 1] * frequency, p[i + 2] * frequency, seed);
        for (let k = 0; k < 3; k++) p[i + k] += d * n[i + k];
    }
}

export function applyModifier(out: Surface, modifier: Modifier): void {
    const { positions: p, indices } = out;
    if (modifier.kind === 'subdivide') {
        for (let i = 0; i < modifier.levels; i++) subdivide(out);
        return;
    }
    if (modifier.kind === 'displace') {
        displace(out, modifier.amplitude, modifier.frequency, modifier.seed);
        return;
    }
    const a = axisIndex(modifier.axis ?? 'y');
    if (modifier.kind === 'mirror') {
        for (let i = a; i < p.length; i += 3) p[i] *= -1;
        for (let i = 0; i < indices.length; i += 3) {
            [indices[i], indices[i + 1]] = [indices[i + 1], indices[i]];
        }
        return;
    }
    const b = modifier.kind === 'bend' ? bendAxis(a, modifier.towards) : (a + 1) % 3;
    const c = 3 - a - b;
    const { size, center } = bounds(p);
    requireValue(size[a] > 0, 'Modifier requires a nonzero axis extent');
    if (modifier.kind === 'bend') {
        requireValue(
            Math.abs(modifier.angle) * size[b] < 2 * size[a],
            'Bend would collapse the inner radius'
        );
    }
    for (let i = 0; i < p.length; i += 3) {
        const s = (p[i + a] - center[a]) / size[a];
        const x = p[i + b] - center[b],
            y = p[i + c] - center[c];
        if (modifier.kind === 'taper') {
            const scale = 1 + (modifier.factor - 1) * (s + 0.5);
            p[i + b] = center[b] + x * scale;
            p[i + c] = center[c] + y * scale;
        } else if (modifier.kind === 'twist') {
            const angle = s * modifier.angle;
            p[i + b] = center[b] + x * Math.cos(angle) - y * Math.sin(angle);
            p[i + c] = center[c] + x * Math.sin(angle) + y * Math.cos(angle);
        } else if (Math.abs(modifier.angle) > 1e-12) {
            const angle = s * modifier.angle;
            const radius = size[a] / modifier.angle - x;
            p[i + a] = center[a] + radius * Math.sin(angle);
            p[i + b] += radius * 2 * Math.sin(angle / 2) ** 2;
        }
    }
    checkPositions(p);
}
