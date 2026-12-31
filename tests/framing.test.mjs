import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileProject, emptyProject, packProject } from '../src/index.ts';
import { stagePlayer } from '../scripts/player.mjs';

function fixture() {
    const p = emptyProject();
    p.meshes.block = { kind: 'box', size: [0.6, 0.4, 0.7] };
    const mesh = 'block';
    p.scenes.main.nodes = {
        pivot: { position: [1.3, 1.8, -1.1], rotation: [-0.21, 0.13, -0.5] },
        heel: { mesh, parent: 'pivot', position: [-1.6, 0, 0] },
        row: { mesh, parent: 'pivot', repeat: { kind: 'line', step: [0.8, 0.1, 0.2], count: 5 } },
        outside: { mesh, parent: 'pivot', hidden: true, position: [23, 0, 0] },
        gem: { mesh, position: [-2.7, 0, 0], scale: [0.012, 0.012, 0.012] },
        tower: { mesh, position: [12, 0, 0], scale: [1, 6, 1] },
        empty: {},
    };
    return p;
}

test(
    'Godot fits visible geometry across angles and restores both camera types',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-fit-'));
        try {
            stagePlayer(dir, packProject(await compileProject(fixture())));
            copyFileSync(new URL('./framing-check.gd', import.meta.url), join(dir, 'check.gd'));
            const r = spawnSync(
                process.env.GODOT,
                [
                    '--path',
                    dir,
                    '--headless',
                    '--log-file',
                    join(dir, 'test.log'),
                    '--script',
                    'res://check.gd',
                ],
                { timeout: 30000, encoding: 'utf8' }
            );
            const log = r.stdout + '\n' + r.stderr;
            assert.equal(r.status, 0, log);
            assert.doesNotMatch(log, /SCRIPT ERROR|ERROR:|failed to load/i);
            assert.match(log, /framing checks passed/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
