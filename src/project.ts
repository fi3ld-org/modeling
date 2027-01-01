import {
    check,
    failAt,
    finiteJson,
    fitsUtf8,
    isId,
    MAX_PROJECT_BYTES,
    only,
    record,
    reference,
    transform,
} from './checks.ts';
import type { Collection, Edit, Project } from './types.ts';
import { validateProject, checkedProject, checkedCompilation } from './validate.ts';
import { GeneratorCache, realizeModel } from './generators.ts';
import { validateSkin } from './skin.ts';
import { readStrokes } from './skin/paint.ts';
import { applyCageEdit, checkCagePaint } from './controlCage.ts';
import { localModel } from './instances.ts';
import {
    applyCageTopologyEdit,
    applyCageTransform,
    buildMesh,
    estimateMesh,
    quadCage,
    appendSculptLayer,
    setSculptLevel,
    setSculptStrength,
    removeSculptLayer,
} from './geometry/index.ts';
import { applyNurbsEdit } from './geometry/nurbsEdit.ts';
import { pullSurface } from './nurbsControl.ts';
import { packPaint } from './packPaint.ts';
import { encodeBufferMesh, planBufferMesh } from './buffer.ts';

export function emptyProject(): Project {
    return {
        format: 'fi3ld.simulation',
        version: 1,
        entry: 'main',
        meshes: {},
        materials: {},
        textures: {},
        models: {},
        clips: {},
        scenes: {
            main: { nodes: {}, camera: { position: [5, 3, 7], target: [0, 0, 0] } },
        },
    };
}

export function parseProject(text: string): unknown {
    check(typeof text === 'string' && fitsUtf8(text, MAX_PROJECT_BYTES), 'source length');
    return JSON.parse(text);
}
export function readExpandedProject(text: string): Project {
    return checkedProject(parseProject(text));
}
export function readProject(text: string): Project {
    const data = parseProject(text);
    validateProject(data);
    return data;
}

export const collections: readonly Collection[] = Object.freeze([
    'meshes',
    'materials',
    'models',
    'clips',
    'textures',
    'scenes',
    'takes',
    'panoramas',
]);

function settings(project: Project, step: Extract<Edit, { op: 'scene' | 'model' }>) {
    only(step, 'op id value remove', 'settings edit');
    const scene = step.op === 'scene';
    const owner: Record<string, unknown> = scene
        ? reference(step.id, project.scenes, 'scene')
        : reference(step.id, project.models, 'model');
    const fields = scene ? 'camera environment game clips cues sounds story' : 'clips';
    const value = step.value ?? {};
    only(value, fields, 'settings');
    const remove = step.remove ?? [];
    check(Array.isArray(remove) && (Object.keys(value).length || remove.length), 'empty settings');
    const optional = new Set(fields.split(' ').filter((field) => field !== 'camera'));
    for (const key of remove) {
        check(optional.delete(key) && !Object.hasOwn(value, key), 'settings removal');
        delete owner[key];
    }
    // Replace each supplied setting as a unit. Omitted settings and all nodes survive.
    Object.assign(owner, value);
}

function updateStack<T>(
    stack: T[],
    step: { index?: number; value?: T },
    kind: 'modifier' | 'stroke',
    remove: boolean
) {
    only(step, remove ? 'op id index' : 'op id index value', kind + ' edit');
    const index = step.index;
    if (index !== undefined)
        check(Number.isInteger(index) && index >= 0 && index < stack.length, kind + ' index');
    if (remove) {
        check(index !== undefined, kind + ' index');
        stack.splice(index, 1);
    } else {
        check(step.value, kind + ' value');
        stack[index ?? stack.length] = step.value;
    }
}

function unused(table: object, name: string, scope: string) {
    check(
        !Object.hasOwn(table, name),
        `createOnly edit. ${scope}.${name} already exists. Choose another id.`
    );
}

function write<T>(
    table: Record<string, T>,
    scope: string,
    name: string,
    value: T,
    createOnly?: boolean
) {
    if (createOnly !== undefined)
        check(typeof createOnly === 'boolean', 'createOnly flag. Use true or false.');
    if (createOnly) unused(table, name, scope);
    table[name] = value;
}

