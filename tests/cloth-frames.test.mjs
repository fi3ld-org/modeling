import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject, emptyProject } from '../src/index.ts';
import { captureCloth } from '../scripts/clothFrames.mjs';
import { capturePose } from '../scripts/pose.mjs';

function project() {
    const p = emptyProject();
    p.meshes.panel = { kind: 'plane', size: [2, 1], segments: 4, rings: 3 };
    p.textures.yarn = {
        kind: 'finish',
        size: 32,
        colors: ['#ffccaa', '#c4a684'],
        finish: { kind: 'brushed' },
    };
    p.materials.silk = { color: '#ffffff', texture: 'yarn' };
    const fabric = { pins: [0, 1, 2, 3, 4], wind: [1, 0, 0], gust: 0.1 };
    p.models.flag = {
        nodes: {
            silk: { mesh: 'panel', material: 'silk', fabric },
            bare: { mesh: 'panel', fabric, rotation: [0, Math.PI / 2, 0] },
        },
    };
    p.scenes.main.nodes.pole = {
        model: 'flag',
        motion: [{ wave: 'spin', property: 'rotation', amount: [0, 0.4, 0], period: 1 }],
    };
    p.takes = { neutral: { scene: 'main', sequence: [{ steps: 37 }] } };
    return p;
}

test('reject invalid frame schedules and unsupported scenes before launching Godot', async (t) => {
    const p = await compileProject(project());
    const launch = t.mock.method(childProcess, 'spawnSync', () => assert.fail('Unexpected launch'));
    for (const options of [
        null,
        [],
        {},
        { ticks: [0] },
        { scene: 'main' },
        { scene: 'constructor', ticks: [0] },
        { scene: 'missing', ticks: [0] },
        { scene: 'main', ticks: [0], take: 'neutral' },
    ])
        assert.throws(() => captureCloth(p, options));
    for (const ticks of [
        [],
        [1],
        [0, 0],
        [0, -1],
        [0, 20, 10],
        [0, 3.2],
        [0, 14401],
        [0, NaN],
        [0, Infinity],
        [0, '5'],
        [0, , 2],
        Array.from({ length: 1442 }, (_, i) => i),
    ])
        assert.throws(() => captureCloth(p, { scene: 'main', ticks }), /tick/);
    const record = () => captureCloth(p, { scene: 'main', ticks: [0] });
    const stage = p.scenes.main;
    stage.game = { player: 'pole' };
    assert.throws(record, /game/);
    delete stage.game;
    stage.cues = { swap: { next: 'main' } };
    assert.throws(record, /cue/);
    delete stage.cues;
    stage.nodes.push(stage.nodes.at(-1));
    assert.throws(record, /node ID/);
    stage.nodes = [];
    assert.throws(record, /fabric/);
    assert.equal(launch.mock.callCount(), 0);
});

test('cloth verifies grid channels, track counts and expanded frame budget per instance', async (t) => {
    const p = await compileProject(project());
    const launch = t.mock.method(childProcess, 'spawnSync', () => assert.fail('Unexpected launch'));
    for (const change of [
        (m) => {
            m.positions = m.positions.slice(3);
        },
        (m) => {
            m.indices[1] = 0;
        },
        (m) => {
            m.normals[1] = NaN;
        },
        (m) => {
            m.uvs[1] = 1e80;
        },
        (m) => {
            m.tangents[3] = 0;
        },
        (m) => {
            delete m.tangents;
        },
    ]) {
        const copy = structuredClone(p);
        change(copy.meshes.panel.draw);
        assert.throws(() => captureCloth(copy, { scene: 'main', ticks: [0] }), /cloth/);
    }
    const repeated = project();
    repeated.models.flag.nodes = { plain: { mesh: 'panel', fabric: { pins: [0] } } };
    repeated.scenes.main.nodes.pole = {
        model: 'flag',
        repeat: { kind: 'line', count: 17, step: [1, 0, 0] },
    };
    assert.throws(
        captureCloth.bind(null, await compileProject(repeated), { scene: 'main', ticks: [0] }),
        /tracks/
    );
    repeated.meshes.panel = { kind: 'plane', size: [1, 1], segments: 30, rings: 20 };
    repeated.scenes.main.nodes.pole.repeat.count = 2;
    const pair = await compileProject(repeated);
    assert.throws(
        () =>
            captureCloth(pair, { scene: 'main', ticks: Array.from({ length: 1441 }, (_, i) => i) }),
        /budget/
    );
    assert.equal(launch.mock.callCount(), 0);
});

