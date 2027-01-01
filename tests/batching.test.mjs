import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileProject, packProject, emptyProject } from '../src/index.ts';

const cube = (position, rest = {}) => ({ mesh: 'cube', material: 'copper', position, ...rest });
const line = (count, x) => ({ kind: 'line', count, step: [x, 0, 0] });
function fixture() {
    const p = emptyProject();
    p.meshes.cube = { kind: 'box', size: [0.34, 0.34, 0.34] };
    p.meshes.ball = { kind: 'sphere', radius: 0.19 };
    p.materials.copper = { color: '#ca8941' };
    p.materials.blue = { color: '#266899' };
    p.materials.glass = { color: '#fffafa', opacity: 0.45 };
    p.materials.water = {
        color: '#17a8bd',
        water: { depth: '#126685', foam: '#fbffff', speed: 1.2, frequency: 0.6, amplitude: 0.7 },
    };
    const camera = { position: [0, 0, 24], target: [0, 0, 0], fov: 45 };
    p.models.tower = { nodes: { pole: cube([0, 0, 0]), lamp: cube([0, 0.9, 0]) } };
    p.scenes.main = {
        camera,
        nodes: {
            towers: { model: 'tower', position: [-5.25, 0, 0], repeat: line(16, 0.7) },
            flagA: cube([-0.5, 2, 0]),
            flagB: cube([0.5, 2, 0]),
            strip: cube([-8, -2, 0], { repeat: line(40, 0.4) }),
            remote: cube([22, 0, 0]),
            blue: cube([2, 2, 0], { material: 'blue' }),
            engraving: cube([-2, 2, 0], { mesh: 'ball' }),
        },
    };
    p.models.rack = {
        nodes: {
            pivot: {
                position: [0.5, 0.4, 0.7],
                rotation: [0.1, -0.28, 0.6],
                scale: [1.2, 0.8, 1.1],
            },
            left: cube([-0.6, 0, 0], { parent: 'pivot', rotation: [0, 0.2, 0] }),
            right: cube([0.6, 0, 0], { parent: 'pivot', scale: [0.7, 0.3, 1.5] }),
        },
    };
    p.models.pair = { nodes: { rack: { model: 'rack', repeat: line(2, 2.4) } } };
    p.clips.slide = {
        duration: 3,
        tracks: [
            {
                node: 'slide',
                property: 'position',
                keys: [
                    [0, -0.7, 1, 0.2],
                    [3, 1.3, 1, 0.1],
                ],
            },
            {
                node: 'solo',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [3, 0, 0.4, 0],
                ],
            },
        ],
    };
    p.scenes.moving = {
        camera: { ...camera, follow: 'look' },
        nodes: {
            slide: { model: 'pair' },
            spin: {
                model: 'pair',
                motion: [{ wave: 'spin', property: 'rotation', amount: [0, 1, 0], period: 1 }],
            },
            pilot: { model: 'pair' },
            gate: { model: 'pair', hidden: true },
            arch: { model: 'pair' },
            base: { model: 'pair', body: { kind: 'static', shape: 'box', size: [3, 1, 1] } },
            solo: cube([0, 1, 0]),
            look: cube([1, 0, 0]),
            trigger: cube([0, 0, 0]),
            lamp: cube([2, 0, 0]),
            pulley: cube([3, 0, 0]),
        },
        clips: ['slide'],
        game: { mode: 'walk', player: 'pilot', speed: 2, floor: 0 },
        cues: {
            light: {
                at: 0.1,
                near: 'trigger',
                radius: 1,
                show: ['gate'],
                hide: ['arch', 'lamp'],
                activate: ['pulley'],
            },
        },
    };
    p.scenes.special = {
        camera,
        nodes: {
            glassA: cube([0, 0, 0], { material: 'glass' }),
            glassB: cube([1, 0, 0], { material: 'glass', repeat: line(2, 1) }),
            waterA: cube([0, 1, 0], { material: 'water' }),
            waterB: cube([1, 1, 0], { material: 'water', repeat: line(2, 1) }),
            light: cube([1, 0, 0], { light: { color: '#ffbb44', energy: 0.4, range: 4 } }),
            body: cube([2, 0, 0], { body: { kind: 'rigid', shape: 'sphere' } }),
            hidden: cube([3, 0, 0], { hidden: true }),
            active: cube([4, 0, 0], {
                motion: [{ wave: 'sin', period: 1, property: 'position', amount: [1, 0, 0] }],
            }),
        },
    };
    const stone = { mesh: 'ball', material: 'copper', scale: [0.54, 1.56, 0.34] };
    const twisted = { ...line(5, 1.2), rotation: [0.7, 0.34, 0.03] };
    p.scenes.arrays = {
        camera,
        nodes: {
            stone: { ...stone, repeat: line(4, 1.2) },
            right: { ...stone, repeat: twisted, position: [0, 1.5, 0] },
            left: { ...stone, repeat: twisted, position: [0, -1.5, 0] },
        },
    };
    // Same material and cell, but 34 different scales and rotations. Match
    // each pick against the same surface drawn as a standalone MeshInstance.
    p.scenes.stretches = {
        camera,
        nodes: Object.fromEntries(
            Array.from({ length: 34 }, (_, i) => [
                'bead' + i,
                {
                    ...stone,
                    position: [(i % 7) - 3, Math.floor(i / 7) - 2, 0],
                    rotation: [0.18 * i, -0.07 * i, 0.02 * i],
                    scale: [1 + i * 0.02, 1 - i * 0.014, 1 + i * 0.007],
                },
            ])
        ),
    };
    p.materials.flat = { color: '#aa7733', unlit: true };
    p.scenes.lamps = {
        camera,
        nodes: {
            a: cube([-1, 0, 0]),
            b: cube([1, 0, 0]),
            c: cube([-1, 1, 0], { material: 'flat' }),
            d: cube([1, 1, 0], { material: 'flat' }),
            lamp: { light: { color: '#ff8800', energy: 1, range: 1 }, repeat: line(8, 0.2) },
            hidden: { light: { color: '#6444ff', energy: 2, range: 1 }, hidden: true },
        },
    };
    // The ninth light is outside the group's reach. It may still move into
    // range with an animated ancestor or after a story choice.
    const region = (parent = {}) => ({
        camera,
        nodes: {
            ...p.scenes.lamps.nodes,
            rail: { position: [18, 0, 0], ...parent },
            hidden: { ...p.scenes.lamps.nodes.hidden, parent: 'rail' },
        },
    });
    // Seven common lamps plus one on each side. The middle piece alone
    // sees nine. The two safe pairs are interleaved in the source.
    const point = (x) => ({
        position: [x, 0, 0],
        light: { color: '#ffc080', energy: 1, range: 0.3 },
    });
    p.scenes.crowded = {
        camera,
        nodes: {
            left: cube([-1, 0, 0]),
            right: cube([1, 0, 0]),
            center: cube([0, 0, 0]),
            west: cube([-0.9, 0.5, 0]),
            east: cube([0.9, 0.5, 0]),
            common: { ...p.scenes.lamps.nodes.lamp, repeat: line(7, 0.01) },
            westLamp: point(-1),
            eastLamp: point(1),
            middleLamp: point(0),
            hidden: { ...point(0), hidden: true },
        },
    };
    p.scenes.distant = region();
    // Batch bounds reach x=1.17. A lamp at 2.4 misses the pair on
    // fixed axes. The same cube rotated through 45 degrees reaches it.
    p.scenes.fixed = region({ position: [2.4, 0, 0] });
    p.scenes.tilted = region({ position: [2.4, 0, 0], rotation: [0, Math.PI / 4, 0] });
    p.scenes.broad = region({ position: [2.4, 0, 0], scale: [1.5, 1, 1] });
    p.scenes.small = region({ position: [2, 0, 0], scale: [0.2, 0.2, 0.2] });
    p.scenes.mixed_lights = region({ position: [0, 0, 0] });
    const spot = { ...p.scenes.lamps.nodes.hidden.light, spot: 60 };
    p.scenes.mixed_lights.nodes.hidden.light = spot;
    p.scenes.cones = region({ position: [0, 0, 0] });
    p.scenes.cones.nodes.hidden.light = spot;
    p.scenes.cones.nodes.lamp = { ...p.scenes.cones.nodes.lamp, light: spot };
    p.scenes.travelling = region({
        motion: [{ property: 'position', wave: 'sin', period: 10, amount: [-18, 0, 0] }],
    });
    p.scenes.interactive = {
        ...region(),
        story: {
            start: 'start',
            variables: { level: { max: 3 } },
            pages: { start: { actions: { move: { label: 'Move', add: { level: 1 } } } } },
            bindings: [{ node: 'rail', variable: 'level', property: 'position', step: [-6, 0, 0] }],
        },
    };
    p.scenes.rotating = region({
        motion: [{ property: 'rotation', wave: 'spin', period: 8, amount: [0, 1, 0] }],
    });
    p.scenes.rotating.nodes.hidden.position = [18, 0, 0];
    // Stress one cell with enough records to span many batches and split one model across two.
    p.models.group = {
        nodes: Object.fromEntries(
            Array.from({ length: 7 }, (_, i) => ['leaf' + i, cube([0, i * 0.45, 0])])
        ),
    };
    p.scenes.dense = {
        camera,
        nodes: { forest: { model: 'group', position: [-6, 0, 0], repeat: line(353, 0.035) } },
    };
    return p;
}

test(
    'Godot batches static leaves while preserving masks, picks, dynamic ancestry and scene cleanup',
    { skip: !process.env.GODOT },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-batches-'));
        try {
            cpSync(new URL('../godot', import.meta.url), dir, {
                recursive: true,
                filter: (f) => !f.endsWith('.godot') || f.endsWith('project.godot'),
            });
            cpSync(new URL('batching.gd', import.meta.url), join(dir, 'batching.gd'));
            const data = packProject(await compileProject(fixture()));
            writeFileSync(join(dir, 'project.json'), JSON.stringify(data));
            const result = spawnSync(
                process.env.GODOT,
                ['--headless', '--path', dir, '--fixed-fps', '60', '--script', 'res://batching.gd'],
                {
                    env: { ...process.env, HOME: dir },
                    encoding: 'utf8',
                    timeout: 20000,
                    maxBuffer: 1600000,
                }
            );
            const log = result.stdout + '\n' + result.stderr;
            assert.equal(result.status, 0, log.slice(0, 2500) + log.slice(-600));
            assert.match(log, /batching checks passed/);
            assert.doesNotMatch(log, /SCRIPT ERROR|SHADER ERROR|ERROR:|CHECK FAILED/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
);
