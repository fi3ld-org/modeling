import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject, emptyProject, packProject } from '../src/index.ts';

function fixture() {
    const p = emptyProject();
    p.meshes.platform = { kind: 'box', size: [8, 0.4, 4] };
    p.meshes.player = { kind: 'sphere', radius: 0.25 };
    p.clips.ride = {
        duration: 2,
        tracks: [
            {
                node: 'platform',
                property: 'position',
                keys: [
                    [0, 0, -0.2, 0],
                    [2, 4, -0.2, 0],
                ],
            },
        ],
    };
    p.scenes.main = {
        camera: { position: [0, 3, 7], target: [0, 0, 0] },
        nodes: {
            hero: { mesh: 'player', position: [0, 0.04, 0] },
            platform: {
                mesh: 'platform',
                position: [0, -0.2, 0],
                body: { kind: 'moving', shape: 'box' },
            },
        },
        clips: ['ride'],
        game: { mode: 'walk', player: 'hero', speed: 3, cameraRelative: false },
    };
    p.scenes.arc = structuredClone(p.scenes.main);
    p.scenes.arc.nodes.hero.position[2] = 0.7;
    p.scenes.arc.nodes.platform.motion = [
        { property: 'rotation', wave: 'sin', period: 2.6, amount: [0, 0.7, 0] },
    ];
    p.scenes.arc.clips = ['swing'];
    p.clips.swing = {
        duration: 2,
        tracks: [
            {
                node: 'platform',
                property: 'position',
                keys: [
                    [0, 0, -0.2, 0],
                    [0.8, 1.3, -0.2, 0],
                    [2, -1, -0.2, 0],
                ],
                interpolation: 'smooth',
            },
        ],
    };
    const game = { mode: 'fly', player: 'hero', speed: 2 };
    const hero = { mesh: 'player', position: [0, 2, 0] };
    p.scenes.launch = {
        camera: p.scenes.main.camera,
        game,
        nodes: { hero },
        cues: { change: { key: 'action', next: 'arrival' } },
    };
    p.scenes.arrival = {
        camera: { position: [0, 4, 10], target: [0, 1, 0] },
        game,
        nodes: { hero, beacon: { mesh: 'player', position: [-2, 0, 0], hidden: true } },
        cues: {
            jumped: { key: 'jump', show: ['beacon'] },
            activated: { key: 'action', toggle: ['beacon'], repeat: true },
        },
    };
    p.takes = {
        ride: { scene: 'main', sequence: [{ steps: 34 }, { steps: 32, jump: true }] },
        flight: {
            scene: 'launch',
            sequence: [
                { steps: 3, forward: 1 },
                { steps: 2, action: true, right: 1 },
                { steps: 10, jump: true, lift: 1 },
                { steps: 40, forward: 1, right: 0.2 },
            ],
        },
        idle: { scene: 'arrival', sequence: [{ steps: 60 }] },
        long: { scene: 'arrival', sequence: Array.from({ length: 24 }, () => ({ steps: 600 })) },
        many: { scene: 'arrival', sequence: Array.from({ length: 512 }, () => ({ steps: 1 })) },
    };
    p.meshes.wall = { kind: 'box', size: [4, 4, 0.2] };
    const walker = { player: 'hero', mode: 'walk', speed: 2, floor: 0 };
    p.scenes.walk = {
        camera: {
            position: [0, 1.4, 0],
            target: [0, 1.4, -1],
            follow: 'hero',
            control: 'look',
            near: 0.02,
        },
        game: walker,
        nodes: { hero: { mesh: 'player' } },
    };
    p.scenes.boom = {
        camera: {
            position: [0, 1, 4],
            target: [0, 1, 0],
            follow: 'hero',
            obstacleRadius: 0.2,
        },
        game: walker,
        nodes: {
            hero: { mesh: 'player' },
            wall: { mesh: 'wall', body: { kind: 'static', shape: 'box' }, position: [0, 1, 2] },
        },
    };
    p.scenes.gallery = { camera: p.scenes.main.camera, nodes: { globe: hero } };
    p.takes.turnRight = {
        scene: 'walk',
        sequence: [
            { steps: 60, lookX: 1 },
            { steps: 30, forward: 1 },
        ],
    };
    return p;
}

async function run(script, bootTake) {
    const dir = mkdtempSync(join(tmpdir(), 'modeling-take-'));
    try {
        cpSync(new URL('../godot', import.meta.url), dir, {
            recursive: true,
            filter: (file) => !file.endsWith('.godot') || file.endsWith('project.godot'),
        });
        cpSync(new URL(script, import.meta.url), join(dir, script));
        const pack = packProject(await compileProject(fixture()));
        writeFileSync(join(dir, 'take.json'), JSON.stringify(pack));
        if (bootTake)
            writeFileSync(join(dir, 'project.json'), JSON.stringify({ ...pack, bootTake }));
        const result = spawnSync(
            process.env.GODOT,
            ['--headless', '--path', dir, '--max-fps', '45', '--script', 'res://' + script],
            {
                env: { ...process.env, HOME: dir },
                encoding: 'utf8',
                timeout: 20000,
                maxBuffer: 1600000,
            }
        );
        const log = result.stdout + '\n' + result.stderr;
        assert.equal(result.status, 0, log.slice(0, 2000) + log.slice(-450));
        assert.match(log, /checks passed/);
        assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test(
    'games keep their shot, avoid walls and replay turns while models still orbit',
    { skip: !process.env.GODOT },
    () => run('view-input.gd')
);

test(
    'waiting between steps keeps the exact moving platform trajectory through a jump',
    { skip: !process.env.GODOT },
    () => run('take-platform.gd')
);

test(
    'named inputs play at 60 Hz and survive sampling, resume, takeover and malformed commands',
    { skip: !process.env.GODOT },
    () => run('take-check.gd', 'flight')
);
