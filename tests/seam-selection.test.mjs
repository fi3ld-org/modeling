import test from 'node:test';
import assert from 'node:assert/strict';
import { editProject, emptyProject, compileProject } from '../src/index.ts';

test('welded seam selections cannot silently move when the upstream level changes', async () => {
    const p = emptyProject();
    const level = { kind: 'multires', levels: 2, scheme: 'linear' };
    const atlas = { kind: 'packUV', source: 'conformal', seams: [3] };
    p.meshes.panel = {
        kind: 'plane',
        size: [2, 2],
        segments: 3,
        rings: 2,
        modifiers: [level, atlas],
    };
    const id = 'panel';
    const down = { op: 'sculptLevel', id, level: 1 };
    await compileProject(p);
    assert.doesNotThrow(() => editProject(p, [{ ...down, level: 2 }]));
    for (const edit of [
        down,
        { op: 'removeModifier', id, index: 0 },
        { op: 'modifier', id, index: 0, value: { ...level, preview: 1 } },
    ])
        assert.throws(() => editProject(p, [edit]), /seams/);
    const revised = editProject(p, [
        { op: 'removeModifier', id, index: 1 },
        down,
        { op: 'modifier', id, value: atlas },
    ]);
    assert.equal(revised.meshes.panel.modifiers[0].preview, 1);
    await compileProject(revised);
});
