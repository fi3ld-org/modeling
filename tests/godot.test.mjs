import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileProject, packProject, emptyProject } from '../src/index.ts';

test(
    'Godot plays the actual mesh buffers, physics, clips, controller and transitions',
    { skip: !process.env.GODOT },
    async () => {
        const p = emptyProject();
        p.meshes.ring = { kind: 'torus', radius: 1, tube: 0.14 };
        p.meshes.plate = { kind: 'box', size: [12, 1, 12] };
        p.meshes.ball = { kind: 'sphere', radius: 0.5 };
        p.materials.gold = { color: '#d8a456', metallic: 0.6, texture: 'stone' };
        p.textures.stone = { kind: 'marble', colors: ['#ffd880', '#915432'] };
        p.models.spinner = {
            nodes: { rotor: { mesh: 'ring', material: 'gold' } },
            clips: ['roll'],
        };
        p.clips.roll = {
            duration: 3,
            loop: true,
            tracks: [
                {
                    node: 'rotor',
                    property: 'rotation',
                    keys: [
                        [0, 0, 0, 0],
                        [3, 2, 0, 0],
                    ],
                    interpolation: 'cubic',
                },
            ],
        };
        p.scenes.main.nodes = {
            ground: {
                mesh: 'plate',
                position: [0, -0.5, 0],
                body: { kind: 'static', shape: 'box' },
            },
            first: { model: 'spinner', position: [-2, 2, 0] },
            ball: { mesh: 'ball', position: [0, 4, 0], body: { kind: 'rigid', shape: 'sphere' } },
            anchors: { mesh: 'ball', repeat: { kind: 'radial', count: 10, radius: 5 } },
        };
        const camera = p.scenes.main.camera;
        p.scenes.test = {
            camera,
            nodes: { second: { model: 'spinner' }, target: { position: [0, 0, -2] } },
            game: { mode: 'walk', player: 'second', speed: 3, floor: 0, cameraRelative: false },
            cues: { goal: { near: 'target', radius: 0.2, finish: true } },
        };
        p.scenes.intro = { camera, nodes: {}, cues: { next: { at: 0.2, next: 'test' } } };
        const dir = mkdtempSync(join(tmpdir(), 'modeling-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (f) => !f.endsWith('.godot') || f.endsWith('project.godot'),
            });
            cpSync(new URL('check.gd', import.meta.url), join(dir, 'check.gd'));
            writeFileSync(
                join(dir, 'project.json'),
                JSON.stringify(packProject(await compileProject(p)))
            );
            const r = spawnSync(
                process.env.GODOT,
                ['--headless', '--path', dir, '--fixed-fps', '60', '--script', 'res://check.gd'],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 20000,
                    maxBuffer: 1600000,
                }
            );
            const log = r.stdout + '\n' + r.stderr;
            assert.equal(r.status, 0, log.slice(-1800));
            assert.match(log, /modeling checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
