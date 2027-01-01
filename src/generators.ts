import { check, dictionary, id, only, record, reference, without } from './checks.ts';
import { bakeProgram, type Program } from './program/index.ts';
import { generateField, validateField, type Field } from './fields/index.ts';
import { bakeSurf, validateSurf, type Surf } from './surf/index.ts';
import { bakeParticles, validateParticles, type Particles } from './particles/index.ts';
import type { Clip, Model, Part, Project } from './types.ts';
import type { Geometry, MeshEstimate } from './geometry/types.ts';

/** Local ids are stable within a model. A generated clip and its mesh names
 * live in the file namespace, so colliding definitions are never overwritten. */
export type Generator =
    | ({ kind: 'program' } & Omit<Program, 'id'>)
    | ({ kind: 'field' } & Field)
    | ({ kind: 'particles' } & Omit<Particles, 'id'>)
    | ({ kind: 'surf' } & Omit<Surf, 'id'>);

type Product = {
    nodes: Record<string, Part>;
    meshes?: Record<string, Geometry>;
    clip?: Clip;
    diagnostics: object;
};
function generate(
    p: Project,
    name: string,
    recipe: Generator,
    cached?: Product,
    remainingOperations?: number
): Product {
    id(name);
    record(recipe, 'model generator');
    check(!Object.hasOwn(recipe, 'id'), 'the model names its generator');
    switch (recipe.kind) {
        case 'program':
            // Programs depend only on their own numeric inputs. Materials and
            // overrides are still validated in the expanded project.
            return (
                cached ?? bakeProgram({ ...without(recipe, 'kind'), id: name }, remainingOperations)
            );
        case 'field': {
            const field = without(recipe, 'kind');
            validateField(field, p);
            return cached ?? generateField(field);
        }
        case 'surf': {
            const surf = { ...without(recipe, 'kind'), id: name };
            if (!cached) return bakeSurf(surf);
            validateSurf(surf);
            return cached;
        }
        case 'particles': {
            const particles = { ...without(recipe, 'kind'), id: name };
            if (!cached) return bakeParticles(particles);
            validateParticles(particles);
            return cached;
        }
        default:
            throw new Error('Invalid simulation generator kind');
    }
}

/** Staged privately by one compiler, replaced only on a successful compile. */
export class GeneratorCache {
    readonly models = new Map<string, { recipe: Generator; product: Product; cost: number }>();
    readonly meshes = new WeakMap<Geometry, { key: string; cost: MeshEstimate }>();
}
export type GeneratorPass = { previous: GeneratorCache; next: GeneratorCache };

// Compare the bounded JSON data itself with a private snapshot. A live
// client's toJSON can hide edits and JSON strings lose signed zero.
function sameRecipe(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const left = a as Record<string, unknown>,
        right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        keys.every((k) => Object.hasOwn(right, k) && sameRecipe(left[k], right[k]))
    );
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
export function expandGenerators(p: Project, pass?: GeneratorPass) {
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
    let operations = 8_000_000;
    for (const name of names) {
        const model = p.models[name];
        only(model, 'nodes clips generator', 'generated model');
        dictionary(model.nodes, 512, 'generator overrides');
        if (model.clips !== undefined) check(Array.isArray(model.clips), 'generator clip list');
        const recipe = model.generator!;
        const last = pass?.previous.models.get(name);
        const match = last && sameRecipe(last.recipe, recipe) ? last : undefined;
        // Even a hit validates the recipe against today's prototypes, then
        // reapplies overrides and namespace checks and charges the full cost.
        const product = generate(p, name, recipe, match?.product, operations);
        if (recipe.kind === 'program') {
            const report = product.diagnostics as ReturnType<typeof bakeProgram>['diagnostics'];
            check((operations -= report.operations) >= 0, 'program project operation budget');
        }
        const cost = match?.cost ?? JSON.stringify(product).length;
        remaining -= cost;
        check(remaining >= 0, 'generated geometry budget');
        install(target, name, product);
        pass?.next.models.set(name, match ?? { recipe: structuredClone(recipe), product, cost });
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
