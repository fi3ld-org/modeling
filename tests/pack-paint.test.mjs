import test from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyProject,
    editProject,
    readProject,
    compileProject,
    probeUV,
    pickMesh,
    surfaceAtHit,
    inspectUV,
} from '../dist/index.js';
function sample() {
    const p = emptyProject();
    p.meshes.flap = {
        kind: 'mesh',
        positions: [
            -1, -1, 0.1, 1, -1, 0.1, 1, 1, 0.1, -1, 1, 0.1, -1, -1, -0.1, 1, -1, -0.1, 1, 1, -0.1,
            -1, 1, -0.1,
        ],
        indices: [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6],
        uvs: [0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0],
    };
    p.textures.leather = {
        kind: 'grain',
        colors: ['#122036', '#122036'],
        size: 512,
        strokes: [
            {
                points: [
                    [0.31, 0.45],
                    [0.69, 0.45],
                    [0.5, 0.76],
                    [0.31, 0.45],
                ],
                radius: 0.033,
                color: '#ffbe24',
            },
            { points: [[0.5, 0.45]], radius: 0.065, color: '#fb4722' },
        ],
    };
    p.materials.trim = { color: '#ffffff', unlit: true, texture: 'leather' };
    p.scenes.main.camera = { position: [0, 0, 3], target: [0, 0, 0], orthographic: 3 };
    p.scenes.main.nodes.bag = { mesh: 'flap', material: 'trim' };
    return p;
}

const edit = { op: 'packPaint', id: 'flap', texture: 'leather', triangle: 1, size: 1024 };
function sampleAt(p, x, y, side) {
    const hit = pickMesh(p.meshes.flap, [x, y, side * 3], [0, 0, -side]);
    return surfaceAtHit(p, {
        mesh: 'flap',
        triangle: hit.triangle,
        localPoint: hit.point,
        material: 'trim',
        barycentric: hit.barycentric,
    });
}

test('repack just one side of a painted mesh in the same project transaction', async () => {
    const input = sample();
    const original = await compileProject(input);
    const uv = [0.5, 0.45];
    const page = probeUV(original.meshes.flap, { point: uv });
    assert.equal(page.total, 2);
    assert.deepEqual(
        page.hits.map((q) => q.triangle),
        [1, 3]
    );
    const fronts = [1, -1].map((s) => sampleAt(original, 0, 0.1, s).texel.color);
    assert.deepEqual(fronts, ['#fb4722', '#fb4722']);
    const doc = editProject(input, [edit]),
        b = await compileProject(readProject(JSON.stringify(doc)));
    assert.deepEqual(input, sample());
    assert.equal(doc.textures.leather.size, 1024);
    assert.equal(doc.textures.leather.strokes.length, 2);
    assert.deepEqual(doc.meshes.flap.modifiers, [{ kind: 'packUV', source: 'uv' }]);
    const a = sampleAt(b, 0, 0.1, 1),
        c = sampleAt(b, 0, 0.1, -1);
    assert.deepEqual([a.texel.color, c.texel.color], ['#fb4722', '#122036']);
    assert.notEqual(a.island.id, c.island.id);
    assert.equal(a.island.id, inspectUV(b.meshes.flap, { triangle: 1 }).island.id);
    assert.equal(a.island.scale, 0.4921875);
    assert.equal(doc.textures.leather.strokes[0].radius, 0.033 * a.island.scale);
    assert.equal(a.texel.size, 1024);
    assert.equal(probeUV(b.meshes.flap, { point: a.textureUV }).total, 1);
    const other = editProject(input, [{ ...edit, triangle: 2 }]);
    const c2 = await compileProject(other);
    assert.deepEqual(
        [1, -1].map((s) => sampleAt(c2, 0, 0.1, s).texel.color),
        ['#122036', '#fb4722']
    );
    const erased = editProject(doc, [{ op: 'removeStroke', id: 'leather', index: 1 }]);
    assert.equal(sampleAt(await compileProject(erased), 0, 0.1, 1).texel.color, '#ffbe24');
});

test('reject ambiguous repeats, out-of-bounds paint, and unrelated consumers before save', () => {
    for (const override of [
        { id: 'missing' },
        { texture: 'missing' },
        { triangle: 4 },
        { triangle: -1 },
        { triangle: 2.5 },
        { triangle: undefined },
        { size: 2048 },
        { size: 64.5 },
        { rotate: 2 },
        { rotate: null },
        { padding: 0 },
        { extra: true },
    ]) {
        const p = sample();
        assert.throws(() => editProject(p, [{ ...edit, ...override }]));
        assert.deepEqual(p, sample());
    }
    const p = sample();
    p.textures.leather.strokes[0].wrap = true;
    assert.throws(() => editProject(p, [edit]), /wrapped/);
    delete p.textures.leather.strokes[0].wrap;
    p.textures.leather.strokes[1].points = [[0.03, 0.54]];
    assert.throws(() => editProject(p, [edit]), /UV island|coordinate/);
    p.textures.leather.strokes[1].points = [[0.5, 0.45]];
    p.materials.trim.uvScale = 2;
    assert.throws(() => editProject(p, [edit]), /untiled/);
    delete p.materials.trim.uvScale;
    p.meshes.belt = { kind: 'box', size: [1, 1, 1] };
    p.models.stored = { nodes: { tie: { mesh: 'belt', material: 'trim' } } };
    assert.throws(() => editProject(p, [edit]), /shared texture/);
    assert.deepEqual(p.meshes.flap, sample().meshes.flap);
    assert.deepEqual(p.textures.leather, sample().textures.leather);
});

test('image size and layer visits remain under the aggregate document limits', () => {
    const p = sample();
    for (const name of ['a', 'b'])
        p.textures[name] = { kind: 'grain', size: 1024, colors: ['#aa0022', '#abcdef'] };
    assert.throws(() => readProject(JSON.stringify(p)), /texture budget/);
    delete p.textures.b;
    p.textures.leather.strokes[0].points = Array.from({ length: 220 }, (_, i) => [
        i % 2 ? 0.28 : 0.72,
        0.45,
    ]);
    assert.throws(() => editProject(p, [edit]), /stroke budget/);
});

test('moving an island keeps later layer edits independent', () => {
    const p = sample();
    const q = editProject(p, [{ ...edit, padding: 0.01, rotate: false, size: 256 }]);
    const stack = q.textures.leather.strokes;
    assert.equal(stack.length, 2);
    assert.equal(stack[1].color, '#fb4722');
    assert.equal(stack[0].color, '#ffbe24');
    assert.equal(q.textures.leather.size, 256);
    assert.throws(() => editProject(q, [edit]), /last/);
});
