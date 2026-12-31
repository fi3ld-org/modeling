import assert from 'node:assert/strict';
import test from 'node:test';
import {
    editProject,
    emptyProject,
    ProjectCompiler,
    readProject,
    sequenceSteps,
    takeSummaries,
} from '../src/index.ts';

const border = { kind: 'box', size: [1.32, 0.109, 0.98], bevel: 0.071 };
const put = (collection, id, value) => ({ op: 'put', collection, id, value });

test('an oversized bevel reports its mesh and the exact exclusive limit without applying the batch', async () => {
    const original = emptyProject();
    const untouched = structuredClone(original);
    const panel = put('meshes', 'ventana_acolchadoGeo', border);
    const edits = [put('meshes', 'wall', { ...border, bevel: 0.02 }), panel];
    const expected = {
        name: 'RangeError',
        message: /meshes\.ventana_acolchadoGeo.*Bevel must leave a flat area.*0\.071.*< 0\.0545/,
    };
    assert.throws(() => editProject(original, edits), expected);
    assert.deepEqual(original, untouched);
    const source = { ...original, meshes: { [panel.id]: border } };
    assert.throws(() => readProject(JSON.stringify(source)), expected);
    await assert.rejects(new ProjectCompiler().compile(source), expected);
    const solid = {
        kind: 'solid',
        operation: 'union',
        pieces: [{ mesh: panel.id }, { mesh: 'wall' }],
    };
    assert.throws(() => editProject(original, [put('meshes', 'door', solid), ...edits]), expected);
    assert.throws(
        () => editProject(original, [{ ...panel, value: { ...border, bevel: 0.0545 } }]),
        /0\.0545.*< 0\.0545/
    );
    assert.doesNotThrow(() =>
        editProject(original, [{ ...panel, value: { ...border, bevel: 0.0544 } }])
    );
});

test('failures in the mesh builder after preflight keep the ID, error type and original reason', async () => {
    const invalid = { kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 2, 0, 0], indices: [0, 1, 2] };
    const source = editProject(emptyProject(), [put('meshes', 'trim', invalid)]);
    await assert.rejects(new ProjectCompiler().compile(source), (err) => {
        assert.ok(err instanceof RangeError);
        assert.ok(err.cause instanceof RangeError);
        assert.equal(err.message, 'meshes.trim: ' + err.cause.message);
        return true;
    });
});

test('bad control durations report the stored take and segment. Live input uses the same range', () => {
    const original = emptyProject();
    const shot = { scene: 'main', sequence: [{ steps: 2 }, { steps: 1008 }] };
    const expected = /takes\.trayecto\.sequence\[1\]\.steps.*1\.\.600.*1008/;
    const edits = [
        put('meshes', 'wall', { ...border, bevel: 0.01 }),
        put('takes', 'trayecto', shot),
    ];
    assert.throws(() => editProject(original, edits), expected);
    assert.deepEqual(original, emptyProject());
    assert.throws(() => takeSummaries({ trayecto: shot }), expected);
    assert.throws(() => sequenceSteps(shot.sequence), /sequence\[1\]\.steps.*1\.\.600.*1008/);
    assert.throws(
        () => sequenceSteps([{ steps: 'private data' }]),
        (error) =>
            /sequence\[0\]\.steps/.test(error.message) && !error.message.includes('private data')
    );
    assert.equal(sequenceSteps([{ steps: 600 }, { steps: 408 }]), 1008);
    assert.throws(() => sequenceSteps(Array(4).fill({ steps: 600 })), /1800.*2400/);
    assert.throws(
        () =>
            takeSummaries({
                trayecto: { scene: 'main', sequence: Array(25).fill({ steps: 600 }) },
            }),
        /takes\.trayecto\.sequence.*14400.*15000/
    );
});
