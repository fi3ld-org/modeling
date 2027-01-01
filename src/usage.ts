import { check, id, only, reference } from './checks.ts';
import { expandGenerators } from './generators.ts';
import type { Model, Part, Project } from './types.ts';

export type UsageQuery = {
    collection: 'meshes' | 'materials' | 'textures' | 'models' | 'clips';
    id: string;
    offset?: number;
    limit?: number;
};

type AuthoredUse = {
    collection: 'materials' | 'meshes' | 'models' | 'scenes' | 'skins' | 'textures';
    id: string;
    field:
        | 'pieces'
        | 'texture'
        | 'mesh'
        | 'targets'
        | 'material'
        | 'model'
        | 'clips'
        | 'story.clips'
        | 'story.materials'
        | 'story.titleArt'
        | 'from'
        | 'source';
    node?: string;
    index?: number;
    look?: string;
    page?: string;
};

type Via =
    | 'mesh'
    | 'solid'
    | 'morph'
    | 'morphSolid'
    | 'material'
    | 'texture'
    | 'wrap'
    | 'model'
    | 'clip'
    | 'skin'
    | 'skinSolid';

type InstanceUse = {
    scene: string;
    path: string;
    node: string;
    models: string[];
    via: Via[];
    hidden?: true;
    mesh?: string;
    material?: string;
    targets?: string[];
};

const MAX_OFFSET = 350_000;
const MAX_PAGE = 12;
const MAX_LENGTH = 20_000;

/** Check the request independently of the document. */
export function validateUsageQuery(input: unknown): asserts input is UsageQuery {
    only(input, 'collection id offset limit', 'usage query');
    const q = input as UsageQuery;
    check(
        ['meshes', 'materials', 'textures', 'models', 'clips'].includes(q.collection),
        'usage collection'
    );
    id(q.id);
    if (q.offset !== undefined)
        check(
            Number.isSafeInteger(q.offset) && q.offset >= 0 && q.offset <= MAX_OFFSET,
            'usage offset'
        );
    if (q.limit !== undefined)
        check(Number.isSafeInteger(q.limit) && q.limit >= 1 && q.limit <= MAX_PAGE, 'usage limit');
}

type Row = {
    node: string;
    part: Part;
    hidden: boolean;
    via: Via[];
    targets?: string[];
    block: number;
    child?: Plan;
};

type Plan = {
    rows: Row[];
    nodes: number;
    matches: number;
    depth: number;
    state?: 'active' | 'done';
};

// A node's authored parent affects visibility but never prefixes its compiled ID.
// Only model instances contribute path segments. Cues can later change visibility.
function visibility(owner: Model) {
    const seen = new Map<string, boolean>();
    function hidden(node: string, depth = 0): boolean {
        check(depth <= 32, 'usage parent cycle or depth');
        const known = seen.get(node);
        if (known !== undefined) return known;
        const part = reference(node, owner.nodes, 'usage node');
        const inherited = part.parent !== undefined && hidden(part.parent, depth + 1);
        const value = inherited || part.hidden === true;
        seen.set(node, value);
        return value;
    }
    return hidden;
}

/** Scan each definition once. A source field can affect many instances. Referencing
 * the same operand twice is two authored uses and only one affected instance. */
