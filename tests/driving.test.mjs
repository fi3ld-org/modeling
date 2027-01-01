import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, packProject, readProject, emptyProject } from '../src/index.ts';

function fixture() {
    const p = emptyProject();
    p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
    const s = p.scenes.main;
    s.nodes = {
        pilot: {},
        chassis: { parent: 'pilot', position: [0, 0.5, 0], mesh: 'unit' },
        wheel: {
            parent: 'pilot',
            mesh: 'unit',
            scale: [0.1, 0.2, 0.2],
            motion: [
                {
                    property: 'rotation',
                    wave: 'spin',
                    driver: 'odometer',
                    amount: [-6.28, 0, 0],
                    period: 0.66,
                },
            ],
        },
        finish: { position: [0, 0, -12] },
        point: { position: [0, 0, -4], mesh: 'unit' },
    };
    s.camera = {
        chase: true,
        follow: 'pilot',
        position: [0, 2, 4],
        target: [0, 1, -1],
        obstacleRadius: 0.25,
    };
    s.game = {
        mode: 'drive',
        player: 'pilot',
        speed: 9,
        floor: 0,
        drive: { boost: 0.3, bank: 0.4, wheelbase: 1.2 },
    };
    s.sounds = { bell: { preset: 'bell' } };
    s.story = {
        start: 'drive',
        variables: { score: { max: 1 }, time: { max: 99 } },
        pages: {
            drive: {
                controller: true,
                route: {
                    roads: [
                        [
                            [0, 0],
                            [0, -12],
                        ],
                    ],
                    stops: [
                        { node: 'finish', label: 'Station', radius: 2, hold: 0.25, maxSpeed: 1.5 },
                    ],
                    pickups: { nodes: ['point'], sound: 'bell', seconds: 1, onMap: true },
                    seconds: 18,
                    impactSeconds: 1,
                    collected: 'score',
                    remaining: 'time',
                    finish: 'done',
                    timeout: 'lost',
                },
            },
            done: { layout: 'end', text: '{score} in {time}' },
            lost: { layout: 'end', text: 'Try again' },
        },
    };
    return p;
}

test('driving, live route, wheel motion and story results survive save and compilation', async () => {
    const source = fixture();
    const p = readProject(JSON.stringify(source));
    const s = packProject(await compileProject(p)).scenes.main;
    assert.deepEqual(s.story, source.scenes.main.story);
    assert.deepEqual(s.game, source.scenes.main.game);
    assert.equal(s.nodes.find((n) => n.id === 'wheel').motion[0].driver, 'odometer');
    assert.deepEqual(s.camera, source.scenes.main.camera);
});

test('only drive uses vehicle settings and signed wheel spin must be a rotation', () => {
    for (const mutate of [
        (s) => (s.game.mode = 'walk'),
        (s) => (s.game.drive.radius = 2),
        (s) => (s.game.drive.height = 0.01),
        (s) => (s.game.drive.coast = -1),
        (s) => (s.game.drive.boost = 1.1),
        (s) => (s.game.drive.grip = 0),
        (s) => (s.game.drive.steerAngle = 1.6),
        (s) => (s.game.drive.brakes = 42),
        (s) => (s.game.jump = 1),
        (s) => (s.nodes.wheel.motion[0].wave = 'sin'),
    ]) {
        const p = fixture();
        mutate(p.scenes.main);
        assert.throws(() => readProject(JSON.stringify(p)), String(mutate));
    }
});

test('routes need live controls, unambiguous stops and pickups, bounded maps and real outputs', () => {
    for (const mutate of [
        (r, d) => (d.controller = false),
        (r, d) => (d.rules = [{ next: 'done', after: 0.1 }]),
        (r) => r.pickups.nodes.push('point'),
        (r) => r.pickups.nodes.push('finish'),
        (r) => r.pickups.nodes.push('pilot'),
        (r) => r.pickups.nodes.push('missing'),
        (r) => (r.pickups.onMap = 'true'),
        (r) => delete r.roads,
        (r) => (r.stops = []),
        (r) => (r.stops[0].node = 'pilot'),
        (r) => (r.stops[0].radius = 0),
        (r) => (r.stops[0].maxSpeed = -1),
        (r) => (r.stops[0].hold = 61),
        (r) => (r.stops[0].label = ''),
        (r) => (r.collected = 'time'),
        (r) => (r.remaining = 'missing'),
        (r) => delete r.seconds,
        (r) => delete r.timeout,
        (r) => (r.roads = [Array(513).fill([0, 0])]),
        (r) => (r.roads = [[[2, 3]]]),
        (r) => (r.pickups.sound = 'unknown'),
        (r) => (r.timeout = 'missing'),
        (r) => (r.finish = 'missing'),
        (r) => (r.impactSeconds = -1),
        (r) => (r.xyz = true),
    ]) {
        const p = fixture();
        const d = p.scenes.main.story.pages.drive;
        mutate(d.route, d);
        assert.throws(() => readProject(JSON.stringify(p)), String(mutate));
    }
});
