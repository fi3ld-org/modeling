import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSkinLinks } from '../src/skin/compile.ts';
import { MAX_TRANSFER_WORK } from '../src/skin/resolve.ts';
import { MAX_SURFACE_WORK } from '../src/skin/surface.ts';
import {
    emptyProject,
    applyProjectEdits,
    editProject,
    compileProject,
    readProject,
    ProjectCompiler,
    inspectUsage,
    skinBoneCount,
    exportGlb,
    SurfaceIndex,
    packProject,
    validateProject,
} from '../src/index.ts';
function sheet(n, size = 2) {
    return { kind: 'plane', segments: n, rings: n, size: [size, size] };
}
function base(n = 10) {
    const p = emptyProject();
    p.meshes.shirt = sheet(n, 1.9);
    p.meshes.body = sheet(3);
    p.skins = {
        body: {
            bones: [
                { start: [-1, 0, 0], radius: 1.5 },
                { start: [1, 0, 0], radius: 1.5 },
            ],
            paint: [{ vertices: [0, 1, 4, 5], weights: [[1, 1]] }],
        },
    };
    return p;
}
const step = {
    op: 'transferSkin',
    from: 'body',
    to: 'shirt',
    linked: true,
    options: { maxDistance: 0.25 },
};
const nodes = [
    { op: 'node', id: 'hip', scene: 'main', value: { position: [-1, 0, 0] } },
    { op: 'node', id: 'chest', scene: 'main', value: { parent: 'hip', position: [2, 0, 0] } },
    {
        op: 'node',
        id: 'clothing',
        scene: 'main',
        value: { mesh: 'shirt', joints: ['hip', 'chest'] },
    },
];

function linked(n = 10) {
    const p = base(n);
    p.skins = { shirt: { from: 'body', options: { maxDistance: 0.25 } }, body: p.skins.body };
    return p;
}

test('a linked garment round-trips with the same animated GLB and Godot streams as independent paint', async () => {
    const source = base(32);
    const moves = [
        {
            op: 'put',
            collection: 'clips',
            id: 'bend',
            value: {
                duration: 1,
                tracks: [
                    {
                        node: 'chest',
                        property: 'rotation',
                        keys: [
                            [0, 0, 0, 0],
                            [1, 0, 0, 1.1],
                        ],
                    },
                ],
            },
        },
        { op: 'scene', id: 'main', value: { clips: ['bend'] } },
    ];
    const steps = structuredClone([step, ...nodes, ...moves]);
    const pending = applyProjectEdits(source, steps);
    source.meshes.body.size = [99, 99];
    source.skins.body.paint[0].weights = [[0, 1]];
    steps[0].options.maxDistance = 0;
    steps[0].from = 'lost';
    const result = await pending;
    const saved = readProject(JSON.stringify(result.project));
    assert.deepEqual(saved.skins.shirt, { from: 'body', options: { maxDistance: 0.25 } });
    assert.equal(skinBoneCount(saved.skins, 'shirt'), 2);
    assert.equal(skinBoneCount(saved.skins, 'body'), 2);
    assert.equal(skinBoneCount(saved.skins, 'missing'), undefined);
    const fixed = await applyProjectEdits(base(32), [
        { ...step, linked: false },
        ...nodes,
        ...moves,
    ]);
    assert.deepEqual(fixed.generated, result.generated);
    assert.ok(
        JSON.stringify(saved.skins.shirt).length * 100 <
            JSON.stringify(fixed.project.skins.shirt).length
    );
    const before = structuredClone(saved);
    const compiled = await compileProject(saved);
    const baked = await compileProject(fixed.project);
    assert.deepEqual(saved, before);
    assert.equal(compiled.meshes.shirt.transfer.matched, 1089);
    assert.deepEqual(compiled.meshes.shirt.transfer, result.generated.diagnostics);
    assert.deepEqual(compiled.meshes.shirt.skin, baked.meshes.shirt.skin);
    assert.deepEqual(packProject(compiled).meshes.shirt, packProject(baked).meshes.shirt);
    const bytes = exportGlb(compiled);
    assert.deepEqual(bytes, exportGlb(baked));
    const buffer = Buffer.from(bytes);
    const header = JSON.parse(buffer.subarray(20, 20 + buffer.readUInt32LE(12)).toString());
    assert.equal(header.skins[0].joints.length, 2);
    assert.ok(header.animations.length > 0);
    assert.ok(header.meshes[0].primitives[0].attributes.WEIGHTS_0 !== undefined);
});

