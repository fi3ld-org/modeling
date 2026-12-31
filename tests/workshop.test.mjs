import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    compileProject,
    editProject,
    packProject,
    emptyProject,
    ProjectCompiler,
    validateProject,
} from '../src/index.ts';

const requests = [
    { ratio: 0.5, error: 0.01 },
    { ratio: 0.25, error: 0.04 },
];
const ring = { kind: 'torus', radius: 1, tube: 0.28, segments: 96, rings: 32 };
const wave = (driver, property, amount) => ({
    driver,
    wave: 'sin',
    period: 1.75,
    property,
    amount,
});

function workshop() {
    const p = emptyProject();
    p.meshes.ring = ring;
    p.meshes.ball = { kind: 'sphere', radius: 0.08 };
    p.meshes.block = { kind: 'box', size: [0.5, 0.5, 0.5] };
    p.levels = { ring: requests };
    p.models.arm = {
        nodes: {
            root: { ik: { joint: 'elbow', tip: 'hand', target: 'handle', pole: 'pole' } },
            elbow: { parent: 'root', position: [1, 0, 0] },
            hand: { parent: 'elbow', position: [1, 0, 0], mesh: 'ball' },
            pointer: { aim: { target: 'handle' }, mesh: 'ball' },
            handle: {
                mesh: 'ball',
                position: [1, 0, -0.5],
                motion: [{ property: 'position', wave: 'sin', period: 3, amount: [0, 0.6, 0] }],
            },
            pole: { position: [0, 0, 2] },
        },
    };
    p.models.body = {
        nodes: {
            hip: { position: [0, 0.6, 0], motion: [wave('stride', 'rotation', [1, 0, 0])] },
            foot: { parent: 'hip', mesh: 'ball', position: [0, -0.5, 0] },
            hand: {
                mesh: 'block',
                motion: [
                    { driver: 'airborne', wave: 'pose', property: 'position', amount: [0, 1.3, 0] },
                ],
            },
            wheel: {
                mesh: 'ring',
                motion: [
                    {
                        driver: 'travel',
                        property: 'rotation',
                        amount: [0, 0, 0.1],
                        wave: 'spin',
                        period: 1,
                    },
                ],
            },
            needle: {
                mesh: 'ball',
                motion: [
                    { driver: 'speed', wave: 'pose', property: 'rotation', amount: [0, 1, 0] },
                ],
            },
            steering: {
                mesh: 'ball',
                motion: [
                    { driver: 'steer', wave: 'pose', property: 'rotation', amount: [0, 0, 0.5] },
                ],
            },
        },
    };
    p.scenes.main = {
        camera: { position: [1, 2, 8], target: [0, 0, 0] },
        nodes: {
            arm: {
                model: 'arm',
                scale: [0.5, 0.5, 0.5],
                repeat: { kind: 'line', step: [0, 2, 0], count: 2, rotation: [0, 0.4, 0] },
            },
            hero: { model: 'body' },
            still: { model: 'body', position: [0, 2, 2] },
            beacon: { mesh: 'ball', position: [2, 0, 0] },
            lamp1: { mesh: 'ball', hidden: true, position: [1, 0, 0] },
            lamp2: { mesh: 'ball', hidden: true, position: [-1, 0, 0] },
            gate: { mesh: 'block', hidden: true },
            compass: {
                parent: 'hero',
                position: [0, 1, 0],
                aim: { target: 'beacon', yawOnly: true },
            },
        },
        game: {
            mode: 'walk',
            player: 'hero',
            speed: 3,
            floor: 0,
            jump: 4,
            acceleration: 45,
            turn: 5,
            cameraRelative: false,
        },
        cues: {
            east: { key: 'action', toggle: ['lamp1'], repeat: true, until: 'aligned' },
            west: { key: 'jump', toggle: ['lamp2'], repeat: true, until: 'aligned' },
            aligned: { visible: ['lamp1', 'lamp2'], show: ['gate'] },
        },
    };
    return p;
}