function analyze(p: Project, q: UsageQuery, offset: number, limit: number) {
    const authored: { total: number; items: AuthoredUse[] } = { total: 0, items: [] };
    function record(use: AuthoredUse) {
        if (authored.total >= offset && authored.items.length < limit) authored.items.push(use);
        authored.total++;
        check(authored.total <= MAX_OFFSET, 'authored usage budget');
    }
    const indirect = new Set<string>();
    const projectionMaterials = new Set<string>();
    const linked = new Map<string, 'skin' | 'skinSolid'>();
    const clipNodes = new Set<string>();
    if (q.collection === 'meshes') {
        // Project validation permits only direct, non-solid operands.
        const names = Object.keys(p.meshes);
        check(names.length <= 256, 'usage mesh count');
        for (const name of names.sort()) {
            const mesh = p.meshes[name];
            if (mesh.kind !== 'solid') continue;
            check(mesh.pieces.length <= 24, 'usage solid operands');
            for (const [index, piece] of mesh.pieces.entries()) {
                check(
                    reference(piece.mesh, p.meshes, 'usage operand').kind !== 'solid',
                    'nested solid'
                );
                if (piece.mesh === q.id) {
                    record({ collection: 'meshes', id: name, field: 'pieces', index });
                    indirect.add(name);
                }
            }
        }
        const skins = p.skins ?? {};
        const bindings = Object.keys(skins);
        check(bindings.length <= 256, 'usage skin count');
        for (const name of bindings.sort()) {
            const binding = skins[name];
            if (!('from' in binding)) continue;
            if (binding.from === q.id) {
                record({ collection: 'skins', id: name, field: 'from' });
                linked.set(name, 'skin');
            } else if (indirect.has(binding.from)) linked.set(name, 'skinSolid');
        }
        for (const name of Object.keys(p.textures).sort()) {
            const t = p.textures[name];
            if (t.kind === 'wrap' && t.mesh === q.id)
                record({ collection: 'textures', id: name, field: 'mesh' });
        }
    } else if (q.collection === 'textures') {
        const projections = new Set<string>();
        for (const name of Object.keys(p.textures).sort()) {
            const t = p.textures[name];
            if (t.kind === 'wrap' && t.source === q.id) {
                record({ collection: 'textures', id: name, field: 'source' });
                projections.add(name);
            }
        }
        const names = Object.keys(p.materials);
        check(names.length <= 256, 'usage material count');
        for (const name of names.sort()) {
            const texture = p.materials[name].texture;
            if (texture === q.id) {
                record({ collection: 'materials', id: name, field: 'texture' });
                indirect.add(name);
            } else if (texture && projections.has(texture)) projectionMaterials.add(name);
        }
    } else if (q.collection === 'clips') {
        check(p.clips[q.id].tracks.length <= 256, 'usage track count');
        for (const t of p.clips[q.id].tracks) clipNodes.add(t.node);
    }
    function definition(collection: 'models' | 'scenes', name: string, owner: Model): Plan {
        const hidden = visibility(owner);
        const rows: Row[] = [];
        const names = Object.keys(owner.nodes);
        check(names.length <= (collection === 'models' ? 2048 : 512), 'usage node count');
        let clip = false;
        if (q.collection === 'clips') {
            check((owner.clips?.length ?? 0) <= 32, 'usage clip count');
            for (const [index, entry] of (owner.clips ?? []).entries())
                if (entry === q.id) {
                    record({ collection, id: name, field: 'clips', index });
                    clip = true;
                }
            if (clip && clipNodes.has('camera')) names.push('camera');
        }
        let nodes = 0;
        for (const node of names.sort()) {
            const camera = node === 'camera';
            const part: Part = camera ? {} : owner.nodes[node];
            const copies = part.repeat?.count ?? 1;
            check(Number.isInteger(copies) && copies >= 1 && copies <= 512, 'usage repeats');
            if (!camera) nodes += copies;
            const via: Via[] = [];
            let targets: string[] | undefined;
            if (q.collection === 'meshes') {
                if (part.mesh === q.id) {
                    record({ collection, id: name, node, field: 'mesh' });
                    via.push('mesh');
                } else if (part.mesh && indirect.has(part.mesh)) via.push('solid');
                // Skin weights affect a posed instance, not a static use
                // of the same rest mesh as an operand or morph shape.
                const link = part.mesh && part.joints && linked.get(part.mesh);
                if (link) via.push(link);
                if (part.morph) {
                    check(part.morph.targets.length <= 8, 'usage target count');
                    for (const [index, target] of part.morph.targets.entries()) {
                        if (target === q.id) {
                            record({ collection, id: name, node, field: 'targets', index });
                            via.push('morph');
                        } else if (indirect.has(target)) {
                            if (!via.includes('morphSolid')) via.push('morphSolid');
                        } else continue;
                        (targets ??= []).push(target);
                    }
                }
            } else if (q.collection === 'models' && part.model === q.id) {
                record({ collection, id: name, node, field: 'model' });
                via.push('model');
            } else if (q.collection === 'materials' && part.material === q.id) {
                record({ collection, id: name, node, field: 'material' });
                via.push('material');
            } else if (
                q.collection === 'textures' &&
                part.material &&
                (indirect.has(part.material) || projectionMaterials.has(part.material))
            ) {
                via.push(projectionMaterials.has(part.material) ? 'wrap' : 'texture');
            } else if (clip && clipNodes.has(node)) via.push('clip');
            const concealed = !camera && hidden(node);
            if (via.length || part.model)
                rows.push({ node, part, via, targets, hidden: concealed, block: 0 });
        }
        return { rows, nodes, matches: 0, depth: 1 };
    }
    const models = new Map<string, Plan>();
    const scenes = new Map<string, Plan>();
    const modelIds = Object.keys(p.models),
        sceneIds = Object.keys(p.scenes);
    check(modelIds.length <= 128 && sceneIds.length <= 32, 'usage source budget');
    for (const name of modelIds.sort())
        models.set(name, definition('models', name, p.models[name]));
    for (const name of sceneIds.sort()) {
        const scene = p.scenes[name];
        const plan = definition('scenes', name, scene);
        scenes.set(name, plan);
        if (!scene.story) continue;
        if (q.collection === 'textures') {
            for (const page of Object.keys(scene.story.pages).sort()) {
                if (scene.story.pages[page].titleArt === q.id)
                    record({ collection: 'scenes', id: name, field: 'story.titleArt', page });
            }
        }
        if (q.collection === 'materials') {
            for (const look of Object.keys(scene.story.lighting ?? {}).sort()) {
                const palette = scene.story.lighting![look].materials;
                if (palette && Object.hasOwn(palette, q.id))
                    record({ collection: 'scenes', id: name, field: 'story.materials', look });
            }
        }
        if (q.collection !== 'clips') continue;
        for (const b of scene.story.bindings ?? []) {
            if (!('clips' in b) || !b.clips.includes(q.id)) continue;
            for (const [index, clip] of b.clips.entries())
                if (clip === q.id)
                    record({
                        collection: 'scenes',
                        id: name,
                        field: 'story.clips',
                        node: b.node,
                        index,
                    });
            includeMixer(plan, models, p, b.node, clipNodes);
        }
    }
    return { authored, models, scenes };
}

