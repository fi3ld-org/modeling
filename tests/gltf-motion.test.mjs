import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject } from '../src/compile.ts';
import { emptyProject } from '../src/project.ts';
import { exportGlb } from '../src/gltf.ts';
import { capturePose } from '../scripts/pose.mjs';

const tau = 2 * Math.PI;
const unit = (q) => q.map((v) => v / Math.hypot(...q));

// Read actual GLB accessor bytes and evaluate glTF LINEAR, STEP and quaternion
// interpolation independently of the authoring clock and Euler functions.
function decode(bytes) {
    const file = Buffer.from(bytes);
    const end = 20 + file.readUInt32LE(12);
    const doc = JSON.parse(file.subarray(20, end));
    const floats = (index) => {
        const { bufferView, componentType } = doc.accessors[index];
        assert.equal(componentType, 5126);
        const { byteOffset, byteLength } = doc.bufferViews[bufferView];
        return Array.from({ length: byteLength / 4 }, (_, i) =>
            file.readFloatLE(end + 8 + byteOffset + 4 * i)
        );
    };
    const curves = new Map();
    const anim = doc.animations[0];
    const data = anim.samplers.map(({ input, output, interpolation }) => {
        const times = floats(input),
            values = floats(output);
        assert.ok(['STEP', 'LINEAR'].includes(interpolation));
        assert.ok(values.every(Number.isFinite));
        assert.ok(times.every((t, i) => (!i ? t >= 0 : t > times[i - 1])));
        const width = values.length / times.length;
        assert.ok(Number.isInteger(width));
        return { times, values, width, interpolation };
    });
    for (const { target, sampler } of anim.channels) {
        const key = doc.nodes[target.node].name + '.' + target.path;
        assert.ok(!curves.has(key));
        curves.set(key, data[sampler]);
    }
    const at = (name, path, time, fallback) => {
        const curve = curves.get(name + '.' + path);
        if (!curve) return fallback;
        const { times, values, width, interpolation } = curve;
        const i = times.findLastIndex((t) => t <= time);
        const a = values.slice(i * width, (i + 1) * width);
        if (i === times.length - 1 || interpolation === 'STEP') return a;
        const b = values.slice((i + 1) * width, (i + 2) * width);
        const u = (time - times[i]) / (times[i + 1] - times[i]);
        if (path === 'rotation') {
            const dot = a.reduce((sum, v, k) => sum + v * b[k], 0);
            assert.ok(dot >= -1e-6);
            const theta = Math.acos(Math.min(1, dot));
            if (theta > 1e-6)
                return unit(
                    a.map((x, k) => Math.sin((1 - u) * theta) * x + Math.sin(u * theta) * b[k])
                );
        }
        return a.map((v, k) => v + u * (b[k] - v));
    };
    const parents = new Map();
    doc.nodes.forEach(({ children }, i) => children?.forEach((child) => parents.set(child, i)));
    function world(name, time, point) {
        const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
        let i = doc.nodes.findIndex((n) => n.name === name);
        assert.notEqual(i, -1);
        while (i !== undefined) {
            const n = doc.nodes[i];
            const q = at(n.name, 'rotation', time, n.rotation ?? [0, 0, 0, 1]);
            const move = at(n.name, 'translation', time, n.translation ?? [0, 0, 0]);
            const scale = at(n.name, 'scale', time, n.scale ?? [1, 1, 1]);
            const v = point.map((x, k) => x * scale[k]);
            const r = cross(q, v),
                s = cross(q, r);
            point = v.map((x, k) => x + 2 * (q[3] * r[k] + s[k]) + move[k]);
            i = parents.get(i);
        }
        return point;
    }
    return { curves, at, world };
}