test('invalid player metadata, truncation, surplus and non-finite bytes cannot become tracks', async (t) => {
    const p = await compileProject(project());
    const options = { scene: 'main', ticks: [0, 14400] };
    let dir, change;
    t.mock.method(childProcess, 'spawnSync', (_program, argv) => {
        dir = argv[argv.indexOf('--path') + 1];
        const config = JSON.parse(readFileSync(join(dir, 'cloth-options.json'), 'utf8'));
        const result = {
            ...config,
            tracks: [
                { id: 'pole/silk', vertices: 20, mapped: true },
                { id: 'pole/bare', vertices: 20, mapped: false },
            ],
        };
        const data = Buffer.alloc(20 * 16 * 2 * 4);
        for (let i = 0; i < 20; i++)
            for (const frame of [0, 1]) data.writeFloatLE(1, (frame * 320 + 120 + i * 4 + 3) * 4);
        const buffer = change(result, data);
        writeFileSync(join(dir, 'cloth-result.json'), JSON.stringify(result));
        writeFileSync(join(dir, 'cloth-samples.bin'), buffer ?? data);
        return { status: 0, stdout: '', stderr: '' };
    });
    for (change of [
        (r) => {
            r.tracks.reverse();
        },
        (r) => {
            r.tracks[0].id = 'foreign';
        },
        (r) => {
            r.tracks[1].vertices++;
        },
        (r) => {
            r.tracks[1].mapped = true;
        },
        (r) => {
            r.ticks.reverse();
        },
        (r) => {
            r.scene = 'foreign';
        },
        (_, b) => b.subarray(4),
        (_, b) => Buffer.concat([b, Buffer.alloc(4)]),
        (_, b) => {
            b.writeFloatLE(Infinity, b.length - 4);
        },
        (_, b) => {
            b.writeFloatLE(0, 123 * 4);
        },
    ]) {
        assert.throws(() => captureCloth(p, options), /cloth/);
        assert.equal(existsSync(dir), false);
    }
    change = (_, b) => {
        b.writeFloatLE(-1, 123 * 4);
    };
    const result = captureCloth(p, options);
    assert.equal(result.tracks[0].signChanges, 1);
    assert.equal(result.tracks[1].tangents, undefined);
    assert.equal(existsSync(dir), false);
});

test(
    'one continuous neutral run matches individual poses, including mapped and hidden sheets',
    { skip: !process.env.GODOT },
    async () => {
        const p = await compileProject(project());
        const ticks = [0, 1, 7, 16, 37];
        const result = captureCloth(p, { scene: 'main', ticks });
        assert.deepEqual(result.ticks, ticks);
        assert.deepEqual(
            result.tracks.map((t) => t.id),
            ['pole/silk', 'pole/bare']
        );
        const [silk, bare] = result.tracks;
        const size = 60;
        assert.ok(silk.tangents instanceof Float32Array);
        assert.equal(silk.tangents.length, size * ticks.length);
        assert.equal(bare.tangents, undefined);
        assert.notDeepEqual(silk.positions.slice(0, size), silk.positions.slice(-size));
        assert.notDeepEqual(silk.normals.slice(0, size), silk.normals.slice(-size));
        for (let i = 0; i < silk.normals.length; i += 3) {
            const n = silk.normals.subarray(i, i + 3),
                v = silk.tangents.subarray(i, i + 3);
            assert.ok(
                Math.abs(Math.hypot(...n) - 1) < 1e-5 && Math.abs(Math.hypot(...v) - 1) < 1e-5
            );
            assert.ok(Math.abs(n[0] * v[0] + n[1] * v[1] + n[2] * v[2]) < 0.00001);
        }
        for (const i of [0, 2, 4]) {
            const pose = capturePose(p, { take: 'neutral', tick: ticks[i] });
            for (const track of result.tracks) {
                const node = pose.nodes.find((n) => n.id === track.id);
                for (const channel of ['positions', 'normals']) {
                    assert.ok(track[channel] instanceof Float32Array);
                    assert.deepEqual(track[channel].slice(i * size, (i + 1) * size), node[channel]);
                }
            }
        }
        p.scenes.main.nodes[0].hidden = true;
        const hidden = captureCloth(p, { scene: 'main', ticks: [0] });
        assert.deepEqual(hidden.tracks[0].positions, silk.positions.slice(0, size));
        assert.equal(hidden.tracks.length, 2);
    }
);
