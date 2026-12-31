import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyProject, compileProject } from '../src/index.ts';
import { traceTake } from '../scripts/trace.mjs';

function fixture() {
    const p = emptyProject();
    p.meshes.sail = { kind: 'box', size: [1, 1, 1] };
    p.scenes.main.cues = { shift: { at: 0.05, next: 'bay' } };
    p.scenes.main.nodes.marker = { position: [0, 1.5, 0] };
    p.scenes.bay = {
        camera: p.scenes.main.camera,
        nodes: { boat: { mesh: 'sail' } },
        game: { mode: 'fly', player: 'boat', speed: 2 },
        cues: { home: { at: 0.22, finish: true } },
    };
    p.takes = {
        test: {
            scene: 'main',
            sequence: [
                { steps: 8, forward: 1 },
                { steps: 13, right: 1 },
            ],
        },
    };
    return p;
}
test('trace rejects malformed requests before launching a player', async () => {
    const p = await compileProject(fixture());
    for (const n of [0, 1.2, Infinity, 1801])
        assert.throws(() => traceTake(p, 'test', n), /whole physics ticks/);
    for (const paths of [
        ['boat', 'boat'],
        ['0'],
        ['*'],
        ['boat.port'],
        ['unknown'],
        ['marker/'],
        ['boat@3'],
        Array.from({ length: 9 }, (_, i) => 'p' + i),
    ])
        assert.throws(() => traceTake(p, 'test', 1, paths), /part paths/);
    assert.throws(() => traceTake(p, 'missing'), /saved take/);
});
test(
    'headless trace samples the saved controls at fixed intervals including the final step',
    { skip: !process.env.GODOT },
    async () => {
        const source = fixture();
        const p = await compileProject(source);
        const all = traceTake(p, 'test', 1, ['boat', 'marker']);
        assert.equal(all.ticks, 21);
        assert.equal(all.completed, true);
        assert.deepEqual(all.history, ['main', 'bay']);
        assert.equal(all.samples.length, 21);
        assert.deepEqual(all.samples[0].positions, { marker: [0, 1.5, 0] });
        const last = all.samples.at(-1);
        assert.deepEqual(last.positions, { boat: last.player });
        assert.ok(last.player.some((x) => Math.abs(x) > 1e-4));
        const tmp = mkdtempSync(join(tmpdir(), 'modeling-standalone-trace-'));
        try {
            const file = join(tmp, 'test.simulation');
            writeFileSync(file, JSON.stringify(source), { flag: 'wx' });
            const run = spawnSync(
                process.execPath,
                [
                    fileURLToPath(new URL('../scripts/scene.mjs', import.meta.url)),
                    file,
                    '--trace',
                    '--take',
                    'test',
                    '--every',
                    '4',
                    '--track',
                    'boat',
                    '--track',
                    'marker',
                ],
                { encoding: 'utf8', timeout: 45000 }
            );
            assert.equal(run.status, 0, run.stderr);
            const result = JSON.parse(run.stdout);
            assert.equal(result.every, 4);
            assert.deepEqual(
                result.samples,
                all.samples.filter((s) => s.tick % 4 === 0 || s.tick === 21)
            );
        } finally {
            rmSync(tmp, { recursive: true });
        }
    }
);
