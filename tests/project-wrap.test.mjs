import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyProjectEdits,
    editProject,
    inspectUsage,
    ProjectCompiler,
    emptyProject,
    readProject,
    encodePhoto,
    exportGlb,
    packProject,
    compileProject,
} from '../src/index.ts';

function glazed() {
    const p = emptyProject();
    const base = Uint8Array.from(
        { length: 64 * 64 * 3 },
        (_, i) => (i * 31 + Math.floor(i / 192) * 19) & 255
    );
    p.textures = {
        blue: { kind: 'wrap', mesh: 'pot', source: 'dye', size: 128, options: { scale: 0.72 } },
        red: {
            kind: 'wrap',
            mesh: 'plate',
            source: 'dye',
            size: 64,
            options: { scale: 1.13, offset: [0, 0.12, 0.2] },
        },
        dye: { kind: 'photo', ...encodePhoto({ base, size: 64, credit: 'Synthetic wavy tile' }) },
    };
    p.meshes.pot = {
        kind: 'sphere',
        segments: 16,
        rings: 8,
        radius: 1,
        modifiers: [{ kind: 'packUV', source: 'conformal', padding: 0.02 }],
    };
    p.meshes.plate = { kind: 'plane', size: [2, 2] };
    p.materials.glaze = { color: '#ffffff', texture: 'blue', normalScale: 0.25, heightScale: 1 };
    p.materials.base = { color: '#ffffff', texture: 'red', normalScale: 0.4 };
    p.scenes.main.nodes = {
        pot: { mesh: 'pot', material: 'glaze' },
        plate: { mesh: 'plate', material: 'base' },
    };
    return p;
}

test('projections share a later source, not a second embedded sample', async () => {
    const p = glazed(),
        c = await compileProject(JSON.stringify(p));
    assert.ok(!('data' in p.textures.blue));
    const b = c.textures.blue;
    assert.ok(b.wrap.occupancy > 0.15 && b.wrap.dilated > 0);
    assert.equal(b.wrap.overlaps, 0);
    assert.ok(c.meshes.pot.draw?.tangents || c.meshes.pot.tangents);
    const packet = packProject(c);
    assert.ok(!('wrap' in packet.textures.blue));
    for (const key of ['data', 'orm', 'normal', 'height'])
        assert.deepEqual(Buffer.from(packet.textures.blue[key], 'base64'), Buffer.from(b[key]));
    const usage = inspectUsage(p, { collection: 'textures', id: 'dye' });
    assert.equal(usage.total, 2);
    assert.deepEqual(
        usage.authored.items.map((x) => [x.collection, x.id, x.field]),
        [
            ['textures', 'blue', 'source'],
            ['textures', 'red', 'source'],
        ]
    );
    assert.deepEqual(
        usage.items.map((x) => x.via),
        [['wrap'], ['wrap']]
    );
    assert.ok(
        inspectUsage(p, { collection: 'meshes', id: 'pot' }).authored.items.some(
            (x) => x.collection === 'textures' && x.id === 'blue'
        )
    );
    const reopened = await compileProject(readProject(JSON.stringify(p)));
    assert.deepEqual(b, reopened.textures.blue);
    assert.deepEqual(exportGlb(c, 'main'), exportGlb(reopened, 'main'));
});

test('a rest mesh change only resamples its own projection, independent of camera or motion', async () => {
    const p = glazed(),
        engine = new ProjectCompiler(),
        before = await engine.compile(p);
    p.scenes.main.camera.position = [0, 0, 9];
    p.scenes.main.nodes.pot.position = [1, 0, 2];
    const same = await engine.compile(p);
    for (const id of ['blue', 'red', 'dye']) assert.equal(same.textures[id], before.textures[id]);
    p.meshes.pot.radius = 0.77;
    const update = await engine.compile(p);
    assert.equal(update.textures.red, before.textures.red);
    assert.notDeepEqual(update.textures.blue.data, before.textures.blue.data);
    assert.deepEqual(update.textures, (await compileProject(p)).textures);
    p.textures.dye.options = { contrast: 0.84, relief: 0.15 };
    const tuned = await engine.compile(p);
    for (const id of ['blue', 'red', 'dye'])
        assert.notDeepEqual(tuned.textures[id].normal, update.textures[id].normal);
    p.textures.blue.options.offset = [0.1, 0, 0.8];
    const phased = await engine.compile(p);
    assert.equal(phased.textures.red, tuned.textures.red);
    assert.notDeepEqual(phased.textures.blue.data, tuned.textures.blue.data);
});

test('paint belongs to its own coordinate system, and a derived raster keeps the original credit', async () => {
    const p = glazed(),
        engine = new ProjectCompiler(),
        before = await engine.compile(p);
    const stroke = {
        op: 'stroke',
        id: 'blue',
        value: { color: '#ff4422', points: [[0.5, 0.5]], radius: 0.15 },
    };
    const local = editProject(p, [stroke]);
    const painted = await engine.compile(local);
    assert.notDeepEqual(painted.textures.blue.data, before.textures.blue.data);
    assert.deepEqual(painted.textures.blue.orm, before.textures.blue.orm);
    assert.equal(painted.textures.red, before.textures.red);
    assert.equal(painted.textures.dye, before.textures.dye);
    const tile = editProject(local, [{ ...stroke, id: 'dye' }]);
    const changed = await engine.compile(tile);
    for (const id of ['blue', 'red', 'dye'])
        assert.notDeepEqual(changed.textures[id].data, painted.textures[id].data);
    const baked = await applyProjectEdits(tile, [
        { op: 'photoMaps', from: 'blue', id: 'underlay', options: { seam: 0 } },
    ]);
    assert.equal(baked.generated.credit, p.textures.dye.credit);
    assert.equal(baked.generated.size, 128);
    assert.equal(baked.project.textures.underlay.kind, 'raster');
});

test('invalid projections, cycles, overlapped UVs or cancellation do not replace the previous generation', async () => {
    const p = glazed(),
        engine = new ProjectCompiler(),
        prior = await engine.compile(p);
    for (const fn of [
        (q) => (q.textures.blue.source = 'red'),
        (q) => (q.textures.blue.source = 'blue'),
        (q) => (q.textures.blue.mesh = 'plate'),
        (q) => (q.textures.blue.mesh = 'missing'),
        (q) => (q.textures.blue.size = 75),
        (q) => (q.materials.glaze.uvScale = 2),
        (q) => (q.textures.blue.options.extra = 'unknown'),
        (q) => (q.textures.blue.options.dilation = 1.1),
        (q) => (q.textures.blue.data = 'hidden'),
        (q) => (q.meshes.pot = { kind: 'box', size: [1, 1, 1] }),
        (q) => {
            for (let i = 0; i < 15; i++) q.textures['w' + i] = q.textures.red;
        },
        (q) => {
            q.textures.blue.size = 1024;
            q.textures.red.size = 1024;
        },
    ]) {
        const bad = structuredClone(p);
        fn(bad);
        await assert.rejects(engine.compile(bad));
    }
    const cancel = AbortSignal.abort();
    await assert.rejects(engine.compile(p, { signal: cancel }), { name: 'AbortError' });
    const restored = await engine.compile(p);
    assert.equal(restored.textures.blue, prior.textures.blue);
    assert.equal(restored.textures.red, prior.textures.red);
});
