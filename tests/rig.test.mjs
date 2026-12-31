import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
    compileProject,
    emptyProject,
    packProject,
    readProject,
    validateProject,
} from '../src/index.ts';

function chain(first, second) {
    return {
        shoulder: { ik: { joint: 'elbow', tip: 'hand', target: 'goal', pole: 'guide' } },
        elbow: { parent: 'shoulder', position: [first, 0, 0] },
        hand: { parent: 'elbow', position: [0, second, 0] },
        goal: { position: [first, second, 0] },
        guide: { position: [first, 0, 0] },
    };
}

function fixture() {
    const p = emptyProject();
    p.meshes.marker = { kind: 'box', size: [0.25, 0.25, 0.4] };
    p.clips.slide = {
        duration: 2,
        tracks: [
            {
                node: 'goal',
                property: 'position',
                keys: [
                    [0, 0.3, 0.6, -0.5],
                    [2, 1.3, 0.2, 0.4],
                ],
            },
        ],
    };
    const arm = chain(1, 1.25);
    Object.assign(arm.shoulder, {
        parent: 'pedestal',
        rotation: [0.2, 0.8, -0.4],
        scale: [1.25, 1.25, 1.25],
    });
    Object.assign(arm.elbow, { rotation: [-0.4, 0.35, 0.1], scale: [0.8, 0.8, 0.8] });
    arm.goal.parent = 'carriage';
    p.models.arm = {
        clips: ['slide'],
        nodes: {
            // The optical tracker is intentionally declared before the IK it follows.
            tracker: { position: [0, 2, 2], aim: { target: 'hand' } },
            turret: {
                parent: 'pedestal',
                position: [0, 0.5, 0],
                scale: [0.5, 1.2, 0.8],
                aim: { target: 'goal', yawOnly: true },
            },
            pedestal: { rotation: [0.4, -0.6, 0.3], scale: [1.5, 1.5, 1.5] },
            carriage: {
                position: [0.2, 0, -0.1],
                rotation: [0, 0.4, 0],
                motion: [{ property: 'position', wave: 'sin', period: 2, amount: [0, 0.4, 0] }],
            },
            ...arm,
        },
    };
    for (const n of Object.values(p.models.arm.nodes)) n.mesh = 'marker';
    p.models.station = {
        nodes: { unit: { model: 'arm', rotation: [-0.1, 0, 0.3], scale: [0.75, 0.75, 0.75] } },
    };
    p.scenes.main.nodes = {
        station: {
            model: 'station',
            rotation: [0.45, 0.12, 0.4],
            repeat: { kind: 'line', count: 3, step: [7, 0, 0], rotation: [0, 0.2, 0] },
        },
    };
    const { camera } = p.scenes.main;
    p.scenes.short = { camera, nodes: chain(2, 1) };
    p.scenes.long = { camera, nodes: chain(1, 2) };
    p.scenes.fold = { camera, nodes: chain(1, 1) };
    p.scenes.gaze = {
        camera,
        nodes: {
            player: { position: [0, 0, -2], model: 'station' },
            watch: { aim: { target: 'player' } },
            horizontal: { rotation: [0.35, 0, 0.1], aim: { target: 'player', yawOnly: true } },
        },
        game: { player: 'player', mode: 'fly', speed: 4 },
    };
    return p;
}

test('repeated nested machines keep independent aim, IK and clip targets', async () => {
    const p = fixture();
    const scene = (await compileProject(readProject(JSON.stringify(p)))).scenes.main;
    for (let i = 0; i < 3; i++) {
        const prefix = 'station@' + i + '/unit/';
        const part = (name) => scene.nodes.find((n) => n.id === prefix + name);
        assert.equal(part('tracker').aim.target, prefix + 'hand');
        assert.equal(part('turret').aim.yawOnly, true);
        assert.deepEqual(part('shoulder').ik, {
            joint: prefix + 'elbow',
            tip: prefix + 'hand',
            target: prefix + 'goal',
            pole: prefix + 'guide',
        });
        assert.equal(part('hand').parent, prefix + 'elbow');
        assert.equal(scene.channels[i].node, prefix + 'goal');
    }
    assert.equal(p.models.arm.nodes.tracker.aim.target, 'hand');
});

