import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, emptyProject } from '../src/index.ts';
import { capturePose } from '../scripts/pose.mjs';
import { traceTake } from '../scripts/trace.mjs';

const native = { skip: !process.env.GODOT };
function close(actual, expected, epsilon = 1e-5) {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++)
        assert.ok(Math.abs(actual[i] - expected[i]) < epsilon, actual[i] + ' vs ' + expected[i]);
}
function find(pose, id) {
    const node = pose.nodes.find((n) => n.id === id);
    assert.ok(node, 'Missing node ' + id);
    return node;
}

function game() {
    const p = emptyProject();
    p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
    p.scenes.main.nodes.marker = { position: [0, 1.5, 0] };
    p.scenes.main.cues = { shift: { at: 0.05, next: 'bay' } };
    p.scenes.bay = {
        camera: { position: [0, 2, 6], target: [0, 0, 0], follow: 'hero', fov: 51 },
        game: { mode: 'fly', player: 'hero', speed: 2 },
        nodes: {
            hero: { mesh: 'unit' },
            falling: { mesh: 'unit', position: [4, 8, 2], body: { kind: 'rigid', shape: 'box' } },
            beacon: { hidden: true, light: { color: '#ff8811', energy: 2, range: 4 } },
            arch: {},
            panes: {
                mesh: 'unit',
                parent: 'arch',
                repeat: { kind: 'line', count: 3, step: [1, 0, 0] },
            },
        },
        cues: { unveil: { key: 'action', show: ['beacon'], hide: ['arch'] } },
    };
    p.takes = {
        walk: {
            scene: 'main',
            sequence: [
                { steps: 8, forward: 1 },
                { steps: 13, right: 1, action: true },
            ],
        },
    };
    return p;
}
test('reject invalid pose requests before invoking the player', async () => {
    const p = await compileProject(game());
    for (const options of [
        null,
        [],
        { unknown: true },
        { scene: 'toString' },
        { scene: 'missing' },
        { scene: null },
        { time: -1 },
        { time: 86401 },
        { time: NaN },
        { width: 0 },
        { height: 1.2 },
        { width: 16385 },
        { height: Infinity },
        { tick: 0 },
        { take: 'unknown' },
        { take: 'constructor' },
        { take: 'walk', time: 0 },
        { take: 'walk', scene: 'main' },
        { take: 'walk', tick: -1 },
        { take: 'walk', tick: 1.1 },
        { take: 'walk', tick: 22 },
    ])
        assert.throws(() => capturePose(p, options), /pose|scene|take/i);
    p.takes.unrelated = { scene: 'absent', sequence: [{ steps: 1 }] };
    assert.throws(() => capturePose(p, { take: 'walk' }), /missing scene/);
    assert.throws(() => capturePose(p), /missing scene/);
});

test(
    'static poses preserve parent transforms, instanced leaves, lights and an animated vertical camera',
    native,
    async () => {
        const p = emptyProject();
        p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
        p.scenes.gallery = {
            camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 62 },
            clips: ['move'],
            nodes: {
                root: { rotation: [0, Math.PI / 2, 0], scale: [2, 3, 4] },
                row: {
                    parent: 'root',
                    mesh: 'unit',
                    repeat: { kind: 'line', count: 5, step: [0, 0, 1] },
                },
                lamp: {
                    parent: 'root',
                    position: [0, 1, 0],
                    light: { color: '#ffddee', energy: 1, range: 2 },
                },
                off: { hidden: true },
                hidden: {
                    parent: 'off',
                    mesh: 'unit',
                    repeat: { kind: 'line', count: 2, step: [1, 0, 0] },
                },
            },
        };
        p.clips.move = {
            duration: 1,
            tracks: [
                {
                    node: 'camera',
                    property: 'position',
                    keys: [
                        [0, 0, 0, 5],
                        [1, 0, 0, 7],
                    ],
                },
                {
                    node: 'root',
                    property: 'position',
                    keys: [
                        [0, 0, 2, 3],
                        [1, 2, 2, 3],
                    ],
                },
            ],
        };
        const compiled = await compileProject(p);
        const result = capturePose(compiled, {
            scene: 'gallery',
            time: 0.5,
            width: 419,
            height: 727,
        });
        assert.equal(compiled.entry, 'main');
        assert.equal(result.scene, 'gallery');
        assert.equal(result.time, 0.5);
        assert.equal(result.camera.fov, 62);
        assert.equal(result.camera.size, undefined);
        close(result.camera.matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 6, 1]);
        assert.deepEqual(
            result.nodes.map((n) => n.id),
            ['root', 'row@0', 'row@1', 'row@2', 'row@3', 'row@4', 'lamp']
        );
        for (let i = 0; i < 5; i++) {
            const node = find(result, 'row@' + i);
            assert.deepEqual(Object.keys(node).sort(), ['id', 'matrix']);
            close(node.matrix, [0, 0, -2, 0, 0, 3, 0, 0, 4, 0, 0, 0, 1 + i * 4, 2, 3, 1]);
        }
        close(find(result, 'lamp').matrix.slice(12), [1, 5, 3, 1]);
    }
);

