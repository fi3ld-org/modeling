import test from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyProject,
    readProject,
    validateProject,
    editProject,
    compileProject,
    ProjectCompiler,
    inspectMesh,
    packProject,
} from '../src/index.ts';

test('scene and model settings, individual cues and removals are scoped and atomic', async () => {
    const p = assembly();
    const cam = { position: [1, 2, 3], target: [0, 0, 0] };
    const changed = editProject(p, [
        { op: 'scene', id: 'main', value: { camera: cam, environment: { fog: 0.025 } } },
        { op: 'model', id: 'clutch', remove: ['clips'] },
        { op: 'cue', scene: 'main', id: 'finish', value: { after: ['go'], finish: true } },
        { op: 'cue', scene: 'main', id: 'go', value: { key: 'action' } },
    ]);
    assert.deepEqual(changed.scenes.main.nodes, p.scenes.main.nodes);
    assert.deepEqual(changed.models.clutch.nodes, p.models.clutch.nodes);
    assert.equal(changed.models.clutch.clips, undefined);
    assert.deepEqual(changed.scenes.main.camera, cam);
    assert.notDeepEqual(p.scenes.main.camera, cam);
    const restored = editProject(changed, [
        { op: 'removeCue', scene: 'main', id: 'go' },
        { op: 'removeCue', scene: 'main', id: 'finish' },
        {
            op: 'scene',
            id: 'main',
            value: { camera: p.scenes.main.camera },
            remove: ['environment'],
        },
        { op: 'model', id: 'clutch', value: { clips: ['turn'] } },
    ]);
    assert.deepEqual(restored, p);
    const source = JSON.stringify(changed);
    for (const edit of [
        { op: 'scene', id: 'main', value: { nodes: {} } },
        { op: 'scene', id: 'main', remove: ['camera'] },
        { op: 'scene', id: 'main', value: { clips: [] }, remove: ['clips'] },
        { op: 'scene', id: 'main', remove: ['game', 'game'] },
        { op: 'scene', id: 'main', value: {} },
        { op: 'model', id: 'clutch', value: { game: {} } },
        { op: 'model', id: 'clutch', remove: ['nodes'] },
        { op: 'removeCue', scene: 'main', id: 'go' },
        { op: 'removeCue', scene: 'main', id: 'none' },
        { op: 'cue', scene: 'main', id: 'go', value: { after: ['finish'] } },
        { op: 'cue', scene: 'main', id: 'go', value: {}, model: 'clutch' },
    ])
        assert.throws(() => editProject(changed, [edit]));
    assert.equal(JSON.stringify(changed), source);
    const compiler = new ProjectCompiler();
    assert.deepEqual(await compiler.compile(source), await compiler.compile(changed));
    await assert.rejects(compiler.compile('{}'));
});