test('one projection per changed recipient, none for pose, camera or unrelated resource changes', async (t) => {
    const p = linked();
    p.meshes.hat = sheet(3);
    p.meshes.other = sheet(2);
    p.skins.hat = { from: 'body' };
    Object.assign(
        p.scenes.main.nodes,
        Object.fromEntries(nodes.map((n) => [n.id, structuredClone(n.value)]))
    );
    const compiler = new ProjectCompiler();
    const calls = t.mock.method(SurfaceIndex.prototype, 'closest').mock;
    const a = await compiler.compile(p);
    const first = a.meshes.shirt;
    const snapshot = structuredClone(first);
    assert.equal(calls.callCount(), 121 + 16);
    assert.equal(new Set(calls.calls.map((c) => c.this)).size, 1);
    p.scenes.main.camera.position[0]++;
    p.scenes.main.nodes.chest.rotation = [0, 0, 1];
    p.materials.random = { color: '#000000' };
    p.meshes.other = sheet(3);
    const unrelated = await compiler.compile(JSON.stringify(p));
    assert.equal(calls.callCount(), 137);
    assert.equal(unrelated.meshes.shirt, first);
    assert.equal(packProject(unrelated, a).meshes.shirt, null);
    p.meshes.hat = sheet(4);
    const hat = await compiler.compile(p);
    assert.equal(calls.callCount(), 137 + 25);
    assert.equal(hat.meshes.shirt, first);
    assert.notEqual(hat.meshes.hat, a.meshes.hat);
    assert.deepEqual(hat.meshes.hat.transfer, (await compileProject(p)).meshes.hat.transfer);
    calls.resetCalls();
    p.skins.body.paint[0].weights = [[0, 1]];
    const paint = await compiler.compile(p);
    assert.equal(calls.callCount(), 121 + 25);
    assert.notEqual(paint.meshes.shirt, first);
    assert.equal(paint.meshes.shirt.positions, first.positions);
    assert.notDeepEqual(paint.meshes.shirt.skin, first.skin);
    assert.notEqual(paint.meshes.hat, hat.meshes.hat);
    assert.notEqual(packProject(paint, hat).meshes.shirt, null);
    p.skins.body.bones[0].radius = 2;
    const anchors = await compiler.compile(p);
    assert.notDeepEqual(anchors.meshes.shirt.skin, paint.meshes.shirt.skin);
    p.meshes.body.size = [2.5, 2];
    const changed = await compiler.compile(p);
    assert.notDeepEqual(changed.meshes.shirt.skin, anchors.meshes.shirt.skin);
    p.skins.shirt.options.tolerance = 1;
    const options = await compiler.compile(p);
    assert.equal(options.meshes.shirt.transfer.added, 0);
    assert.equal(options.meshes.hat, changed.meshes.hat);
    assert.deepEqual(first, snapshot);
    assert.deepEqual(options.meshes.shirt, (await compileProject(p)).meshes.shirt);
});

test('current requires explicit preservation, local strokes survive donor edits and erasing resumes the link', async () => {
    const p = base();
    p.skins.shirt = {
        bones: structuredClone(p.skins.body.bones),
        paint: [{ vertices: [0], weights: [[0, 1]] }],
    };
    const copy = structuredClone(p);
    await assert.rejects(applyProjectEdits(p, [step]), /preserve/);
    const keep = { ...step, preserve: true };
    const { project, generated } = await applyProjectEdits(p, [keep]);
    assert.deepEqual(p, copy);
    assert.deepEqual(project.skins.shirt, {
        from: 'body',
        options: step.options,
        paint: p.skins.shirt.paint,
    });
    assert.equal(generated.diagnostics.protected, 1);
    p.skins.shirt.bones[1].radius = 3;
    await assert.rejects(applyProjectEdits(p, [keep]), /matching target anchors/);
    const next = editProject(project, [
        { op: 'paint', id: 'shirt', vertices: [1], weights: [[0, 1]] },
    ]);
    assert.equal(next.skins.shirt.paint.length, 2);
    next.skins.body.bones[1].radius = 1.6;
    const protectedSkin = (await compileProject(next)).meshes.shirt;
    assert.equal(protectedSkin.transfer.protected, 2);
    assert.equal(protectedSkin.skin.bones[0], 0);
    assert.equal(protectedSkin.skin.bones[4], 0);
    const erased = editProject(next, [{ op: 'paint', id: 'shirt', vertices: [0, 1] }]);
    assert.deepEqual(erased.skins.shirt, { from: 'body', options: step.options });
    const free = (await compileProject(erased)).meshes.shirt;
    assert.equal(free.transfer.protected, 0);
    assert.equal(free.skin.bones[0], 1);
    assert.equal(free.skin.bones[4], 1);
    const unlinked = await applyProjectEdits(next, [
        { op: 'transferSkin', from: 'body', to: 'shirt', preserve: true },
    ]);
    assert.ok(!('from' in unlinked.project.skins.shirt));
    assert.deepEqual(
        (await compileProject(unlinked.project)).meshes.shirt.skin,
        protectedSkin.skin
    );
});