function fixture() {
    const p = emptyProject();
    p.meshes.box = { kind: 'box', size: [1, 1, 1] };
    p.meshes.tall = { kind: 'box', size: [1, 2, 1] };
    p.models.toy = {
        nodes: {
            hub: {
                mesh: 'box',
                position: [1, 0, 0],
                motion: [
                    {
                        property: 'rotation',
                        wave: 'spin',
                        amount: [0, 0, -tau],
                        period: 0.83,
                        phase: 0.6,
                        delay: 0.31,
                    },
                    {
                        property: 'position',
                        wave: 'sin',
                        amount: [0.41, 0, 0.1],
                        period: 0.9,
                        phase: 0.7,
                        delay: 0.32,
                    },
                    { property: 'position', wave: 'pulse', amount: [0, 0.2, 0], period: 0.75 },
                ],
            },
            vane: {
                mesh: 'box',
                parent: 'hub',
                position: [0.75, 0, 0],
                rotation: [2, 0.7, 0.2],
                motion: [
                    { property: 'rotation', wave: 'sin', amount: [0.2, 0.1, 0], period: 0.61 },
                    { property: 'scale', wave: 'pulse', amount: [0, -1.2, 0], period: 1 },
                ],
            },
            flap: { mesh: 'box', morph: { targets: ['tall'] } },
        },
        clips: ['gesture'],
    };
    p.clips.gesture = {
        duration: 1,
        loop: true,
        tracks: [
            {
                node: 'hub',
                property: 'rotation',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 0, 0],
                    [0.65, 0, 0.32, 0],
                    [1, 0, 0, 0],
                ],
            },
            {
                node: 'hub',
                property: 'position',
                interpolation: 'step',
                keys: [
                    [0, 0, 0, 0],
                    [0.5, 0.9, 0, 0],
                    [1, 0, 0, 0],
                ],
            },
            {
                node: 'vane',
                property: 'scale',
                keys: [
                    [0, 1, 1, 1],
                    [1, 1, 0.9, 1],
                ],
            },
            {
                node: 'flap',
                property: 'weights',
                interpolation: 'smooth',
                keys: [
                    [0, 0],
                    [1, 1],
                ],
            },
        ],
    };
    p.clips.camera = {
        duration: 1.75,
        loop: true,
        tracks: [
            {
                node: 'camera',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, 0, 1, 8],
                    [0.6, 0.5, 1.3, 7],
                    [1.75, 0, 1, 8],
                ],
            },
            {
                node: 'camera',
                property: 'target',
                keys: [
                    [0, 0, 0, 0],
                    [1.75, 0, 1, 0],
                ],
            },
        ],
    };
    p.scenes.main.clips = ['camera'];
    p.scenes.main.nodes = {
        wheel: {
            model: 'toy',
            repeat: { kind: 'line', count: 2, step: [2, 0, 0], rotation: [0, 0.4, 0] },
        },
        hidden: { model: 'toy', hidden: true },
    };
    return p;
}

const duration = 2.37;
const options = { motionDuration: duration };
function near(actual, expected, tolerance = 0.0004) {
    const error = Math.hypot(...actual.map((n, k) => n - expected[k]));
    assert.ok(error < tolerance, `${actual} vs ${expected}, error ${error}`);
}

test('one visible channel per local property combines clips, repeated phases and delayed motion', async () => {
    const p = await compileProject(fixture());
    const before = structuredClone(p);
    const ordinary = exportGlb(p);
    const bytes = exportGlb(p, 'main', options);
    assert.deepEqual(p, before);
    assert.deepEqual(bytes, exportGlb(p, undefined, { ...options, sampleRate: 120 }));
    assert.deepEqual(ordinary, exportGlb(p, undefined, {}));
    const { curves, at } = decode(bytes);
    assert.equal(curves.size, 12);
    for (const [name, curve] of curves) {
        assert.ok(!name.includes('hidden'));
        assert.equal(curve.times[0], 0);
        assert.equal(curve.times.at(-1), Math.fround(duration));
    }
    for (const path of ['hub.rotation', 'hub.translation'])
        assert.notEqual(curves.get('wheel@0/' + path), curves.get('wheel@1/' + path));
    for (const path of ['vane.rotation', 'vane.scale', 'flap.weights'])
        assert.equal(curves.get('wheel@0/' + path), curves.get('wheel@1/' + path));
    for (const t of [0, 0.045, 0.32, 0.499, 0.5, 0.87, 0.999, 1, 1.43, 1.501, 2, 2.37]) {
        const u = t % 1;
        near(at('wheel@0/flap', 'weights', t), [u * u * (3 - 2 * u)]);
        for (const i of [0, 1]) {
            const sin = Math.sin((tau * Math.max(0, t - 0.32)) / 0.9 + 0.7 * i);
            near(at('wheel@' + i + '/hub', 'translation', t), [
                (u >= 0.5 ? 0.9 : 0) + 0.41 * sin,
                0.1 * (1 + Math.sin((tau * t) / 0.75)),
                0.1 * sin,
            ]);
        }
    }
    near(at('wheel@1/vane', 'scale', 0.25), [1, 0.001, 1]);
});

