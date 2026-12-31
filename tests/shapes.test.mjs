import assert from 'node:assert/strict';
import test from 'node:test';
import { validateMorph, validateWeightTrack, validateShapeTopology } from '../src/shapes.ts';
import { emptyProject, readProject, editProject } from '../src/project.ts';
import { ProjectCompiler, compileProject } from '../src/compile.ts';
import { validateProject } from '../src/validate.ts';
import { buildMesh } from '../src/geometry/index.ts';

function sheet(height = 0) {
    return {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 1, 1, height, 0, 0, 0, 1, 1, height, 0, 1, 0],
        indices: [0, 1, 2, 3, 4, 5],
        uvs: [0, 0, 1, 0, 1, 1, 3, 3, 4, 4, 3, 4],
    };
}

function cloth() {
    const p = emptyProject();
    p.meshes = { wind: sheet(0.25), base: sheet(), fold: sheet(-0.15) };
    p.scenes.main.nodes.panel = { mesh: 'base', morph: { targets: ['wind', 'fold'] } };
    return p;
}

test('morph bindings use distinct local mesh IDs, default to rest and keep authored weights', () => {
    const p = cloth();
    const part = p.scenes.main.nodes.panel;
    validateMorph(part, p);
    assert.deepEqual(part.morph, { targets: ['wind', 'fold'] });
    const names = Array.from({ length: 8 }, (_, i) => 'wind' + i);
    for (const name of names) p.meshes[name] = sheet(0.02);
    for (const weights of [
        [0.25, 0],
        [0.6, 0.400000005],
        [0, 0],
        [1, 0],
    ]) {
        const node = { ...part, morph: { targets: ['wind', 'fold'], weights } };
        const before = structuredClone(node);
        validateMorph(node, p);
        assert.deepEqual(node, before);
    }
    validateMorph({ ...part, morph: { targets: names, weights: names.map(() => 0.125) } }, p);
    for (const targets of [
        [],
        ['base'],
        ['wind', 'wind'],
        ['wind', 'missing'],
        ['toString'],
        [1],
        null,
        {},
        'wind',
        new Array(2),
        [...names, 'fold'],
    ]) {
        assert.throws(() => validateMorph({ ...part, morph: { targets } }, p));
    }
    for (const weights of [
        [0],
        [1, 0, 0],
        [1.000000001, 0],
        [0.6, 0.40000002],
        [-0.01, 0.5],
        [NaN, 0],
        [0, Infinity],
        [false, 0.5],
        new Array(2),
        '01',
        null,
    ]) {
        assert.throws(
            () => validateMorph({ ...part, morph: { ...part.morph, weights } }, p),
            /weight/
        );
    }
    for (const morph of [
        null,
        [],
        { targets: ['wind'], other: true },
        Object.create({ targets: ['wind'] }),
    ]) {
        assert.throws(() => validateMorph({ ...part, morph }, p), /morph/);
    }
});

test('one visible or hidden mesh may morph, including a skinned part, with no direct repeat, body, model, water or detail levels', () => {
    const p = cloth();
    const node = p.scenes.main.nodes.panel;
    p.materials.wet = {
        color: '#000000',
        water: { depth: '#000000', foam: '#ffffff', amplitude: 0.1, frequency: 1, speed: 1 },
    };
    p.models.group = { nodes: {} };
    for (const change of [
        { mesh: 'missing' },
        { mesh: undefined },
        { repeat: { kind: 'line', count: 1, step: [1, 0, 0] } },
        { body: { kind: 'static', shape: 'box' } },
        { model: 'group' },
        { material: 'wet' },
    ])
        assert.throws(() => validateMorph({ ...node, ...change }, p), /morph/);
    validateMorph({ ...node, hidden: true, joints: ['joint'] }, p);
    p.levels = { base: [{ ratio: 0.5, error: 0.05 }] };
    assert.throws(() => validateProject(p), /detail levels/);
});

