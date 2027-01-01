import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { playerFiles, stagePlayer } from '../scripts/player.mjs';
import { compileProject, emptyProject, packProject } from '../src/index.ts';

test('player manifest includes all trusted runtime files and their preloads', () => {
    const source = new URL('../godot/', import.meta.url);
    const files = readdirSync(source).filter(
        (name) =>
            (/\.(?:gd|tscn|godot|otf)$/.test(name) && !name.startsWith('.')) ||
            name === 'Cormorant-OFL.md'
    );
    assert.deepEqual([...playerFiles].sort(), files.sort());
    for (const name of files) {
        if (name.endsWith('.otf')) continue;
        const text = readFileSync(new URL(name, source), 'utf8');
        for (const [, dependency] of text.matchAll(/res:\/\/([\w./-]+\.(?:gd|tscn|otf))\b/g)) {
            assert.ok(playerFiles.includes(dependency), name + ' missing ' + dependency);
        }
    }
});

test(
    'standalone launcher stages a complete playable project with a named take',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'standalone-player-test-'));
        try {
            const p = emptyProject();
            p.meshes.cube = { kind: 'box', size: [1, 1, 1] };
            p.scenes.main.nodes.test = { mesh: 'cube' };
            p.takes = { sample: { scene: 'main', sequence: [{ steps: 2 }] } };
            const data = packProject(await compileProject(p));
            stagePlayer(dir, data, 'sample');
            assert.deepEqual(readdirSync(dir).sort(), [...playerFiles, 'project.json'].sort());
            const run = spawnSync(
                process.env.GODOT,
                [
                    '--path',
                    dir,
                    '--headless',
                    '--quit-after',
                    '6',
                    '--log-file',
                    join(dir, 'native.log'),
                ],
                { timeout: 30000, encoding: 'utf8' }
            );
            const output = run.stdout + '\n' + run.stderr;
            assert.equal(run.status, 0, output);
            assert.doesNotMatch(output, /SCRIPT ERROR|ERROR:|failed to load/i);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
