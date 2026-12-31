import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject } from '../src/compile.ts';
import { emptyProject } from '../src/project.ts';
import { exportGlb } from '../src/gltf.ts';
import { animation } from '../src/gltf/animation.ts';

function decode(bytes) {
    const file = Buffer.from(bytes);
    const end = 20 + file.readUInt32LE(12);
    const doc = JSON.parse(file.subarray(20, end));
    const [{ samplers, channels }] = doc.animations;
    function floats(index) {
        const { bufferView, componentType } = doc.accessors[index];
        assert.equal(componentType, 5126);
        const { byteOffset, byteLength } = doc.bufferViews[bufferView];
        return Array.from({ length: byteLength / 4 }, (_, i) =>
            file.readFloatLE(end + 8 + byteOffset + 4 * i)
        );
    }
    const curves = samplers.map(({ input, output, interpolation }) => {
        const times = floats(input);
        assert.ok(times.every((t, i) => t >= 0 && (!i || t > times[i - 1])));
        const values = floats(output);
        const width = values.length / times.length / (interpolation === 'CUBICSPLINE' ? 3 : 1);
        assert.ok(Number.isInteger(width) && values.every(Number.isFinite));
        return { times, values, width, interpolation };
    });
    return Object.fromEntries(
        channels.map(({ target, sampler }) => [
            doc.nodes[target.node].name + '.' + target.path,
            curves[sampler],
        ])
    );
}

// Evaluate the default glTF Hermite sampler directly from its binary tangents.
function hermite({ times, width, values }, t) {
    const a = Math.max(
        0,
        times.findLastIndex((time) => time <= t)
    );
    const b = Math.min(times.length - 1, a + 1);
    const dt = times[b] - times[a];
    const u = dt ? (t - times[a]) / dt : 0;
    return Array.from({ length: width }, (_, k) => {
        const p = (3 * a + 1) * width + k,
            q = (3 * b + 1) * width + k;
        return (
            (1 + 2 * u) * (1 - u) ** 2 * values[p] +
            (3 - 2 * u) * u ** 2 * values[q] +
            dt * (u * (1 - u) ** 2 * values[p + width] - (1 - u) * u ** 2 * values[q - width])
        );
    });
}

function film() {
    const p = emptyProject();
    p.meshes.base = { kind: 'box', size: [1, 1, 1] };
    p.meshes.tall = { kind: 'box', size: [1, 2, 1] };
    p.meshes.long = { kind: 'box', size: [2, 1, 1] };
    p.models.actor = {
        nodes: { body: { mesh: 'base', morph: { targets: ['tall', 'long'] } } },
        clips: ['body'],
    };
    p.clips.body = {
        duration: 3,
        tracks: [
            {
                node: 'body',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0.103, 0, 1, 2],
                    [0.8, 1, 2, 3],
                    [2.5, 0, 0, 1],
                ],
            },
            {
                node: 'body',
                property: 'scale',
                interpolation: 'smooth',
                keys: [
                    [0, 1, 1, 1],
                    [1.307, 2, 1, 2],
                    [2, 1, 3, 1],
                ],
            },
            {
                node: 'body',
                property: 'rotation',
                interpolation: 'cubic',
                keys: [
                    [0, 0, 0, 0],
                    [1, 0, 2 * Math.PI, 0],
                ],
            },
            {
                node: 'body',
                property: 'weights',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 0],
                    [1, 0.5, 0.25],
                    [2, 0, 1],
                ],
            },
        ],
    };
    p.scenes.main.nodes = {
        row: { model: 'actor', repeat: { kind: 'line', count: 2, step: [1, 0, 0] } },
        plain: {},
    };
    p.scenes.main.camera = { position: [0, 0, 6], target: [0, 0, 0] };
    p.scenes.main.clips = ['shot'];
    p.clips.shot = {
        duration: 3,
        tracks: [
            {
                node: 'camera',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, 0, 0, 6],
                    [1.375, 2, 1, 5],
                    [2.409, 4, 0, 3],
                ],
            },
            {
                node: 'camera',
                property: 'target',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 0, 0],
                    [3, 1, 0, 0],
                ],
            },
            {
                node: 'plain',
                property: 'position',
                interpolation: 'step',
                keys: [
                    [0, 1, 0, 0],
                    [2, 0, 0, 1],
                ],
            },
            {
                node: 'plain',
                property: 'scale',
                keys: [
                    [0, 1, 1, 1],
                    [3, 3, 3, 3],
                ],
            },
        ],
    };
    return p;
}

