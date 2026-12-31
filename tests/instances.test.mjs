import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject } from '../src/compile.ts';
import { localModel } from '../src/instances.ts';
import { editProject, emptyProject, readProject } from '../src/project.ts';

const local = {
    op: 'localModel',
    id: 'reunion',
    path: 'skiff/boat/fore',
    copies: [
        ['skiff', 'nightSkiff'],
        ['moored', 'nightBoat'],
        ['sheet', 'nightSail'],
    ],
};

function harbor() {
    const p = emptyProject();
    p.meshes.cloth = { kind: 'plane', size: [2, 1] };
    p.meshes.wide = { kind: 'plane', size: [3, 1] };
    p.materials.linen = { color: '#ffeecc' };
    p.skins = { cloth: { bones: [{ start: [0, 0, 0], radius: 3 }] } };
    p.clips.gust = {
        duration: 1,
        loop: true,
        tracks: [
            {
                node: 'spar',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [1, 0, 0, 0.2],
                ],
            },
        ],
    };
    p.models.sheet = {
        nodes: {
            sail: {
                mesh: 'cloth',
                material: 'linen',
                joints: ['spar'],
                morph: { targets: ['wide'], weights: [0.2] },
            },
            spar: { parent: 'sail' },
        },
        clips: ['gust'],
    };
    const rig = { model: 'sheet', position: [0, 2, 0] };
    p.models.moored = { nodes: { fore: rig, aft: rig } };
    p.models.skiff = {
        nodes: {
            hull: { position: [0, 0.5, 0] },
            boat: { parent: 'hull', model: 'moored', rotation: [0, 0.1, 0] },
            spare: { model: 'moored', repeat: { kind: 'line', count: 2, step: [1, 0, 0] } },
        },
    };
    const skiff = { model: 'skiff', position: [1, 0, 0] };
    p.scenes.reunion = {
        nodes: { skiff, twin: skiff },
        game: { mode: 'sail', speed: 2, player: 'skiff' },
        camera: { position: [4, 3, 7], target: [0, 0, 0], follow: 'skiff' },
        cues: { start: { at: 1, show: ['skiff'] } },
    };
    p.scenes.main.nodes = p.scenes.reunion.nodes;
    return p;
}

test('localizing a nested model changes no compiled transforms, rigs, clips or controller state', async () => {
    const p = harbor();
    const before = structuredClone(p);
    const next = editProject(p, [local]);
    assert.deepEqual(p, before);
    assert.deepEqual(next.scenes.main, p.scenes.main);
    assert.equal(next.scenes.reunion.nodes.skiff.model, 'nightSkiff');
    assert.equal(next.scenes.reunion.nodes.twin.model, 'skiff');
    assert.equal(next.models.nightSkiff.nodes.boat.model, 'nightBoat');
    assert.deepEqual(next.models.nightSkiff.nodes.spare, p.models.skiff.nodes.spare);
    assert.equal(next.models.nightBoat.nodes.fore.model, 'nightSail');
    assert.equal(next.models.nightBoat.nodes.aft.model, 'sheet');
    assert.deepEqual(next.models.nightSail, p.models.sheet);
    assert.notEqual(next.models.nightSail.nodes.sail.morph, next.models.sheet.nodes.sail.morph);
    assert.deepEqual(Object.keys(next.models), [
        'sheet',
        'moored',
        'skiff',
        'nightSkiff',
        'nightBoat',
        'nightSail',
    ]);
    const saved = readProject(JSON.stringify(next));
    assert.deepEqual(saved, next);
    const compiled = await compileProject(p);
    assert.deepEqual(await compileProject(saved), compiled);
    const tuned = editProject(p, [
        local,
        {
            op: 'morph',
            model: 'nightSail',
            id: 'sail',
            value: { targets: ['wide'], weights: [0.8] },
        },
    ]);
    const sail = compiled.scenes.reunion.nodes.find((n) => n.id === 'skiff/boat/fore/sail');
    assert.equal(sail.parent, 'skiff/boat/fore');
    assert.deepEqual(sail.joints, ['skiff/boat/fore/spar']);
    assert.ok(compiled.scenes.reunion.channels.some((t) => t.node === sail.joints[0]));
    sail.morph = { targets: ['wide'], weights: [0.8] };
    assert.deepEqual(await compileProject(readProject(JSON.stringify(tuned))), compiled);
});

