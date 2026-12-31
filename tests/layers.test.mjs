import test from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyProject,
    readProject,
    compileProject,
    editProject,
    encodeRaster,
    decodeRaster,
    finishPixels,
    exportGlb,
} from '../src/index.ts';

test('multiresolution edits, strengths and removals survive serialization with a stable layer stack', async () => {
    const p = emptyProject();
    p.meshes.sail = {
        kind: 'plane',
        size: [2, 2],
        segments: 2,
        modifiers: [{ kind: 'multires', levels: 3, scheme: 'linear' }],
    };
    const layer = {
        op: 'sculptLayer',
        id: 'sail',
        value: {
            level: 3,
            strokes: [{ mode: 'inflate', amount: 0.07, center: [0.25, 0, -0.125], radius: 0.38 }],
        },
    };
    const reduce = { op: 'sculptLevel', id: 'sail', level: 0 };
    const up = { ...reduce, level: 3 };
    const strength = { op: 'sculptStrength', id: 'sail', index: 0, strength: 0.5 };
    const top = editProject(p, [layer]);
    const reduced = readProject(JSON.stringify(editProject(top, [reduce])));
    assert.equal((await compileProject(reduced)).meshes.sail.indices.length, 24);
    const y = async (q) =>
        (await compileProject(q)).meshes.sail.positions.filter((_, idx) => idx % 3 === 1);
    const max = Math.max(...(await y(top)));
    assert.ok(max > 0.05);
    assert.deepEqual(await y(top), await y(editProject(reduced, [up])));
    assert.ok(
        Math.abs(Math.max(...(await y(editProject(reduced, [up, strength])))) - max / 2) < 1e-6
    );
    assert.deepEqual(
        await y(editProject(top, [{ op: 'removeSculptLayer', id: 'sail', index: 0 }])),
        await y(p)
    );
    assert.throws(() => editProject(top, [layer, { ...strength, index: 3 }]));
    assert.throws(() => editProject(top, [{ ...up, level: 4 }]));
    assert.throws(() => editProject(top, [{ ...layer, extra: true }]));
    assert.throws(
        () =>
            editProject(top, [
                {
                    op: 'skin',
                    id: 'sail',
                    value: {
                        bones: [{ start: [0, 0, 0], radius: 1 }],
                        surface: { seeds: [{ bone: 0, vertices: [0] }] },
                    },
                },
                reduce,
            ]),
        /seeds/
    );
});

test('one embedded texture keeps attribution and maps through paint, compile and interchange', async () => {
    const raw = finishPixels({ kind: 'brushed' }, 64, ['#213855', '#7bbaeb'], 8);
    const maps = { ...raw, size: 64, credit: 'Synthetic sample' };
    const raster = encodeRaster(maps);
    const p = emptyProject();
    p.textures.dial = { kind: 'raster', ...raster };
    p.meshes.sheet = { kind: 'plane', size: [2, 2] };
    p.materials.panel = { color: '#ffffff', texture: 'dial', normalScale: 0.8, heightScale: 1 };
    p.scenes.main.nodes.panel = { mesh: 'sheet', material: 'panel' };
    assert.deepEqual(decodeRaster(raster), maps);
    const edit = editProject(p, [
        {
            op: 'stroke',
            id: 'dial',
            value: { points: [[0.5, 0.5]], radius: 0.06, color: '#ee3301' },
        },
    ]);
    const source = JSON.stringify(edit);
    const restored = readProject(source);
    assert.equal(restored.textures.dial.credit, maps.credit);
    const current = await compileProject(restored);
    assert.ok(current.meshes.sheet.draw.tangents.length);
    assert.notDeepEqual(current.textures.dial.data, raw.base);
    for (const plane of ['orm', 'normal', 'height'])
        assert.deepEqual(current.textures.dial[plane], raw[plane]);
    assert.deepEqual(
        (await compileProject(editProject(edit, [{ op: 'removeStroke', id: 'dial', index: 0 }])))
            .textures.dial.data,
        raw.base
    );
    assert.ok(exportGlb(current).byteLength > 1024);
    assert.throws(() => editProject(p, [{ op: 'finish', id: 'dial', value: { kind: 'stone' } }]));
    for (const bad of [
        { url: 'file:///example' },
        { colors: [] },
        { size: 32 },
        { credit: '' },
        { height: false },
        { mode: 'unknown' },
        { data: ['bad'] },
    ])
        assert.throws(() =>
            editProject(p, [
                {
                    op: 'put',
                    id: 'dial',
                    collection: 'textures',
                    value: { ...p.textures.dial, ...bad },
                },
            ])
        );
    assert.throws(() =>
        editProject(p, [
            {
                op: 'put',
                id: 'panel',
                collection: 'materials',
                value: { ...p.materials.panel, unlit: true },
            },
        ])
    );
});
