import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildMesh,
    decodeBufferMesh,
    editProject,
    emptyProject,
    inspectTopology,
    readProject,
    validateBufferMesh,
} from '../src/index.ts';

const pack = { op: 'packMesh', id: 'panel' };
function panel() {
    const p = emptyProject();
    p.meshes.panel = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        indices: [2, 3, 0, 0, 1, 2],
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    };
    p.scenes.main.nodes.sign = { mesh: 'panel' };
    return p;
}

test('packMesh preserves topology, render slots and references across save and repeat', () => {
    const p = panel();
    const before = buildMesh(p.meshes.panel);
    const saved = readProject(JSON.stringify(editProject(p, [pack])));
    assert.equal(p.meshes.panel.kind, 'mesh');
    assert.equal(saved.meshes.panel.kind, 'buffer');
    assert.ok(!Object.hasOwn(saved.meshes.panel, 'independent'));
    assert.deepEqual(saved.scenes, p.scenes);
    const after = buildMesh(saved.meshes.panel);
    assert.deepEqual(after, before);
    for (const kind of ['vertex', 'edge', 'face'])
        assert.deepEqual(inspectTopology(after, { kind }), inspectTopology(before, { kind }));
    assert.deepEqual(editProject(saved, [pack]), saved);
});

test('packing a large prop frees structure budget for another inline mesh', () => {
    const p = panel();
    const { positions, indices, uvs } = buildMesh({ kind: 'plane', size: [1, 1], segments: 128 });
    const value = { kind: 'mesh', positions, indices, uvs };
    p.meshes.panel = value;
    const add = { op: 'put', collection: 'meshes', id: 'other', value };
    assert.throws(() => editProject(p, [add]), /structure budget/);
    const result = editProject(p, [pack, add]);
    assert.equal(result.meshes.panel.kind, 'buffer');
    assert.equal(result.meshes.other.kind, 'mesh');
});

test('packing keeps whole planar projection editable and stores only base UVs', () => {
    const p = panel();
    const base = buildMesh(p.meshes.panel);
    p.meshes.panel.modifiers = [
        { kind: 'projectUV', projection: 'planar', axis: 'z', offset: [2, 3] },
    ];
    const packed = editProject(p, [pack]);
    assert.deepEqual(decodeBufferMesh(packed.meshes.panel), base);
    assert.deepEqual(buildMesh(packed.meshes.panel), buildMesh(p.meshes.panel));
    const restored = editProject(packed, [{ op: 'removeModifier', id: 'panel', index: 0 }]);
    assert.deepEqual(buildMesh(restored.meshes.panel), base);
});

test('packing keeps independent coplanar slots and rejects ambiguous explicit seams', () => {
    const p = panel();
    const mesh = p.meshes.panel;
    mesh.positions.push(0, 0, 0, 1, 1, 0);
    mesh.uvs.push(0.25, 0, 0.75, 1);
    mesh.indices = [2, 3, 0, 4, 1, 5];
    const packed = editProject(p, [pack]).meshes.panel;
    assert.equal(packed.independent, true);
    for (const independent of [false, 0, 'true', null, undefined])
        assert.throws(() => validateBufferMesh({ ...packed, independent }), /independent/);
    mesh.smoothSeams = [[4, 0]];
    assert.throws(() => editProject(p, [pack]), /smooth seam/);
    mesh.smoothSeams = [
        [4, 0],
        [5, 2],
    ];
    const smoothed = editProject(p, [pack]).meshes.panel;
    assert.ok(!Object.hasOwn(smoothed, 'independent'));
    assert.deepEqual(buildMesh(smoothed), buildMesh(mesh));
    const modifiers = [{ kind: 'twist', angle: 0.6 }];
    const edited = buildMesh({ ...packed, modifiers });
    delete mesh.smoothSeams;
    assert.deepEqual(edited, buildMesh({ ...mesh, modifiers }));
    assert.notDeepEqual(edited.normals, buildMesh({ ...smoothed, modifiers }).normals);
});

test('unsupported recipes, stacks, bad IDs and malformed edits leave the transaction untouched', () => {
    const p = panel();
    p.meshes.box = { kind: 'box', size: [1, 1, 1] };
    const original = structuredClone(p);
    for (const id of ['box', 'missing'])
        assert.throws(() => editProject(p, [pack, { ...pack, id }]), /inline mesh|missing mesh/);
    assert.throws(() => editProject(p, [{ ...pack, force: true }]), /packMesh.force/);
    for (const value of [
        { kind: 'packUV', source: 'conformal', seams: [1] },
        { kind: 'projectUV', projection: 'planar', faces: [0] },
        { kind: 'subdivide', levels: 1 },
    ])
        assert.throws(
            () => editProject(p, [{ op: 'modifier', id: 'panel', value }, pack]),
            /packMesh supports/
        );
    assert.deepEqual(p, original);
});