test('sampled GLB preserves authored times and evaluates Hermite between irregular keys', async () => {
    const compiled = await compileProject(film());
    const before = structuredClone(compiled);
    const bytes = exportGlb(compiled);
    const original = decode(bytes);
    const baked = exportGlb(compiled, 'main', { sampleRate: 120 });
    const out = decode(baked);
    assert.deepEqual(compiled, before);
    assert.deepEqual(baked, exportGlb(compiled, undefined, { sampleRate: 120 }));
    assert.deepEqual(bytes, exportGlb(compiled, 'main', {}));
    assert.deepEqual(Object.keys(out), Object.keys(original));
    for (const name of [
        'camera.rotation',
        'row@0/body.rotation',
        'plain.translation',
        'plain.scale',
    ]) {
        assert.deepEqual(out[name], original[name]);
    }
    assert.equal(out['plain.translation'].interpolation, 'STEP');
    assert.equal(out['plain.scale'].times.length, 2);
    assert.equal(out['row@0/body.weights'], out['row@1/body.weights']);
    assert.equal(out['row@0/body.weights'].width, 2);
    for (const name of [
        'camera.translation',
        'row@0/body.translation',
        'row@0/body.scale',
        'row@0/body.weights',
    ]) {
        const curve = out[name],
            source = original[name];
        assert.equal(source.interpolation, 'CUBICSPLINE');
        assert.equal(curve.interpolation, 'LINEAR');
        const stop = source.times.at(-2);
        const expected = new Set(source.times);
        for (let i = 0; i < stop * 120; i++) {
            const time = Math.fround(i / 120);
            if (time > source.times[0] && time < stop) expected.add(time);
        }
        assert.deepEqual(
            curve.times,
            [...expected].sort((a, b) => a - b)
        );
        for (const [i, t] of curve.times.entries()) {
            const start = i * curve.width;
            const sample = hermite(source, t);
            for (const [k, v] of sample.entries())
                assert.ok(Math.abs(v - curve.values[start + k]) < 1e-6);
            if (!i) continue;
            const mid = hermite(source, (curve.times[i - 1] + t) / 2);
            for (const [k, v] of mid.entries()) {
                const linear =
                    (curve.values[start + k] + curve.values[start - curve.width + k]) / 2;
                assert.ok(Math.abs(v - linear) < 0.00025, name + ' at ' + t);
            }
        }
    }
});

function scene(keys, count = 1) {
    const p = emptyProject();
    p.models.item = { nodes: { part: {} }, clips: ['move'] };
    p.scenes.main.nodes = {
        row: { model: 'item', repeat: { kind: 'line', count, step: [1, 0, 0] } },
    };
    p.clips.move = {
        duration: 86400,
        tracks: [{ node: 'part', property: 'position', interpolation: 'smooth', keys }],
    };
    return p;
}

test('float32 collisions retain authored values and skip duplicate ticks late in the day', async () => {
    const keys = [
        [86399.96875, 0, 0, 0],
        [86399.9765625, 2, 0, 0],
        [86400, 0, 0, 0],
    ];
    const compiled = await compileProject(scene(keys, 2));
    const out = decode(exportGlb(compiled, 'main', { sampleRate: 240 }))['row@0/part.translation'];
    assert.deepEqual(out.times, [86399.96875, 86399.9765625, 86399.984375, 86399.9921875, 86400]);
    assert.equal(out.values[3], 2);
    assert.ok(Math.abs(out.values[6] - 40 / 27) < 1e-6);
    compiled.scenes.main.channels[0].keys[1][0] = keys[0][0] + 0.001;
    assert.throws(() => exportGlb(compiled, 'main', { sampleRate: 120 }), /key times/);
});

test('grid work is charged once per visible sampler and excludes held tails', async () => {
    const p = scene(
        [
            [0, 1, 2, 3],
            [20, 3, 2, 1],
        ],
        100
    );
    p.scenes.main.nodes.hidden = { hidden: true };
    p.scenes.main.clips = ['unused'];
    p.clips.unused = {
        duration: 86400,
        tracks: [
            {
                node: 'hidden',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, 2, 1, 1],
                    [86400, 0, 0, 0],
                ],
            },
        ],
    };
    const result = decode(exportGlb(await compileProject(p), 'main', { sampleRate: 240 }));
    assert.equal(Object.keys(result).length, 100);
    assert.equal(new Set(Object.values(result)).size, 1);
    const curve = result['row@0/part.translation'];
    assert.equal(curve.times.length, 4802);
    assert.deepEqual(curve.times.slice(-2), [20, 86400]);
});

test('sample options are strict and the aggregate grid limit is checked before sampler allocation', async () => {
    const p = scene(
        [
            [0, 1, 1, 1],
            [650, 2, 3, 1],
        ],
        2
    );
    p.clips.move.tracks.push({
        node: 'part',
        property: 'scale',
        interpolation: 'cubic',
        keys: [
            [0, 1, 1, 1],
            [650, 2, 3, 1],
        ],
    });
    const compiled = await compileProject(p);
    for (const options of [
        null,
        [],
        { hz: 120 },
        ...[0, -2, 241, 0.5, NaN, Infinity, '60', null].map((sampleRate) => ({ sampleRate })),
    ]) {
        assert.throws(() => exportGlb(compiled, 'main', options), /glTF/);
    }
    assert.ok(exportGlb(compiled, 'main', { sampleRate: 1 }).length);
    assert.throws(() => exportGlb(compiled, 'main', { sampleRate: 240 }), /sample budget/);
    const ids = new Map([['row@0/part', 0]]);
    const bin = { accessor: () => assert.fail('preflight should reject before allocation') };
    assert.throws(
        () => animation(compiled.scenes.main, ids, new Map(), bin, undefined, 240),
        /sample budget/
    );
});