// Generated parts only exist in the expanded view. A protected addition
// must not silently become an override, even for a forward-referenced recipe.
function checkAdditions(
    next: Project,
    additions: Map<string, Set<string>>,
    previous: GeneratorCache
) {
    const expanded = new GeneratorCache();
    checkedCompilation(next, { previous, next: expanded });
    for (const [name, keys] of additions) {
        const generated = expanded.models.get(name);
        if (generated)
            for (const key of keys) unused(generated.product.nodes, key, `models.${name}.nodes`);
    }
}

// A batch may replace an invalid intermediate node. Attribute only final
// reference failures to the surviving write, without echoing the bad value.
function explainReference(next: Project, steps: readonly Edit[], reason: unknown): never {
    if (reason instanceof Error) {
        const field = (['parent', 'mesh', 'model', 'material'] as const).find(
            (key) => reason.message === 'Invalid simulation ID for ' + key
        );
        if (field) {
            for (let i = steps.length - 1; i >= 0; i--) {
                const step = steps[i];
                if (step.op !== 'node' || !step.value) continue;
                const name = step.scene ?? step.model;
                if (!isId(name)) continue;
                const scope = step.scene ? 'scenes' : 'models';
                const node = next[scope][name]?.nodes?.[step.id];
                if (node === step.value && node[field] !== undefined && !isId(node[field]))
                    failAt(`edits[${i}] node ${scope}.${name}.nodes.${step.id}.${field}`, reason);
            }
        }
    }
    throw reason;
}

