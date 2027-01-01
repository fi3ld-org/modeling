import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    compileProject,
    emptyProject,
    packProject,
    validateHalo,
    validateShaft,
} from '../src/index.ts';
import { stagePlayer } from '../scripts/player.mjs';

const shaft = Object.freeze({
    size: [3, 2],
    direction: [0, 0, -3],
    color: '#ffc080',
    density: 0.16,
    softness: 0,
});

function fixture() {
    const p = emptyProject();
    p.meshes.cube = { kind: 'box', size: [0.48, 0.8, 0.2] };
    p.materials.slate = { color: '#20242a', unlit: true };
    const block = (x, z) => ({ mesh: 'cube', material: 'slate', position: [x, 0, z] });
    const sky = '#171d2c';
    const scene = (options, position = [0, 0, 1.5]) => ({
        camera: { position: [0, 0, 6], target: [0, 0, 0], orthographic: 4 },
        environment: {
            sky,
            ground: sky,
            horizon: sky,
            energy: 0,
            shadows: false,
            tone: 'linear',
            exposure: 1,
        },
        nodes: {
            front: block(-0.9, 2.4),
            middle: block(0, -0.1),
            rear: block(0.9, -2.4),
            source: { position, ...(options && { shaft: options }) },
        },
    });
    p.meshes.basin = { kind: 'plane', size: [10, 10], segments: 32 };
    p.materials.red = { color: '#f52020', unlit: true };
    p.materials.pool = {
        color: '#0a0c12',
        water: {
            depth: '#06111a',
            foam: '#000000',
            amplitude: 0,
            speed: 1,
            frequency: 2,
            reflection: 1,
            reach: 5,
            edgeFade: 0.08,
        },
    };
    for (const id of ['orthogonal', 'perspective']) {
        const { environment } = scene();
        p.scenes[id] = {
            camera: {
                position: [0, 2, 6],
                target: [0, 0, 0],
                ...(id === 'orthogonal' ? { orthographic: 4 } : { fov: 40 }),
            },
            environment,
            nodes: {
                pool: { mesh: 'basin', material: 'pool' },
                buoy: { mesh: 'cube', material: 'red', position: [0, 0.8, 0] },
            },
        };
    }
    p.scenes.main = scene(shaft);
    p.scenes.blank = scene();
    p.scenes.reverse = scene({ ...shaft, direction: [0, 0, 3] }, [0, 0, -1.5]);
    p.scenes.skew = scene({ ...shaft, size: [1.2, 2], direction: [2.4, 0, -3] }, [-1.2, 0, 1.5]);
    p.scenes.cone = scene({ ...shaft, size: [1.5, 2], endScale: 3 });
    p.scenes.beacon = scene();
    // The test rotates the wall behind the source independently of the other blocks.
    p.scenes.beacon.nodes.middle.motion = [
        { property: 'position', wave: 'sin', period: 1, amount: [0, 0, 0] },
    ];
    p.scenes.beacon.nodes.source = {
        halo: { diameter: 2, color: '#ffc080', energy: 1, rays: 0.6 },
        position: [0, 0.8, 1.5],
    };
    p.scenes.soft = scene({ ...shaft, softness: 0.4 });
    p.scenes.dust = scene({ ...shaft, density: 0, dust: 200, dustSize: 0.017, seed: 8 });
    return p;
}

