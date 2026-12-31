import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ProjectCompiler, emptyProject, packProject } from '../src/index.ts';
import { stagePlayer } from '../scripts/player.mjs';

const quad = (height = 0, slope = 0) => ({
    kind: 'mesh',
    positions: [
        [-0.6, -0.4],
        [0.6, -0.4],
        [0.6, 0.4],
        [-0.6, 0.4],
    ].flatMap(([x, y]) => [x, y + height, slope * x]),
    indices: [0, 1, 2, 0, 2, 3],
    uvs: height === 0 ? [0, 1, 1, 1, 1, 0, 0, 0] : [1, 1, 0, 1, 0, 0, 1, 0],
});
function fixture() {
    const p = emptyProject();
    p.meshes.panel = quad();
    p.meshes.up = quad(2, 0.5);
    p.meshes.down = quad(-1.6, -0.25);
    for (let i = 1; i <= 6; i++) p.meshes['key' + i] = quad(0.1 * i, 0.05 * i);
    p.meshes.rigid = quad(1);
    p.skins = {
        panel: {
            bones: [
                { start: [0, 0, 0], radius: 1 },
                { start: [0, 1, 0], radius: 1 },
            ],
            paint: [
                { vertices: [0, 1], weights: [[0, 1]] },
                { vertices: [2], weights: [[1, 1]] },
                {
                    vertices: [3],
                    weights: [
                        [0, 1],
                        [1, 2],
                    ],
                },
            ],
        },
    };
    p.materials.gold = { color: '#d9b866' };
    const targets = ['up', 'down'];
    const panel = { mesh: 'panel', material: 'gold' };
    const part = { ...panel, morph: { targets } };
    const camera = { position: [0, 0, 8], target: [0, 0, 0], orthographic: 9 };
    p.clips.bend = {
        duration: 2,
        tracks: [
            {
                node: 'middle',
                property: 'weights',
                keys: [
                    [0, 0, 0],
                    [1, 1, 0],
                    [2, 0, 1],
                ],
            },
            {
                node: 'right',
                property: 'weights',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 0],
                    [1, 1, 0],
                    [2, 0, 1],
                ],
            },
            {
                node: 'base',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [1, 0, 0, Math.PI / 2],
                ],
            },
            {
                node: 'tip',
                property: 'position',
                keys: [
                    [0, 0, 1, 0],
                    [1, 0.3, 1, 0],
                ],
            },
        ],
    };
    p.scenes.main = {
        camera,
        clips: ['bend'],
        nodes: {
            left: { ...panel, position: [-3, 0, 0], morph: { targets, weights: [0.25, 0.5] } },
            middle: part,
            right: { ...part, position: [4, 0, 0], joints: ['base', 'tip'] },
            base: { parent: 'right' },
            tip: { parent: 'base', position: [0, 1, 0] },
            fixed: { ...panel, position: [0, 3.8, 0] },
            other: { ...panel, position: [2, 3.8, 0] },
            zero: { ...part, position: [-5, 0, 0] },
        },
    };
    p.clips.gate = {
        duration: 1,
        loop: true,
        tracks: [
            {
                node: 'flag',
                property: 'weights',
                interpolation: 'step',
                keys: [
                    [0, 0, 0],
                    [0.5, 0, 1],
                ],
            },
        ],
    };
    p.models.pole = { nodes: { flag: part }, clips: ['gate'] };
    p.scenes.poles = {
        camera,
        nodes: {
            poles: {
                model: 'pole',
                position: [-1, 0, 0],
                repeat: { kind: 'line', count: 2, step: [2, 0, 0] },
            },
        },
    };
    p.clips.eight = {
        duration: 1,
        tracks: [{ node: 'sail', property: 'weights', keys: [[0, 0, 0, 0, 0, 0, 0, 0, 1]] }],
    };
    p.scenes.wide = {
        camera,
        nodes: {
            sail: {
                ...panel,
                morph: {
                    targets: [...targets, ...Array.from({ length: 6 }, (_, i) => 'key' + (i + 1))],
                },
            },
        },
        clips: ['eight'],
    };
    return p;
}

test(
    'Godot blends authored targets before skinning, with persistent UVs and exact posed picks',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-shapes-'));
        try {
            const p = fixture();
            const compiler = new ProjectCompiler();
            const first = await compiler.compile(p);
            stagePlayer(dir, packProject(first));
            const edit = structuredClone(p);
            edit.meshes.up = quad(2.5, 0.75);
            const next = await compiler.compile(edit);
            const delta = packProject(next, first);
            assert.equal(delta.meshes.panel, null);
            assert.equal(delta.scenes.main.nodes, null);
            writeFileSync(join(dir, 'edit.json'), JSON.stringify(delta));
            const extra = structuredClone(edit);
            extra.scenes.main.nodes.middle = {
                ...extra.scenes.main.nodes.middle,
                morph: { targets: ['up', 'rigid'] },
            };
            const changed = packProject(await compiler.compile(extra), next);
            assert.equal(changed.meshes.rigid, null);
            writeFileSync(join(dir, 'targets.json'), JSON.stringify(changed));
            copyFileSync(new URL('./shapes-player.gd', import.meta.url), join(dir, 'check.gd'));
            const r = spawnSync(
                process.env.GODOT,
                ['--headless', '--path', dir, '--fixed-fps', '60', '--script', 'res://check.gd'],
                {
                    encoding: 'utf8',
                    timeout: 12000,
                    env: { ...process.env, HOME: dir },
                }
            );
            const log = r.stdout + '\n' + r.stderr;
            assert.equal(r.status, 0, log.slice(0, 2000) + log.slice(-500));
            assert.doesNotMatch(log, /SCRIPT ERROR|ERROR:|CHECK FAILED/);
            assert.match(log, /shape player checks passed/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