/** Commit the entire batch or keep the input untouched. Forward references within a batch are legal. */
export function editProject(project: Project, edits: readonly Edit[]): Project {
    // Keep generated products private to this transaction. Both validations
    // still check all authored data and resolve references against their own snapshot.
    const previous = new GeneratorCache();
    checkedCompilation(project, { previous: new GeneratorCache(), next: previous });
    check(Array.isArray(edits) && edits.length > 0 && edits.length <= 512, 'batch');
    finiteJson(edits);
    const next = structuredClone(project);
    const additions = new Map<string, Set<string>>();
    let remainingCorners = 1_000_000;
    let remainingCopyBytes = 2_000_000;
    let remainingPaintFaces = 65536;
    let remainingLayerEdits = 32;
    let remainingRealizations = 32;
    const steps = structuredClone(edits) as readonly Edit[];
    for (const [index, step] of steps.entries()) {
        check(isId(step.id), `ID at edits[${index}].id`);
        switch (step.op) {
            case 'generate': {
                only(step, 'op id value', 'generate');
                const model = (next.models[step.id] ??= { nodes: {} });
                model.generator = step.value;
                break;
            }
            case 'realize': {
                only(step, 'op id', 'realize');
                check(remainingRealizations-- > 0, 'realization count');
                const keys = additions.get(step.id);
                // Realization removes the recipe before final validation.
                // Keep its generated keys visible until we check the overrides.
                const model = next.models[step.id];
                if (keys?.size) next.models[step.id] = { ...model, nodes: {} };
                remainingCopyBytes = realizeModel(next, step.id, remainingCopyBytes);
                if (keys?.size) {
                    const nodes = next.models[step.id].nodes;
                    for (const key of keys) unused(nodes, key, `models.${step.id}.nodes`);
                    Object.assign(nodes, model.nodes);
                }
                break;
            }
            case 'packPaint':
                remainingPaintFaces = packPaint(next, step, remainingPaintFaces);
                break;
            case 'localModel':
                remainingCopyBytes = localModel(next, step, remainingCopyBytes);
                break;
            case 'sculptLayer':
            case 'sculptLevel':
            case 'sculptStrength':
            case 'removeSculptLayer': {
                const mesh = reference(step.id, next.meshes, 'mesh');
                check(mesh.kind !== 'solid', 'sculpt a source mesh');
                check(--remainingLayerEdits >= 0, 'batch sculpt layers');
                if (step.op === 'sculptLayer') {
                    only(step, 'op id value', 'sculpt layer');
                    const target = setSculptLevel(mesh, step.value?.level);
                    remainingCorners -= estimateMesh(target).triangles * 3;
                    check(remainingCorners >= 0, 'sculpt batch budget');
                    next.meshes[step.id] = appendSculptLayer(mesh, step.value);
                } else if (step.op === 'sculptLevel') {
                    only(step, 'op id level', 'sculpt level');
                    checkCagePaint(next, step.id);
                    const level = mesh.modifiers?.find((m) => m.kind === 'multires');
                    if (level && (level.preview ?? level.levels) !== step.level)
                        check(
                            !mesh.modifiers?.some((m) => m.kind === 'packUV' && m.seams),
                            'Clear indexed UV seams before changing sculpt level.'
                        );
                    next.meshes[step.id] = setSculptLevel(mesh, step.level);
                } else if (step.op === 'sculptStrength') {
                    only(step, 'op id index strength', 'sculpt strength');
                    next.meshes[step.id] = setSculptStrength(mesh, step.index, step.strength);
                } else {
                    only(step, 'op id index', 'sculpt layer removal');
                    next.meshes[step.id] = removeSculptLayer(mesh, step.index);
                }
                break;
            }
            case 'packMesh': {
                only(step, 'op id', 'packMesh');
                const mesh = reference(step.id, next.meshes, 'mesh');
                if (mesh.kind === 'buffer') break;
                check(mesh.kind === 'mesh', 'packMesh requires an inline mesh');
                const { modifiers, ...base } = mesh;
                // Only whole-mesh planar projection is guaranteed not to split
                // render slots. Preserve it as an edit, never bake it into UVs.
                check(
                    modifiers === undefined ||
                        (Array.isArray(modifiers) &&
                            modifiers.every(
                                (m) =>
                                    m?.kind === 'projectUV' &&
                                    m.projection === 'planar' &&
                                    m.faces === undefined
                            )),
                    'packMesh supports only whole-mesh planar UV modifiers'
                );
                const estimate = estimateMesh(base);
                remainingCorners -= estimate.triangles * 3 + estimate.vertices;
                check(remainingCorners >= 0, 'packMesh batch budget');
                const packed = encodeBufferMesh(buildMesh(base));
                // The buffer infers smooth copies from equal positions and normals.
                // Independent coplanar slots must stay independent on later edits.
                const seams = planBufferMesh(packed).create().seams;
                const authored = base.smoothSeams ?? [];
                if (!authored.length && seams.size) packed.independent = true;
                else
                    check(
                        seams.size === authored.length &&
                            authored.every(([slot, first]) => seams.get(slot) === first),
                        'packMesh would change smooth seam groups'
                    );
                if (modifiers) packed.modifiers = modifiers;
                next.meshes[step.id] = packed;
                break;
            }
            case 'quadCage': {
                only(step, 'op id from options', 'quad cage');
                const source = reference(step.from, next.meshes, 'mesh');
                check(!Object.hasOwn(next.meshes, step.id), 'mesh already exists ' + step.id);
                check(source.kind !== 'solid', 'build a cage from a source mesh');
                const estimate = estimateMesh(source);
                remainingCorners -= estimate.triangles * 3 + estimate.vertices;
                check(remainingCorners >= 0, 'cage batch budget');
                const cage = quadCage(buildMesh(source), step.options);
                remainingCopyBytes -= new TextEncoder().encode(JSON.stringify(cage)).length;
                check(remainingCopyBytes >= 0, 'cage copy budget');
                next.meshes[step.id] = cage;
                break;
            }
            case 'copyMesh': {
                only(step, 'op id from', 'mesh copy');
                const mesh = reference(step.from, next.meshes, 'mesh');
                check(!Object.hasOwn(next.meshes, step.id), 'mesh already exists ' + step.id);
                // Charge copies even if removed later in the same batch.
                remainingCopyBytes -= new TextEncoder().encode(JSON.stringify(mesh)).length;
                check(remainingCopyBytes >= 0, 'mesh copy budget');
                next.meshes[step.id] = structuredClone(mesh);
                break;
            }
            case 'put':
            case 'remove': {
                only(
                    step,
                    step.op === 'put' ? 'op collection id value createOnly' : 'op collection id',
                    'edit'
                );
                check(collections.includes(step.collection), 'collection');
                const table: Record<string, unknown> =
                    step.collection === 'takes'
                        ? (next.takes ??= {})
                        : step.collection === 'panoramas'
                          ? (next.panoramas ??= {})
                          : next[step.collection];
                if (step.collection === 'models') additions.delete(step.id);
                if (step.op === 'put')
                    write(table, step.collection, step.id, step.value, step.createOnly);
                else {
                    check(Object.hasOwn(table, step.id), 'unknown item ' + step.id);
                    delete table[step.id];
                    if (step.collection === 'takes' && !Object.keys(table).length)
                        delete next.takes;
                    if (step.collection === 'panoramas' && !Object.keys(table).length)
                        delete next.panoramas;
                    if (step.collection === 'meshes' && next.levels) {
                        delete next.levels[step.id];
                        if (!Object.keys(next.levels).length) delete next.levels;
                    }
                    if (step.collection === 'meshes' && next.skins) {
                        delete next.skins[step.id];
                        if (!Object.keys(next.skins).length) delete next.skins;
                    }
                }
                break;
            }
            case 'skin':
                only(step, 'op id value', 'skin edit');
                (next.skins ??= {})[step.id] = step.value;
                break;
            case 'removeSkin':
                only(step, 'op id', 'skin removal');
                check(next.skins && Object.hasOwn(next.skins, step.id), 'missing skin');
                delete next.skins[step.id];
                if (!Object.keys(next.skins).length) delete next.skins;
                break;
            case 'paint': {
                only(step, 'op id vertices weights', 'skin paint');
                const binding = next.skins?.[step.id];
                record(binding, 'missing skin');
                if ('from' in binding) readStrokes(binding.paint ?? [], 64);
                else validateSkin(binding);
                check(
                    Array.isArray(step.vertices) &&
                        step.vertices.length > 0 &&
                        step.vertices.length <= 256,
                    'paint selection'
                );
                const selected = new Set(step.vertices);
                check(
                    selected.size === step.vertices.length &&
                        step.vertices.every((v) => Number.isSafeInteger(v) && v >= 0 && v < 350000),
                    'paint vertex'
                );
                const paint = (binding.paint ?? [])
                    .map((stroke) => ({
                        ...stroke,
                        vertices: stroke.vertices.filter((v) => !selected.has(v)),
                    }))
                    .filter((stroke) => stroke.vertices.length);
                if (step.weights !== undefined)
                    paint.push({ vertices: step.vertices, weights: step.weights });
                if (paint.length) binding.paint = paint;
                else delete binding.paint;
                break;
            }
            case 'levels':
                only(step, 'op id value', 'detail edit');
                (next.levels ??= {})[step.id] = step.value;
                break;
            case 'removeLevels':
                only(step, 'op id', 'detail removal');
                check(
                    next.levels && Object.hasOwn(next.levels, step.id),
                    'missing detail settings'
                );
                delete next.levels[step.id];
                if (!Object.keys(next.levels).length) delete next.levels;
                break;
            case 'scene':
            case 'model':
                settings(next, step);
                break;
            case 'cue':
            case 'removeCue': {
                only(step, step.op === 'cue' ? 'op id scene value' : 'op id scene', 'cue edit');
                const scene = reference(step.scene, next.scenes, 'scene');
                if (step.op === 'cue') {
                    check(step.value, 'cue value');
                    (scene.cues ??= {})[step.id] = step.value;
                } else {
                    check(scene.cues && Object.hasOwn(scene.cues, step.id), 'missing cue');
                    delete scene.cues[step.id];
                    if (!Object.keys(scene.cues).length) delete scene.cues;
                }
                break;
            }
            case 'cage':
                applyCageEdit(next, step);
                break;
            case 'nurbs':
            case 'insertKnot':
            case 'pullSurface': {
                const mesh = reference(step.id, next.meshes, 'mesh');
                check(mesh.kind === 'nurbs', 'NURBS surface');
                check(
                    Array.isArray(mesh.positions) && mesh.positions.length <= remainingCorners * 3,
                    'control net batch budget'
                );
                remainingCorners -= Math.ceil(mesh.positions.length / 3);
                next.meshes[step.id] =
                    step.op === 'pullSurface'
                        ? pullSurface(mesh, step)
                        : applyNurbsEdit(mesh, step);
                break;
            }
            case 'developPhoto': {
                only(step, 'op id options', 'photo edit');
                const source = reference(step.id, next.textures, 'texture');
                check(source.kind === 'photo', 'a photo edit needs a photo texture');
                source.options = step.options;
                break;
            }
            case 'finish': {
                only(step, 'op id value', 'finish edit');
                const source = reference(step.id, next.textures, 'texture');
                check(
                    source.kind !== 'print' && 'colors' in source,
                    'a finish needs a procedural palette'
                );
                const { colors, seed, size, strokes } = source;
                next.textures[step.id] = {
                    kind: 'finish',
                    finish: step.value,
                    colors,
                    ...(seed !== undefined && { seed }),
                    ...(size !== undefined && { size }),
                    ...(strokes !== undefined && { strokes }),
                };
                break;
            }
            case 'stroke':
            case 'removeStroke': {
                const texture = reference(step.id, next.textures, 'texture');
                const stack = (texture.strokes ??= []);
                updateStack(stack, step, 'stroke', step.op === 'removeStroke');
                if (!stack.length) delete texture.strokes;
                break;
            }
            case 'shapeCage':
            case 'cutLoop':
            case 'extendQuads': {
                const mesh = reference(step.id, next.meshes, 'mesh');
                check(mesh.kind === 'cage', 'control cage');
                // Each of these operations visits the whole net, even when
                // the edit only names one edge or point.
                check(
                    Array.isArray(mesh.quads) && mesh.quads.length <= remainingCorners,
                    'cage batch budget'
                );
                remainingCorners -= mesh.quads.length;
                if (step.op === 'shapeCage') next.meshes[step.id] = applyCageTransform(mesh, step);
                else {
                    checkCagePaint(next, step.id);
                    next.meshes[step.id] = applyCageTopologyEdit(mesh, step);
                }
                break;
            }
            case 'modifier':
            case 'removeModifier': {
                const mesh = reference(step.id, next.meshes, 'mesh');
                check(mesh.kind !== 'solid', 'edit the operand of a solid');
                const stack = (mesh.modifiers ??= []);
                // Later seam selections address welded edges after the whole
                // prefix. Replacing or removing the prefix can renumber them.
                if (step.index !== undefined)
                    check(
                        !stack.some((m, i) => i > step.index! && m.kind === 'packUV' && m.seams),
                        'Clear indexed UV seams before replacing upstream modifiers.'
                    );
                updateStack(stack, step, 'modifier', step.op === 'removeModifier');
                if (!stack.length) delete mesh.modifiers;
                break;
            }
            case 'enter':
                only(step, 'op id', 'entry');
                next.entry = step.id;
                break;
            case 'node':
            case 'removeNode':
            case 'morph':
            case 'removeMorph':
            case 'transform': {
                only(
                    step,
                    step.op === 'removeNode' || step.op === 'removeMorph'
                        ? 'op id scene model'
                        : step.op === 'node'
                          ? 'op id scene model value createOnly'
                          : 'op id scene model value',
                    'node edit'
                );
                check(
                    (step.scene === undefined) !== (step.model === undefined),
                    'choose one scene or model'
                );
                const field = step.scene !== undefined ? 'scene' : 'model';
                check(isId(step[field]), `ID at edits[${index}] ${step.op} ${step.id}.${field}`);
                const owner =
                    step.scene !== undefined
                        ? reference(step.scene, next.scenes, 'scene')
                        : reference(step.model!, next.models, 'model');
                if (step.op === 'node') {
                    check(step.value, 'node value');
                    const scope = step.scene ? `scenes.${step.scene}` : `models.${step.model}`;
                    write(owner.nodes, scope + '.nodes', step.id, step.value, step.createOnly);
                    if (step.createOnly && step.model) {
                        const keys = additions.get(step.model) ?? new Set<string>();
                        keys.add(step.id);
                        additions.set(step.model, keys);
                    }
                } else {
                    const node = reference(step.id, owner.nodes, 'node');
                    if (step.op === 'removeNode') {
                        if (step.model) additions.get(step.model)?.delete(step.id);
                        delete owner.nodes[step.id];
                    } else if (step.op === 'removeMorph') {
                        check(node.morph, 'missing morph');
                        delete node.morph;
                    } else if (step.op === 'morph') {
                        check(step.value, 'morph value');
                        node.morph = step.value;
                    } else {
                        check(step.value, 'transform value');
                        only(step.value, 'position rotation scale', 'transform');
                        transform(step.value);
                        Object.assign(node, step.value);
                    }
                }
                break;
            }
            default:
                throw new Error('Unsupported simulation edit');
        }
    }
    try {
        checkAdditions(next, additions, previous);
    } catch (reason) {
        explainReference(next, steps, reason);
    }
    return next;
}