test(
    'GLB node transforms at sampled and intermediate times agree with Godot',
    { skip: !process.env.GODOT },
    async () => {
        const p = await compileProject(fixture());
        const { world } = decode(exportGlb(p, undefined, options));
        for (const time of [0, 0.407, 0.499, 0.5, 1, 1.442, 1.75, 2.37]) {
            const pose = capturePose(p, { time });
            for (const { id, matrix } of [
                ...pose.nodes,
                { id: 'camera', matrix: pose.camera.matrix },
            ]) {
                near(world(id, time, [0, 0, 0]), matrix.slice(12, 15));
                for (let axis = 0; axis < 3; axis++) {
                    const point = [0, 0, 0];
                    point[axis] = 1;
                    near(
                        world(id, time, point),
                        matrix.slice(12, 15).map((x, i) => x + matrix[4 * axis + i])
                    );
                }
            }
        }
    }
);

test('a slow requested grid cannot erase full turns, rapid oscillations or short smooth transitions', async () => {
    const source = emptyProject();
    source.scenes.main.nodes = {
        spin: {
            motion: [
                { property: 'rotation', wave: 'spin', amount: [0, 0, 4 * tau], period: 0.5 },
                { property: 'position', wave: 'sin', amount: [0, 1, 0], period: 0.125 },
            ],
        },
        flick: {},
    };
    source.scenes.main.clips = ['fast'];
    source.clips.fast = {
        duration: 0.5,
        tracks: [
            {
                node: 'flick',
                property: 'position',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 0, 0],
                    [0.002, 1, 0, 0],
                ],
            },
        ],
    };
    const p = await compileProject(source);
    const { at, world, curves } = decode(
        exportGlb(p, undefined, { motionDuration: 1, sampleRate: 1 })
    );
    near(at('flick', 'translation', 0.0005), [0.15625, 0, 0]);
    assert.ok(curves.get('spin.rotation').times.length > 32);
    for (const t of [0.013, 0.05, 0.123, 0.249, 0.75, 0.777, 0.954]) {
        const angle = 8 * t * tau;
        near(world('spin', t, [1, 0, 0]), [Math.cos(angle), 2 * Math.sin(angle), 0]);
    }
});

test('a linear loop keeps its approach if an editor merges the two keys at a cut', async () => {
    const p = emptyProject();
    p.scenes.main.nodes = { carriage: {} };
    p.scenes.main.clips = ['ride'];
    const duration = 16.8;
    p.clips.ride = {
        duration,
        loop: true,
        tracks: [
            {
                node: 'carriage',
                property: 'position',
                keys: [
                    [0, -42, 0, 0],
                    [duration, 42, 0, 0],
                ],
            },
        ],
    };
    const { at, curves } = decode(
        exportGlb(await compileProject(p), undefined, { motionDuration: 2 * duration })
    );
    const channel = curves.get('carriage.translation');
    assert.equal(channel.interpolation, 'LINEAR');
    for (const cut of [Math.fround(duration), Math.fround(2 * duration)]) {
        const index = channel.times.indexOf(cut);
        const left = channel.times[index - 1];
        assert.ok(left < cut && cut - left < 0.00001);
        near(at('carriage', 'translation', left), [42, 0, 0]);
        near(at('carriage', 'translation', cut), [-42, 0, 0]);
    }
    // At 12–120 fps Blender 5.3 can keep the earlier time and the later value.
    for (const fps of [12, 24, 30, 60, 120]) {
        const times = [];
        const values = [];
        channel.times.forEach((time, i) => {
            if (times.length && (time - times.at(-1)) * fps < 0.01) values.length -= 3;
            else times.push(time);
            values.push(...channel.values.slice(3 * i, 3 * i + 3));
        });
        curves.set('carriage.translation', { ...channel, times, values });
        for (const base of [0, duration]) {
            for (const time of [0.2, 8.4, 16.793]) {
                near(at('carriage', 'translation', base + time), [-42 + time * 5, 0, 0]);
            }
        }
    }
});

