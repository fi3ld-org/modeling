import { encodeBufferMesh } from '../buffer.ts';
import { check, id, only } from '../checks.ts';
import { rasterCredit } from '../pbr/raster/index.ts';
import { editProject, emptyProject } from '../project.ts';
import { validateRig } from '../rig.ts';
import { validateShapeTopology } from '../shapes.ts';
import { accessors } from './accessors.ts';
import { animations } from './animation.ts';
import { prepareGeometry } from './geometry.ts';
import { materials } from './materials.ts';
import { planPrimitives, type Primitive } from './primitives.ts';
import { integer, readGlb, scalar } from './reader.ts';
import { scheduledGeometry } from './rebalance.ts';
import { skins } from './skin.ts';
import { fitting, graph } from './transforms.ts';
import type { Mesh } from '../geometry/types.ts';
import type { Collection, Edit, Model } from '../types.ts';
import type { ImportGlbOptions, ImportedGlb } from './types.ts';
export type { GlbImage, ImportGlbOptions, ImportGlbReport, ImportedGlb } from './types.ts';

function settings(input: ImportGlbOptions) {
    only(
        input,
        'id scene roots animation extraAnimations loop fit origin maxTriangles maxError textures size credit decodeImage',
        'GLB import options'
    );
    const options = { ...input };
    id(options.id);
    check(options.id.length <= 52, 'GLB id exceeds 52 characters');
    if (options.scene !== undefined) integer(options.scene, 0, 255, 'scene');
    if (options.roots !== undefined) {
        const { roots } = options;
        check(Array.isArray(roots) && roots.length >= 1 && roots.length <= 2048, 'GLB roots');
        for (const root of roots) integer(root, 0, 4095, 'root node');
        check(new Set(roots).size === roots.length, 'GLB duplicate root');
        options.roots = roots.slice();
    }
    if (options.loop !== undefined) check(typeof options.loop === 'boolean', 'GLB loop');
    if (options.animation !== undefined && options.animation !== 'none')
        integer(options.animation, 0, 127, 'animation');
    if (options.extraAnimations !== undefined) {
        const extra = options.extraAnimations;
        check(Array.isArray(extra) && extra.length <= 12, 'GLB extraAnimations (max 12)');
        const used = new Set<number>(options.animation === 'none' ? [] : [options.animation ?? 0]);
        for (const n of extra) {
            integer(n, 0, 127, 'extra animation');
            check(!used.has(n), 'GLB duplicate animation selection');
            used.add(n);
        }
        options.extraAnimations = extra.slice();
    }
    if (options.fit !== undefined) scalar(options.fit, 0.0001, 10000, 'fit');
    if (options.origin !== undefined)
        check(['source', 'floor', 'center'].includes(options.origin), 'GLB origin');
    if (options.maxTriangles !== undefined)
        integer(options.maxTriangles, 1, 600000, 'maxTriangles');
    if (options.maxError !== undefined) {
        check(options.maxTriangles !== undefined, 'GLB maxError requires maxTriangles');
        scalar(options.maxError, 0, 0.1, 'maxError');
    }
    if (options.textures !== undefined)
        check(['require', 'omit'].includes(options.textures), 'GLB textures');
    if (options.size !== undefined)
        check([64, 128, 256, 512].includes(options.size), 'GLB texture size');
    if (options.decodeImage !== undefined)
        check(typeof options.decodeImage === 'function', 'GLB decodeImage hook');
    if (options.credit !== undefined) options.credit = rasterCredit(options.credit);
    return options;
}

/** Import into editable, self-contained resources. The caller chooses where
 * to instance the model, and applies the batch atomically with editProject. */
