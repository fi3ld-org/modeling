import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject, emptyProject, packProject } from '../src/index.ts';

async function fixture() {
    const p = emptyProject();
    p.meshes.plate = { kind: 'box', size: [18, 1, 18] };
    p.meshes.sphere = { kind: 'sphere', radius: 0.3 };
    p.materials.gold = { color: '#e4b458' };
    const camera = { position: [0, 3, 8], target: [0, 1, 0] };
    const game = { mode: 'fly', player: 'hero', speed: 2 };
    const nodes = {
        floor: {
            mesh: 'plate',
            position: [0, -0.5, 0],
            body: { kind: 'static', shape: 'box', bounce: 0.4 },
        },
        ball: {
            mesh: 'sphere',
            position: [-2, 1.55, 0],
            body: { kind: 'rigid', shape: 'sphere', velocity: [0.3, 0, 0], bounce: 0.6 },
        },
        hero: { mesh: 'sphere', material: 'gold', position: [0, 2, 0] },
        flag: { mesh: 'sphere', position: [2, 2, 0], hidden: true },
    };
    p.scenes.main = {
        camera,
        game,
        nodes,
        cues: { show: { key: 'action', toggle: ['flag'], repeat: true } },
    };
    p.scenes.launch = { camera, game, nodes, cues: { change: { key: 'action', next: 'arrival' } } };
    p.scenes.arrival = {
        camera: { position: [0, 4, 10], target: [0, 1, 0] },
        nodes: { hero: nodes.hero, beacon: { mesh: 'sphere', position: [-2, 0, 0], hidden: true } },
        game,
        cues: { signal: { key: 'jump', show: ['beacon'] } },
    };
    return packProject(await compileProject(p));
}

test(
    'sampled replays preserve physics, controls, scene changes and the final snapshot',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-replay-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (file) => !file.endsWith('.godot') || file.endsWith('project.godot'),
            });
            cpSync(new URL('replay-check.gd', import.meta.url), join(dir, 'replay-check.gd'));
            writeFileSync(join(dir, 'replay.json'), JSON.stringify(await fixture()));
            // --fixed-fps bypasses the engine's per-frame substep limit. Limit
            // the display rate instead to force several physics ticks per draw.
            const result = spawnSync(
                process.env.GODOT,
                [
                    '--headless',
                    '--path',
                    dir,
                    '--max-fps',
                    '45',
                    '--script',
                    'res://replay-check.gd',
                ],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 20000,
                    maxBuffer: 1600000,
                }
            );
            const log = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, log.slice(0, 2000) + log.slice(-450));
            assert.match(log, /replay checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
