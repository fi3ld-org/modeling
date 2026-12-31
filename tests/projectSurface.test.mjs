import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyProjectEdits,
    emptyProject,
    inspectSurface,
    readProject,
    decodeRaster,
    compileProject,
} from '../src/index.ts';

function plate(z = 0, slope = 0) {
    return {
        kind: 'mesh',
        positions: [0, 0, z, 1, 0, z + slope, 1, 1, z + slope, 0, 1, z],
        indices: [0, 1, 2, 0, 2, 3],
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    };
}
function example() {
    const p = emptyProject();
    p.meshes.low = plate();
    p.meshes.detail = plate(0.05, 0.2);
    p.meshes.high = plate(0.12);
    p.textures.dye = {
        kind: 'finish',
        size: 64,
        colors: ['#651000', '#a6765e'],
        seed: 1,
        finish: { kind: 'leather' },
    };
    return p;
}
const material = {
    op: 'put',
    collection: 'materials',
    id: 'material',
    value: { color: '#ffffff', texture: 'detailMap' },
};
const bake = {
    op: 'bakeSurface',
    from: 'detail',
    to: 'low',
    base: 'dye',
    id: 'detailMap',
    options: { maxDistance: 0.5 },
};
const conform = { op: 'conform', from: 'low', to: 'high', id: 'cover', options: { gap: 0.01 } };
const node = {
    op: 'node',
    id: 'cover',
    scene: 'main',
    value: { mesh: 'cover', material: 'material' },
};
const photo = { op: 'photoMaps', from: 'dye', id: 'photo', options: { seam: 0 } };
const maps = ({ kind, ...value }) => {
    assert.equal(kind, 'raster');
    return decodeRaster(value);
};

test('one projection followed by a material is atomic and captures its inputs before yielding', async () => {
    const p = example(),
        steps = structuredClone([bake, material]);
    const pending = applyProjectEdits(p, steps);
    p.meshes.detail.positions.fill(1);
    steps[0].to = 'missing';
    steps[1].value.texture = 'missing';
    const result = await pending;
    assert.equal(result.generated.diagnostics.hits, 4096);
    assert.equal(result.generated.diagnostics.coverage, 1);
    assert.deepEqual(result.project, readProject(JSON.stringify(result.project)));
    assert.deepEqual(result, await applyProjectEdits(example(), [bake, material]));
    const out = maps(result.project.textures.detailMap);
    assert.deepEqual(out.base, (await compileProject(example())).textures.dye.data);
    assert.ok(out.normal[0] < 113);
    assert.equal(result.project.materials.material.texture, 'detailMap');
});

test('photo tile credit and base survive a second conversion, including compact transfer', async () => {
    const original = example();
    const first = await applyProjectEdits(original, [photo]);
    const texture = first.project.textures.photo;
    assert.equal(first.generated.size, 64);
    assert.equal(texture.height, true);
    assert.equal(texture.credit, first.generated.credit);
    assert.deepEqual(maps(texture).base, (await compileProject(original)).textures.dye.data);
    const second = await applyProjectEdits(first.project, [
        { ...bake, base: 'photo', mode: 'compact' },
    ]);
    assert.equal(second.generated.credit, first.generated.credit);
    assert.equal(second.generated.mode, 'compact');
    assert.equal(second.project.textures.photo.credit, texture.credit);
    await assert.rejects(
        applyProjectEdits(first.project, [
            { ...bake, base: 'photo', options: { maxDistance: 0.4, credit: 'other' } },
        ]),
        /credit/
    );
});

test('a conform edit preserves authored meshes and resolves distances with a bounded query', async () => {
    const p = example();
    const { project, generated } = await applyProjectEdits(p, [
        conform,
        { ...node, value: { mesh: 'cover' } },
    ]);
    assert.deepEqual(project.meshes.low, p.meshes.low);
    assert.deepEqual(project.meshes.cover.uvs, p.meshes.low.uvs);
    assert.equal(generated.diagnostics.moved, 4);
    const { meshes } = await compileProject(project);
    const q = inspectSurface(meshes, 'cover', {
        points: [
            [0.2, 0.3, 0.2],
            [0, 2, 4],
        ],
        other: 'high',
        maxDistance: 0.3,
    });
    assert.ok(Math.abs(q.clearance.distance - 0.01) < 1e-6);
    assert.ok(Math.abs(q.hits[0].distance - 0.07) < 1e-6);
    assert.equal(q.hits[1], null);
    assert.ok(q.work > 0);
    assert.equal(
        inspectSurface(meshes, 'cover', { other: 'high', maxDistance: 0.005 }).clearance,
        null
    );
    for (const invalid of [
        {},
        { points: [] },
        { points: Array(17).fill([0, 0, 0]) },
        { points: [[0, 1, Infinity]] },
        { other: 'missing' },
        { other: 'high', maxDistance: -1 },
    ])
        assert.throws(() => inspectSurface(meshes, 'low', invalid));
});

test('do not publish a partial operation, a bad reference, an empty projection or an overwritten source', async () => {
    const p = example();
    for (const batch of [
        [bake, conform],
        [material, bake],
        [bake, node],
        [{ ...bake, to: 'unknown' }],
        [{ ...bake, id: 'dye' }],
        [{ ...bake, options: { maxDistance: 0.01 } }],
        [{ ...bake, options: { maxDistance: 1, size: 128 } }],
        [{ ...conform, id: 'high' }],
        [{ ...conform, value: 0 }],
        [{ ...photo, id: 'dye' }],
        [{ ...photo, options: { seam: 1 } }],
        [{ ...photo, extra: 'drop' }],
    ])
        await assert.rejects(applyProjectEdits(p, batch));
    await assert.rejects(applyProjectEdits(p, [bake], { signal: AbortSignal.abort() }));
    assert.deepEqual(p, example());
});