export async function importGlb(bytes: Uint8Array, input: ImportGlbOptions): Promise<ImportedGlb> {
    const options = settings(input);
    const warnings = new Set<string>();
    function warn(message: string) {
        if (warnings.size < 24) warnings.add(message);
        else if (!warnings.has(message)) warnings.add('Additional import warnings were omitted.');
    }
    const doc = await readGlb(bytes, warn);
    if (options.extraAnimations?.length) {
        const count = doc.list('animations', 128).length;
        check(
            options.extraAnimations.every((n) => n < count),
            'GLB extra animation index'
        );
    }
    const streams = accessors(doc);
    const g = graph(doc, options, warn);
    const binding = skins(doc, g, streams, warn);
    const { tasks, triangles: sourceTriangles } = planPrimitives(doc, g, streams, options);
    const library = materials(doc, options, warn);
    const fit = fitting();
    const edits: Edit[] = [];
    const shapeMeshes: Record<string, Mesh> = {};
    const model: Model = { nodes: g.nodes };
    let triangles = 0,
        vertices = 0,
        budgetVertices = 0,
        budgetFaces = 0,
        meshes = 0;
    function put(collection: Collection, id: string, value: unknown) {
        edits.push({ op: 'put', collection, id, value, createOnly: true });
    }
    function reserve(v: number, t: number) {
        check(
            (budgetVertices += v) <= 350000 && (budgetFaces += t) <= 600000,
            'GLB exceeds geometry budget. Specify a lower maxTriangles or split the source'
        );
    }
    function store(name: string, mesh: Mesh, shape: boolean) {
        check(++meshes <= 256, 'GLB mesh count including morphs');
        put('meshes', name, encodeBufferMesh(mesh));
        if (shape) shapeMeshes[name] = mesh;
    }
    async function prepare(task: Primitive) {
        const influences = binding.read(task);
        const style = await library.add(task.raw.material);
        return prepareGeometry(task, style, streams, options, warn, reserve, influences);
    }
    for await (const { task, influences, finish } of scheduledGeometry(
        tasks,
        options.maxTriangles,
        prepare,
        warn
    )) {
        const { mesh, shapes, targets, slots } = finish();
        const skin = influences ? binding.bind(task, mesh, slots, influences) : undefined;
        store(task.id, mesh, shapes.length > 0);
        if (skin) edits.push({ op: 'skin', id: task.id, value: skin.value });
        shapes.forEach((shape, i) => store(targets[i], shape, true));
        triangles += mesh.indices.length / 3;
        vertices += mesh.positions.length / 3;
        for (const draw of task.draws)
            fit.include(
                skin?.world ?? draw.visit.world,
                mesh.positions,
                shapes,
                draw.part.morph?.weights,
                skin?.deform
            );
    }
    if (options.maxTriangles !== undefined)
        check(
            triangles <= options.maxTriangles,
            'GLB simplification retained ' +
                triangles +
                ' triangles to preserve borders and error tolerance. Increase maxTriangles or select fewer roots'
        );
    for (const [name, value] of Object.entries(library.textures)) put('textures', name, value);
    for (const [name, value] of Object.entries(library.definitions)) put('materials', name, value);
    const bounds = fit.apply(g.nodes.root, options);
    const { clip, extras } = animations(doc, g, streams, options, warn, binding.apply());
    if (options.loop !== undefined) {
        if (clip) clip.value.loop = options.loop;
        for (const extra of extras) extra.value.loop = options.loop;
    }
    if (clip) {
        put('clips', clip.name, clip.value);
        model.clips = [clip.name];
    }
    for (const extra of extras) put('clips', extra.name, extra.value);
    put('models', options.id, model);
    check(
        edits.length <= 512,
        'GLB exceeds 512 resource edits. Split the source into smaller models'
    );
    const project = editProject(emptyProject(), edits);
    // Validate unbound takes against the same rig without rebuilding the
    // project or activating writers from several takes on the same joint.
    for (const { name } of extras) validateRig({ ...model, clips: [name] }, project);
    if (Object.keys(shapeMeshes).length) validateShapeTopology(project, shapeMeshes);
    return {
        edits,
        model: options.id,
        report: {
            scene: g.scene,
            ...(clip && { clip: clip.name }),
            ...(extras.length && { extraClips: extras.map((e) => e.name) }),
            nodes: Object.keys(g.nodes).length,
            meshes,
            materials: Object.keys(library.definitions).length,
            textures: Object.keys(library.textures).length,
            vertices,
            triangles,
            sourceTriangles,
            ...bounds,
            bytes: new TextEncoder().encode(JSON.stringify(edits)).length,
            warnings: [...warnings],
        },
    };
}
