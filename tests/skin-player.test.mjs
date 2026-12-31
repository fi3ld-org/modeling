import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject, emptyProject, packProject } from '../src/index.ts';

function fixture() {
    const p = emptyProject();
    const corners = [
        [-0.6, -0.4, 0],
        [0.6, -0.4, 0],
        [0.6, 0.4, 0],
        [-0.6, 0.4, 0],
    ];
    p.meshes.panel = { kind: 'mesh', positions: corners.flat(), indices: [0, 1, 2, 0, 2, 3] };
    p.skins = {
        panel: {
            bones: corners.map((start) => ({ start, radius: 1 })),
            paint: [
                { vertices: [0], weights: [[0, 1]] },
                { vertices: [1], weights: [[1, 1]] },
                { vertices: [2], weights: [[2, 1]] },
                {
                    vertices: [3],
                    weights: [
                        [0, 1],
                        [1, 1],
                        [2, 1],
                        [3, 1],
                    ],
                },
            ],
        },
    };
    p.meshes.mini = {
        ...p.meshes.panel,
        positions: p.meshes.panel.positions.map((v) => v * 0.001),
    };
    p.skins.mini = {
        bones: [
            { start: [0, 0, 0], radius: 1 },
            { start: [0, 0, 0], radius: 1 },
        ],
    };
    const translate = (node, corner, end) => ({
        node,
        property: 'position',
        keys: [
            [0, ...corners[corner]],
            [1, ...end],
        ],
    });
    p.clips.bend = {
        duration: 1,
        tracks: [translate('c', 2, [0.8, 0.6, 0.3]), translate('d', 3, [-1, 0.4, 0])],
    };
    p.models.flag = {
        clips: ['bend'],
        nodes: {
            panel: { mesh: 'panel', joints: ['carrier', 'b', 'c', 'd'] },
            carrier: {
                motion: [
                    {
                        property: 'position',
                        wave: 'sin',
                        period: 4,
                        amount: [0, 1.8, 0],
                        phase: Math.PI,
                    },
                ],
            },
            b: { parent: 'carrier', position: corners[1] },
            c: { parent: 'carrier', position: corners[2] },
            d: { parent: 'carrier', position: corners[3] },
        },
    };
    const camera = { position: [0, 0, 8], target: [0, 0, 0], orthographic: 6 };
    p.scenes.main = {
        camera,
        nodes: {
            flags: {
                model: 'flag',
                position: [-1.6, 0, 0],
                repeat: { kind: 'line', step: [3.2, 0, 0], count: 2 },
            },
            fixed: { mesh: 'panel' },
            another: { mesh: 'panel', position: [3.1, 0, 0] },
            shade: { mesh: 'panel', hidden: true, position: [-1.6, 1.8, 0.65] },
        },
    };
    p.scenes.follow = {
        camera,
        nodes: {
            frame: { position: [0.5, 0.3, -1], rotation: [-0.1, 0.3, 0.2], scale: [1.2, 1.2, 1.2] },
            panel: {
                parent: 'frame',
                mesh: 'panel',
                joints: ['shoulder', 'elbow', 'hand', 'marker'],
                position: [0.25, 0, 0.4],
                rotation: [0, 0.3, 0],
                scale: [1.25, 1.25, 1.25],
            },
            shoulder: {
                parent: 'frame',
                ik: { joint: 'elbow', tip: 'hand', target: 'goal', pole: 'guide' },
            },
            elbow: { parent: 'shoulder', position: [1, 0, 0] },
            hand: { parent: 'elbow', position: [0, 1, 0] },
            marker: { parent: 'hand', position: [0, 0.2, 0] },
            goal: { parent: 'frame', position: [1, 1, 0] },
            guide: { parent: 'frame', position: [1, 0, 0] },
        },
    };
    p.scenes.mini = {
        camera,
        nodes: {
            panel: { mesh: 'mini', joints: ['root', 'leaf'], scale: [1000, 1000, 1000] },
            root: { parent: 'panel' },
            spacer: { parent: 'root', position: [0.0002, 0, 0] },
            leaf: { parent: 'spacer' },
        },
    };
    return p;
}

test('A weighted surface can be used both rigidly and in independently moving nested models', async () => {
    const pack = packProject(await compileProject(fixture()));
    assert.ok(pack.meshes.panel.skin);
    for (const key of ['bones', 'weights'])
        assert.equal(Buffer.from(pack.meshes.panel.skin[key], 'base64').length, 4 * 4 * 4);
    const parts = pack.scenes.main.nodes;
    for (const i of [0, 1]) {
        const prefix = 'flags@' + i + '/';
        assert.deepEqual(
            parts.find((n) => n.id === prefix + 'panel').joints,
            ['carrier', 'b', 'c', 'd'].map((name) => prefix + name)
        );
    }
    assert.equal(parts.find((n) => n.id === 'fixed').joints, undefined);
});

test(
    'Godot follows four influences with posed bounds, masks and editable CCW triangle hits',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-skin-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (file) => !file.endsWith('.godot') || file.endsWith('project.godot'),
            });
            cpSync(new URL('skin-player.gd', import.meta.url), join(dir, 'skin-player.gd'));
            const packed = packProject(await compileProject(fixture()));
            writeFileSync(join(dir, 'skin.json'), JSON.stringify(packed));
            const result = spawnSync(
                process.env.GODOT,
                [
                    '--headless',
                    '--path',
                    dir,
                    '--fixed-fps',
                    '60',
                    '--script',
                    'res://skin-player.gd',
                ],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 12000,
                    maxBuffer: 1600000,
                }
            );
            const log = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, log.slice(0, 1600) + log.slice(-450));
            assert.match(log, /skin player checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