test('rejects invalid local references, directed cycles and conflicting pose writers', () => {
    const { ik } = chain(1, 1).shoulder;
    const repeat = { kind: 'line', step: [1, 0, 0], count: 2 };
    const motion = [{ property: 'rotation', wave: 'spin', amount: [1, 0, 0], period: 1 }];
    const invalid = [
        ['tracker', { aim: { target: 'other/hand' } }, /ID/],
        ['tracker', { aim: { target: 'absent' } }, /missing rig/],
        ['tracker', { aim: { target: 'tracker' } }, /rig dependency cycle/],
        ['tracker', { aim: { target: 'hand', twist: 1 } }, /aim.twist/],
        ['tracker', { aim: { target: 'hand', yawOnly: 2 } }, /aim yawOnly/],
        ['shoulder', { ik: { ...ik, tip: 'elbow' } }, /direct children/],
        ['hand', { parent: 'pedestal' }, /direct children/],
        ['elbow', { position: [0, 0, 0] }, /nonzero fixed links/],
        ['shoulder', { ik: { ...ik, pole: 'goal' } }, /separate pole/],
        ['shoulder', { ik: { ...ik, target: 'hand' } }, /rig dependency cycle/],
        ['goal', { parent: 'hand' }, /rig dependency cycle/],
        ['shoulder', { aim: { target: 'goal' } }, /conflicting rig owner/],
        ['elbow', { aim: { target: 'guide' } }, /conflicting rig rotation/],
        ['guide', { aim: { target: 'hand' } }, /rig dependency cycle/],
        ['goal', { parent: 'tracker' }, /rig dependency cycle/],
        ['guide', { repeat }, /repeated node/],
        ['tracker', { repeat }, /conflicting rig owner/],
        ['shoulder', { body: { kind: 'static', shape: 'box' } }, /physics body/],
        ['payload', { parent: 'hand', body: { kind: 'rigid', shape: 'box' } }, /physics body/],
        ['elbow', { scale: [2, 1, 1] }, /uniform parent scale/],
        ['pedestal', { scale: [0.6, 0.5, 1] }, /uniform parent scale/],
        ['elbow', { motion }, /conflicting rig rotation/],
    ];
    for (const [name, patch, message] of invalid) {
        const p = fixture();
        const { nodes } = p.models.arm;
        nodes[name] = { ...nodes[name], ...patch };
        assert.throws(() => validateProject(p), message, name + ' ' + JSON.stringify(patch));
    }
});

test('checks animated inputs and inherited transforms across model boundaries', () => {
    const invalid = [
        (p) => {
            p.clips.slide.tracks[0].node = 'hand';
        },
        (p) => {
            Object.assign(p.clips.slide.tracks[0], { node: 'shoulder', property: 'rotation' });
        },
        (p) => {
            p.models.station.nodes.unit.scale = [2, 1, 1];
        },
        (p) => {
            p.scenes.main.nodes.station.scale = [2, 1, 1];
        },
        (p) => {
            p.models.station.nodes.unit.motion = [
                { property: 'scale', wave: 'pulse', amount: [1, 0, 0], period: 1 },
            ];
        },
        (p) => {
            p.models.station.clips = ['slide'];
            Object.assign(p.clips.slide.tracks[0], { node: 'unit', property: 'scale' });
            delete p.models.arm.clips;
        },
        (p) => {
            p.models.arm.nodes.hand.model = 'load';
            p.models.load = { nodes: { anchor: { body: { kind: 'static', shape: 'box' } } } };
        },
        (p) => {
            p.scenes.gaze.nodes.player.aim = { target: 'horizontal' };
        },
        (p) => {
            p.scenes.gaze.nodes.player.scale = [0.6, 1, 1];
        },
    ];
    for (const change of invalid) {
        const p = fixture();
        change(p);
        assert.throws(
            () => validateProject(p),
            /Invalid simulation (?:IK|rig|conflicting rig)/,
            String(change)
        );
    }
    const p = fixture();
    p.models.arm.nodes.guide.body = { kind: 'moving', shape: 'sphere' };
    validateProject(p);
});

test(
    'Godot solves animated targets, axial limits, folded links and same-step tracking without drift',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-rig-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (file) => !file.endsWith('.godot') || file.endsWith('project.godot'),
            });
            cpSync(new URL('rig-check.gd', import.meta.url), join(dir, 'rig-check.gd'));
            const built = await compileProject(fixture());
            writeFileSync(join(dir, 'rig.json'), JSON.stringify(packProject(built)));
            const result = spawnSync(
                process.env.GODOT,
                [
                    '--headless',
                    '--path',
                    dir,
                    '--fixed-fps',
                    '60',
                    '--script',
                    'res://rig-check.gd',
                ],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 20000,
                    maxBuffer: 1600000,
                }
            );
            const log = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, log.slice(0, 1500) + log.slice(-450));
            assert.match(log, /rig checks passed: 405 arm poses/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
