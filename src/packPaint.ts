import { check, only, reference } from './checks.ts';
import { buildMesh, estimateMesh, islandAtTriangle } from './geometry/index.ts';
import { checkTextureSize, validateInk } from './ink.ts';
import { checkInkIsland } from './inkIsland.ts';
import type { Project } from './types.ts';
import { expandGenerators } from './generators.ts';

export type PackPaint = {
    op: 'packPaint';
    id: string;
    texture: string;
    triangle: number;
    size?: number;
    rotate?: boolean;
    padding?: number;
};

/** A single layer stack in source UVs belongs on one surface. Keep repeated
 * patterns and textures shared with other meshes out of this operation. */
function checkBinding(p: Project, id: string, texture: string) {
    const expanded = expandGenerators(p);
    for (const owner of [...Object.values(expanded.models), ...Object.values(expanded.scenes)]) {
        for (const node of Object.values(owner.nodes)) {
            if (!node.mesh || !node.material) continue;
            const m = p.materials[node.material];
            if (m?.texture !== texture) continue;
            check(node.mesh === id, 'copy the shared texture before packing one mesh');
            check((m.uvScale ?? 1) === 1 && !m.water, 'use an untiled surface to pack paint');
        }
    }
}

/** Operates on the same transactional draft as the ordinary modifier and
 * stroke edits. Store the resulting paths so each stroke remains editable. */
export function packPaint(p: Project, edit: PackPaint, budget: number) {
    only(edit, 'op id texture triangle size rotate padding', 'packPaint');
    const { id, texture, triangle, size, padding, rotate } = edit;
    const mesh = reference(id, p.meshes, 'mesh');
    check(mesh.kind !== 'solid', 'pack paint on a source mesh');
    const t = reference(texture, p.textures, 'texture');
    check(t.strokes?.length, 'texture needs paint');
    validateInk(t.strokes, t.size ?? 128);
    if (size !== undefined) checkTextureSize(size);
    check(
        t.strokes.every((s) => !s.wrap),
        'cannot move wrapped paths to one island'
    );
    checkBinding(p, id, texture);

    (mesh.modifiers ??= []).push({
        kind: 'packUV',
        source: 'uv',
        ...(rotate !== undefined && { rotate }),
        ...(padding !== undefined && { padding }),
    });
    budget -= Math.max(4096, estimateMesh(mesh).triangles);
    check(budget >= 0, 'packPaint batch budget');
    const packed = buildMesh(mesh);
    const island = islandAtTriangle(packed, triangle);
    check(island, 'missing UV island');
    const [u, v] = island.matrix;
    for (const stroke of t.strokes) {
        stroke.radius *= island.scale;
        stroke.points = stroke.points.map(([x, y]) => [
            u[0] * x + u[1] * y + u[2],
            v[0] * x + v[1] * y + v[2],
        ]);
    }
    if (size !== undefined) t.size = size;
    validateInk(t.strokes, t.size ?? 128);
    checkInkIsland(packed, island.id, t.strokes);
    return budget;
}
