import { check, id, only, record, reference } from './checks.ts';
import type { Model, Part, Project, Scene } from './types.ts';

/** Paths descend through authored model instances, not transform parents.
 * A repeated part has no single object to animate, illuminate or pick. */
export function resolvePart(scene: Scene, project: Project, path: string) {
    check(typeof path === 'string' && path.length <= 13 * 64 - 1, 'instance path');
    const parts = path.split('/');
    check(parts.length <= 13, 'instance depth');
    let model: Model = scene;
    let part: Part;
    for (const [index, name] of parts.entries()) {
        part = reference(name, model.nodes, 'instance node');
        check(!part.repeat, 'expected a single instance');
        if (index < parts.length - 1) {
            check(part.model, 'instance path');
            model = reference(part.model, project.models, 'instance model');
        }
    }
    return { part: part!, model, name: parts[parts.length - 1] };
}

export type LocalModelEdit = {
    op: 'localModel';
    id: string;
    path: string;
    copies: [source: string, destination: string][];
};

const encoder = new TextEncoder();

/** Follow authored model references from one scene. Path components are node
 * IDs, not transform parents. Each pair guards against editing a stale path.
 * The caller owns a private draft and validates the whole batch at the end. */
export function localModel(project: Project, edit: LocalModelEdit, remainingBytes: number): number {
    only(edit, 'op id path copies', 'local model edit');
    const { path, copies } = edit;
    // At most 13 levels including the scene, with 63 characters per ID.
    check(
        edit.op === 'localModel' && typeof path === 'string' && path.length <= 12 * 64 - 1,
        'local model path'
    );
    const route = path.split('/');
    check(
        route.length <= 12 &&
            Array.isArray(copies) &&
            copies.length === route.length &&
            Object.keys(copies).length === copies.length,
        'local model copies'
    );
    const scene = reference(edit.id, project.scenes, 'scene');
    record(scene, 'scene');
    record(scene.nodes, 'scene nodes');
    // Stage everything off the draft. Replacing a node instead of mutating
    // it also keeps sibling references independent for in-memory projects.
    const selected = { ...scene, nodes: { ...scene.nodes } };
    let owner: Model = selected;
    const pending = new Map<string, Model>();
    const sources = new Set<string>();
    for (const [i, name] of route.entries()) {
        const pair = copies[i];
        check(
            Array.isArray(pair) && pair.length === 2 && Object.keys(pair).length === 2,
            'model copy pair'
        );
        const [source, destination] = pair;
        id(source);
        id(destination);
        check(!sources.has(source), 'model cycle');
        sources.add(source);
        check(
            !Object.hasOwn(project.models, destination) && !pending.has(destination),
            'model already exists ' + destination
        );
        const part = reference(name, owner.nodes, 'instance');
        record(part, 'instance node');
        check(part.repeat === undefined, 'cannot localize a repeated instance');
        check(part.model === source, 'expected model ' + source + ' at ' + name);
        const model = reference(source, project.models, 'model');
        only(model, 'nodes clips', 'model');
        record(model.nodes, 'model nodes');
        remainingBytes -= encoder.encode(JSON.stringify(model)).length;
        check(remainingBytes >= 0, 'model copy budget');
        owner.nodes[name] = { ...part, model: destination };
        owner = structuredClone(model);
        pending.set(destination, owner);
    }
    for (const [name, model] of pending) project.models[name] = model;
    project.scenes[edit.id] = selected;
    return remainingBytes;
}
