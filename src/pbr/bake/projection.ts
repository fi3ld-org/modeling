import { check } from '../../checks.ts';
import { X, Y, cross, dot, normalize, offset } from '../../geometry/math.ts';
import type { SurfaceHit, SurfaceIndex } from '../../geometry/proximity.ts';
import type { Point3 } from '../../geometry/types.ts';

type Frame = { point: Point3; n: Point3; t: Point3; sign: number };

export function frameAt(
    positions: number[],
    normals: number[],
    indices: number[],
    tangents: Float32Array,
    triangle: number,
    weights: Float64Array,
    pixel: number
): Frame {
    const point: Point3 = [0, 0, 0],
        n: Point3 = [0, 0, 0],
        t: Point3 = [0, 0, 0];
    let w = 0;
    for (let i = 0; i < 3; i++) {
        const corner = 3 * triangle + i,
            vertex = 3 * indices[corner];
        const weight = weights[3 * pixel + i];
        for (let k = 0; k < 3; k++) {
            point[k] += weight * positions[vertex + k];
            n[k] += weight * Math.fround(normals[vertex + k]);
            t[k] += weight * tangents[4 * corner + k];
        }
        w += weight * tangents[4 * corner + 3];
    }
    const normal = normalize(n);
    const tangent = offset(t, normal, -dot(t, normal));
    check(dot(tangent, tangent) > 1e-15 && Math.abs(w) > 0.99, 'undefined bake tangent');
    return { point, n: normal, t: normalize(tangent), sign: Math.sign(w) };
}

function aligned(hit: SurfaceHit | null, n: Point3): hit is SurfaceHit {
    return hit !== null && dot(hit.normal, n) > 0 && dot(hit.faceNormal, n) > 0;
}

// Use the nearest compatible surface on either side of the low poly mesh.
// Never tunnel through the first surface in a given direction.
export function project(index: SurfaceIndex, { point, n }: Frame, range: number) {
    const front = index.ray(point, n, range);
    const candidate = aligned(front, n) ? front : null;
    if (candidate?.distance === 0) return { hit: candidate, rays: 1 };
    const back = index.ray(point, [-n[0], -n[1], -n[2]], candidate?.distance ?? range);
    if (aligned(back, n) && (!candidate || back.distance < candidate.distance))
        return { hit: back, rays: 2 };
    if (candidate) return { hit: candidate, rays: 2 };
    return { hit: null, rays: 2, flipped: !!(front || back) };
}

// glTF carries Mikk's fourth tangent component. Reconstruct the same signed
// bitangent even on mirrored islands. Exact zeros encode as 128.
export function encodeNormal({ n, t, sign }: Frame, source: Point3): Point3 {
    const byte = (value: number) => Math.round(127.5 * (1 + Math.max(-1, Math.min(1, value))));
    const z = dot(source, n);
    if (z > 1 - 1e-12) return [128, 128, 255];
    return [byte(dot(source, t)), byte(dot(source, cross(n, t)) * sign), byte(z)];
}

// Cosine-weighted hemisphere, fixed in object space so a UV seam or a
// different atlas resolution does not change the directions at a sample.
export function ambient(
    index: SurfaceIndex,
    { point, normal: n }: SurfaceHit,
    samples: number,
    radius: number
) {
    const t = normalize(cross(n, Math.abs(n[0]) < 0.75 ? X : Y)),
        b = cross(n, t);
    let open = 0;
    for (let i = 0; i < samples; i++) {
        const r2 = (i + 0.5) / samples,
            r = Math.sqrt(r2),
            theta = i * 2.399963229728653;
        const d = offset(offset([0, 0, 0], t, r * Math.cos(theta)), b, r * Math.sin(theta));
        if (!index.occluded(point, offset(d, n, Math.sqrt(1 - r2)), radius, radius * 1e-5)) open++;
    }
    return Math.round((255 * open) / samples);
}