test('stale names, unsafe segments, existing IDs and malformed edits leave even the draft intact', () => {
    const [skiff, boat, sail] = local.copies;
    const cases = [
        { unexpected: true },
        { id: 'missing' },
        { path: 'skiff/boat/absent' },
        { path: 'skiff/hull/fore' },
        { path: 'skiff/boat/' },
        { path: 'skiff/../fore' },
        { path: 'skiff/boat/constructor' },
        { path: 'skiff/boat/fore@0' },
        { path: 42 },
        { copies: [skiff, boat] },
        { copies: [skiff, boat, sail, sail] },
        { copies: [skiff, boat, ['sheet']] },
        { copies: [skiff, boat, ['sheet', 'nightSail', 'other']] },
        { copies: [skiff, boat, ['missing', 'nightSail']] },
        { copies: [skiff, boat, ['sheet', 'skiff']] },
        { copies: [skiff, boat, ['sheet', 'nightSkiff']] },
        { copies: [skiff, boat, ['sheet', '__proto__']] },
        { copies: [skiff, boat, ['sheet', 'toString']] },
        { copies: [skiff, boat, ['sheet', 'a/b']] },
        { copies: [skiff, boat, Object.assign([...sail], { extra: true })] },
        { copies: Object.assign([...local.copies], { extra: true }) },
    ];
    const draft = harbor(),
        before = structuredClone(draft);
    for (const entry of cases) {
        const edit = { ...local, ...entry };
        assert.throws(() => localModel(draft, edit, 2_000_000), /Invalid simulation/);
        assert.deepEqual(draft, before);
    }
    assert.throws(
        () => editProject(draft, [local, { op: 'removeNode', model: 'nightSail', id: 'spar' }]),
        /Invalid simulation/
    );
    assert.throws(
        () => editProject(draft, [{ op: 'remove', collection: 'models', id: 'sheet' }, local]),
        /missing model sheet/
    );
    assert.deepEqual(draft, before);
    assert.ok(editProject(draft, [local]).models.nightSail);
});

test('one repeated node makes the whole path ambiguous at any depth', () => {
    const repeat = { kind: 'line', count: 2, step: [1, 0, 0] };
    for (const level of [0, 1, 2]) {
        const p = harbor();
        const scene = p.scenes.reunion;
        delete scene.game;
        delete scene.camera.follow;
        delete scene.cues;
        const part = [scene.nodes.skiff, p.models.skiff.nodes.boat, p.models.moored.nodes.fore][
            level
        ];
        part.repeat = repeat;
        assert.throws(() => editProject(p, [local]), /cannot localize a repeated instance/);
    }
});

test('the 12 model path limit respects the maximum hierarchy and explicit root scene', () => {
    const p = emptyProject();
    const copies = [];
    let holder = p.scenes.main;
    for (let i = 0; i < 12; i++) {
        const source = 'm' + i;
        holder.nodes.link = { model: source };
        holder = p.models[source] = { nodes: {} };
        copies.push([source, 'n' + i]);
    }
    const edit = { op: 'localModel', id: 'main', path: Array(12).fill('link').join('/'), copies };
    const next = editProject(p, [edit]);
    assert.deepEqual(next.models.n11, { nodes: {} });
    assert.equal(next.models.n10.nodes.link.model, 'n11');
    assert.throws(
        () =>
            editProject(p, [
                { ...edit, path: edit.path + '/link', copies: [...copies, ['tail', 'end']] },
            ]),
        /local model copies/
    );
});

test('copy charges survive removal and a budget failure never publishes a partial path', () => {
    const p = harbor();
    const bytes = local.copies.reduce(
        (sum, [id]) => sum + Buffer.byteLength(JSON.stringify(p.models[id])),
        0
    );
    const draft = structuredClone(p);
    assert.throws(() => localModel(draft, local, bytes - 1), /model copy budget/);
    assert.deepEqual(draft, p);
    assert.equal(localModel(draft, local, bytes), 0);

    const big = emptyProject();
    const model = { nodes: {} };
    for (let i = 0; i < 465; i++)
        model.nodes['panel' + i] = { position: [1, 2, 3], scale: [2, 2, 2] };
    big.models.wall = model;
    big.meshes.panel = { kind: 'box', size: [2, 3, 1] };
    big.scenes.main.nodes.frame = { model: 'wall' };
    const reset = [
        { op: 'localModel', id: 'main', path: 'frame', copies: [['wall', 'temporary']] },
        { op: 'node', id: 'frame', scene: 'main', value: { model: 'wall' } },
        { op: 'remove', collection: 'models', id: 'temporary' },
    ];
    const meshReset = [
        { op: 'copyMesh', id: 'extra', from: 'panel' },
        { op: 'remove', collection: 'meshes', id: 'extra' },
    ];
    const modelBytes = Buffer.byteLength(JSON.stringify(model));
    const meshBytes = Buffer.byteLength(JSON.stringify(big.meshes.panel));
    const count = Math.floor(2_000_000 / modelBytes);
    const edits = Array(count).fill(reset).flat();
    assert.deepEqual(editProject(big, edits), big);
    // Both operations must draw from one budget. Spend just over the spare
    // bytes on mesh copies so the last model copy crosses that boundary.
    const extra = Math.floor((2_000_000 % modelBytes) / meshBytes) + 1;
    const mixed = Array(extra).fill(meshReset).flat();
    assert.throws(() => editProject(big, [...mixed, ...edits]), /model copy budget/);
});
