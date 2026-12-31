import assert from 'node:assert/strict';
import test from 'node:test';
import {
    editProject,
    emptyProject,
    packProject,
    ProjectCompiler,
    readProject,
    sequenceSteps,
    takeSummaries,
    validateTakes,
} from '../src/index.ts';

const segments = (count, steps = 1) => Array.from({ length: count }, () => ({ steps }));

test('live input and saved takes count the same fixed ticks with independent limits', () => {
    const input = Object.freeze({
        steps: 2,
        forward: -1,
        right: 1,
        lift: 0.125,
        jump: true,
        action: false,
    });
    const sequence = Object.freeze([input, Object.freeze({ steps: 1 }), input]);
    assert.equal(sequenceSteps(sequence), 5);
    assert.equal(sequenceSteps(sequence, true), 5);
    assert.equal(sequenceSteps(segments(64)), 64);
    assert.equal(sequenceSteps(segments(3, 600)), 1800);
    for (const longer of [segments(65), [...segments(3, 600), { steps: 1 }]]) {
        assert.throws(() => sequenceSteps(longer));
        assert.doesNotThrow(() => sequenceSteps(longer, true));
    }
    assert.equal(sequenceSteps(segments(512), true), 512);
    assert.equal(sequenceSteps(segments(24, 600), true), 14400);
    assert.throws(() => sequenceSteps(segments(513), true));
    assert.throws(() => sequenceSteps([...segments(24, 600), { steps: 1 }], true));
    assert.throws(() => sequenceSteps(segments(65), 'true'));
});

test('both input paths reject malformed segments and playback settings mixed into controls', () => {
    const bad = [
        null,
        [],
        {},
        Object.create({ steps: 1 }),
        { steps: 2, pace: 8 },
        { steps: 3, sequence: [] },
        { steps: 1, scene: 'other' },
        ...[0, -1, 1.5, 601, Infinity, NaN, true, '4'].map((steps) => ({ steps })),
    ];
    for (const axis of ['forward', 'right', 'lift'])
        for (const v of [-1.01, 1.01, NaN, Infinity, '0', false, null, undefined])
            bad.push({ steps: 1, [axis]: v });
    for (const button of ['jump', 'action'])
        for (const v of [0, 1, 'true', null, undefined]) bad.push({ steps: 1, [button]: v });
    for (const saved of [false, true]) {
        for (const invalid of [null, 'jump', {}, [], new Array(1)])
            assert.throws(() => sequenceSteps(invalid, saved));
        for (const input of bad) assert.throws(() => sequenceSteps([{ steps: 1 }, input], saved));
    }
});

test('named takes require an existing scene and expose a bounded inventory without the inputs', () => {
    const scenes = { main: {}, harbor: {} };
    const take = { scene: 'harbor', sequence: [{ steps: 40, action: true }, { steps: 7 }] };
    const takes = { docking: take, drift: { scene: 'main', sequence: segments(24, 600) } };
    const before = structuredClone(takes);
    validateTakes(takes, scenes);
    assert.deepEqual(takeSummaries(takes), [
        { id: 'docking', scene: 'harbor', steps: 47, segments: 2 },
        { id: 'drift', scene: 'main', steps: 14400, segments: 24 },
    ]);
    assert.deepEqual(takes, before);
    assert.deepEqual(takeSummaries({}), []);
    const many = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ['run' + i, take]));
    validateTakes(many, scenes);
    assert.equal(takeSummaries(many).length, 32);
    for (const invalid of [
        null,
        [],
        { ...many, extra: take },
        { constructor: take },
        { 'bad/id': take },
        { bad: null },
        { bad: { scene: 'main' } },
        { bad: { sequence: take.sequence } },
        { bad: { ...take, scene: '__proto__' } },
        { bad: { ...take, sequence: segments(513) } },
        { bad: { ...take, rate: 2 } },
    ]) {
        assert.throws(() => validateTakes(invalid, scenes));
        assert.throws(() => takeSummaries(invalid));
    }
    assert.throws(() => validateTakes(takes, { main: {} }), /missing scene harbor/);
});

test('a take survives an atomic edit, v1 reopen and packed updates without changing the entry', async () => {
    const original = emptyProject();
    const motion = { steps: 1, forward: 1, right: -0.5, lift: 0.25, jump: false, action: true };
    const put = {
        op: 'put',
        collection: 'takes',
        id: 'approach',
        value: { scene: 'coast', sequence: [...segments(3, 600), motion] },
    };
    const scene = {
        camera: original.scenes.main.camera,
        nodes: { glider: { position: [0, 4, 0] } },
        game: { player: 'glider', mode: 'fly', speed: 7 },
    };
    assert.throws(() => editProject(original, [put]), /missing scene coast/);
    const edited = editProject(original, [
        put,
        { op: 'put', collection: 'scenes', id: 'coast', value: scene },
    ]);
    const source = JSON.stringify(edited);
    const opened = readProject(source);
    assert.equal(opened.version, 1);
    assert.equal(opened.entry, 'main');
    assert.deepEqual(opened.takes.approach, put.value);
    assert.deepEqual(takeSummaries(opened.takes), [
        { id: 'approach', scene: 'coast', steps: 1801, segments: 4 },
    ]);
    const compiler = new ProjectCompiler();
    const built = await compiler.compile(opened);
    const packed = JSON.parse(JSON.stringify(packProject(built)));
    assert.equal(packed.entry, original.entry);
    assert.deepEqual(packed.takes, opened.takes);
    const dropScene = { op: 'remove', collection: 'scenes', id: 'coast' };
    assert.throws(() => editProject(opened, [dropScene]), /missing scene coast/);
    const replacement = editProject(opened, [
        { ...put, value: { scene: 'main', sequence: [motion] } },
    ]);
    const updated = await compiler.compile(replacement);
    assert.deepEqual(packProject(updated, built).takes, replacement.takes);
    const removed = editProject(opened, [
        dropScene,
        { op: 'remove', collection: 'takes', id: 'approach' },
    ]);
    assert.deepEqual(removed, original);
    assert.ok(!('takes' in packProject(await compiler.compile(removed), updated)));
    assert.equal(JSON.stringify(opened), source);
    assert.deepEqual(original, emptyProject());
});