/** A story mixer affects one named model instance. Copy only plans on that path
 * before aggregation, leaving siblings on their shared default animation. */
function includeMixer(
    plan: Plan,
    models: Map<string, Plan>,
    p: Project,
    path: string,
    nodes: Set<string>
) {
    let source: Model | undefined;
    for (const name of path.split('/')) {
        const row = plan.rows.find((r) => r.node === name);
        check(row?.part.model && !row.part.repeat, 'usage mixer path');
        source = p.models[row.part.model];
        const template = models.get(row.part.model);
        check(template, 'usage mixer model');
        row.child ??= { ...template, rows: template.rows.map((r) => ({ ...r })) };
        plan = row.child;
    }
    check(source, 'usage mixer');
    const hidden = visibility(source);
    for (const node of nodes) {
        const item = plan.rows.find((r) => r.node === node);
        if (item) item.via = ['clip'];
        else {
            const part = reference(node, source.nodes, 'usage mixer target');
            plan.rows.push({ node, part, via: ['clip'], hidden: hidden(node), block: 0 });
        }
    }
    plan.rows.sort((a, b) => (a.node < b.node ? -1 : a.node > b.node ? 1 : 0));
}

/** Aggregate from the leaves. Repeated subtrees share counts and traversal plans, never
 * expanded paths. Recheck depth on cached subtrees reached via a longer chain. */
