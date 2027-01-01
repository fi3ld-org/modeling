import { check, failAt, id } from '../checks.ts';
import type { Geometry } from '../geometry/types.ts';
import type { Part } from '../types.ts';
import { parseProgram, type Program } from './parse.ts';
import { geometry } from './patch.ts';

export type { Program } from './parse.ts';

/** Bake standalone, editable mesh recipes. The model's generator retains
 * the source until an explicit realization installs the ordinary meshes. */
export function bakeProgram(recipe: Program, remainingOperations = 4_000_000) {
    const { patches, operations } = parseProgram(recipe);
    check(operations <= remainingOperations, 'program project operation budget');
    const meshes: Record<string, Geometry> = {},
        nodes: Record<string, Part> = {};
    const parts: Record<string, ReturnType<typeof geometry>['report']> = {};
    let vertices = 0,
        triangles = 0;
    for (const patch of patches) {
        for (let copy = 0; copy < (patch.repeat ?? 1); copy++) {
            const name = patch.name + (patch.repeat === undefined ? '' : '_' + copy);
            const key = recipe.id + '_' + name;
            id(name);
            id(key);
            check(!Object.hasOwn(nodes, name), 'duplicate program part ' + name);
            try {
                const { mesh, report } = geometry(patch, copy);
                meshes[key] = mesh;
                nodes[name] = { mesh: key, ...(patch.material && { material: patch.material }) };
                parts[name] = report;
                vertices += report.vertices;
                triangles += report.triangles;
            } catch (error) {
                failAt('program ' + key, error);
            }
        }
    }
    return { meshes, nodes, diagnostics: { vertices, triangles, operations, parts } };
}