function clothAndSkin() {
    const p = emptyProject();
    p.meshes.panel = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        indices: [0, 1, 2, 0, 2, 3],
        uvs: [0, 1, 1, 1, 1, 0, 1, 1],
    };
    p.meshes.raised = { ...p.meshes.panel, positions: [0, 0, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0] };
    p.meshes.plain = { ...p.meshes.panel };
    p.meshes.blended = { ...p.meshes.panel };
    p.textures.dial = {
        kind: 'finish',
        size: 64,
        colors: ['#122f53', '#259a98'],
        finish: { kind: 'brushed', direction: 'radial', wear: 0.12 },
    };
    p.materials.coat = { color: '#ffffff', normalScale: 0.8, texture: 'dial' };
    p.meshes.cape = { kind: 'plane', size: [2, 2], segments: 4, rings: 4 };
    const bones = [{ start: [0, 0, 0], radius: 1 }];
    p.skins = { panel: { bones }, plain: { bones }, blended: { bones: [bones[0], bones[0]] } };
    p.scenes.main.camera = { position: [0, 0, 4], target: [0, 0, 0], orthographic: 3 };
    p.scenes.main.nodes = {
        pivot: {},
        counter: { parent: 'pivot' },
        elbow: { mesh: 'blended', joints: ['pivot', 'counter'] },
        rigid: { mesh: 'plain' },
        sleeve: { mesh: 'plain', joints: ['pivot'] },
        shape: { mesh: 'panel', morph: { targets: ['raised'], weights: [0.5] } },
        both: {
            mesh: 'panel',
            material: 'coat',
            joints: ['pivot'],
            morph: { targets: ['raised'] },
        },
        fabric: { mesh: 'cape', fabric: { pins: [0, 1, 2, 3, 4], wind: [1, 0, 0] } },
    };
    p.clips.bend = {
        duration: 1,
        tracks: [
            {
                node: 'pivot',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [1, 0, Math.PI / 2, 0],
                ],
            },
            {
                node: 'counter',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [1, 0, -Math.PI / 2, 0],
                ],
            },
            {
                node: 'both',
                property: 'weights',
                keys: [
                    [0, 0],
                    [1, 0.5],
                ],
            },
        ],
    };
    p.scenes.main.clips = ['bend'];
    p.takes = { wind: { scene: 'main', sequence: [{ steps: 30 }] } };
    return p;
}
test(
    'skin after morph preserves draw seam vertices and normals, fabric advances only on physics ticks',
    native,
    async () => {
        const compiled = await compileProject(clothAndSkin());
        const pose = capturePose(compiled, { time: 1, width: 641, height: 481 });
        assert.equal(pose.camera.size, 3);
        assert.equal(find(pose, 'rigid').positions, undefined);
        const simple = find(pose, 'sleeve'),
            mixed = find(pose, 'both'),
            shape = find(pose, 'shape');
        for (const node of [simple, mixed, shape]) {
            assert.ok(node.positions instanceof Float32Array);
            assert.ok(node.normals instanceof Float32Array);
            assert.equal(node.normals.length, node.positions.length);
        }
        close(simple.positions, [0, 0, 0, 0, 0, -1, 0, 1, -1, 0, 1, 0]);
        close(simple.normals.slice(3, 6), [1, 0, 0]);
        // The player distributes an odd number of UNORM16 units over two equal weights.
        const elbow = find(pose, 'elbow');
        const a = 32768 / 65535,
            b = 32767 / 65535,
            length = Math.hypot(a, b);
        close(elbow.positions.slice(3, 6), [b, 0, -a], 1e-6);
        close(elbow.normals.slice(3, 6), [a / length, 0, b / length], 1e-6);
        const draw = compiled.meshes.panel.draw;
        assert.ok(draw.positions.length > compiled.meshes.panel.positions.length);
        assert.equal(mixed.positions.length, draw.positions.length);
        const sine = Math.sin(Math.PI / 8),
            cosine = Math.cos(Math.PI / 8);
        for (let i = 0; i < draw.positions.length; i += 3) {
            const [x, y] = draw.positions.slice(i, i + 2);
            close(shape.positions.slice(i, i + 3), [x, y, x / 2]);
            close(mixed.positions.slice(i, i + 3), [x / 2, y, -x]);
            close(shape.normals.slice(i, i + 3), [-sine, 0, cosine]);
            close(mixed.normals.slice(i, i + 3), [cosine, 0, sine]);
        }
        const rest = find(pose, 'fabric');
        close(rest.positions, compiled.meshes.cape.positions);
        const cloth = find(capturePose(compiled, { take: 'wind' }), 'fabric');
        close(cloth.positions.slice(0, 15), rest.positions.slice(0, 15));
        assert.ok(cloth.positions.at(-2) < -0.5);
        assert.ok(Math.abs(cloth.normals.at(-1)) > 0.02);
        for (let i = 0; i < cloth.normals.length; i += 3)
            close([Math.hypot(...cloth.normals.slice(i, i + 3))], [1]);
    }
);