test('a stepped channel loops at the boundary, clips at the requested end and holds delayed first keys', async () => {
    const p = emptyProject();
    p.scenes.main.nodes = { box: {} };
    p.scenes.main.clips = ['jumps'];
    p.clips.jumps = {
        duration: 0.5,
        loop: true,
        tracks: [
            {
                node: 'box',
                property: 'position',
                interpolation: 'step',
                keys: [
                    [0.125, 1, 0, 0],
                    [0.375, 2, 0, 0],
                    [0.5, 3, 0, 0],
                ],
            },
        ],
    };
    const project = await compileProject(p);
    const { curves, at } = decode(exportGlb(project, undefined, { motionDuration: 0.9 }));
    const path = curves.get('box.translation');
    assert.equal(path.interpolation, 'STEP');
    assert.equal(path.times.at(-1), Math.fround(0.9));
    for (const time of [0, 0.125, 0.375, 0.499, 0.5, 0.7, 0.875]) {
        near(at('box', 'translation', time), [time % 0.5 < 0.375 ? 1 : 2, 0, 0]);
    }
    assert.equal(decode(exportGlb(project)).curves.get('box.translation').times.at(-1), 0.5);
});

test('motion budget counts equal samplers once and skips the complete hidden subtree', async () => {
    const source = emptyProject();
    const spin = { property: 'rotation', wave: 'spin', amount: [0, 0, tau], period: 1 };
    source.models.row = { nodes: { part: { motion: [spin] } } };
    source.models.omitted = { nodes: { driver: { motion: [{ ...spin, driver: 'stride' }] } } };
    source.scenes.main.nodes = {
        row: { model: 'row', repeat: { kind: 'line', count: 200, step: [1, 0, 0] } },
        hidden: { model: 'omitted', hidden: true },
    };
    const result = decode(
        exportGlb(await compileProject(source), undefined, { motionDuration: 10 })
    );
    assert.equal(result.curves.size, 200);
    assert.equal(new Set(result.curves.values()).size, 1);
    source.scenes.main.nodes.hidden.hidden = false;
    const visible = await compileProject(source);
    assert.throws(() => exportGlb(visible, undefined, options), /controller/);
    source.models.row.nodes.part.motion = [
        { property: 'position', wave: 'sin', amount: [1, 0, 0], period: 0.01 },
    ];
    delete source.scenes.main.nodes.hidden;
    const excessive = await compileProject(source);
    assert.throws(
        () => exportGlb(excessive, undefined, { motionDuration: 240 }),
        /motion sample budget/
    );
});

test('duration, late key collisions and dependencies on the live player fail explicitly', async () => {
    const source = emptyProject();
    source.scenes.main.nodes = { subject: {}, target: { position: [0, 0, -1] } };
    const p = await compileProject(source);
    for (const motionDuration of [0, 0.0001, -1, 241, Infinity, NaN, null, '1'])
        assert.throws(() => exportGlb(p, undefined, { motionDuration }), /motionDuration/);
    const stage = p.scenes.main;
    for (const fields of [
        { aim: { target: 'target' } },
        { ik: { joint: 'arm', tip: 'hand', target: 'target', pole: 'elbow' } },
        { fabric: {} },
        { body: { kind: 'rigid', shape: 'box' } },
        { motion: [{ property: 'rotation', amount: [0, 1, 0], wave: 'pose', driver: 'steer' }] },
    ]) {
        stage.nodes[0] = { id: 'subject', ...fields };
        assert.throws(() => exportGlb(p, undefined, options), /glTF motion/);
        assert.doesNotThrow(() => exportGlb(p));
    }
    stage.nodes[0] = { id: 'subject' };
    for (const fields of [
        { game: { player: 'subject' } },
        { cues: { next: { at: 1 } } },
        { camera: { ...stage.camera, follow: 'subject' } },
        { camera: { ...stage.camera, smoothing: 1 } },
    ]) {
        const q = { ...p, scenes: { main: { ...stage, ...fields } } };
        assert.throws(() => exportGlb(q, undefined, options), /glTF motion/);
    }
    stage.channels = [
        {
            node: 'subject',
            property: 'position',
            duration: 1,
            loop: true,
            keys: [
                [0, 0, 0, 0],
                [1e-8, 1, 0, 0],
            ],
        },
    ];
    assert.throws(() => exportGlb(p, undefined, options), /key time precision/);
});
