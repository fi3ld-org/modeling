import { cross, dot, offset, position } from './math.ts';
import { closest, rendered } from './remeshProjection.ts';
import { checkMesh, requireValue } from './validation.ts';
import type { Mesh, Point3 } from './types.ts';

export type Triangle = [Point3, Point3, Point3];
export type Branch = {
    min: Point3;
    max: Point3;
    start: number;
    end: number;
    children?: [Branch, Branch];
};

/** Snapshot all geometry at the same precision as pickMesh. In particular,
 * changing a caller's vertices later cannot invalidate any cached bounds. */
export function tree(mesh: Mesh) {
    const { vertices, triangles } = checkMesh(mesh);
    const points = Array.from({ length: vertices }, (_, i) =>
        rendered(position(mesh.positions, i))
    );
    const indices = Uint32Array.from(mesh.indices);
    const normals = Float64Array.from(mesh.normals);
    const faces: Triangle[] = [];
    for (let i = 0; i < triangles; i++) {
        const a = points[indices[3 * i]],
            b = points[indices[3 * i + 1]],
            c = points[indices[3 * i + 2]];
        const n = cross(offset(b, a, -1), offset(c, a, -1));
        requireValue(dot(n, n) > 0, 'Degenerate surface triangle ' + i);
        faces.push([a, b, c]);
    }
    return { ...triangleTree(faces), faces, indices, normals };
}

/** Reuse the same bounded partition for an already-welded surface. */
export function triangleTree(faces: Triangle[]) {
    const triangles = faces.length;
    const order = new Uint32Array(triangles);
    const centers = new Float64Array(3 * triangles);
    for (let i = 0; i < triangles; i++) {
        const [a, b, c] = faces[i];
        order[i] = i;
        // Only relative positions matter for partitioning.
        for (let k = 0; k < 3; k++) centers[3 * i + k] = a[k] + b[k] + c[k];
    }

    function partition(start: number, end: number): Branch {
        const min: Point3 = [Infinity, Infinity, Infinity],
            max: Point3 = [-Infinity, -Infinity, -Infinity];
        const low: Point3 = [...min],
            high: Point3 = [...max];
        for (let i = start; i < end; i++) {
            const id = order[i],
                face = faces[id];
            for (let k = 0; k < 3; k++) {
                min[k] = Math.min(min[k], face[0][k], face[1][k], face[2][k]);
                max[k] = Math.max(max[k], face[0][k], face[1][k], face[2][k]);
                low[k] = Math.min(low[k], centers[3 * id + k]);
                high[k] = Math.max(high[k], centers[3 * id + k]);
            }
        }
        const node: Branch = { min, max, start, end };
        const size = end - start;
        if (size <= 6) return node;
        let axis = 0;
        for (let k = 1; k < 3; k++) if (high[k] - low[k] > high[axis] - low[axis]) axis = k;
        const middle = (high[axis] + low[axis]) / 2;
        let cut = start;
        for (let i = start; i < end; i++) {
            const id = order[i];
            if (centers[3 * id + axis] >= middle) continue;
            order[i] = order[cut];
            order[cut++] = id;
        }
        // Coincident centers and exponentially spaced outliers cannot force
        // unbounded recursion. At most three quarters survive each descent.
        if (Math.min(cut - start, end - cut) * 4 < size) cut = start + (size >> 1);
        node.children = [partition(start, cut), partition(cut, end)];
        return node;
    }
    return { root: partition(0, triangles), order };
}

export type Tree = ReturnType<typeof tree>;

/** Euclidean lower bound between two boxes, or a box and a single point. */
export function bound(branch: Branch, min: Point3, max = min) {
    let d = 0;
    for (let i = 0; i < 3; i++) {
        const gap = Math.max(0, min[i] - branch.max[i], branch.min[i] - max[i]);
        d += gap * gap;
    }
    return Math.sqrt(d);
}

export function probe(origin: Point3, direction: Point3, min: number) {
    let z = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(direction[k]) > Math.abs(direction[z])) z = k;
    return { origin, direction, min, z, x: (z + 1) % 3, y: (z + 2) % 3 };
}

type Probe = ReturnType<typeof probe>;

/** Reconstructed surface points can differ by a few double-precision ulps.
 * Test per coordinate so that even a very small true gap on a flat axis
 * remains measurable regardless of the scale of the other two axes. */
export function project(p: Point3, tri: Triangle) {
    const [a, b, c] = tri;
    const r = closest(p, a, b, c);
    if (r.d > 0 && r.d < 1e-16) {
        let same = true;
        for (let k = 0; k < 3; k++) {
            const scale = Math.max(Math.abs(p[k]), Math.abs(a[k]), Math.abs(b[k]), Math.abs(c[k]));
            if (Math.abs(p[k] - r.p[k]) > 32 * Number.EPSILON * scale) same = false;
        }
        if (same) {
            r.p = [...p];
            r.d = 0;
        }
    }
    return r;
}

export function entry(node: Branch, { origin, direction, min }: Probe) {
    let near = min,
        far = Infinity;
    for (let k = 0; k < 3; k++) {
        const a = node.min[k] - origin[k],
            b = node.max[k] - origin[k];
        const d = direction[k];
        if (d === 0) {
            if (a > 0 || b < 0) return Infinity;
            continue;
        }
        near = Math.max(near, (d > 0 ? a : b) / d);
        far = Math.min(far, (d > 0 ? b : a) / d);
        if (far < near - 32 * Number.EPSILON * Math.max(1, near)) return Infinity;
    }
    return near;
}

/** As for pickMesh, shear along the dominant ray component. An edge always
 * projects to the same endpoints from both adjacent triangles, including
 * at texture seams. Unnormalized directions also support segment tests. */
export function pierce(
    { origin: o, direction: d, min, x, y, z }: Probe,
    triangle: Triangle,
    max: number
) {
    const [a, b, c] = triangle;
    const az = (a[z] - o[z]) / d[z],
        bz = (b[z] - o[z]) / d[z],
        cz = (c[z] - o[z]) / d[z];
    const ax = a[x] - o[x] - d[x] * az,
        ay = a[y] - o[y] - d[y] * az;
    const bx = b[x] - o[x] - d[x] * bz,
        by = b[y] - o[y] - d[y] * bz;
    const cx = c[x] - o[x] - d[x] * cz,
        cy = c[y] - o[y] - d[y] * cz;
    const u = bx * cy - cx * by,
        v = cx * ay - ax * cy,
        w = ax * by - bx * ay;
    if (Math.min(u, v, w) < 0 && Math.max(u, v, w) > 0) return null;
    const det = u + v + w;
    if (!det) {
        // A ray in the plane has no unique crossing. When its origin is
        // already on the triangle the closed interval has a first point.
        if (min > 0) return null;
        const contact = project(o, triangle);
        return contact.d === 0 ? { t: 0, weights: contact.w as Point3 } : null;
    }
    let t = (u * az + v * bz + w * cz) / det;
    if (t !== 0 && Math.abs(t) < 1e-8 && project(o, triangle).d === 0) t = 0;
    if (t < min || t > max || !Number.isFinite(t)) return null;
    const weights: Point3 = [u / det || 0, v / det || 0, w / det || 0];
    return { t: t || 0, weights };
}
