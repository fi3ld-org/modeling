import type { Mesh, MeshEstimate } from './types.ts';

export const MAX_VERTICES = 65_536;
export const MAX_TRIANGLES = 131_072;
const MIN_LENGTH = 0.00001;
const MAX_INPUT = 10_000;
const MAX_COORDINATE = 100_000;

export function requireValue(ok: unknown, reason: string): asserts ok {
    if (!ok) throw new RangeError(reason);
}

export function fields(value: object, allowed: string): void {
    requireValue(
        value && typeof value === 'object' && !Array.isArray(value),
        'Expected a geometry record'
    );
    const proto = Object.getPrototypeOf(value);
    requireValue(proto === null || proto === Object.prototype, 'Expected a plain geometry record');
    const names = new Set(allowed.split(' '));
    for (const key of Object.keys(value)) {
        requireValue(names.has(key), 'Unknown geometry property: ' + key.slice(0, 40));
    }
}

export function finite(v: number, min = -MAX_INPUT, max = MAX_INPUT): number {
    requireValue(
        Number.isFinite(v) && v >= min && v <= max,
        'Number out of range ' + min + '..' + max
    );
    return v;
}

export function positive(v: number): void {
    finite(v, MIN_LENGTH);
}

export function count(n: number, min = 1, max = 256): number {
    requireValue(Number.isInteger(n), 'Expected an integer');
    return finite(n, min, max);
}

export function flag(value: boolean): boolean {
    requireValue(typeof value === 'boolean', 'Expected a boolean');
    return value;
}

export function list(values: unknown[], min: number, max: number): number {
    requireValue(Array.isArray(values), 'Expected an array');
    return count(values.length, min, max);
}

export function tuple(v: (number | undefined)[], min: number, max = min): void {
    list(v, min, max);
    for (const n of v) {
        requireValue(n !== undefined, 'Incomplete tuple');
        finite(n);
    }
}

export function measure(vertices: number, triangles: number): MeshEstimate {
    count(vertices, 3, MAX_VERTICES);
    count(triangles, 1, MAX_TRIANGLES);
    return { vertices, triangles, bytes: 32 * vertices + 12 * triangles };
}

export function checkPositions(positions: number[]): number {
    const n = list(positions, 9, MAX_VERTICES * 3);
    const vertices = count(n / 3, 3, MAX_VERTICES);
    for (const v of positions) finite(v, -MAX_COORDINATE, MAX_COORDINATE);
    return vertices;
}

export function checkIndices(indices: number[], vertices: number): number {
    const n = list(indices, 3, MAX_TRIANGLES * 3);
    const triangles = count(n / 3, 1, MAX_TRIANGLES);
    for (const v of indices) count(v, 0, vertices - 1);
    return triangles;
}

export function checkUvs(uvs: number[], vertices: number): void {
    list(uvs, vertices * 2, vertices * 2);
    for (const v of uvs) finite(v);
}

export function checkMesh(mesh: Mesh) {
    requireValue(mesh && typeof mesh === 'object', 'Expected a mesh');
    const { positions, indices, normals, uvs } = mesh;
    const vertices = checkPositions(positions);
    const triangles = checkIndices(indices, vertices);
    checkUvs(uvs, vertices);
    list(normals, positions.length, positions.length);
    for (const n of normals) finite(n);
    return { vertices, triangles };
}