test('weight channels accept one to eight finite weights per key and require convex interpolation', () => {
    const track = {
        node: 'panel',
        property: 'weights',
        keys: [
            [0, 1, 0],
            [1, 0.2, 0.3],
            [3, 0, 0],
        ],
    };
    validateWeightTrack(track);
    for (const interpolation of ['step', 'linear', 'smooth'])
        validateWeightTrack({ ...track, interpolation });
    validateWeightTrack({ ...track, keys: [[0, 1]] });
    validateWeightTrack({ ...track, keys: [[0, ...new Array(8).fill(0.125)]] });
    for (const keys of [
        null,
        [],
        [null],
        [[]],
        [[0]],
        [[0, ...new Array(9).fill(0)]],
        [
            [0, 0.5],
            [1, 0.1, 0.2],
        ],
        [
            [0, 0.1, 0.2],
            [1, 1],
        ],
        [[0, 0], null],
        [[0, 0.7, 0.3000001]],
        [[NaN, 1]],
        [[Infinity, 0]],
        [[0, NaN]],
        [[0, -0.2]],
        [[0, 1.1]],
        [[0, '1']],
        [new Array(2)],
        new Array(2049).fill([0, 1]),
    ])
        assert.throws(() => validateWeightTrack({ ...track, keys }), /weight|shape/);
    for (const interpolation of ['cubic', null, 'spline'])
        assert.throws(() => validateWeightTrack({ ...track, interpolation }), /interpolation/);
    const p = cloth();
    p.scenes.main.clips = ['breeze'];
    p.clips.breeze = { duration: 3, tracks: [track] };
    validateProject(p);
    for (const change of [
        { keys: [[0, 1]] },
        {
            keys: [
                [1, 0, 0],
                [1, 0, 0],
            ],
        },
        { keys: [[4, 0, 0]] },
        { node: 'camera' },
        { interpolation: 'cubic' },
    ]) {
        p.clips.breeze.tracks = [{ ...track, ...change }];
        assert.throws(() => validateProject(p), /shape|keyframe|camera|interpolation/);
    }
    p.clips.breeze.tracks = [track];
    delete p.scenes.main.nodes.panel.morph;
    assert.throws(() => validateProject(p), /shape/);
});

test('all recipes compile before matching targets, with different UV values and generators keyed by slot', async () => {
    const p = emptyProject();
    const rest = { kind: 'plane', size: [2, 1], segments: 3, rings: 2 };
    const mesh = buildMesh(rest);
    const raised = {
        kind: 'mesh',
        indices: mesh.indices,
        positions: mesh.positions.map((v, i) =>
            i % 3 === 1 ? v + 0.2 * mesh.positions[i - 1] ** 2 : v
        ),
        uvs: mesh.uvs.map((v) => v * 3 + 2),
    };
    p.meshes = { raised, rest };
    p.scenes.main.nodes = {
        panel: { mesh: 'rest', morph: { targets: ['raised'] } },
        still: { mesh: 'rest' },
    };
    const output = await compileProject(p);
    assert.deepEqual(output.meshes.rest.uvs, mesh.uvs);
    assert.deepEqual(output.meshes.raised.uvs, raised.uvs);
    assert.deepEqual(output.meshes.raised.indices, mesh.indices);
    assert.deepEqual(output.scenes.main.nodes[0].morph, { targets: ['raised'] });
    assert.ok(!Object.hasOwn(output.scenes.main.nodes[1], 'morph'));
    assert.ok(!Object.hasOwn(output.meshes.rest, 'morph'));
});

test('repeated local models carry a weight channel alongside their own skin joints and static rest value', async () => {
    const p = cloth();
    p.skins = { base: { bones: [{ start: [0, 0, 0], radius: 2 }] } };
    p.clips.breeze = {
        duration: 2,
        loop: true,
        tracks: [
            {
                node: 'panel',
                property: 'weights',
                interpolation: 'smooth',
                keys: [
                    [0, 0.1, 0.2],
                    [1, 0.8, 0],
                    [2, 0.1, 0.2],
                ],
            },
        ],
    };
    p.models.flag = {
        nodes: {
            pivot: {},
            panel: {
                mesh: 'base',
                joints: ['pivot'],
                morph: { targets: ['wind', 'fold'], weights: [0.1, 0.2] },
            },
        },
        clips: ['breeze'],
    };
    p.scenes.main.nodes.flags = {
        model: 'flag',
        repeat: { kind: 'line', count: 2, step: [0, 1, 0] },
    };
    const project = readProject(JSON.stringify(p));
    const result = await compileProject(project);
    const stage = result.scenes.main;
    assert.ok(result.meshes.base.skin);
    assert.equal(stage.channels.length, 2);
    for (const prefix of ['flags@0/', 'flags@1/']) {
        const part = stage.nodes.find((n) => n.id === prefix + 'panel');
        assert.deepEqual(part.joints, [prefix + 'pivot']);
        assert.deepEqual(part.morph, { targets: ['wind', 'fold'], weights: [0.1, 0.2] });
        const track = stage.channels.find((t) => t.node === part.id);
        assert.equal(track.property, 'weights');
        assert.deepEqual(track.keys, p.clips.breeze.tracks[0].keys);
    }
    assert.equal(stage.nodes.find((n) => n.id === 'panel').morph.weights, undefined);
    assert.deepEqual(project, p);
});

test('opening, merging or reassigning a seam fails even with equal welded point counts', async () => {
    const p = cloth();
    const broken = structuredClone(p);
    broken.meshes.wind.positions[9] = 0.1;
    await assert.rejects(compileProject(broken), /seams/);
    broken.scenes.main.nodes.panel = { mesh: 'wind', morph: { targets: ['base'] } };
    await assert.rejects(compileProject(broken), /seams/);
    // Shared controls are now slots (1,3) and (2,4) instead of (0,3) and (2,4).
    p.meshes.wind.positions[9] = 1;
    await assert.rejects(compileProject(p), /seams/);
    p.meshes.wind.positions[9] = 0;
    p.meshes.wind.positions[12] = 1 + 1e-10;
    await assert.doesNotReject(compileProject(p));
});

