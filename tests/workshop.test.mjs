import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyProject, editProject, compileProject, readProject } from '../src/index.ts';

test('change the finish without reading paint back or replacing shared artwork', async () => {
    const p = emptyProject();
    p.textures.dial = {
        kind: 'grain',
        frequency: 11,
        colors: ['#effeed', '#13132e'],
        seed: 0,
        size: 64,
        strokes: [{ color: '#00bbff', points: [[0.25, 0.25]], radius: 0.15 }],
    };
    const before = JSON.stringify(p);
    const edit = { op: 'finish', id: 'dial', value: { kind: 'brushed', direction: 'radial' } };
    const a = editProject(p, [edit]);
    assert.deepEqual(a.textures.dial, {
        kind: 'finish',
        colors: p.textures.dial.colors,
        seed: 0,
        size: 64,
        strokes: p.textures.dial.strokes,
        finish: edit.value,
    });
    const b = editProject(a, [{ ...edit, value: { kind: 'enamel', wear: 0.12 } }]);
    assert.deepEqual(
        (await compileProject(a)).textures.dial.data.slice(
            (16 * 64 + 16) * 3,
            (16 * 64 + 16) * 3 + 3
        ),
        new Uint8Array([0, 187, 255])
    );
    assert.deepEqual(b.textures.dial.strokes, p.textures.dial.strokes);
    assert.throws(() => editProject(b, [{ ...edit, value: { kind: 'enamel', wear: 2 } }]));
    assert.throws(() => editProject(b, [{ ...edit, id: 'missing' }]));
    assert.equal(JSON.stringify(p), before);
});

test('editing a quadrangulated copy and a studio leaves the source intact', async () => {
    const p = emptyProject();
    p.meshes.form = { kind: 'box', size: [2, 2, 2] };
    const edit = {
        op: 'quadCage',
        id: 'cage',
        from: 'form',
        options: { mode: 'pairs', levels: 1 },
    };
    const light = { direction: [1, 1, -1], energy: 4, size: [22, 50], color: '#dec092', roll: -32 };
    const environment = {
        softboxes: [light],
        tone: 'agx',
        shadowDistance: 32,
        skyFill: 0.28,
        exposure: 0.85,
        shadowOpacity: 0.78,
    };
    const scene = { op: 'scene', id: 'main', value: { environment } };
    const a = editProject(p, [edit, scene]);
    assert.equal(a.meshes.cage.quads.length, 24);
    assert.deepEqual(a.meshes.form, p.meshes.form);
    assert.deepEqual(a, readProject(JSON.stringify(a)));
    const g = await compileProject(a);
    assert.equal(g.meshes.cage.indices.length, 144);
    assert.deepEqual(g.scenes.main.environment, environment);
    assert.throws(() => editProject(a, [edit]));
    assert.throws(() => editProject(p, [{ ...edit, options: { maxQuads: 5 } }]));
    assert.throws(() => editProject(p, [{ ...edit, options: { mode: 'guess' } }]));
    for (const fields of [
        { tone: 'other' },
        { shadowDistance: 0 },
        { skyFill: 2 },
        { softboxes: [{ ...light, energy: -1 }] },
        { softboxes: [{ ...light, direction: [0, 0, 0] }] },
        { softboxes: Array(7).fill(light) },
    ]) {
        assert.throws(() =>
            editProject(p, [
                edit,
                { ...scene, value: { environment: { ...environment, ...fields } } },
            ])
        );
    }
    assert.deepEqual(Object.keys(p.meshes), ['form']);
});
