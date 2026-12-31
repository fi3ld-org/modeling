import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Mesh } from './geometry/types.ts';
import type { Solid } from './types.ts';
import { check } from './checks.ts';

export type SolidEngine = () => Promise<ManifoldToplevel>;
let engine: ReturnType<SolidEngine> | undefined;
export const loadSolids: SolidEngine = () =>
    (engine ??= import(/* webpackIgnore: true */ /* turbopackIgnore: true */ 'manifold-3d').then(
        async ({ default: create }) => {
            const mod = await create();
            mod.setup();
            return mod;
        }
    ));

/** Manifold handles owned meshes. Only copied numeric buffers leave this function. */
export async function booleanMesh(
    s: Solid,
    meshes: Record<string, Mesh>,
    load: SolidEngine = loadSolids
): Promise<Mesh> {
    const mod = await load();
    const held = new Set<Manifold>();
    const keep = (m: Manifold) => {
        held.add(m);
        return m;
    };
    try {
        const parts = s.pieces.map((part) => {
            const m = meshes[part.mesh];
            const input = new mod.Mesh({
                numProp: 3,
                vertProperties: new Float32Array(m.positions),
                triVerts: new Uint32Array(m.indices),
            });
            // Join seams before the topological operation. Godot receives freshly split normals.
            let solid = keep(new mod.Manifold(input.merge()));
            check(
                solid.status() === 'NoError' && solid.volume() > 0,
                'solid input ' + part.mesh + ' must be closed and outward facing'
            );
            if (part.scale) solid = keep(solid.scale(part.scale));
            if (part.rotation) {
                const [x, y, z] = part.rotation;
                const d = 180 / Math.PI;
                // Godot Node3D uses YXZ. Apply Z first in object space.
                solid = keep(
                    keep(keep(solid.rotate(0, 0, z * d)).rotate(x * d, 0, 0)).rotate(0, y * d, 0)
                );
            }
            if (part.position) solid = keep(solid.translate(part.position));
            return solid;
        });
        let result = keep(
            s.operation === 'hull'
                ? mod.Manifold.hull(parts)
                : s.operation === 'union'
                  ? mod.Manifold.union(parts)
                  : s.operation === 'intersect'
                    ? mod.Manifold.intersection(parts)
                    : mod.Manifold.difference(parts)
        );
        if (s.simplify) result = keep(result.simplify(s.simplify));
        check(
            result.status() === 'NoError' && !result.isEmpty() && result.numTri() <= 131072,
            'solid result'
        );
        const output = keep(result.calculateNormals(s.crease ?? 40)).getMesh();
        check(output.numProp >= 6 && output.numVert <= 65536, 'solid attributes');
        const positions: number[] = [],
            normals: number[] = [],
            uvs: number[] = [];
        for (let i = 0; i < output.vertProperties.length; i += output.numProp) {
            const a = output.vertProperties;
            positions.push(a[i], a[i + 1], a[i + 2]);
            normals.push(a[i + 3], a[i + 4], a[i + 5]);
            const [x, y, z] = [Math.abs(a[i + 3]), Math.abs(a[i + 4]), Math.abs(a[i + 5])];
            uvs.push(x > z ? a[i + 2] : a[i], y > Math.max(x, z) ? a[i + 2] : a[i + 1]);
        }
        check(
            positions.every(Number.isFinite) && normals.every(Number.isFinite),
            'solid coordinates'
        );
        return { positions, normals, uvs, indices: Array.from(output.triVerts) };
    } finally {
        for (const item of held) item.delete();
    }
}
