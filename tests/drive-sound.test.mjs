import assert from 'node:assert/strict';
import test from 'node:test';
import { signal } from '../examples/story.ts';
import {
    editProject,
    emptyProject,
    packProject,
    ProjectCompiler,
    readProject,
    validateProject,
} from '../src/index.ts';
import { isLoop, validateSounds } from '../src/sound.ts';

const voices = {
    motor: { preset: 'engine', pitch: 1.04, volume: 0.76, seed: 42 },
    tires: { preset: 'skid', brightness: 0.35, volume: 0.5 },
    bump: { preset: 'impact', duration: 0.32 },
    rush: { preset: 'boost', pitch: 1.14 },
};

test('a vehicle bank preserves authored controls and uses existing transport defaults', async () => {
    const project = editProject(emptyProject(), [
        { op: 'scene', id: 'main', value: { sounds: voices } },
    ]);
    const opened = readProject(JSON.stringify(project));
    const compiler = new ProjectCompiler();
    const first = await compiler.compile(opened);
    assert.deepEqual(packProject(first).scenes.main.sounds, voices);
    const changed = {
        ...voices,
        motor: { ...voices.motor, volume: 0 },
        rush: { ...voices.rush, seed: 17 },
    };
    const next = editProject(opened, [{ op: 'scene', id: 'main', value: { sounds: changed } }]);
    assert.deepEqual(packProject(await compiler.compile(next), first).scenes.main.sounds, changed);
    assert.deepEqual(first.scenes.main.sounds, voices);
    assert.deepEqual(Object.values(voices).map(isLoop), [true, true, false, false]);
});

test('vehicle presets retain explicit one-shot and looping roles for story cues', () => {
    for (const sound of Object.values(voices)) {
        assert.equal(isLoop({ ...sound, loop: true }), true);
        assert.equal(isLoop({ ...sound, loop: false }), false);
        const p = signal();
        const scene = p.scenes.main;
        scene.sounds.tick = { ...sound, loop: true };
        scene.sounds.click = { ...sound, loop: false };
        validateProject(p);
        scene.sounds.tick = sound;
        if (isLoop(sound)) validateProject(p);
        else assert.throws(() => validateProject(p), /story loop/);
    }
});

test('vehicle voices share the bank limits and cannot smuggle runtime state or audio files', () => {
    const bank = Object.fromEntries(
        Array.from({ length: 16 }, (_, i) => ['id' + i, Object.values(voices)[i % 4]])
    );
    validateSounds(bank);
    assert.throws(() => validateSounds({ ...bank, oneMore: voices.motor }), /sounds limit/);
    for (const sound of Object.values(voices)) {
        for (const invalid of [
            { speed: 0.5 },
            { throttle: 1 },
            { source: 'external' },
            { url: 'file.wav' },
            { duration: 8.1 },
            { volume: 1.1 },
            { pitch: 0.49 },
            { seed: 1.5 },
            { brightness: -0.1 },
            { loop: 1 },
        ])
            assert.throws(
                () => validateSounds({ rider: { ...sound, ...invalid } }),
                /sounds.rider/
            );
    }
});
