import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { signal } from '../examples/story.ts';
import {
    compileProject,
    editProject,
    packProject,
    readProject,
    ProjectCompiler,
    sequenceSteps,
} from '../src/index.ts';
import { inspectUsage } from '../src/usage.ts';
import { playerFiles } from '../scripts/player.mjs';

test('authored scene settings and named inputs round trip without adding runtime state', async () => {
    const p = signal();
    const s = p.scenes.main;
    const updated = editProject(p, [{ op: 'scene', id: 'main', remove: ['story'] }]);
    assert.ok(!updated.scenes.main.story);
    const restored = editProject(updated, [{ op: 'scene', id: 'main', value: { story: s.story } }]);
    assert.deepEqual(restored, p);
    const packed = packProject(await compileProject(restored));
    assert.deepEqual(packed.scenes.main.story, s.story);
    assert.equal(packed.takes.solve.sequence[1].choice, 'turn');
    assert.equal(sequenceSteps(packed.takes.solve.sequence), 210);
    assert.throws(() => sequenceSteps([{ steps: 2, choice: 'bad/id' }]));
    assert.throws(() => sequenceSteps([{ steps: 2, choice: 'constructor' }]));
});

test('reject invalid game data before loading the renderer', () => {
    for (const change of [
        (s) => (s.start = 'missing'),
        (s) => (s.pages.cover.order = ['load', 'load']),
        (s) => (s.pages.cover.order = ['load']),
        (s) => (s.pages.cover.order = ['start', 'unknown']),
        (s) => (s.pages.cover.order = { load: 1, start: 2 }),
        (s) => (s.pages.play.via = [0, 0]),
        (s) => (s.pages.play.transition = 0),
        (s) => (s.pages.paused.via = [0, 0, 0]),
        (s) => (s.pages.play.rules[0].when.angle = 4),
        (s) => (s.pages.cover.actions.start.command = 'eval'),
        (s) => (s.variables.angle.initial = 0.25),
        (s) => (s.variables.angle.max = 1000000),
        (s) => (s.pages.play.actions.turn.node = 'disk/toString'),
        (s) => (s.pages.play.actions.turn.hitMeshes = ['disk/plate', 'disk/plate']),
        (s) => (s.pages.play.actions.turn.hitMeshes = ['disk/pivot']),
        (s) => (s.pages.play.actions.turn.hitMeshes = ['disk/unknown']),
        (s) => (s.pages.play.actions.turn.hitMeshes = []),
        (s) => (s.bindings[0].node = 'disk/unknown'),
        (s) => s.bindings.push(s.bindings[0]),
        (s) => (s.bindings[0].step = [1, '', 2]),
        (s) =>
            (s.views.wide.portrait = s.views.front.portrait =
                { target: [0, 0, 0], position: [0, 0, 0] }),
        (s) => (s.pages.play.rules[0].next = 'nowhere'),
        (s) => (s.pages.play.rules[0].sound = 'missing'),
        (s) => (s.loops = null),
        (s) => (s.loops = { missing: { lit: 1 } }),
        (s) => (s.loops = { tick: { angle: 5 } }),
        (s) => (s.loops = { click: { lit: 1 } }),
        (s) => (s.pages.play.actions.turn.sound = 'tick'),
        (s) => (s.pages.play.rules[0].stopSound = 'tick'),
        (s) => (s.pages.play.actions.turn.set = { angle: 1 }),
        (s) => (s.pages.paused.actions.resume.when = { lit: 1 }),
        (s) => (s.pages.play.controller = true),
        (s) => (s.pages.play.rules[0].after = 0),
        (s) => (s.pages.play.rules[0].set = { missing: 0 }),
        (s) => (s.pages.play.actions.turn.at = [10001, 0, 1]),
        (s) => (s.pages.play.actions.turn.url = 'https://invalid.invalid'),
    ]) {
        const p = signal();
        change(p.scenes.main.story);
        assert.throws(() => readProject(JSON.stringify(p)), /Invalid simulation/, String(change));
    }
});

test('lighting references survive even if a material has no geometry', () => {
    const p = signal();
    p.materials.spare = { color: '#667788' };
    p.scenes.main.story.lighting.evening.materials = { spare: { emission: '#ce8050' } };
    const uses = inspectUsage(readProject(JSON.stringify(p)), {
        collection: 'materials',
        id: 'spare',
    });
    assert.equal(uses.total, 0);
    assert.deepEqual(uses.authored.items, [
        { collection: 'scenes', id: 'main', field: 'story.materials', look: 'evening' },
    ]);
});

test('clips replace overlapping channels only on the chosen instance, including cached layouts', async () => {
    const p = signal();
    const s = p.scenes.main;
    s.nodes.other = { model: 'dial', position: [3, 0, 0] };
    for (const id of ['sit', 'wave'])
        p.clips[id] = {
            duration: 1,
            tracks: [
                {
                    node: 'pointer',
                    property: 'position',
                    keys: [
                        [0, 1, 1, 1],
                        [1, id === 'sit' ? 2 : 3, 2, 2],
                    ],
                },
            ],
        };
    p.models.dial.clips = ['sit'];
    const compiler = new ProjectCompiler();
    const compile = async () => (await compiler.compile(JSON.stringify(p))).scenes.main;
    assert.equal((await compile()).channels.length, 2);
    s.story.bindings.push({ node: 'disk', variable: 'lit', clips: ['sit', 'wave'] });
    const result = await compile();
    assert.deepEqual(
        result.channels.map((c) => c.node),
        ['other/pointer']
    );
    assert.equal(result.mixers.disk[1][0].keys[1][1], 3);
    const wave = inspectUsage(p, { collection: 'clips', id: 'wave' });
    assert.deepEqual(
        wave.items.map((i) => i.path),
        ['disk/pointer']
    );
    assert.equal(wave.authored.items[0].field, 'story.clips');
    assert.equal(wave.authored.items[0].index, 1);
    const sit = inspectUsage(p, { collection: 'clips', id: 'sit' });
    assert.deepEqual(
        sit.items.map((i) => i.path),
        ['disk/pointer', 'other/pointer']
    );
    assert.equal(sit.authored.total, 2);
    s.story.bindings.pop();
    const original = await compile();
    assert.equal(original.channels.length, 2);
    assert.equal(original.mixers, undefined);
    s.story.bindings.push({ node: 'disk', variable: 'angle', clips: ['wave'] });
    await assert.rejects(compile(), /index the clip list/);
});

test(
    'Godot plays the same game with touch, keyboard, mouse, checkpoints and recorded choices',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-story-'));
        try {
            for (const name of playerFiles)
                copyFileSync(new URL('../godot/' + name, import.meta.url), join(dir, name));
            copyFileSync(new URL('story-player.gd', import.meta.url), join(dir, 'story-player.gd'));
            writeFileSync(
                join(dir, 'signal.json'),
                JSON.stringify(packProject(await compileProject(signal())))
            );
            const result = spawnSync(
                process.env.GODOT,
                ['--headless', '--path', dir, '--script', 'res://story-player.gd'],
                { encoding: 'utf8', env: { ...process.env, HOME: dir }, timeout: 18000 }
            );
            const log = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, log.slice(0, 2000) + log.slice(-450));
            assert.match(log, /story checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
