import { cross, dot } from '../../geometry/math.ts';
import type { Point3 } from '../../geometry/types.ts';
import type { PixelMaps } from '../../texture.ts';
import { clamp } from '../noise.ts';
import { srgb } from '../photo/delight.ts';
import type { frameAt } from '../bake/projection.ts';
import type { Tile } from './tile.ts';

type Frame = ReturnType<typeof frameAt>;

/** Project in object space. The receiver's UV frame enters only when
 * encoding the result. Across cuts the object-space material is identical. */
export function painter(
    tile: Tile,
    pixels: PixelMaps,
    scale: number,
    sharpness: number,
    offset: Point3
) {
    const sample = new Float64Array(tile.stride);
    const color = new Float64Array(tile.stride);
    const weight = new Float64Array(3);
    const detail: Point3 = [0, 0, 0];
    return (p: number, { point, n, t, sign }: Frame) => {
        let total = 0;
        color.fill(0);
        for (let i = 0; i < 3; i++) {
            detail[i] = 0;
            weight[i] = Math.abs(n[i]) ** sharpness;
            total += weight[i];
        }
        for (let axis = 0; axis < 3; axis++) {
            const w = weight[axis] / total;
            if (w === 0) continue;
            // Right-handed (U,V) bases for +X, +Y, +Z are (-Z,Y),
            // (X,-Z), (X,Y). Reflect one coordinate on negative faces.
            const s = n[axis] < 0 ? -1 : 1;
            const u = axis === 0 ? 2 : 0,
                v = axis === 1 ? 2 : 1;
            const su = axis === 0 ? -s : axis === 2 ? s : 1,
                sv = axis === 1 ? -s : 1;
            tile.read(
                su * (point[u] * scale + offset[u]),
                sv * (point[v] * scale + offset[v]),
                sample
            );
            for (let c = 0; c < tile.stride; c++) color[c] += w * sample[c];
            if (tile.normal) {
                const x = w * su * sample[tile.normal],
                    y = w * sv * sample[tile.normal + 1];
                // Rotate each tangential detail vector d from its signed
                // axis a onto n by the shortest arc. The rotated vector is
                // d - dot(d,n)*(n+a)/(1+dot(a,n)). Drop the n term since
                // we project the result onto T and B. The denominator is >= 1.
                detail[u] += x;
                detail[v] += y;
                detail[axis] -= (s * (x * n[u] + y * n[v])) / (1 + Math.abs(n[axis]));
            }
        }
        for (let c = 0; c < 3; c++) {
            pixels.data[3 * p + c] = srgb(clamp(color[c]));
            if (pixels.orm) pixels.orm[3 * p + c] = Math.round(color[tile.orm + c]);
        }
        if (pixels.height) pixels.height[p] = Math.round(color[tile.height]);
        if (pixels.normal) {
            const x = dot(detail, t),
                y = sign * dot(detail, cross(n, t)),
                z = color[tile.normal + 2];
            const length = Math.hypot(x, y, z);
            if (length < 1e-8) return;
            const gain = 127.5 / length;
            pixels.normal[3 * p] = Math.round(127.5 + x * gain);
            pixels.normal[3 * p + 1] = Math.round(127.5 + y * gain);
            pixels.normal[3 * p + 2] = Math.round(127.5 + z * gain);
        }
    };
}
