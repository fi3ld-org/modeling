import assert from 'node:assert/strict';
import test from 'node:test';
import { editProject, emptyProject, readProject } from '../src/project.ts';
import { applyProjectEdits } from '../src/projectSurface.ts';

const put = (collection, id, value) => ({ op: 'put', collection, id, value, createOnly: true });
const node = (scope, id, value = {}) => ({ op: 'node', ...scope, id, value, createOnly: true });
const box = { kind: 'box', size: [1, 1, 1] };
const copper = { color: '#ab4400' };
const grain = { kind: 'grain', size: 64, colors: ['#201000', '#bd6020'] };

test('a new pencil cannot replace a compass mesh, even with valid forward references', () => {
    const p = emptyProject();
    p.meshes.a0 = box;
    p.scenes.main.nodes.compass = { mesh: 'a0' };
    const pencil = put('meshes', 'a0', { kind: 'cylinder', height: 3, radius: 0.1 });
    const batch = [node({ scene: 'main' }, 'pencil', { mesh: 'a0' }), pencil];
    const before = structuredClone({ p, batch });
    assert.throws(() => editProject(p, batch), /createOnly.*meshes\.a0 already exists/);
    assert.deepEqual({ p, batch }, before);
    batch[0].value.mesh = pencil.id = 'a1';
    const saved = readProject(JSON.stringify(editProject(p, batch)));
    assert.deepEqual(saved.meshes, { a0: box, a1: pencil.value });
    assert.deepEqual(saved.scenes.main.nodes, { compass: { mesh: 'a0' }, pencil: { mesh: 'a1' } });
    assert.throws(() => editProject(p, [batch[0]]), /missing mesh a1/);
});

test('keys are scoped to one collection and checked after each preceding operation', () => {
    const items = Object.entries({
        takes: { scene: 'a', sequence: [{ steps: 1 }] },
        clips: { duration: 1, tracks: [] },
        scenes: emptyProject().scenes.main,
        models: { nodes: {} },
        meshes: box,
        materials: copper,
        textures: grain,
    }).map(([collection, value]) => put(collection, 'a', value));
    const p = editProject(emptyProject(), items);
    for (const step of items) {
        const error = new RegExp(step.collection + '\\.a already exists');
        assert.throws(() => editProject(p, [step]), error);
        assert.throws(() => editProject(emptyProject(), [step, step]), error);
        const remove = { op: 'remove', collection: step.collection, id: 'a' };
        assert.deepEqual(editProject(p, [remove, step]), p);
    }
    assert.throws(
        () => editProject(p, [{ op: 'copyMesh', id: 'b', from: 'a' }, put('meshes', 'b', box)]),
        /meshes\.b already exists/
    );
});

test('model and scene namespaces are separate, including nested nodes added by a put', () => {
    const p = emptyProject();
    const model = put('models', 'main', { nodes: { dial: {} } });
    const sceneNode = node({ scene: 'main' }, 'dial');
    const modelNode = node({ model: 'main' }, 'dial');
    const q = editProject(p, [model, sceneNode]);
    assert.throws(() => editProject(p, [model, modelNode]), /models\.main\.nodes\.dial/);
    assert.throws(() => editProject(p, [sceneNode, sceneNode]), /scenes\.main\.nodes\.dial/);
    for (const step of [sceneNode, modelNode]) {
        assert.throws(() => editProject(q, [step]), /dial already exists/);
        const plain = { ...step, value: { hidden: true } };
        delete plain.createOnly;
        const replaced = editProject(q, [plain]);
        assert.deepEqual(replaced, editProject(q, [{ ...plain, createOnly: false }]));
        assert.deepEqual(
            (step.scene ? replaced.scenes : replaced.models).main.nodes.dial,
            plain.value
        );
    }
});

test('generated nodes also count without realizing the model or breaking forward references', () => {
    const p = emptyProject();
    const generate = {
        op: 'generate',
        id: 'grid',
        value: {
            kind: 'field',
            source: { kind: 'grid', count: [2, 1], spacing: [1, 1] },
            prototypes: [{ mesh: 'box', material: 'metal' }],
        },
    };
    const deps = [put('meshes', 'box', box), put('materials', 'metal', copper)];
    const realize = { op: 'realize', id: 'grid' };
    const existing = node({ model: 'grid' }, 'p0');
    const extra = node({ model: 'grid' }, 'label');
    const scene = editProject(p, [generate, extra, ...deps]);
    assert.deepEqual(scene.models.grid, { generator: generate.value, nodes: { label: {} } });
    assert.throws(() => editProject(scene, [existing]), /models\.grid\.nodes\.p0/);
    assert.throws(() => editProject(p, [generate, existing, ...deps, realize]), /grid\.nodes\.p0/);
    assert.throws(
        () => editProject(p, [put('models', 'grid', { nodes: {} }), existing, generate, ...deps]),
        /grid\.nodes\.p0/
    );
    const override = { ...existing, createOnly: false, value: { position: [1, 1, 1] } };
    assert.deepEqual(
        editProject(p, [generate, override, extra, ...deps, realize]),
        editProject(scene, [override, realize])
    );
});

test('surface derivation and the rest of the batch share the same guard', async () => {
    const p = emptyProject();
    p.textures.donor = grain;
    await assert.rejects(
        applyProjectEdits(p, [
            { op: 'photoMaps', id: 'map', from: 'donor' },
            put('textures', 'map', grain),
        ]),
        /textures\.map already exists/
    );
    assert.deepEqual(p.textures, { donor: grain });
});

test('only put and node accept createOnly and only boolean flags are valid', () => {
    const p = emptyProject();
    for (const step of [put('meshes', 'a', box), node({ scene: 'main' }, 'a')]) {
        for (const createOnly of [0, 1, '', 'false', 'true', [], {}, null, undefined])
            assert.throws(() => editProject(p, [{ ...step, createOnly }]), /Invalid simulation/);
    }
    for (const step of [
        { op: 'remove', collection: 'meshes', id: 'a' },
        { op: 'removeNode', scene: 'main', id: 'a' },
        { op: 'transform', scene: 'main', id: 'a', value: {} },
    ])
        assert.throws(() => editProject(p, [{ ...step, createOnly: false }]), /\.createOnly/);
    const replace = {
        op: 'put',
        collection: 'meshes',
        id: 'a',
        value: { kind: 'plane', size: [2, 2] },
    };
    p.meshes.a = box;
    for (const step of [replace, { ...replace, createOnly: false }])
        assert.deepEqual(editProject(p, [step]).meshes.a, replace.value);
});
