import type { Bounds, Point3 } from './types.ts';

export const X: Point3 = [1, 0, 0];
export const Y: Point3 = [0, 1, 0];
export const Z: Point3 = [0, 0, 1];
export const axes = [X, Y, Z];

export function position(buffer: number[], index: number): Point3 {
    const i = index * 3;
    return [buffer[i], buffer[i + 1], buffer[i + 2]];
}

export function offset(a: Point3, b: Point3, scale = 1): Point3 {
    return [a[0] + scale * b[0], a[1] + scale * b[1], a[2] + scale * b[2]];
}

export function dot(a: Point3, b: Point3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Point3, b: Point3): Point3 {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalize(v: Point3): Point3 {
    const length = Math.hypot(...v);
    if (!Number.isFinite(length) || length === 0) throw new RangeError('Undefined direction');
    return [v[0] / length, v[1] / length, v[2] / length];
}

/** Reuse the exact starting direction at a UV seam. */
export function angleAt(i: number, intervals: number): number {
    return i === intervals ? 0 : (2 * Math.PI * i) / intervals;
}

export function bounds(positions: number[]): Bounds {
    const min = position(positions, 0);
    const max = position(positions, 0);
    for (let i = 3; i < positions.length; i++) {
        const axis = i % 3;
        min[axis] = Math.min(min[axis], positions[i]);
        max[axis] = Math.max(max[axis], positions[i]);
    }
    const size = offset(max, min, -1);
    return { min, max, size, center: offset(min, size, 0.5) };
}

/** A collision-free, undirected edge key for a bounded mesh. */
export function edgeKey(a: number, b: number): number {
    return Math.min(a, b) * 65536 + Math.max(a, b);
}

export function pointKey(positions: number[], i: number): string {
    const p = i * 3;
    return (
        Math.fround(positions[p]) +
        ',' +
        Math.fround(positions[p + 1]) +
        ',' +
        Math.fround(positions[p + 2])
    );
}