test('flight range requires a valid initial altitude and room to move', () => {
    const p = emptyProject();
    p.scenes.main.nodes.glider = { position: [0, 4, 0] };
    p.scenes.main.game = { mode: 'fly', speed: 7, player: 'glider', ceiling: 5, floor: 2 };
    validateProject(p);
    for (const bad of [
        { ceiling: 3 },
        { floor: 4.5 },
        { floor: 5 },
        { mode: 'walk' },
        { ceiling: 12345 },
    ]) {
        const q = structuredClone(p);
        Object.assign(q.scenes.main.game, bad);
        assert.throws(() => validateProject(q));
    }
});
function assembly() {
    const p = emptyProject();
    p.meshes.panel = { kind: 'box', size: [2, 2, 2] };
    p.meshes.pin = { kind: 'cylinder', height: 4, radius: 0.5 };
    p.meshes.cut = {
        kind: 'solid',
        operation: 'subtract',
        pieces: [{ mesh: 'panel' }, { mesh: 'pin' }],
    };
    p.textures.pattern = { kind: 'tiles', size: 32, colors: ['#ffd060', '#372e28'] };
    p.materials.brass = { color: '#dec368', texture: 'pattern', metallic: 0.72 };
    p.models.clutch = {
        nodes: { hub: { parent: 'root', mesh: 'cut', material: 'brass' }, root: {} },
        clips: ['turn'],
    };
    p.clips.turn = {
        duration: 3,
        loop: true,
        tracks: [
            {
                node: 'root',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [3, 0, 6.283, 0],
                ],
            },
        ],
    };
    p.scenes.main.nodes.plant = {
        model: 'clutch',
        repeat: { kind: 'radial', count: 4, radius: 2 },
    };
    p.scenes.detail = {
        nodes: { assembly: { model: 'clutch' } },
        camera: { position: [0, 0, 6], target: [0, 0, 0] },
    };
    return p;
}
test('real boolean with through hole, shared hierarchy, GPU winding and texture bytes', async () => {
    const p = assembly();
    const result = await compileProject(readProject(JSON.stringify(p)));
    const shape = inspectMesh(result.meshes.cut);
    assert.ok(shape.closed);
    assert.equal(shape.eulerCharacteristic, 0);
    assert.ok(Math.abs(shape.signedVolume - (8 - Math.PI / 2)) < 0.015);
    assert.equal(result.scenes.main.nodes.length, 12);
    assert.equal(result.scenes.main.nodes[2].id, 'plant@0/hub');
    assert.equal(result.scenes.main.nodes[2].parent, 'plant@0/root');
    assert.equal(result.scenes.main.channels[2].node, 'plant@2/root');
    assert.equal(result.scenes.detail.nodes[2].mesh, 'cut');
    const wire = packProject(result);
    assert.equal(Buffer.from(wire.textures.pattern.data, 'base64').length, 32 * 32 * 3);
    const [a, b, c] = result.meshes.cut.indices;
    const indexes = Buffer.from(wire.meshes.cut.indices, 'base64');
    assert.deepEqual(
        [0, 4, 8].map((i) => indexes.readUInt32LE(i)),
        [a, c, b]
    );
});
test('atomic edits preserve references, invalidate dependent solids and reuse independent resources', async () => {
    const compiler = new ProjectCompiler();
    const p = assembly();
    const a = await compiler.compile(p);
    const updated = editProject(p, [
        { op: 'transform', model: 'clutch', id: 'hub', value: { position: [0, 1, 0] } },
        { op: 'put', collection: 'meshes', id: 'pin', value: { ...p.meshes.pin, radius: 0.6 } },
    ]);
    assert.equal(p.models.clutch.nodes.hub.position, undefined);
    assert.throws(() => editProject(p, [{ op: 'remove', collection: 'meshes', id: 'panel' }]));
    const b = await compiler.compile(updated);
    assert.equal(a.meshes.panel, b.meshes.panel);
    assert.notEqual(a.meshes.cut, b.meshes.cut);
    assert.equal(a.textures.pattern, b.textures.pattern);
    assert.deepEqual(b.scenes.detail.nodes[2].position, [0, 1, 0]);
    assert.deepEqual(b.scenes.main.nodes[2].position, [0, 1, 0]);
    const c = await compiler.compile({ ...updated, entry: 'detail' });
    assert.equal(c.meshes.cut, b.meshes.cut);
    assert.deepEqual(c.scenes, b.scenes);
    await assert.rejects(compiler.compile(updated, { signal: AbortSignal.abort() }));
});
test('booleans support translated union, intersection and hull', async () => {
    for (const [operation, volume] of [
        ['union', 12],
        ['intersect', 4],
        ['hull', 12],
    ]) {
        const p = assembly();
        p.meshes.cut = {
            kind: 'solid',
            operation,
            pieces: [{ mesh: 'panel' }, { mesh: 'panel', position: [1, 0, 0] }],
        };
        const result = await compileProject(p);
        assert.equal(inspectMesh(result.meshes.cut).signedVolume.toFixed(5), volume.toFixed(5));
    }
});
test('guard bad channels, cycles, unknown fields, prototype keys, expansion and accidental privilege', () => {
    for (const invalid of [
        (p) => (p.models.clutch.nodes.root.model = 'clutch'),
        (p) => (p.models.clutch.nodes.root.parent = 'hub'),
        (p) => (p.models.clutch.nodes.root.script = 'res://foreign.gd'),
        (p) => (p.scenes.main.camera.follow = 'lost'),
        (p) => p.clips.turn.tracks[0].keys.reverse(),
        (p) => (p.scenes.main.cues = { a: { after: ['b'] }, b: { after: ['a'] } }),
        (p) => (p.scenes.main.nodes.plant.repeat.count = 50000),
        (p) => (p.materials.brass.color = 'url(a)'),
        (p) => (p.meshes.cut.pieces[0].mesh = 'cut'),
        (p) => (p.meshes.panel.size[0] = NaN),
        (p) => (p.entry = 'toString'),
    ]) {
        const p = assembly();
        invalid(p);
        assert.throws(() => validateProject(p));
    }
    assert.throws(() => readProject('{"__proto__":{}}'));
    assert.throws(() =>
        editProject(emptyProject(), [{ op: 'node', scene: 'main', id: '__proto__', value: {} }])
    );
    assert.throws(() =>
        editProject(assembly(), [
            { op: 'transform', scene: 'main', id: 'plant', value: { material: 'x' } },
        ])
    );
});
test('deterministic multi-scene controllers, cues and seeded distribution survive round-trip', async () => {
    const p = emptyProject();
    p.scenes.main.nodes = {
        player: {},
        beacon: {},
        props: { repeat: { kind: 'scatter', seed: 123, extent: [10, 0, 10], count: 8 } },
    };
    p.scenes.main.game = { player: 'player', mode: 'walk', speed: 2 };
    p.scenes.main.cues = {
        wake: { at: 1, show: ['beacon'] },
        goal: { near: 'beacon', after: ['wake'], finish: true },
    };
    const a = await compileProject(p),
        b = await compileProject(readProject(JSON.stringify(p)));
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.scenes.main.nodes[2].position, a.scenes.main.nodes[3].position);
});

test('edits a modifier stack without resending the mesh or mutating previous versions', () => {
    const p = emptyProject();
    p.meshes.stem = { kind: 'cylinder', height: 2, radius: 0.3 };
    const modifier = { op: 'modifier', id: 'stem', value: { kind: 'twist', angle: 0.3 } };
    const first = editProject(p, [modifier]);
    const replacement = { ...modifier, index: 0, value: { kind: 'taper', factor: 0.6 } };
    const second = editProject(first, [replacement]);
    assert.deepEqual(first.meshes.stem.modifiers, [modifier.value]);
    assert.deepEqual(second.meshes.stem.modifiers, [replacement.value]);
    const remove = { op: 'removeModifier', id: 'stem', index: 0 };
    assert.deepEqual(editProject(second, [remove]), p);
    for (const bad of [
        remove,
        { ...remove, index: -1 },
        { ...replacement, index: 0.5 },
        { ...modifier, index: 1 },
    ])
        assert.throws(() => editProject(p, [bad]), /modifier index/);
    assert.throws(() => editProject(first, [{ ...modifier, value: { kind: 'unknown' } }]));
    assert.equal(first.meshes.stem.modifiers.length, 1);
});
