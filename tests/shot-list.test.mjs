import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject, emptyProject, packProject } from '../src/index.ts';
import { stagePlayer } from '../scripts/player.mjs';

function fixture() {
    const p = emptyProject();
    p.meshes.block = { kind: 'box', size: [1, 1, 1] };
    p.meshes.paper = {
        kind: 'mesh',
        positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
        indices: [0, 1, 2, 0, 2, 3],
    };
    p.materials.gold = { color: '#d9b866' };
    p.skins = {
        paper: {
            bones: [
                { start: [0, -1, 0], radius: 1 },
                { start: [0, 1, 0], radius: 1 },
            ],
            paint: [
                { vertices: [0, 1], weights: [[0, 1]] },
                { vertices: [2, 3], weights: [[1, 1]] },
            ],
        },
    };
    p.scenes.main = {
        camera: { position: [0, 0, 7], target: [0, 0, 0] },
        nodes: {
            box: { mesh: 'block', material: 'gold' },
            hidden: { mesh: 'block', material: 'gold', position: [0, 0, 3], hidden: true },
            group: { position: [2, 0, 0] },
            row: {
                parent: 'group',
                mesh: 'block',
                material: 'gold',
                repeat: { kind: 'line', count: 3, step: [1, 0, 0] },
            },
            empty: {},
        },
    };
    p.clips.sweep = {
        duration: 2,
        tracks: [
            {
                node: 'upper',
                property: 'position',
                keys: [
                    [0, 0, 1, 0],
                    [1, 0, 3, 0],
                ],
            },
            {
                node: 'camera',
                property: 'position',
                keys: [
                    [0, 0, 0, 8],
                    [1, 0, 0, 10],
                ],
            },
        ],
    };
    p.scenes.sheet = {
        camera: { position: [0, 0, 8], target: [0, 0, 0], orthographic: 6 },
        nodes: {
            page: { mesh: 'paper', material: 'gold', joints: ['lower', 'upper'] },
            lower: {},
            upper: { parent: 'lower', position: [0, 1, 0] },
        },
        clips: ['sweep'],
    };
    p.takes = { preview: { scene: 'main', sequence: [{ steps: 60 }] } };
    return p;
}

test(
    'scene shot lists preserve pose data, picks, passes and the final authored view',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-shots-'));
        try {
            stagePlayer(dir, packProject(await compileProject(fixture())));
            copyFileSync(new URL('./shot-list.gd', import.meta.url), join(dir, 'check.gd'));
            const r = spawnSync(
                process.env.GODOT,
                ['--headless', '--path', dir, '--max-fps', '60', '--script', 'res://check.gd'],
                { timeout: 15000, encoding: 'utf8', env: { ...process.env, HOME: dir } }
            );
            const log = r.stdout + '\n' + r.stderr;
            assert.equal(r.status, 0, log);
            assert.doesNotMatch(log, /SCRIPT ERROR|ERROR:|CHECK FAILED/);
            assert.match(log, /shot list checks passed/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
