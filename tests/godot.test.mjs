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
        p.scenes.flight = {
            camera,
            nodes: { glider: { mesh: 'ring' } },
            game: { player: 'glider', mode: 'fly', speed: 6, floor: 0, ceiling: 2 },
        };
        p.meshes.ocean = { kind: 'plane', size: [45, 45], segments: 72, rings: 72 };
        p.materials.water = {
            color: '#18aaaf',
            water: {
                depth: '#126685',
                foam: '#fbffff',
                speed: 1.2,
                frequency: 0.6,
                amplitude: 0.7,
            },
        };
        p.scenes.sailing = {
            camera,
            nodes: {
                waves: { mesh: 'ocean', material: 'water' },
                boat: { mesh: 'ring' },
                wheel: {
                    mesh: 'ring',
                    motion: [{ wave: 'spin', property: 'rotation', amount: [1, 0, 0], period: 1 }],
                },
            },
            game: { player: 'boat', mode: 'sail', speed: 3, water: 'waves' },
            cues: {
                key: { key: 'action', activate: ['wheel'] },
                done: { after: ['key'], delay: 0.25, finish: true },
            },
        };
        p.scenes.aim = {
            camera: { position: [0, 0, 4], target: [0, 0, 0] },
            nodes: {
                markers: {
                    mesh: 'plate',
                    scale: [0.05, 0.5, 0.05],
                    position: [-1, 0, 0.5],
                    repeat: { kind: 'line', count: 3, step: [1, 0, 0] },
                },
                hidden: { mesh: 'plate', hidden: true, position: [0, 0, 2], scale: [0.1, 1, 0.1] },
                behind: { mesh: 'ball', position: [0, 0, -1] },
            },
        };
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
            assert.equal(r.status, 0, log.slice(0, 1300) + log.slice(-650));
            assert.match(log, /modeling checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
