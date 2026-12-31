import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyCageTopologyEdit,
    buildMesh,
    cageAtTriangle,
    editProject,
    emptyProject,
    inspectCage,
    pickMesh,
    readProject,
    validateCageSelector,
} from '../src/index.ts';

function pair(levels = 2) {
    const p = emptyProject();
    p.meshes.deck = {
        kind: 'cage',
        positions: [-1, -1, 0, 0, -1, 0, 1, -1, 0, -1, 1, 0, 0, 1, 0, 1, 1, 0],
        quads: [0, 1, 4, 3, 1, 2, 5, 4],
        levels,
    };
    return p;
}
const command = (values) => ({ op: 'cage', id: 'deck', ...values });

test('edit one panel via its rendered triangle, retaining the control IDs at different resolutions', () => {
    for (let levels = 0; levels <= 4; levels++) {
        const p = pair(levels);
        const mesh = p.meshes.deck;
        const built = buildMesh(mesh);
        for (const [x, id] of [
            [-0.61, 0],
            [0.57, 1],
        ]) {
            const hit = pickMesh(built, [x, 0.07, 1], [0, 0, -1]);
            assert.ok(hit);
            const quad = cageAtTriangle(mesh, hit.triangle);
            assert.deepEqual(quad, inspectCage(mesh, { ids: [id] }).items[0]);
            assert.deepEqual(
                quad.points.map((p) => p.id),
                mesh.quads.slice(id * 4, id * 4 + 4)
            );
            assert.deepEqual(quad.uv, [0, 0, 1, 0, 1, 1, 0, 1]);
        }
        assert.throws(() => cageAtTriangle(mesh, built.indices.length / 3));
        assert.throws(() => cageAtTriangle(mesh, 1.5));
        assert.throws(() => cageAtTriangle(mesh, -1));
    }
});
test('editing one UV corner, two control points and a crease survives reload without rewriting other controls', () => {
    const p = pair();
    const before = JSON.stringify(p);
    const change = command({
        points: [
            [1, 0, -1, 0.52],
            [4, 0, 1, 0.62],
        ],
        crease: [[4, 1]],
        uv: [[1, 3, 0.4, 0.75]],
        levels: 3,
    });
    const q = editProject(p, [change]);
    change.crease[0][1] = 5;
    assert.equal(JSON.stringify(p), before);
    assert.deepEqual(readProject(JSON.stringify(q)), q);
    const mesh = q.meshes.deck;
    const first = inspectCage(mesh, { limit: 1 });
    const second = inspectCage(mesh, { offset: first.nextOffset });
    assert.equal(first.levels, 3);
    assert.equal(first.total, 2);
    assert.deepEqual(first.items[0].creases, [[1, 4]]);
    assert.deepEqual(first.items[0].uv, [0, 0, 1, 0, 1, 1, 0, 1]);
    assert.deepEqual(second.items[0].creases, [[4, 1]]);
    assert.deepEqual(second.items[0].uv, [0, 0, 1, 0, 1, 1, 0.4, 0.75]);
    assert.equal(second.nextOffset, undefined);
    assert.deepEqual(inspectCage(mesh, { kind: 'point', ids: [4, 1] }).items, [
        { id: 4, position: [0, 1, 0.62] },
        { id: 1, position: [0, -1, 0.52] },
    ]);
    assert.deepEqual(inspectCage(mesh, { kind: 'point', offset: 6 }).items, []);
    const z = (c) => pickMesh(buildMesh(c), [0, 0.01, 2], [0, 0, -1]).point[2];
    const smooth = editProject(q, [command({ smooth: [[1, 4]] })]).meshes.deck;
    assert.equal(smooth.creases, undefined);
    assert.ok(z(mesh) > z(smooth) + 0.01);
    first.items[0].points[1].position[0] = 300;
    assert.equal(mesh.positions[3], 0);
});
test('invalid edits and selectors leave the original intact', () => {
    const p = pair();
    const before = JSON.stringify(p);
    for (const delta of [
        {},
        { levels: 1.5 },
        { levels: 5 },
        { points: [] },
        {
            points: [
                [0, 1, 2, 3],
                [0, 4, 5, 6],
            ],
        },
        { points: [[1, 4, 6]] },
        { points: [[6, 2, 2, 2]] },
        { uv: [[0, 4, 1, 1]] },
        {
            uv: [
                [0, 2, 1, 1],
                [0, 2, 0.1, 0.2],
            ],
        },
        { crease: [[4, 4]] },
        {
            crease: [
                [4, 1],
                [1, 4],
            ],
        },
        { crease: [[1, 4]], smooth: [[4, 1]] },
        { smooth: [[4, 1]] },
        { unknown: 3 },
    ]) {
        assert.throws(() => editProject(p, [command({ levels: 1 }), command(delta)]));
    }
    const add = command({ crease: [[0, 5]] });
    assert.throws(() => editProject(p, [add]));
    assert.equal(JSON.stringify(p), before);
    for (const invalid of [
        null,
        [],
        { kind: 'edge' },
        { ids: [] },
        { ids: [0, 0] },
        { ids: [-1] },
        { ids: [0.5] },
        { ids: [3], limit: 1 },
        { limit: 0 },
        { limit: 33 },
        { offset: 6.1 },
        { unexpected: 2 },
    ])
        assert.throws(() => validateCageSelector(invalid));
    assert.throws(() => inspectCage(p.meshes.deck, { ids: [2] }));
    assert.throws(() => inspectCage(p.meshes.deck, { offset: 3 }));
});
test('do not return panel identities after a topology change or accidentally remap painted skin', () => {
    const p = pair();
    const mesh = p.meshes.deck;
    assert.equal(cageAtTriangle({ kind: 'box', size: [1, 1, 1] }, 1), undefined);
    assert.equal(
        cageAtTriangle({ ...mesh, modifiers: [{ kind: 'subdivide', levels: 1 }] }, 1),
        undefined
    );
    const mirrored = { ...mesh, modifiers: [{ kind: 'mirror', axis: 'x' }] };
    const hit = pickMesh(buildMesh(mirrored), [-0.6, 0.01, 2], [0, 0, -1]);
    assert.equal(cageAtTriangle(mirrored, hit.triangle).id, 1);
    p.skins = {
        deck: {
            bones: [{ start: [0, 0, 0], radius: 2 }],
            paint: [{ vertices: [0], weights: [[0, 1]] }],
        },
    };
    assert.throws(() => editProject(p, [command({ levels: 1 })]), /painted weights/);
    for (const edit of [
        { op: 'cutLoop', id: 'deck', edge: [0, 1] },
        { op: 'extendQuads', id: 'deck', quads: [0], distance: 1 },
    ])
        assert.throws(() => editProject(p, [edit]), /painted weights/);
    const q = editProject(p, [{ op: 'removeSkin', id: 'deck' }, command({ levels: 1 })]);
    assert.equal(q.meshes.deck.levels, 1);
});