function summarize(plan: Plan, models: Map<string, Plan>, depth = 0) {
    check(depth < 13 && plan.state !== 'active', 'usage model cycle or depth');
    if (plan.state === 'done') {
        check(plan.depth + depth <= 13, 'usage model depth');
        return;
    }
    plan.state = 'active';
    for (const row of plan.rows) {
        const { part } = row;
        const copies = part.repeat?.count ?? 1;
        row.block = Number(row.via.length > 0);
        if (part.model) {
            const child = row.child ?? models.get(part.model);
            check(child, 'usage model');
            summarize(child, models, depth + 1);
            row.child = child;
            row.block += child.matches;
            plan.nodes += copies * child.nodes;
            plan.depth = Math.max(plan.depth, child.depth + 1);
        }
        plan.matches += copies * row.block;
    }
    check(plan.nodes <= 8192 && plan.matches <= 8193, 'expanded usage budget');
    plan.state = 'done';
}

/** Skip whole model trees or repeat ranges using arithmetic. Create paths only for
 * requested results, ordered by scene, local node and numeric repeat index. */
function instances(scenes: Map<string, Plan>, offset: number, limit: number) {
    const items: InstanceUse[] = [];
    let skip = offset;
    function page(scene: string, plan: Plan, prefix: string, models: string[], hidden: boolean) {
        for (const row of plan.rows) {
            if (items.length === limit) return;
            const { part, node, via, block, child } = row;
            const copies = part.repeat?.count ?? 1;
            if (skip >= copies * block) {
                skip -= copies * block;
                continue;
            }
            const start = Math.floor(skip / block);
            skip -= start * block;
            const concealed = hidden || row.hidden;
            for (let i = start; i < copies && items.length < limit; i++) {
                const path = prefix + node + (part.repeat ? '@' + i : '');
                if (via.length) {
                    if (skip) skip--;
                    else
                        items.push({
                            scene,
                            path,
                            node,
                            models: [...models],
                            via: [...via],
                            ...(concealed && { hidden: true as const }),
                            ...(part.mesh && { mesh: part.mesh }),
                            ...(part.material && { material: part.material }),
                            ...(row.targets && { targets: [...row.targets] }),
                        });
                }
                if (child && part.model && items.length < limit) {
                    if (skip >= child.matches) skip -= child.matches;
                    else page(scene, child, path + '/', [...models, part.model], concealed);
                }
            }
        }
    }
    for (const [scene, plan] of scenes) {
        if (items.length === limit) break;
        if (skip >= plan.matches) skip -= plan.matches;
        else page(scene, plan, '', [], false);
    }
    return items;
}

/** Query a validated project. Authored references include unused definitions. Instances
 * include hidden nodes, one per affected path, and one per distinct clip target (camera
 * included). Both pages share one cursor, even when only one list has entries left. */
export function inspectUsage(p: Project, query: UsageQuery) {
    validateUsageQuery(query);
    p = expandGenerators(p);
    const { collection, id, offset = 0, limit = 6 } = query;
    check(Object.hasOwn(p[collection], id), 'missing usage resource ' + id);
    const graph = analyze(p, query, offset, limit);
    for (const model of graph.models.values()) summarize(model, graph.models);
    const scenes: Record<string, number> = {};
    let total = 0;
    for (const [name, plan] of graph.scenes) {
        summarize(plan, graph.models);
        scenes[name] = plan.matches;
        total += plan.matches;
    }
    const end = Math.max(total, graph.authored.total);
    check(offset <= end, 'usage offset');
    const items = instances(graph.scenes, offset, limit);
    // Extremely long instance paths may fill the receipt before the requested page size.
    // Trim both lists together so advancing the cursor cannot skip either type of match.
    for (let width = limit; width > 0; width--) {
        const next = offset + width;
        const result = {
            collection,
            id,
            total,
            scenes,
            authored: { total: graph.authored.total, items: graph.authored.items.slice(0, width) },
            items: items.slice(0, width),
            offset,
            ...(next < end && { nextOffset: next }),
        };
        if (JSON.stringify(result).length < MAX_LENGTH) return result;
    }
    throw new Error('Invalid simulation usage receipt size');
}
