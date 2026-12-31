import assert from 'node:assert/strict';
import test from 'node:test';
import {
    appendSculptLayer,
    applyCageTopologyEdit,
    buildMesh,
    estimateMesh,
    setSculptLevel,
    setSculptStrength,
    removeSculptLayer,
} from '../src/geometry/index.ts';

const patch = { kind: 'plane', size: [2, 2], segments: 2, rings: 3 };
const modifier = { kind: 'multires', levels: 2, scheme: 'linear' };
const shape = { ...patch, modifiers: [modifier] };
const input = {
    level: 2,
    strokes: [{ mode: 'inflate', amount: 0.075, center: [0, 0, 0], radius: 0.34 }],
};
const ready = () => appendSculptLayer(shape, input);
const layer = (recipe) => recipe.modifiers[0].layers[0];

test('a base topology change invalidates even a hidden layer with the same vertex and face counts', () => {
    const recipe = setSculptLevel(ready(), 0);
    const stale = { ...recipe, segments: 3, rings: 2 };
    assert.deepEqual(estimateMesh(recipe), estimateMesh(stale));
    assert.throws(() => buildMesh(stale), /base topology changed/);
    assert.deepEqual(
        buildMesh(removeSculptLayer(stale, 0)),
        buildMesh({ ...patch, segments: 3, rings: 2 })
    );
    const cage = {
        kind: 'cage',
        positions: [-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, -1],
        quads: [0, 1, 2, 3],
        levels: 1,
        modifiers: [modifier],
    };
    const capture = appendSculptLayer(cage, input);
    assert.throws(
        () => applyCageTopologyEdit(capture, { op: 'cutLoop', id: 'panel', edge: [0, 1] }),
        /Remove sculpt layers/
    );
});

test('layer binding, valid edge anchors, ordering and nonzero offsets are checked at ingress or evaluation', () => {
    for (const change of [
        (l) => {
            l.topology = 'wrong';
        },
        (l) => {
            l.topology = l.topology.slice(0, -16) + '0000000000000000';
        },
        (l) => {
            l.offsets = [l.offsets[0], l.offsets[0]];
        },
        (l) => {
            l.offsets.reverse();
        },
        (l) => {
            l.offsets[0][1] = l.offsets[0][0];
        },
        (l) => {
            l.offsets[0][1] = 0;
        },
        (l) => {
            l.offsets[0][2] = NaN;
        },
        (l) => {
            l.offsets[0].fill(0, 2);
        },
        (l) => {
            l.offsets[0].push(4);
        },
        (l) => {
            l.strength = 2.1;
        },
        (l) => {
            l.level = -1;
        },
    ]) {
        const shape = ready();
        change(layer(shape));
        assert.throws(() => buildMesh(shape), RangeError);
    }
});

test('overlapping disconnected components, local flips and ineffective stamps fail atomically', () => {
    const mesh = {
        kind: 'mesh',
        positions: [0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 1, 0.1, 0, 1, 0, 0.1, 1],
        indices: [0, 1, 2, 3, 4, 5],
        modifiers: [modifier],
    };
    const copy = structuredClone(mesh);
    const stamp = (delta, radius = 0.2) =>
        appendSculptLayer(mesh, {
            level: 0,
            strokes: [{ mode: 'drag', center: [0, 0, 0], radius, falloff: 'constant', delta }],
        });
    assert.throws(() => stamp([0, 0, 1]), /merged points/);
    assert.throws(() => stamp([0.2, 0.2, 0], 0.05), /inverted face/);
    assert.throws(() => stamp([0, 0, 0]), /no effect/);
    assert.throws(
        () =>
            appendSculptLayer(mesh, {
                level: 1,
                strokes: [{ ...input.strokes[0], center: [5, 5, 5] }],
            }),
        /missed every vertex/
    );
    assert.deepEqual(mesh, copy);
});

test('preview, scheme, strength, brush inputs and layer counts have strict limits', () => {
    for (const options of [
        { levels: 0 },
        { levels: 5 },
        { levels: 1.5 },
        { levels: null },
        { scheme: 'other' },
        { preview: -1 },
        { preview: 3 },
        { layers: null },
        { extra: true },
    ])
        assert.throws(
            () => estimateMesh({ ...patch, modifiers: [{ ...modifier, ...options }] }),
            RangeError
        );
    assert.throws(
        () => estimateMesh({ ...shape, modifiers: [modifier, modifier] }),
        /Only one multires/
    );
    assert.throws(() => appendSculptLayer(patch, input), /multires/);
    const recipe = ready();
    assert.throws(() => setSculptLevel(recipe, 3), RangeError);
    assert.throws(() => setSculptStrength(recipe, 0, -3), RangeError);
    assert.throws(() => setSculptStrength(recipe, 1, 0), RangeError);
    assert.throws(() => removeSculptLayer(recipe, -1), RangeError);
    for (const options of [
        { level: 3 },
        { strength: Infinity },
        { symmetry: 'bad' },
        { strokes: [] },
        { extra: 1 },
    ]) {
        assert.throws(() => appendSculptLayer(recipe, { ...input, ...options }), RangeError);
    }
    const value = layer(recipe);
    recipe.modifiers[0].layers = Array(16).fill(value);
    assert.throws(() => appendSculptLayer(recipe, input), /layer budget/);
    recipe.modifiers[0].layers.push(value);
    assert.throws(() => estimateMesh(recipe), RangeError);
});

test('all declared levels, work and stored point limits are reserved before loading a fine preview', () => {
    const sheet = (segments) => ({
        ...patch,
        segments,
        rings: segments,
        modifiers: [{ ...modifier, levels: 4, preview: 0 }],
    });
    assert.throws(() => estimateMesh(sheet(16)), RangeError);
    assert.throws(
        () => appendSculptLayer(sheet(15), { level: 4, strokes: Array(32).fill(input.strokes[0]) }),
        /work budget/
    );
    const large = sheet(7);
    assert.throws(
        () =>
            appendSculptLayer(large, {
                level: 4,
                strokes: [{ mode: 'drag', center: [0, 0, 0], radius: 4, delta: [0, 0.01, 0] }],
            }),
        /point budget/
    );
    const offsets = Array.from({ length: 4097 }, (_, i) => [i, i + 1, 0, 0, 0.01]);
    large.modifiers[0].layers = Array(4).fill({ ...layer(ready()), level: 4, offsets });
    assert.throws(() => estimateMesh(large), /offset budget/);
});
