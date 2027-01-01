import { check } from '../checks.ts';
import { array, at, index, integer, object, optional } from './reader.ts';
import type { Data, Glb } from './reader.ts';
import type { Streams } from './accessors.ts';
import type { Graph, Visit } from './transforms.ts';
import type { ImportGlbOptions } from './types.ts';
import type { Part } from '../types.ts';

export type Primitive = {
    id: string;
    mesh: Data;
    raw: Data;
    attributes: Data;
    mode: number;
    vertices: number;
    faces: number;
    quota: number;
    minimum: number;
    targets: Data[];
    mirror: boolean;
    draws: { visit: Visit; part: Part }[];
};

/** Instances of a primitive reuse its geometry. A reflected occurrence needs
 * its own winding. Skins are keyed by destination mesh in a project. */
export function planPrimitives(
    doc: Glb,
    graph: Graph,
    streams: Streams,
    options: ImportGlbOptions
) {
    const meshes = doc.list('meshes', 2048);
    const skins = doc.list('skins', 256);
    const cache = new Map<string, Primitive>();
    let triangles = 0,
        vertices = 0;
    for (const visit of graph.visits.values()) {
        const { source, mirror } = visit;
        if (source.mesh === undefined) {
            check(
                source.skin === undefined && source.weights === undefined,
                'GLB skin or shape without a mesh'
            );
            continue;
        }
        const mesh = index(meshes, source.mesh, 'mesh');
        const def = at(meshes, mesh, 'mesh');
        const parts = array(def.primitives, 256, 'primitives');
        check(parts.length, 'GLB empty mesh');
        const skin = source.skin === undefined ? -1 : index(skins, source.skin, 'skin');
        let shapes: number | undefined;
        for (let i = 0; i < parts.length; i++) {
            const key = [mesh, i, mirror, skin].join(':');
            let task = cache.get(key);
            if (!task) {
                check(cache.size < 256, 'GLB exceeds 256 mesh primitives');
                const raw = at(parts, i, 'primitive');
                const mode = integer(optional(raw.mode, 4), 4, 6, 'triangle primitive mode');
                const attributes = object(raw.attributes, 'attributes');
                const n = streams.count(attributes.POSITION);
                const count = raw.indices === undefined ? n : streams.count(raw.indices);
                const faces = mode === 4 ? count / 3 : count - 2;
                check(
                    n >= 3 && faces >= 1 && Number.isInteger(faces),
                    'GLB incomplete triangle primitive'
                );
                check(
                    (vertices += n) <= 1_000_000 && (triangles += faces) <= 1_000_000,
                    'GLB source geometry budget'
                );
                const targets = array(optional(raw.targets, []), 8, 'morph targets').map((item) =>
                    object(item, 'morph target')
                );
                task = {
                    id: options.id + '_mesh' + cache.size,
                    mesh: def,
                    raw,
                    attributes,
                    mode,
                    vertices: n,
                    faces,
                    quota: faces,
                    minimum: faces,
                    targets,
                    mirror,
                    draws: [],
                };
                cache.set(key, task);
            }
            shapes ??= task.targets.length;
            check(shapes === task.targets.length, 'GLB inconsistent per-primitive morph counts');
            const name =
                parts.length === 1 && skin === -1
                    ? visit.name
                    : graph.add(visit.name + '_p' + i, { parent: visit.name });
            visit.draws.push(name);
            const part = graph.nodes[name];
            part.mesh = task.id;
            task.draws.push({ visit, part });
        }
    }
    const tasks = [...cache.values()];
    check(tasks.length, 'GLB selected scene has no meshes');
    const limit = options.maxTriangles;
    if (limit !== undefined && limit < triangles) {
        check(limit >= tasks.length, 'GLB maxTriangles needs at least one triangle per primitive');
        // Keep small details when the target allows. A cumulative quota
        // distributes rounding errors deterministically across primitives.
        // A shape endpoint needs exactly the source topology. Do not
        // waste its share of the reduction on a cut it cannot accept.
        let flexible = tasks.filter((t) => !t.targets.length);
        let fixed = tasks.reduce((n, t) => n + (t.targets.length ? t.faces : 0), 0);
        if (limit < fixed + flexible.length) {
            // Strips may contain repeated-index separators. Let assembly
            // remove those before rejecting a genuine cut into a morph.
            flexible = tasks;
            fixed = 0;
        }
        const detail = fixed + flexible.reduce((sum, t) => sum + Math.min(48, t.faces), 0);
        const reserve = detail <= limit ? detail : fixed + flexible.length;
        let sum = 0,
            assigned = 0;
        for (const task of flexible) {
            const base = detail <= limit ? Math.min(48, task.faces) : 1;
            task.minimum = base;
            sum += task.faces - base;
            const cut = Math.floor((sum * (limit - reserve)) / (triangles - reserve));
            task.quota = base + cut - assigned;
            assigned = cut;
        }
    }
    return { tasks, triangles };
}
