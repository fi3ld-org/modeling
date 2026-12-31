import { check, dictionary, id, only, record, reference, without } from './checks.ts';
import { generateField, validateField, type Field } from './fields/index.ts';
import { bakeSurf, type Surf } from './surf/index.ts';
import { bakeParticles, type Particles } from './particles/index.ts';
import type { Clip, Model, Part, Project } from './types.ts';
import type { Geometry } from './geometry/types.ts';

/** Local ids are stable within a model. A generated clip and its mesh names
 * live in the file namespace, so colliding definitions are never overwritten. */
export type Generator =
    | ({ kind: 'field' } & Field)
    | ({ kind: 'particles' } & Omit<Particles, 'id'>)
    | ({ kind: 'surf' } & Omit<Surf, 'id'>);

type Product = {
    nodes: Record<string, Part>;
    meshes?: Record<string, Geometry>;
    clip?: Clip;
    diagnostics: object;
};
function generate(p: Project, name: string, recipe: Generator): Product {
    id(name);
    record(recipe, 'model generator');
    check(!Object.hasOwn(recipe, 'id'), 'the model names its generator');
    switch (recipe.kind) {
        case 'field': {
            const field = without(recipe, 'kind');
            validateField(field, p);
            return generateField(field);
        }
        case 'surf': {
            return bakeSurf({ ...without(recipe, 'kind'), id: name });
        }
        case 'particles': {
            return bakeParticles({ ...without(recipe, 'kind'), id: name });
        }
        default:
            throw new Error('Invalid simulation generator kind');
    }
}

function install(target: Project, name: string, product: Product) {
    const model = target.models[name];
    const expanded: Model = { nodes: { ...product.nodes, ...model.nodes } };
    if (model.clips) expanded.clips = [...model.clips];
    if (product.clip) {
        check(!Object.hasOwn(target.clips, name), 'generated clip name already used ' + name);
        target.clips[name] = product.clip;
        (expanded.clips ??= []).push(name);
    }
    for (const [key, item] of Object.entries(product.meshes ?? {})) {
        check(!Object.hasOwn(target.meshes, key), 'generated mesh name already used ' + key);
        target.meshes[key] = item;
    }
    target.models[name] = expanded;
}

/** Expand into a private view, leaving the editable document in recipe form.
 * Every result still passes the normal node, rig, clip and geometry budgets. */
export function expandGenerators(p: Project) {
    const names = dictionary(p.models, 128, 'models').filter((k) =>
        Object.hasOwn(p.models[k] ?? {}, 'generator')
    );
    if (!names.length) return p;
    check(names.length <= 32, 'model generator count');
    const target = {
        ...p,
        models: { ...p.models },
        clips: { ...p.clips },
        meshes: { ...p.meshes },
    };
    dictionary(p.clips, 128, 'clips');
    dictionary(p.meshes, 256, 'meshes');
    let remaining = 2_000_000;
    for (const name of names) {
        const model = p.models[name];
        only(model, 'nodes clips generator', 'generated model');
        dictionary(model.nodes, 512, 'generator overrides');
        if (model.clips !== undefined) check(Array.isArray(model.clips), 'generator clip list');
        const product = generate(p, name, model.generator!);
        remaining -= JSON.stringify(product).length;
        check(remaining >= 0, 'generated geometry budget');
        install(target, name, product);
    }
    return target;
}

export function realizeModel(target: Project, name: string, remaining: number) {
    const model = reference(name, target.models, 'model');
    check(model.generator, 'model has no generator');
    const product = generate(target, name, model.generator);
    remaining -= JSON.stringify(product).length;
    check(remaining >= 0, 'realization budget');
    install(target, name, product);
    return remaining;
}

/** Inspect one generated page without round-tripping expanded source or mesh buffers. */
export function inspectGenerator(p: Project, name: string, offset = 0, limit = 12) {
    const model = reference(name, p.models, 'model');
    check(model.generator, 'model has no generator');
    check(
        Number.isInteger(offset) &&
            offset >= 0 &&
            Number.isInteger(limit) &&
            limit > 0 &&
            limit <= 32,
        'generator page'
    );
    const product = generate(p, name, model.generator);
    const names = Object.keys(product.nodes);
    check(offset <= names.length, 'generator offset');
    return {
        kind: model.generator.kind,
        diagnostics: product.diagnostics,
        meshIds: Object.keys(product.meshes ?? {}),
        total: names.length,
        offset,
        nodes: names.slice(offset, offset + limit).map((key) => ({
            id: key,
            part: product.nodes[key],
            overridden: Object.hasOwn(model.nodes, key),
        })),
    };
}
