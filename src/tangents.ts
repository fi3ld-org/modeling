import type { CompiledMesh } from './compile.ts';
import { check } from './checks.ts';
import type { Project } from './types.ts';

type MeshTable = Record<string, CompiledMesh>;
type Group = { source: CompiledMesh[]; result: CompiledMesh[]; extra: number };
export type TangentCache = Map<string, Group>;

// Form connected components of a shape-key graph. All poses must use the
// same vertex split, even where only one pose needs a new corner tangent.
function components(project: Project) {
    const used = new Set<string>(),
        links = new Map<string, Set<string>>();
    function link(a: string, b: string) {
        if (!links.has(a)) links.set(a, new Set());
        links.get(a)!.add(b);
    }
    for (const owner of [...Object.values(project.models), ...Object.values(project.scenes)])
        for (const { mesh, material, morph } of Object.values(owner.nodes)) {
            if (!mesh) continue;
            if (material) {
                const texture = project.materials[material].texture;
                const map = texture && project.textures[texture];
                if (
                    map &&
                    (map.kind === 'image'
                        ? map.normal || map.height
                        : ['finish', 'raster', 'photo', 'wrap'].includes(map.kind))
                )
                    used.add(mesh);
            }
            for (const target of morph?.targets ?? []) {
                link(mesh, target);
                link(target, mesh);
            }
        }
    const seen = new Set<string>(),
        groups: string[][] = [];
    for (const key of used) {
        if (seen.has(key)) continue;
        const group = new Set([key]);
        for (const k of group) {
            seen.add(k);
            for (const other of links.get(k) ?? []) group.add(other);
        }
        groups.push([...group].sort());
    }
    return groups;
}

type Generator = typeof import('meshoptimizer/tangents').MeshoptTangents;

/** Match the renderer's face-corner frames when baking a lower level. */
export function cornerTangents(
    engine: Generator,
    mesh: CompiledMesh,
    ids = new Uint32Array(mesh.indices)
) {
    return engine.generateTangents(
        ids,
        new Float32Array(mesh.positions),
        3,
        new Float32Array(mesh.normals),
        3,
        new Float32Array(mesh.uvs),
        2,
        ['Compatible']
    );
}

// meshoptimizer writes one tangent per triangle corner. Split just the draw
// buffers where a vertex addresses incompatible frames (mirrored UVs, poles).
// Preserve triangle order and source indices for selection, rigging and edits.
function prepare(source: CompiledMesh[], engine: Generator, budget: number): Group {
    const base = source[0],
        count = base.positions.length / 3;
    const ids = new Uint32Array(base.indices);
    const frames = source.map((mesh) => cornerTangents(engine, mesh, ids));
    const indices = base.indices.slice();
    const corners = new Int32Array(count).fill(-1),
        duplicates: number[] = [],
        extraCorners: number[] = [];
    const lookup = new Map<string, number>();
    let extra = 0;
    for (let i = 0; i < ids.length; i++) {
        const slot = ids[i],
            first = corners[slot];
        if (first < 0) {
            corners[slot] = i;
            continue;
        }
        const a = i * 4,
            b = first * 4;
        if (
            frames.every(
                (t) =>
                    t[a + 3] === t[b + 3] &&
                    t[a] * t[b] + t[a + 1] * t[b + 1] + t[a + 2] * t[b + 2] > 0.999999
            )
        )
            continue;
        const key = slot + '/' + frames.map((t) => t.subarray(a, a + 4).join(',')).join('/');
        let index = lookup.get(key);
        if (index === undefined) {
            extra += source.length;
            check(extra <= budget, 'too many tangent seams, simplify the UV charts');
            index = count + duplicates.length;
            lookup.set(key, index);
            duplicates.push(slot);
            extraCorners.push(i);
        }
        indices[i] = index;
    }
    function split(values: number[], stride: number) {
        if (!extra) return values;
        const out = values.slice();
        for (const id of duplicates)
            for (let k = 0; k < stride; k++) out.push(values[id * stride + k]);
        return out;
    }
    const result = source.map((mesh, n) => {
        const t = frames[n],
            tangents = new Float32Array(4 * (count + duplicates.length));
        for (let i = 0; i < tangents.length / 4; i++) {
            const c = i < count ? corners[i] : extraCorners[i - count];
            if (c >= 0) {
                tangents.set(t.subarray(c * 4, c * 4 + 4), i * 4);
            } else {
                // Unreferenced by any face. Keep its slot addressable for a later edit.
                const [x, y, z] = mesh.normals.slice(i * 3, i * 3 + 3);
                const [a, b, d] = Math.abs(x) < 0.8 ? [0, z, -y] : [-z, 0, x];
                const length = Math.hypot(a, b, d);
                tangents.set([a / length, b / length, d / length, 1], i * 4);
            }
        }
        check(tangents.every(Number.isFinite), 'invalid tangent frame');
        let skin = mesh.skin;
        if (skin && extra) {
            const bones = new Uint32Array(tangents.length),
                weights = new Float32Array(tangents.length);
            bones.set(skin.bones);
            weights.set(skin.weights);
            for (const [i, id] of duplicates.entries()) {
                bones.set(skin.bones.subarray(4 * id, 4 * id + 4), 4 * (count + i));
                weights.set(skin.weights.subarray(4 * id, 4 * id + 4), 4 * (count + i));
            }
            skin = { ...skin, bones, weights };
        }
        const draw = {
            ...mesh,
            positions: split(mesh.positions, 3),
            normals: split(mesh.normals, 3),
            uvs: split(mesh.uvs, 2),
            indices,
            tangents,
            ...(skin && { skin }),
        };
        return { ...mesh, draw };
    });
    return { source, result, extra };
}

export async function attachTangents(
    p: Project,
    meshes: MeshTable,
    previous?: TangentCache,
    signal?: AbortSignal
) {
    const next: TangentCache = new Map();
    let budget = 180000;
    for (const ids of components(p)) {
        const key = ids.join('/');
        let group = previous?.get(key);
        if (!group || !ids.every((id, i) => group!.source[i] === meshes[id])) {
            const { MeshoptTangents } = await import('meshoptimizer/tangents');
            check(MeshoptTangents.supported, 'normal mapping requires WebAssembly');
            await MeshoptTangents.ready;
            signal?.throwIfAborted();
            group = prepare(
                ids.map((id) => meshes[id]),
                MeshoptTangents,
                budget
            );
        }
        budget -= group.extra;
        check(budget >= 0, 'tangent seam budget');
        for (const [i, id] of ids.entries()) meshes[id] = group.result[i];
        next.set(key, group);
    }
    return next;
}