test(
    'saved input follows the trace across scene changes, cue visibility, rigid bodies and camera tracking',
    native,
    async () => {
        const p = await compileProject(game());
        const trace = traceTake(p, 'walk', 1, ['hero', 'falling']);
        const first = capturePose(p, { take: 'walk', tick: 0, width: 1, height: 1 });
        assert.equal(first.scene, 'main');
        assert.equal(first.time, 0);
        assert.deepEqual(
            first.nodes.map((n) => n.id),
            ['marker']
        );
        for (const tick of [8, 21]) {
            const result = capturePose(p, tick === 21 ? { take: 'walk' } : { take: 'walk', tick });
            const sample = trace.samples[tick - 1];
            assert.equal(result.scene, 'bay');
            assert.equal(result.scene, sample.scene);
            close([result.time], [sample.time]);
            for (const name of ['hero', 'falling'])
                close(find(result, name).matrix.slice(12, 15), sample.positions[name]);
            const [x, y, z] = sample.player;
            close(result.camera.matrix.slice(12), [x, y + 2, z + 6, 1]);
            assert.equal(
                result.nodes.some((n) => n.id === 'beacon'),
                tick === 21
            );
            assert.equal(
                result.nodes.some((n) => n.id === 'panes@1'),
                tick === 8
            );
        }
        assert.ok(trace.samples.at(-1).positions.falling[1] < 7.8);
    }
);

test(
    'headless poses retain sail motion through a scene cycle without drawing buffers',
    native,
    async () => {
        const p = game();
        p.meshes.ocean = { kind: 'plane', size: [45, 45], segments: 8, rings: 8 };
        p.meshes.hull = { kind: 'box', size: [1, 1, 2] };
        p.textures.ink = {
            kind: 'finish',
            size: 32,
            colors: ['#122f53', '#259a98'],
            finish: { kind: 'brushed' },
        };
        p.materials.paint = { color: '#ffffff', texture: 'ink' };
        p.materials.sea = {
            color: '#18aaaf',
            water: {
                depth: '#126685',
                foam: '#fbffff',
                speed: 1.2,
                frequency: 0.6,
                amplitude: 0.7,
            },
        };
        p.scenes.main.cues.shift.next = 'sail';
        p.scenes.sail = {
            camera: { position: [0, 2, 6], target: [0, 0, 0], follow: 'boat' },
            nodes: {
                waves: { mesh: 'ocean', material: 'sea' },
                boat: { mesh: 'hull', material: 'paint' },
            },
            game: { player: 'boat', mode: 'sail', speed: 3, water: 'waves' },
            cues: { exit: { at: 0.1, next: 'bay' } },
        };
        p.scenes.bay.cues.return = { at: 5, next: 'main' };
        const compiled = await compileProject(p);
        const trace = traceTake(compiled, 'walk', 1, ['boat']);
        // Leave the full draw buffers to the renderer. Reading either here would
        // require a second payload even though the boat has no collision shape.
        const unavailable = () => assert.fail('Unexpected draw-only buffer read');
        Object.defineProperty(compiled.textures.ink, 'data', { get: unavailable });
        Object.defineProperty(compiled.meshes, 'hull', { get: unavailable });
        const boat = capturePose(compiled, { take: 'walk', tick: 8 });
        assert.equal(boat.scene, 'sail');
        close(find(boat, 'boat').matrix.slice(12, 15), trace.samples[7].positions.boat);
        assert.equal(capturePose(compiled, { take: 'walk' }).scene, 'bay');
        assert.equal(compiled.scenes.sail.nodes[1].mesh, 'hull');
    }
);
