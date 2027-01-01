import type { CompiledProject } from './compile.ts';
import { check, reference, vector } from './checks.ts';
import { cross, offset, position } from './geometry/math.ts';
import { islandAtTriangle } from './geometry/atlas.ts';
import type { Mesh, Point2, Point3 } from './geometry/types.ts';

export type SurfaceHit = {
    mesh: string;
    triangle: number;
    localPoint: Point3;
    material?: string;
    barycentric?: Point3;
};

// Use the exact triangle selected by the player. A second ray cast at a seam
// can pick the other UV chart or miss the original pose entirely.
function weights(mesh: Mesh, indices: Point3, hit: SurfaceHit): Point3 {
    if (hit.barycentric !== undefined) {
        vector(hit.barycentric, 3, -0.003, 1.003);
        check(Math.abs(hit.barycentric.reduce((a, b) => a + b, 0) - 1) < 0.003, 'hit weights');
        return hit.barycentric;
    }
    const [a, b, c] = indices.map((id) => position(mesh.positions, id).map(Math.fround) as Point3);
    const ab = offset(b, a, -1),
        ac = offset(c, a, -1),
        ap = offset(hit.localPoint, a, -1);
    // Project on the largest plane. Dot products of nearly parallel edges
    // lose the small area of thin triangles when computed as a difference.
    const n = cross(ab, ac);
    const k = n.map(Math.abs).indexOf(Math.max(...n.map(Math.abs)));
    check(n[k] !== 0, 'collapsed surface triangle');
    const v = cross(ap, ac)[k] / n[k],
        w = cross(ab, ap)[k] / n[k];
    const u = 1 - v - w;
    check(Math.min(u, v, w) >= -0.003, 'point outside surface triangle');
    return [u, v, w];
}

function wrap(value: number) {
    return value - Math.floor(value);
}

/** Raw mesh UV and the base texture texel under a hit. No lighting, filtering,
 * mipmaps or screen-space displacement are included. Constant time per hit. */
export function surfaceAtHit(project: CompiledProject, hit: SurfaceHit) {
    const mesh = reference(hit.mesh, project.meshes, 'hit mesh');
    const start = hit.triangle * 3;
    check(
        Number.isSafeInteger(hit.triangle) && start >= 0 && start + 2 < mesh.indices.length,
        'hit triangle'
    );
    vector(hit.localPoint, 3, -1_000_000, 1_000_000);
    const indices: Point3 = [mesh.indices[start], mesh.indices[start + 1], mesh.indices[start + 2]];
    const barycentric = weights(mesh, indices, hit);
    const sample = (axis: number) =>
        indices.reduce((s, j, i) => s + barycentric[i] * Math.fround(mesh.uvs[2 * j + axis]), 0);
    const uv: Point2 = [sample(0), sample(1)];
    const base = {
        barycentric,
        uv,
        ...(mesh.atlas && { island: islandAtTriangle(mesh, hit.triangle) }),
    };
    const material =
        hit.material === undefined
            ? undefined
            : reference(hit.material, project.materials, 'hit material');
    if (!material?.texture || material.water) return base;
    const texture = material.texture;
    const map = reference(texture, project.textures, 'hit texture');
    const scale = material.uvScale ?? 1;
    const textureUV: Point2 = [wrap(uv[0] * scale), wrap(uv[1] * scale)];
    // Compressed originals are decoded only by the player. Preserve the
    // exact hit and UV without claiming to have sampled their pixels.
    if ('kind' in map)
        return { ...base, texture, textureUV, ...(scale !== 1 && { uvScale: scale }) };
    const { size, data, normal, orm, height, alpha } = map;
    const [x, y] = textureUV.map((v) => Math.min(size - 1, Math.floor(v * size)));
    const i = 3 * (y * size + x);
    const color =
        '#' + Array.from(data.subarray(i, i + 3), (v) => v.toString(16).padStart(2, '0')).join('');
    return {
        ...base,
        texture,
        textureUV,
        ...(scale !== 1 && { uvScale: scale }),
        texel: { x, y, size, color, ...(alpha && { alpha: alpha[y * size + x] / 255 }) },
        ...(orm && {
            physical: {
                occlusion: orm[i] / 255,
                roughness: (orm[i + 1] / 255) * (material.roughness ?? 1),
                metallic: (orm[i + 2] / 255) * (material.metallic ?? 1),
                ...(normal && {
                    tangentNormal: Array.from(normal.subarray(i, i + 3), (v) => (2 * v) / 255 - 1),
                }),
                ...(height && { height: height[y * size + x] / 255 }),
            },
        }),
    };
}