test('control topology edits compose in a single batch and protect selections on the old surface', () => {
    const p = pair();
    const cut = { op: 'cutLoop', id: 'deck', edge: [0, 1], fractions: [0.3, 0.7] };
    const extend = {
        op: 'extendQuads',
        id: 'deck',
        quads: [1],
        distance: 0.6,
        inset: 0.1,
        sharp: true,
    };
    const changed = editProject(p, [cut, extend]);
    assert.equal(inspectCage(changed.meshes.deck).total, 12);
    assert.equal(inspectCage(p.meshes.deck).total, 2);
    const mesh = buildMesh(readProject(JSON.stringify(changed)).meshes.deck);
    const hit = pickMesh(mesh, [0.44, 0.075, 4], [0, 0, -1]);
    assert.ok(hit.point[2] > 0.59);
    assert.equal(cageAtTriangle(changed.meshes.deck, hit.triangle).id, 1);
    assert.throws(() => editProject(p, [cut, { ...extend, quads: [77] }]));
    assert.deepEqual(p, pair());
    const op = { op: 'modifier', id: 'deck' };
    for (const value of [
        { kind: 'projectUV', projection: 'planar', faces: [0] },
        {
            kind: 'transformSelection',
            selection: { kind: 'face', ids: [0] },
            translation: [0, 0, 0.1],
        },
    ]) {
        const selected = editProject(p, [{ ...op, value }]);
        assert.throws(() => applyCageTopologyEdit(selected.meshes.deck, cut), /cage topology/);
        for (const edit of [cut, extend, command({ levels: 3 })])
            assert.throws(() => editProject(selected, [edit]), /cage topology/);
        assert.deepEqual(
            editProject(selected, [{ op: 'removeModifier', id: 'deck', index: 0 }, cut, extend]),
            changed
        );
    }
    const projected = editProject(p, [
        { ...op, value: { kind: 'projectUV', projection: 'planar' } },
        cut,
        extend,
    ]);
    assert.equal(projected.meshes.deck.modifiers[0].kind, 'projectUV');
});
