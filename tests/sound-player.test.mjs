import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSounds } from '../src/sound.ts';

const presets = ['rain', 'wind', 'surf', 'tick', 'click', 'paper', 'step', 'bell'];

test('sound libraries allow only bounded local effects', () => {
    const sounds = Object.fromEntries(presets.map((preset) => [preset, { preset }]));
    validateSounds(Object.freeze(sounds));
    const limits = {
        preset: 'surf',
        seed: 0xffffffff,
        pitch: 2,
        volume: 1,
        duration: 8,
        brightness: 1,
    };
    const min = { preset: 'step', seed: 0, pitch: 0.5, volume: 0, duration: 0.08, brightness: 0 };
    validateSounds({ waves: { ...limits, autostart: true }, wood: { ...min, loop: false } });
    const entries = Array.from({ length: 17 }, (_, i) => ['voice' + i, limits]);
    validateSounds(Object.fromEntries(entries.slice(1)));
    for (const invalid of [
        null,
        [],
        false,
        Object.fromEntries(entries),
        { '../a': limits },
        { x: null },
    ]) {
        assert.throws(() => validateSounds(invalid));
    }
    for (const bad of [
        { preset: 'stream' },
        { preset: null },
        { path: 'clip.wav' },
        { script: '' },
        { url: '' },
        { seed: -1 },
        { seed: 1.5 },
        { seed: 0x100000000 },
        { pitch: 0.49 },
        { pitch: 2.01 },
        { duration: 0.079 },
        { duration: 8.01 },
        { volume: 1.01 },
        { volume: -0.01 },
        { brightness: 1.1 },
        { brightness: -1 },
        { autostart: 1 },
        { loop: 'true' },
    ])
        assert.throws(() => validateSounds({ room: { ...limits, ...bad } }), /sounds.room/);
    for (const key of ['volume', 'brightness', 'duration', 'seed', 'pitch']) {
        for (const value of ['1', null, NaN, Infinity, -Infinity]) {
            assert.throws(
                () => validateSounds({ fx: { preset: 'rain', [key]: value } }),
                /sounds.fx/
            );
        }
    }
});

function run(t, graphical) {
    const dir = mkdtempSync(join(tmpdir(), 'modeling-sound-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const name of ['project.godot', 'sound.gd']) {
        copyFileSync(new URL('../godot/' + name, import.meta.url), join(dir, name));
    }
    copyFileSync(new URL('./sound-player.gd', import.meta.url), join(dir, 'check.gd'));
    const mode = graphical
        ? [
              '--single-window',
              '--resolution',
              '16x16',
              '--position',
              '-32000,-32000',
              '--max-fps',
              '40',
          ]
        : ['--headless'];
    const result = spawnSync(
        process.env.GODOT,
        [
            ...mode,
            '--audio-driver',
            'Dummy',
            '--path',
            dir,
            '--script',
            'res://check.gd',
            '--log-file',
            join(dir, 'test.log'),
            '--quit-after',
            '80',
        ],
        { encoding: 'utf8', timeout: 30000 }
    );
    if (result.error) throw result.error;
    const out = result.stdout + '\n' + result.stderr;
    assert.equal(result.status, 0, out);
    assert.doesNotMatch(out, /SCRIPT ERROR|ERROR:|failed to load|instances were leaked/i);
    assert.ok(out.includes(graphical ? 'SOUND TRANSPORT VERIFIED' : 'SOUND PCM VERIFIED'), out);
}

test(
    'headless scenes stay silent and the independent synth generates deterministic PCM',
    {
        skip: !process.env.GODOT,
    },
    (t) => run(t, false)
);

test(
    'Dummy audio transport unlocks once, respects pause and mute, and leaves no stale clips',
    {
        skip: !process.env.GODOT || process.env.GODOT_MOVIE !== '1',
    },
    (t) => run(t, true)
);