test('a surface profile keeps local seeds only, and re-linking does not turn automatic weights into paint', async () => {
    const explicit = { smooth: 1, seeds: [{ bone: 0, vertices: [8] }] };
    const p = base();
    p.skins.body.surface = { smooth: 2, seeds: [{ bone: 1, vertices: [12] }] };
    const settings = { ...step, options: { fallback: 'surface' } };
    const fresh = await applyProjectEdits(p, [settings]);
    assert.deepEqual(fresh.project.skins.shirt, { from: 'body', options: { fallback: 'surface' } });
    const refresh = await applyProjectEdits(fresh.project, [{ ...settings, preserve: true }]);
    assert.deepEqual(refresh, fresh);
    p.skins.shirt = { bones: p.skins.body.bones, surface: explicit };
    const result = await applyProjectEdits(p, [{ ...settings, preserve: true }]);
    assert.deepEqual(result.project.skins.shirt.surface, explicit);
    const replay = await compileProject(result.project);
    assert.equal(replay.meshes.shirt.skin.report.bones[0].seeds, 1);
    assert.deepEqual(replay.meshes.shirt.transfer, result.generated.diagnostics);
});

test('failed or aborted transfers cannot poison the last valid geometry or donor cache', async () => {
    const compiler = new ProjectCompiler();
    const p = linked();
    const original = await compiler.compile(p);
    for (const change of [
        (q) => {
            q.meshes.shirt.size = [8, 8];
        },
        (q) => {
            q.meshes.body.size = [0.4, 0.4];
        },
        (q) => {
            q.skins.body.paint[0].vertices = [16];
        },
        (q) => {
            q.skins.shirt.options.vertices = [122];
        },
        (q) => {
            q.skins.shirt.paint = [{ vertices: [122], weights: [[1, 1]] }];
        },
    ]) {
        const q = structuredClone(p);
        change(q);
        await assert.rejects(compiler.compile(q), /missed|outside final welded mesh/);
        const restored = await compiler.compile(p);
        assert.equal(restored.meshes.shirt, original.meshes.shirt);
        assert.equal(restored.meshes.body, original.meshes.body);
    }
    await assert.rejects(compiler.compile(p, { signal: AbortSignal.abort() }), {
        name: 'AbortError',
    });
    const restored = await compiler.compile(p);
    assert.equal(restored.meshes.shirt, original.meshes.shirt);
});

test('rejects broken, chained, cyclic, oversized or ambiguous skin definitions', async () => {
    const p = linked();
    for (const bad of [
        { from: 'missing' },
        { from: 'shirt' },
        { from: 'body', bones: [] },
        { from: 'body', linked: true },
        { from: 'body', options: { maxDistance: -1 } },
        { from: 'body', options: { vertices: [2, 2] } },
        { from: 'body', options: { fallback: 'anchors' }, surface: {} },
        { from: 'body', surface: { seeds: [{ bone: 2, vertices: [0] }] } },
        { from: 'body', paint: [{ vertices: [0], weights: [[2, 1]] }] },
    ])
        assert.throws(
            () => validateProject({ ...p, skins: { ...p.skins, shirt: bad } }),
            /skin|donor/
        );
    const cycle = { ...p, skins: { ...p.skins, body: { from: 'shirt' } } };
    assert.throws(() => validateProject(cycle), /direct donor/);
    assert.throws(() => editProject(p, [{ op: 'removeSkin', id: 'body' }]), /missing skin donor/);
    assert.throws(
        () => editProject(p, [{ op: 'remove', collection: 'meshes', id: 'body' }]),
        /missing skin donor/
    );
    assert.throws(
        () =>
            editProject(p, [
                {
                    op: 'node',
                    id: 'wrong',
                    scene: 'main',
                    value: { mesh: 'shirt', joints: ['only'] },
                },
            ]),
        /skin joint count/
    );
    const chain = structuredClone(p);
    chain.meshes.cuff = sheet(2);
    chain.skins.cuff = { from: 'shirt' };
    assert.throws(() => validateProject(chain), /direct donor/);
    delete chain.skins.cuff;
    await assert.rejects(
        applyProjectEdits(chain, [{ ...step, from: 'shirt', to: 'cuff' }]),
        /direct donor/
    );
    await assert.rejects(applyProjectEdits(base(), [{ ...step, linked: 'true' }]), /transfer link/);
    const many = base();
    for (let i = 0; i < 9; i++) {
        many.meshes['copy' + i] = sheet(1);
        many.skins['copy' + i] = { from: 'body' };
        if (i === 7) validateProject(many);
    }
    assert.throws(() => validateProject(many), /linked skin count/);
    const huge = linked(255);
    huge.meshes.body = sheet(255);
    huge.skins.body.bones = Array(64).fill(huge.skins.body.bones[0]);
    assert.throws(() => validateProject(huge), /skin envelope budget/);
    const both = editProject(p, [
        { op: 'removeSkin', id: 'body' },
        { op: 'removeSkin', id: 'shirt' },
    ]);
    assert.equal(both.skins, undefined);
});

