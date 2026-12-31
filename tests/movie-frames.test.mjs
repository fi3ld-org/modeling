import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stagePlayer } from '../scripts/player.mjs';

test(
    'movie jobs keep independent, lossless PNGs and join all pending writes after failure',
    { skip: !process.env.GODOT },
    (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-frames-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        stagePlayer(dir, {});
        copyFileSync(new URL('../scripts/movie.gd', import.meta.url), join(dir, 'movie.gd'));
        copyFileSync(new URL('./movie-frames.gd', import.meta.url), join(dir, 'check.gd'));
        const r = spawnSync(
            process.env.GODOT,
            ['--headless', '--path', dir, '--script', 'res://check.gd'],
            { encoding: 'utf8', timeout: 30000 }
        );
        if (r.error) throw r.error;
        const out = r.stdout + '\n' + r.stderr;
        assert.equal(r.status, 0, out);
        assert.doesNotMatch(out, /SCRIPT ERROR|ERROR:|failed to load/i);
        assert.match(out, /MOVIE PNG VERIFIED/);
    }
);