test('LOD quality edits retain the high resolution mesh and pack every index buffer clockwise', async () => {
    const compiler = new ProjectCompiler(),
        source = workshop();
    const a = await compiler.compile(source);
    assert.deepEqual(a.scenes.main.nodes.find((n) => n.id === 'arm@1/root').ik, {
        joint: 'arm@1/elbow',
        tip: 'arm@1/hand',
        target: 'arm@1/handle',
        pole: 'arm@1/pole',
    });
    assert.deepEqual(a.scenes.main.nodes.find((n) => n.id === 'arm@0/pointer').aim, {
        target: 'arm@0/handle',
    });
    assert.equal(a.meshes.ring.levels.length, 2);
    const packet = packProject(a);
    for (const [index, level] of a.meshes.ring.levels.entries()) {
        const sent = packet.meshes.ring.levels[index];
        assert.equal(level.threshold, sent.threshold);
        const bytes = Buffer.from(sent.indices, 'base64');
        assert.equal(bytes.length, level.indices.byteLength);
        for (let i = 0; i < level.indices.length; i += 3)
            for (const j of [0, 1, 2]) {
                assert.equal(bytes.readUInt32LE(4 * (i + j)), level.indices[i + [0, 2, 1][j]]);
            }
    }
    const b = await compiler.compile(
        editProject(source, [
            { op: 'transform', scene: 'main', id: 'beacon', value: { position: [2, 4, 0] } },
        ])
    );
    assert.equal(b.meshes.ring, a.meshes.ring);
    assert.equal(packProject(b, a).meshes.ring, null);
    const change = editProject(source, [{ op: 'levels', id: 'ring', value: requests.slice(0, 1) }]);
    const c = await compiler.compile(change);
    assert.equal(c.meshes.ring.positions, b.meshes.ring.positions);
    assert.equal(packProject(c, b).meshes.ring.levels.length, 1);
    const without = editProject(change, [{ op: 'removeLevels', id: 'ring' }]);
    assert.ok(!('levels' in without));
    const d = await compiler.compile(without);
    assert.equal(d.meshes.ring.indices, a.meshes.ring.indices);
    assert.ok(!('levels' in packProject(d, c).meshes.ring));
    const p = emptyProject();
    const plain = editProject(p, [
        { op: 'levels', id: 'extra', value: requests },
        { op: 'put', collection: 'meshes', id: 'extra', value: ring },
        { op: 'remove', collection: 'meshes', id: 'extra' },
    ]);
    assert.deepEqual(plain, p);
    assert.equal(source.levels.ring.length, 2);
});

test('reject invalid rigs, input channels, light toggles and detail budgets before compilation', () => {
    for (const mutate of [
        (p) => (p.scenes.main.camera.follow = 'arm'),
        (p) => (p.models.arm.nodes.elbow.position = [0, 0, 0]),
        (p) => (p.models.arm.nodes.pointer.aim.target = 'unknown'),
        (p) => (p.scenes.main.nodes.arm.scale = [1, 2, 1]),
        (p) => (p.models.body.nodes.hip.motion[0].driver = 'airborne'),
        (p) => (p.models.body.nodes.hand.motion[0].period = 0.1),
        (p) => (p.scenes.main.cues.aligned.repeat = true),
        (p) => (p.scenes.main.cues.east.show = ['lamp1']),
        (p) => (p.scenes.main.cues.east.toggle = ['lamp1', 'lamp1']),
        (p) => (p.scenes.main.cues.east.until = 'east'),
        (p) => (p.scenes.main.cues.east.until = 'missing'),
        (p) => (p.scenes.main.cues.east.next = 'main'),
        (p) => (p.scenes.main.cues.aligned.visible = []),
        (p) => (p.scenes.main.cues.aligned.visible = ['missing']),
        (p) => (p.levels.missing = requests),
        (p) => (p.levels.ring = []),
        (p) =>
            (p.levels.ring = [
                { ratio: 0.5, error: 0.01 },
                { ratio: 0.6, error: 0.02 },
            ]),
    ]) {
        const p = workshop();
        mutate(p);
        assert.throws(() => validateProject(p), undefined, String(mutate));
    }
    const dense = emptyProject();
    dense.levels = {};
    for (let i = 0; i < 23; i++) {
        dense.meshes['ring' + i] = { ...ring, segments: 128, rings: 64 };
        dense.levels['ring' + i] = requests;
    }
    assert.throws(() => validateProject(dense), /detail triangle budget/);
    delete dense.levels;
    assert.doesNotThrow(() => validateProject(dense));
});

test(
    'Godot binds nested constraints, movement, reusable switches, adaptive mesh buffers and contact sheets',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-player-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (f) => !f.endsWith('.godot') || f.endsWith('project.godot'),
            });
            cpSync(new URL('./workshop.gd', import.meta.url), join(dir, 'verify.gd'));
            writeFileSync(
                join(dir, 'project.json'),
                JSON.stringify(packProject(await compileProject(workshop())))
            );
            const result = spawnSync(
                process.env.GODOT,
                ['--headless', '--path', dir, '--fixed-fps', '60', '--script', 'res://verify.gd'],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 15000,
                    maxBuffer: 1600000,
                }
            );
            const output = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, output.slice(-2200));
            assert.doesNotMatch(output, /SCRIPT ERROR|ERROR:|CHECK FAILED/);
            assert.match(output, /workshop passed/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
