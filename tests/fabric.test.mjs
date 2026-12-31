import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_FABRIC_VERTICES, validateFabric } from '../src/fabric.ts';
import { compileProject } from '../src/compile.ts';
import { packProject } from '../src/pack.ts';
import { emptyProject } from '../src/project.ts';

const panel = { kind: 'plane', size: [2, 2], segments: 8 };
const drape = {
    kind: 'nurbs',
    columns: 3,
    rows: 2,
    positions: [-1, 0, 1, 0, 0.8, 1, 1, 0, 1, -1, 0, -1, 0, 0.8, -1, 1, 0, -1],
    segments: [6, 8],
};

test('fabric binds rendered grid vertices and accepts pinned planes and curved surfaces', () => {
    const project = { meshes: { panel, drape } };
    const fabric = {
        pins: [0, 1, 2, 3, 4, 5, 6],
        wind: [-5, 0, 2],
        gust: 0.6,
        damping: 0.25,
        bend: 0.5,
        spheres: [{ center: [0, -0.65, 0.25], radius: 0.56 }],
    };
    const original = structuredClone({ fabric, project });
    assert.equal(validateFabric({ mesh: 'panel' }, project), 0);
    assert.equal(validateFabric({ mesh: 'panel', fabric }, project), 81);
    assert.equal(validateFabric({ mesh: 'drape', fabric }, project), 63);
    assert.deepEqual({ fabric, project }, original);
    const largest = { meshes: { panel: { ...panel, segments: 31 } } };
    assert.equal(validateFabric({ mesh: 'panel', fabric: { pins: [1023] } }, largest), 1024);
    assert.equal(MAX_FABRIC_VERTICES, 2048);
});

test('fabric rejects ambiguous topology, incompatible drivers and unbounded physics', () => {
    const part = { mesh: 'panel', fabric: { pins: [0] } };
    const project = { meshes: { panel }, materials: { water: { water: {} } } };
    for (const bad of [
        null,
        {},
        { pins: [] },
        { pins: [0, 0] },
        { pins: [81] },
        { pins: [0.5] },
        { pins: ['0'] },
        { pins: Array.from({ length: 81 }, (_, i) => i) },
        { pins: [0], extra: 1 },
    ]) {
        assert.throws(() => validateFabric({ ...part, fabric: bad }, project));
    }
    const sphere = { center: [0, 0, 0], radius: 1 };
    for (const wrong of [
        { wind: [1, 0] },
        { wind: [1, NaN, 0] },
        { wind: [-101, 0, 0] },
        { gust: 1.1 },
        { damping: -0.1 },
        { bend: Infinity },
        { spheres: 'unknown' },
        { spheres: Array(9).fill(sphere) },
        { spheres: [{ ...sphere, radius: 0 }] },
        { spheres: [{ ...sphere, radius: 1001 }] },
        { spheres: [{ ...sphere, center: [0, 0] }] },
        { spheres: [{ ...sphere, extra: true }] },
    ])
        assert.throws(() => validateFabric({ ...part, fabric: { pins: [0], ...wrong } }, project));
    for (const bad of [
        { mesh: 'gone' },
        { model: 'model' },
        { repeat: {} },
        { body: {} },
        { joints: [] },
        { morph: {} },
        { material: 'water' },
    ]) {
        assert.throws(() => validateFabric({ ...part, ...bad }, project));
    }
    assert.throws(() => validateFabric(part, { ...project, levels: { panel: [1] } }));
    for (const bad of [
        { ...panel, segments: 32 },
        { kind: 'sphere', radius: 1 },
        { ...panel, modifiers: [{ kind: 'mirror', axis: 'x' }] },
    ]) {
        assert.throws(() => validateFabric(part, { meshes: { panel: bad } }));
    }
});

function fixture() {
    const project = emptyProject();
    project.meshes = { panel, drape };
    project.skins = { panel: { bones: [{ start: [0, 0, 0], radius: 1 }] } };
    const pins = Array.from({ length: 9 }, (_, i) => i);
    const camera = project.scenes.main.camera;
    function scene(fabric = {}, gravity = 9.8) {
        return {
            camera,
            environment: { gravity },
            nodes: {
                carrier: {},
                sheet: { mesh: 'panel', parent: 'carrier', fabric: { pins, ...fabric } },
            },
        };
    }
    project.scenes.main = scene();
    Object.assign(project.scenes.main.nodes, {
        fixed: { mesh: 'panel', position: [4, 0, 0] },
        bone: {},
        weighted: { mesh: 'panel', position: [-4, 0, 0], joints: ['bone'] },
        curved: { mesh: 'drape', position: [8, 0, 0], fabric: { pins: [0, 6] } },
    });
    project.scenes.wind = scene({ wind: [0, 4, 0], gust: 0.55 }, 0);
    project.scenes.inertia = scene({}, 0);
    project.scenes.sphere = scene({ spheres: [{ center: [0, -0.65, 0.25], radius: 0.56 }] });
    project.scenes.move = scene({}, 0);
    project.scenes.move.nodes.carrier.motion = [
        { property: 'position', wave: 'sin', period: 2, amount: [0, 0.2, 0] },
    ];
    project.scenes.storm = scene({
        wind: [100, 100, -100],
        gust: 1,
        damping: 0,
        bend: 1,
        pins: [0, 8],
    });
    project.scenes.empty = { camera, nodes: { fixed: { mesh: 'panel' } } };
    project.models.flag = { nodes: { sail: { mesh: 'panel', fabric: { pins } } } };
    project.scenes.pair = {
        camera,
        nodes: { copies: { model: 'flag', repeat: { kind: 'line', step: [4, 0, 0], count: 2 } } },
    };
    return project;
}

test('expanded models share the cloth budget and keep independent bindings', async () => {
    const p = fixture();
    const data = packProject(await compileProject(p));
    const group = data.scenes.pair.nodes.filter((n) => n.fabric);
    assert.deepEqual(
        group.map((n) => n.id),
        ['copies@0/sail', 'copies@1/sail']
    );
    assert.deepEqual(group[0].fabric, p.models.flag.nodes.sail.fabric);
    p.scenes.pair.nodes.copies.repeat.count = 26;
    await assert.rejects(compileProject(p), /fabric budget/);
});

test(
    'Godot cloth converges, moves in its parent, collides, shades and picks the visible pose',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-fabric-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (file) => !file.endsWith('.godot') || file.endsWith('project.godot'),
            });
            cpSync(new URL('fabric-player.gd', import.meta.url), join(dir, 'fabric-player.gd'));
            writeFileSync(
                join(dir, 'fabric.json'),
                JSON.stringify(packProject(await compileProject(fixture())))
            );
            const result = spawnSync(
                process.env.GODOT,
                [
                    '--headless',
                    '--path',
                    dir,
                    '--fixed-fps',
                    '60',
                    '--script',
                    'res://fabric-player.gd',
                ],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 15000,
                    maxBuffer: 1600000,
                }
            );
            const log = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, log.slice(0, 1400) + log.slice(-450));
            assert.match(log, /fabric player checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
