import assert from 'node:assert/strict';
import test from 'node:test';
import { editProject, emptyProject, readProject } from '../src/project.ts';
import { ProjectCompiler } from '../src/compile.ts';
import { packProject } from '../src/pack.ts';
import { validateProject } from '../src/validate.ts';

function pair() {
    const p = emptyProject();
    p.meshes.band = { kind: 'box', size: [2, 0.2, 0.4] };
    p.skins = {
        band: {
            bones: [
                { start: [-1, 0, 0], radius: 1 },
                { start: [1, 0, 0], radius: 1 },
            ],
        },
    };
    p.models.arm = {
        nodes: {
            pivot: {},
            wrist: { parent: 'pivot', position: [0.5, 0, 0] },
            band: { mesh: 'band', joints: ['pivot', 'wrist'] },
        },
    };
    p.scenes.main.nodes = {
        hand: { model: 'arm', repeat: { kind: 'line', count: 2, step: [0, 1, 0] } },
        reference: { mesh: 'band' },
    };
    return p;
}

test('repeated skin bindings use local joints, share buffers and survive a delta round trip', async () => {
    const compiler = new ProjectCompiler();
    const p = pair();
    const a = await compiler.compile(readProject(JSON.stringify(p)));
    const parts = a.scenes.main.nodes;
    for (const prefix of ['hand@0/', 'hand@1/']) {
        assert.deepEqual(parts.find((x) => x.id === prefix + 'band').joints, [
            prefix + 'pivot',
            prefix + 'wrist',
        ]);
    }
    assert.equal(parts.find((x) => x.id === 'reference').joints, undefined);
    const mesh = a.meshes.band;
    assert.equal(mesh.skin.uncovered, 0);
    const wire = packProject(a).meshes.band.skin;
    for (const key of ['bones', 'weights']) {
        assert.equal(mesh.skin[key].length, (mesh.positions.length * 4) / 3);
        assert.deepEqual(Buffer.from(wire[key], 'base64'), Buffer.from(mesh.skin[key].buffer));
    }
    p.models.arm.nodes.wrist.rotation = [0, 0, 1];
    const b = await compiler.compile(p);
    assert.equal(b.meshes.band, mesh);
    assert.equal(packProject(b, a).meshes.band, null);
    const painted = editProject(p, [
        {
            op: 'paint',
            id: 'band',
            vertices: [0, 2],
            weights: [
                [1, 3],
                [0, 2],
            ],
        },
    ]);
    const c = await compiler.compile(painted);
    assert.notEqual(c.meshes.band, mesh);
    assert.equal(c.meshes.band.positions, mesh.positions);
    assert.equal(c.meshes.band.skin.painted, 2);
    assert.equal(mesh.skin.painted, 0);
    assert.notDeepEqual(packProject(c, b).meshes.band.skin, wire);
    const d = await compiler.compile(
        editProject(painted, [{ op: 'paint', id: 'band', vertices: [2, 0] }])
    );
    assert.deepEqual(packProject(d, c).meshes.band.skin, wire);
});

test('painting overrides exactly the welded selection and erasing restores only those anchors', async () => {
    const p = pair();
    const paint = { op: 'paint', id: 'band', vertices: [0, 2, 6], weights: [[1, 1]] };
    const q = editProject(p, [
        paint,
        { ...paint, vertices: [0, 7], weights: [[0, 1]] },
        { op: 'paint', id: 'band', vertices: [2] },
    ]);
    assert.deepEqual(q.skins.band.paint, [
        { vertices: [6], weights: [[1, 1]] },
        { vertices: [0, 7], weights: [[0, 1]] },
    ]);
    paint.weights[0][1] = 0;
    assert.equal(q.skins.band.paint[0].weights[0][1], 1);
    assert.equal(p.skins.band.paint, undefined);
    for (const bad of [
        { vertices: [1, 1] },
        { vertices: [] },
        { vertices: [-1] },
        { vertices: [0], weights: [] },
        { vertices: [0], weights: [[2, 1]] },
    ])
        assert.throws(() => editProject(q, [{ op: 'paint', id: 'band', ...bad }]));
    const compiler = new ProjectCompiler();
    const a = await compiler.compile(q);
    const outOfBounds = editProject(q, [
        { op: 'paint', id: 'band', vertices: [8], weights: [[0, 1]] },
    ]);
    await assert.rejects(compiler.compile(outOfBounds), /vertex/i);
    assert.equal((await compiler.compile(q)).meshes.band, a.meshes.band);
    assert.throws(() => editProject(q, [{ op: 'removeSkin', id: 'band' }]));
    const r = editProject(q, [
        { op: 'removeSkin', id: 'band' },
        {
            op: 'put',
            collection: 'models',
            id: 'arm',
            value: { nodes: { band: { mesh: 'band' } } },
        },
    ]);
    assert.equal(r.skins, undefined);
    const s = editProject(r, [{ op: 'skin', id: 'band', value: p.skins.band }]);
    assert.deepEqual(s.skins, p.skins);
    const t = emptyProject();
    t.meshes = p.meshes;
    t.skins = p.skins;
    assert.equal(
        editProject(t, [{ op: 'remove', collection: 'meshes', id: 'band' }]).skins,
        undefined
    );
});

test('reject ambiguous ownership and invalid joint hierarchies before entering the player', () => {
    for (const mutate of [
        (_, n) => n.band.joints.pop(),
        (_, n) => (n.band.joints[1] = 'pivot'),
        (_, n) => (n.band.joints[1] = 'none'),
        (_, n) => (n.band.joints[0] = 'band'),
        (_, n) => delete n.wrist.parent,
        (_, n) => (n.wrist.hidden = true),
        (_, n) => (n.pivot.scale = [1, 2, 1]),
        (p) => (p.scenes.main.nodes.hand.scale = [1, 2, 1]),
        (p) => (p.levels = { band: [{ ratio: 0.5, error: 0.02 }] }),
        (_, n) => (n.band.repeat = { kind: 'line', count: 2, step: [2, 0, 0] }),
        (_, n) => (n.wrist.repeat = { kind: 'line', count: 2, step: [2, 0, 0] }),
        (p, n) => {
            n.band.material = 'sea';
            p.materials.sea = {
                color: '#aaddcc',
                water: {
                    depth: '#aaffff',
                    foam: '#ffbbbb',
                    amplitude: 0.1,
                    frequency: 1,
                    speed: 1,
                },
            };
        },
        (p, n) => {
            p.clips.bend = {
                duration: 1,
                tracks: [
                    {
                        node: 'band',
                        property: 'rotation',
                        keys: [
                            [0, 0, 0, 0],
                            [1, 1, 0, 0],
                        ],
                    },
                ],
            };
            p.models.arm.clips = ['bend'];
            n.band.rotation = [0, 0, 0];
        },
    ]) {
        const p = pair();
        mutate(p, p.models.arm.nodes);
        assert.throws(() => validateProject(p), String(mutate));
    }
});
