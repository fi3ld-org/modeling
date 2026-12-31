import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packProject, takeSummaries } from '../src/index.ts';
import { stagePlayer } from './player.mjs';

export function traceTake(project, take, every = 1, nodes = []) {
    const target = takeSummaries(project.takes ?? {}).find((entry) => entry.id === take);
    if (!target) throw new Error('Choose a saved take');
    if (!Number.isInteger(every) || every < 1 || every > 1800)
        throw new Error('--every expects 1 to 1800 whole physics ticks');
    if (
        !Array.isArray(nodes) ||
        nodes.length > 8 ||
        new Set(nodes).size !== nodes.length ||
        !nodes.every((path) =>
            Object.values(project.scenes).some((scene) =>
                scene.nodes.some((part) => part.id === path)
            )
        )
    )
        throw new Error('--track expects up to eight distinct part paths present in the project');
    const sizeBound = 240 + nodes.reduce((bytes, name) => bytes + name.length + 96, 0);
    if (Math.ceil(target.steps / every) * sizeBound > 24_000_000)
        throw new Error('Increase --every or track fewer paths');
    const dir = mkdtempSync(join(tmpdir(), 'modeling-trace-'));
    try {
        stagePlayer(dir, packProject(project), take);
        copyFileSync(new URL('./trace.gd', import.meta.url), join(dir, 'trace.gd'));
        writeFileSync(join(dir, 'trace-options.json'), JSON.stringify({ every, nodes }), {
            flag: 'wx',
        });
        const run = spawnSync(
            process.env.GODOT || 'godot',
            [
                '--headless',
                '--path',
                dir,
                '--fixed-fps',
                '60',
                '--quit-after',
                String(target.steps + 120),
                '--log-file',
                join(dir, 'trace.log'),
                '--script',
                'res://trace.gd',
            ],
            { encoding: 'utf8', timeout: 180_000 }
        );
        if (run.error) throw run.error;
        const logs = run.stdout + '\n' + run.stderr;
        if (run.status !== 0 || /SCRIPT ERROR|ERROR:|failed to load/i.test(logs))
            throw new Error('Godot trace failed. ' + logs.slice(-800));
        const result = JSON.parse(readFileSync(join(dir, 'trace-result.json'), 'utf8'));
        const { ticks, samples } = result;
        if (
            result.take !== take ||
            ticks !== target.steps ||
            result.every !== every ||
            !Array.isArray(samples) ||
            samples.length !== Math.ceil(ticks / every) ||
            samples.some((sample, i) => sample.tick !== Math.min((i + 1) * every, ticks))
        )
            throw new Error('Incomplete take trace');
        return result;
    } finally {
        rmSync(dir, { recursive: true });
    }
}