test('a forward reference can be painted in its batch and is checked against the final donor', async () => {
    const p = base();
    const donor = p.skins.body;
    delete p.skins;
    const edits = [
        { op: 'skin', id: 'shirt', value: { from: 'body' } },
        { op: 'paint', id: 'shirt', vertices: [0], weights: [[1, 1]] },
        { op: 'skin', id: 'body', value: donor },
    ];
    const q = editProject(p, edits);
    assert.equal((await compileProject(q)).meshes.shirt.transfer.protected, 1);
    edits[1].weights = [[2, 1]];
    assert.throws(() => editProject(p, edits), /skin bone index/);
});

test('warm entries count toward the same cumulative query and surface budgets as cold transfers', async () => {
    const p = base(3);
    const { meshes } = await compileProject(p);
    const skins = { ...p.skins, shirt: { from: 'body', surface: { smooth: 2 } } };
    const cache = compileSkinLinks(skins, { ...meshes });
    const row = cache.get('shirt');
    assert.ok(row.work > 0 && row.surfaceCost > 0);
    const specs = { ...skins, cuff: skins.shirt };
    const replay = () => compileSkinLinks(specs, { ...meshes, cuff: meshes.shirt }, cache);
    // Model near-saturation without allocating a pathological garment.
    const work = row.work;
    row.work = MAX_TRANSFER_WORK - work + 1;
    assert.throws(replay, /Surface query budget/);
    row.work = MAX_TRANSFER_WORK - work;
    const cost = row.surfaceCost;
    row.surfaceCost = MAX_SURFACE_WORK - cost + 1;
    assert.throws(replay, /surface budget/);
    row.surfaceCost = MAX_SURFACE_WORK - cost;
    assert.equal(replay().get('cuff').work, work);
});

test('topology changes require resetting indexed masks but an unmasked cage can be refined freely', async () => {
    const p = linked();
    p.meshes.shirt = {
        kind: 'cage',
        positions: [-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, -1],
        quads: [0, 1, 2, 3],
        levels: 0,
    };
    const cut = { op: 'cutLoop', id: 'shirt', edge: [0, 1] };
    const refine = { op: 'cage', id: 'shirt', levels: 1 };
    const changed = editProject(p, [cut, refine]);
    assert.ok((await compileProject(changed)).meshes.shirt.transfer.matched > 4);
    p.skins.shirt.options.vertices = [0, 1];
    for (const step of [cut, refine])
        assert.throws(() => editProject(p, [step]), /linked skin selection/);
});

test('mesh usage distinguishes a donor, its solid operands and static instances without joints', () => {
    const p = linked();
    p.models.outfit = {
        nodes: Object.fromEntries(nodes.map((n) => [n.id, structuredClone(n.value)])),
    };
    p.scenes.main.nodes = {
        still: { mesh: 'shirt' },
        pair: {
            model: 'outfit',
            repeat: { kind: 'line', count: 2, step: [1, 0, 0] },
            hidden: true,
        },
    };
    p.meshes.piece = { kind: 'box', size: [1, 1, 1] };
    p.meshes.body = {
        kind: 'solid',
        operation: 'hull',
        pieces: [{ mesh: 'piece' }, { mesh: 'piece', position: [1, 0, 0] }],
    };
    validateProject(p);
    const donor = inspectUsage(p, { collection: 'meshes', id: 'body' });
    assert.deepEqual(donor.authored, {
        total: 1,
        items: [{ collection: 'skins', id: 'shirt', field: 'from' }],
    });
    assert.equal(donor.total, 2);
    assert.deepEqual(
        donor.items.map((i) => [i.path, i.via, i.hidden]),
        [
            ['pair@0/clothing', ['skin'], true],
            ['pair@1/clothing', ['skin'], true],
        ]
    );
    const piece = inspectUsage(p, { collection: 'meshes', id: 'piece' });
    assert.equal(piece.authored.total, 2);
    assert.deepEqual(
        piece.items.map((i) => i.via),
        [['skinSolid'], ['skinSolid']]
    );
});