test('bounded swept windows survive packing and charge the expanded scene budget', async () => {
    validateShaft({ size: [0.01, 200], direction: [-200, 200, 0.01], dust: 0, dustSize: 0.0001 });
    validateShaft({
        ...shaft,
        direction: [200, 0, -0.01],
        density: 2,
        softness: 0.5,
        dust: 256,
        dustSize: 0.1,
        seed: 0xffffffff,
    });
    for (const bad of [
        { size: [0, 1] },
        { size: [0.1, 1, 1] },
        { size: [1, 201] },
        { direction: [1, 0, 0] },
        { direction: [0, 0, -0.009] },
        { direction: [0, 0, 201] },
        { direction: [0, NaN, 1] },
        { density: 2.01 },
        { density: '1' },
        { softness: -0.01 },
        { softness: 0.51 },
        { endScale: 0 },
        { endScale: 16.1 },
        { dust: 257 },
        { dust: 2.5 },
        { dustSize: 0 },
        { dustSize: 1 },
        { seed: 0x100000000 },
        { seed: 0.2 },
        { color: 'blue' },
        { phase: 1 },
        { shader: '' },
    ])
        assert.throws(() => validateShaft({ ...shaft, ...bad }));
    const p = fixture();
    const packed = packProject(await compileProject(p));
    assert.deepEqual(packed.scenes.main.nodes.find((n) => n.id === 'source').shaft, shaft);
    p.scenes.main.nodes.source.mesh = 'cube';
    await assert.rejects(compileProject(p), /shaft/);
    delete p.scenes.main.nodes.source.mesh;
    p.models.window = { nodes: { beam: { shaft } } };
    for (let i = 0; i < 7; i++) p.scenes.main.nodes['copy' + i] = { model: 'window' };
    await compileProject(p);
    p.scenes.main.nodes.ninth = { model: 'window' };
    await assert.rejects(compileProject(p), /shaft budget/);
});

test('optical glows have no executable payload and obey the instance budget', async () => {
    const halo = { diameter: 0.2, color: '#f0d7b3', energy: 0.5 };
    validateHalo(halo);
    for (const bad of [{ shader: '' }, { diameter: 0 }, { energy: 9 }, { rays: 2 }, { color: 'x' }])
        assert.throws(() => validateHalo({ ...halo, ...bad }));
    const p = fixture();
    p.models.light = { nodes: { lamp: { halo } } };
    for (let i = 0; i < 32; i++) p.scenes.main.nodes['lamp' + i] = { model: 'light' };
    await compileProject(p);
    p.scenes.main.nodes.last = { model: 'light' };
    await assert.rejects(compileProject(p), /halo budget/);
});

test('screen reflections are opt-in and bounded', async () => {
    const p = fixture();
    for (const fields of [
        { reflection: 1.01 },
        { reflection: -0.5 },
        { reflection: 0, reach: 10 },
        { reach: 2001 },
        { reach: 0.05 },
        { edgeFade: 0.51 },
    ]) {
        p.materials.pool.water = { ...fixture().materials.pool.water, ...fields };
        await assert.rejects(compileProject(p), /water|reflection/);
    }
});

async function run(t, graphical) {
    const dir = mkdtempSync(join(tmpdir(), 'modeling-shaft-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    stagePlayer(dir, packProject(await compileProject(fixture())));
    copyFileSync(new URL('./shaft-player.gd', import.meta.url), join(dir, 'check.gd'));
    const mode = graphical
        ? [
              '--single-window',
              '--resolution',
              '16x16',
              '--position',
              '-32000,-32000',
              '--disable-vsync',
          ]
        : ['--headless'];
    const result = spawnSync(
        process.env.GODOT,
        [
            ...mode,
            '--audio-driver',
            'Dummy',
            '--path',
            dir,
            '--script',
            'res://check.gd',
            '--log-file',
            join(dir, 'test.log'),
            '--quit-after',
            '10',
        ],
        { encoding: 'utf8', timeout: 30000 }
    );
    if (result.error) throw result.error;
    const out = result.stdout + '\n' + result.stderr;
    assert.equal(result.status, 0, out);
    assert.doesNotMatch(out, /SCRIPT ERROR|SHADER ERROR|ERROR:|failed to load/i);
    assert.ok(out.includes(graphical ? 'SHAFT PIXELS VERIFIED' : 'SHAFT HEADLESS VERIFIED'), out);
}

test(
    'headless shafts do not construct draws or alter the picking surface',
    { skip: !process.env.GODOT },
    (t) => run(t, false)
);
test(
    'shafts integrate real clipped chords, respect auxiliary passes and recover dust at any seek',
    {
        skip: !process.env.GODOT || process.env.GODOT_MOVIE !== '1',
    },
    (t) => run(t, true)
);
