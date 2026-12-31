import test from 'node:test';
import assert from 'node:assert/strict';
import {
    readProject,
    emptyProject,
    editProject,
    inspectUsage,
    inspectGenerator,
    compileProject,
    packProject,
    readExpandedProject,
} from '../src/index.ts';

const field = {
    kind: 'field',
    source: { kind: 'grid', count: [64, 32], spacing: [2, 2] },
    prototypes: [{ mesh: 'box', material: 'brick' }],
    seed: 87,
    select: [{ kind: 'tile', rows: ['###.', '##..', '....'] }],
    variation: { scale: [0.85, 1.3], jitter: [0.1, 0, 0.1] },
};
const surf = {
    kind: 'surf',
    size: [12, 8],
    cells: [28, 18],
    depth: 0.8,
    duration: 1.75,
    impulses: [
        { center: [-2.6, 0.6], radius: 1.8, height: 0.52 },
        { center: [3, -1], radius: 1.4, height: 0.3, time: 0.66 },
    ],
    obstacles: [{ center: [0, 0], radius: 1.05 }],
    foam: 18,
    material: 'ocean',
    foamMaterial: 'foam',
};
function source() {
    const p = emptyProject();
    p.meshes.box = { kind: 'box', size: [1, 1, 1] };
    p.materials.brick = { color: '#fb4262' };
    p.materials.ocean = { color: '#008fbc' };
    p.materials.foam = { color: '#efffff' };
    return p;
}
function make(value = field, name = 'quarter') {
    return editProject(source(), [
        { op: 'node', id: 'city', scene: 'main', value: { model: name } },
        { op: 'generate', id: name, value },
    ]);
}
test('generators stay small, paginate stable IDs and permit individual edits', async () => {
    const p = make(),
        text = JSON.stringify(p);
    assert.ok(text.length < 810);
    const page = inspectGenerator(p, 'quarter', 0, 4);
    assert.deepEqual(
        page.nodes.map((n) => n.id),
        ['p0', 'p1', 'p2', 'p4']
    );
    assert.equal(page.total, page.diagnostics.selected);
    assert.equal(page.diagnostics.candidates, 2048);
    assert.ok(page.total > 850);
    const q = editProject(p, [
        {
            op: 'node',
            id: 'p0',
            model: 'quarter',
            value: { ...page.nodes[0].part, material: 'foam' },
        },
    ]);
    const preview = inspectGenerator(q, 'quarter', 0, 1);
    assert.equal(preview.nodes[0].overridden, true);
    assert.equal(preview.nodes[0].part.material, 'brick');
    const used = inspectUsage(q, { collection: 'materials', id: 'brick' });
    assert.equal(used.total, page.total - 1);
    const baked = editProject(q, [{ op: 'realize', id: 'quarter' }]);
    assert.deepEqual(readExpandedProject(JSON.stringify(q)), baked);
    assert.deepEqual(baked, readProject(JSON.stringify(baked)));
    assert.equal(baked.models.quarter.generator, undefined);
    assert.equal(baked.models.quarter.nodes.p0.material, 'foam');
    assert.equal(JSON.stringify(p), text);
    assert.deepEqual((await compileProject(q)).scenes, (await compileProject(baked)).scenes);
});
test('a solver and emitters coexist, producing equivalent mesh and animation before and after realization', async () => {
    const p = editProject(make(surf, 'tide'), [
        {
            op: 'generate',
            id: 'rain',
            value: { kind: 'particles', preset: 'spray', count: 12, material: 'foam' },
        },
        { op: 'node', id: 'spray', scene: 'main', value: { model: 'rain' } },
    ]);
    const result = inspectGenerator(p, 'tide');
    assert.equal(result.kind, 'surf');
    assert.ok(result.diagnostics.maxCfl < 1);
    assert.ok(result.diagnostics.maxVolumeError < 1e-9);
    assert.ok(result.meshIds.length > 2);
    assert.equal(inspectGenerator(p, 'rain').total, 13);
    const baked = editProject(p, [
        { op: 'realize', id: 'tide' },
        { op: 'realize', id: 'rain' },
    ]);
    assert.equal(Object.keys(baked.clips).length, 2);
    const original = JSON.stringify(p);
    assert.deepEqual(
        packProject(await compileProject(readProject(original))),
        packProject(await compileProject(baked))
    );
    assert.equal(JSON.stringify(p), original);
    assert.ok(JSON.stringify(baked).length > 100 * original.length);
});
test('malformed batches, cycles, excess work, invalid pages and generated ID conflicts fail atomically', () => {
    for (const recipe of [
        null,
        {},
        false,
        { kind: 'surf' },
        { kind: 'particles', id: 'root' },
        { ...field, id: 'fresh' },
        { ...field, override: true },
        { ...field, prototypes: [{ model: 'quarter' }] },
    ])
        assert.throws(() => make(recipe));
    assert.throws(() => editProject(source(), [{ op: 'generate', id: 'quarter' }]));
    const project = make(surf, 'tide'),
        input = JSON.stringify(project);
    for (const conflict of [
        { collection: 'clips', id: 'tide', value: { duration: 2, tracks: [] } },
        {
            collection: 'meshes',
            id: inspectGenerator(project, 'tide').meshIds[0],
            value: { kind: 'sphere', radius: 1 },
        },
    ]) {
        assert.throws(() => editProject(project, [{ op: 'put', ...conflict }]), /already used/);
    }
    for (const [offset, limit] of [
        [-1, 2],
        [999, 2],
        [0, 33],
        [0, 0],
    ])
        assert.throws(() => inspectGenerator(project, 'tide', offset, limit));
    assert.throws(() => readProject(JSON.stringify({ ...project, meshes: null })));
    assert.throws(() => readProject(JSON.stringify({ ...project, clips: null })));
    assert.throws(
        () =>
            editProject(
                project,
                Array.from({ length: 33 }, (_, i) => ({
                    op: 'generate',
                    id: 'a' + i,
                    value: field,
                }))
            ),
        /generator count/
    );
    assert.equal(input, JSON.stringify(project));
});