test('inactive models and scenes are checked for vertex counts, triangle order and winding on every compilation', async () => {
    const p = cloth();
    p.models.spare = { nodes: p.scenes.main.nodes };
    p.scenes.main.nodes = {};
    const compiler = new ProjectCompiler();
    const ok = await compiler.compile(p);
    for (const [value, reason] of [
        [{ kind: 'plane', size: [1, 1] }, /vertex count/],
        [{ ...sheet(0.2), indices: [3, 4, 5, 0, 1, 2] }, /indices/],
        [{ ...sheet(0.2), indices: [0, 2, 1, 3, 4, 5] }, /indices/],
        [{ ...sheet(0.2), indices: [0, 1, 2, 3, 4, 5, 0, 1, 2] }, /indices/],
    ]) {
        const changed = editProject(p, [{ op: 'put', collection: 'meshes', id: 'wind', value }]);
        await assert.rejects(compiler.compile(changed), reason);
        assert.equal((await compiler.compile(p)).meshes.wind, ok.meshes.wind);
    }
    p.scenes.inactive = { ...p.scenes.main, nodes: p.models.spare.nodes };
    delete p.models.spare;
    p.meshes.fold.positions[9] = 0.1;
    await assert.rejects(compiler.compile(p), /seams/);
});

test('expanded shape work includes every target of a repeated local model before any mesh allocation', () => {
    const p = emptyProject();
    const plane = { kind: 'plane', size: [1, 1], segments: 49, rings: 49 };
    p.meshes = { rest: plane, wide: { ...plane, size: [2, 1] }, tall: { ...plane, size: [1, 2] } };
    p.models.leaf = { nodes: { panel: { mesh: 'rest', morph: { targets: ['wide', 'tall'] } } } };
    const repeat = { kind: 'line', count: 200, step: [1, 0, 0] };
    p.models.tree = { nodes: { row: { model: 'leaf', repeat } } };
    // 2,500 vertices, two targets and 200 instances hit the one-million limit exactly.
    validateProject(p);
    repeat.count++;
    assert.throws(() => validateProject(p), /shape budget/);
    repeat.count = 200;
    p.scenes.main.nodes = { tree: { model: 'tree' }, extra: { model: 'leaf' } };
    assert.throws(() => validateProject(p), /shape budget/);
});

test('comparison work scales with unique meshes even with dense bidirectional shape references', () => {
    const p = emptyProject();
    const names = Array.from({ length: 9 }, (_, i) => 'pose' + i);
    const meshes = {};
    let indexReads = 0;
    for (const name of names) {
        const recipe = sheet(0.1);
        p.meshes[name] = recipe;
        const mesh = buildMesh(recipe);
        mesh.indices = new Proxy(mesh.indices, {
            get(data, key) {
                if (typeof key === 'string' && /^\d+$/.test(key)) indexReads++;
                return Reflect.get(data, key);
            },
        });
        meshes[name] = mesh;
    }
    for (let i = 0; i < 256; i++) {
        const mesh = names[i % names.length];
        p.scenes.main.nodes['part' + i] = {
            mesh,
            morph: { targets: names.filter((id) => id !== mesh) },
        };
    }
    validateShapeTopology(p, meshes);
    assert.ok(
        indexReads > 0 && indexReads <= 3 * names.length * 6,
        'unbounded index reads ' + indexReads
    );
    meshes.pose8.indices[0] = 1;
    assert.throws(() => validateShapeTopology(p, meshes), /indices/);
});

test('unused buffers stay untouched and malformed or over-budget referenced geometry is refused', () => {
    const p = emptyProject();
    const rest = buildMesh(sheet());
    const meshes = {
        get unused() {
            throw Error('unused geometry read');
        },
        base: rest,
        wind: rest,
    };
    p.scenes.main.nodes.panel = { mesh: 'base' };
    validateShapeTopology(p, meshes);
    p.scenes.main.nodes.panel.morph = { targets: ['wind'] };
    validateShapeTopology(p, meshes);
    for (const change of [
        { positions: new Array(350001 * 3) },
        { indices: new Array(600001 * 3) },
        { indices: [0, 1, 6] },
        { normals: [] },
        { positions: null },
        { positions: [...rest.positions.slice(0, -1), NaN] },
    ])
        assert.throws(() => validateShapeTopology(p, { base: rest, wind: { ...rest, ...change } }));
    assert.throws(() => validateShapeTopology(p, { base: rest }), /missing/);
});
