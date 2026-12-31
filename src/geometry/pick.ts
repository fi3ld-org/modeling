import { cross, dot, normalize, offset, position } from './math.ts';
import { checkMesh, finite, list, tuple } from './validation.ts';
import type { Mesh, MeshHit, Point3 } from './types.ts';

/** JSON turns negative zero into zero. Keep hit records stable across that round trip. */
function canonical([x, y, z]: Point3): Point3 {
    return [x === 0 ? 0 : x, y === 0 ? 0 : y, z === 0 ? 0 : z];
}

/**
 * Project once along the dominant ray axis. Neighboring faces see precisely the same projected
 * edge, including UV cuts and sharp edges. Both sides are selectable. Ties use the first face.
 */
export function pickMesh(mesh: Mesh, origin: Point3, direction: Point3): MeshHit | null {
    list(origin, 3, 3);
    for (const x of origin) finite(x, -1_000_000, 1_000_000);
    tuple(direction, 3);
    const ray = normalize(direction);
    const { vertices } = checkMesh(mesh);
    const { positions, indices, normals, uvs } = mesh;
    let z = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(ray[k]) > Math.abs(ray[z])) z = k;
    const x = (z + 1) % 3,
        y = (z + 2) % 3;
    const projected = new Float64Array(vertices * 3);
    for (let i = 0; i < projected.length; i += 3) {
        const d = (Math.fround(positions[i + z]) - origin[z]) / ray[z];
        projected[i] = Math.fround(positions[i + x]) - origin[x] - ray[x] * d;
        projected[i + 1] = Math.fround(positions[i + y]) - origin[y] - ray[y] * d;
        projected[i + 2] = d;
    }
    function edge(a: number, b: number) {
        return projected[a] * projected[b + 1] - projected[b] * projected[a + 1];
    }
    let closest = Infinity,
        hit = -1;
    let barycentric: Point3 = [0, 0, 0];
    for (let i = 0; i < indices.length; i += 3) {
        const a = 3 * indices[i],
            b = 3 * indices[i + 1],
            c = 3 * indices[i + 2];
        const u = edge(b, c),
            v = edge(c, a),
            w = edge(a, b);
        if (Math.min(u, v, w) < 0 && Math.max(u, v, w) > 0) continue;
        const det = u + v + w;
        if (det === 0) continue;
        const t = (u * projected[a + 2] + v * projected[b + 2] + w * projected[c + 2]) / det;
        if (t < 0 || !Number.isFinite(t) || closest - t <= 32 * Number.EPSILON * Math.max(1, t))
            continue;
        closest = t;
        hit = i;
        barycentric = [u / det, v / det, w / det];
    }
    if (hit === -1) return null;
    const a = indices[hit],
        b = indices[hit + 1],
        c = indices[hit + 2];
    function interpolate(values: number[], stride: number, k: number) {
        return (
            barycentric[0] * values[a * stride + k] +
            barycentric[1] * values[b * stride + k] +
            barycentric[2] * values[c * stride + k]
        );
    }
    function point(id: number): Point3 {
        const [x, y, z] = position(positions, id);
        return [Math.fround(x), Math.fround(y), Math.fround(z)];
    }
    const p = point(a);
    const faceNormal = canonical(
        normalize(cross(offset(point(b), p, -1), offset(point(c), p, -1)))
    );
    const n: Point3 = [
        interpolate(normals, 3, 0),
        interpolate(normals, 3, 1),
        interpolate(normals, 3, 2),
    ];
    return {
        triangle: hit / 3,
        distance: Math.max(0, closest),
        point: canonical(offset(origin, ray, closest)),
        normal: Math.hypot(...n) > 1e-12 ? canonical(normalize(n)) : [...faceNormal],
        faceNormal,
        barycentric: canonical(barycentric),
        uv: [interpolate(uvs, 2, 0), interpolate(uvs, 2, 1)],
        frontFacing: dot(faceNormal, ray) < 0,
    };
}
