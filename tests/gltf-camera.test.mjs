import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '../src/compile.ts';
import { emptyProject } from '../src/project.ts';
import { exportGlb } from '../src/gltf.ts';

function cameraData(bytes) {
    const file = Buffer.from(bytes);
    const end = 20 + file.readUInt32LE(12);
    const doc = JSON.parse(file.subarray(20, end).toString());
    const index = doc.nodes.findIndex((n) => n.camera === 0);
    const camera = doc.nodes[index];
    const channels = {};
    const animation = doc.animations?.[0];
    const floats = (id, width) => {
        const accessor = doc.accessors[id];
        const start =
            end + 8 + doc.bufferViews[accessor.bufferView].byteOffset + (accessor.byteOffset ?? 0);
        return Array.from({ length: accessor.count }, (_, i) =>
            Array.from({ length: width }, (_, k) => file.readFloatLE(start + 4 * (width * i + k)))
        );
    };
    for (const c of animation?.channels ?? []) {
        if (c.target.node !== index) continue;
        const { input, output, interpolation } = animation.samplers[c.sampler];
        const times = floats(input, 1).flat(),
            values = floats(output, c.target.path === 'rotation' ? 4 : 3);
        assert.equal(values.length, times.length * (interpolation === 'CUBICSPLINE' ? 3 : 1));
        assert.ok(times.every((t, i) => Number.isFinite(t) && t >= 0 && (!i || t > times[i - 1])));
        assert.equal(channels[c.target.path], undefined);
        channels[c.target.path] = { times, values, interpolation };
    }
    const keys = channels.rotation?.values ?? [];
    for (const [i, q] of keys.entries()) {
        assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-6);
        if (i) assert.ok(dot(q, keys[i - 1]) >= -1e-7);
    }
    return { doc, camera, ...channels };
}

const dot = (a, b) => a.reduce((s, n, i) => s + n * b[i], 0);
const cross = ([x, y, z], [r, s, t]) => [y * t - z * s, z * r - x * t, x * s - y * r];
const unit = (v) => v.map((x) => x / Math.hypot(...v));
const diff = (a, b) => a.map((v, i) => v - b[i]);

// Independent player reference, using the player basis.
// Y-up camera looking down local -Z, with world +Z as the fallback up axis.
function player(track, fallback, time) {
    if (!track) return fallback;
    const { keys, interpolation } = track;
    const i = keys.findLastIndex((k) => k[0] <= time);
    if (i < 0 || i === keys.length - 1 || interpolation === 'step')
        return keys[Math.max(i, 0)].slice(1);
    const t = (time - keys[i][0]) / (keys[i + 1][0] - keys[i][0]);
    return [1, 2, 3].map((k) => {
        const a = keys[i][k],
            b = keys[i + 1][k];
        if (interpolation === 'cubic') {
            const p = keys[Math.max(0, i - 1)][k],
                n = keys[Math.min(i + 2, keys.length - 1)][k];
            return (
                a +
                0.5 * t * (b - p + t * (2 * p - 5 * a + 4 * b - n + t * (-p + 3 * a - 3 * b + n)))
            );
        }
        return a + (b - a) * (interpolation === 'smooth' ? t * t * (3 - 2 * t) : t);
    });
}

// Decode the actual accessor data with glTF interpolation, including
// tangent derivatives in seconds and shortest-arc quaternion SLERP.
function sample(sampler, fallback, time) {
    if (!sampler) return fallback;
    const { times, values, interpolation } = sampler;
    const at = (i) => values[interpolation === 'CUBICSPLINE' ? 3 * i + 1 : i];
    const i = times.findLastIndex((t) => t <= time);
    if (i < 0 || i === times.length - 1 || interpolation === 'STEP') return at(Math.max(i, 0));
    const a = at(i),
        b = at(i + 1);
    const dt = times[i + 1] - times[i],
        t = (time - times[i]) / dt;
    if (interpolation === 'CUBICSPLINE')
        return a.map(
            (v, k) =>
                (1 - t) ** 2 * ((1 + 2 * t) * v + t * dt * values[3 * i + 2][k]) +
                t * t * ((3 - 2 * t) * b[k] - (1 - t) * dt * values[3 * i + 3][k])
        );
    if (a.length === 4) {
        const c = dot(unit(a), unit(b));
        const angle = Math.acos(Math.min(1, Math.abs(c)));
        if (angle > 1e-6)
            return unit(
                a.map(
                    (x, k) =>
                        Math.sin((1 - t) * angle) * x +
                        (c < 0 ? -1 : 1) * Math.sin(t * angle) * b[k]
                )
            );
    }
    return a.map((v, k) => v + (b[k] - v) * t);
}

function errors(stage, glb, times) {
    const path = (property) =>
        stage.channels.find((t) => t.node === 'camera' && t.property === property);
    const move = path('position'),
        aim = path('target');
    let position = 0,
        degrees = 0;
    for (const t of times) {
        const eye = player(move, stage.camera.position, t),
            target = player(aim, stage.camera.target, t);
        const z = unit(diff(eye, target)),
            x = unit(cross(Math.abs(z[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0], z)),
            y = cross(z, x);
        const [i, j, k, w] = unit(sample(glb.rotation, glb.camera.rotation, t));
        const trace =
            dot(x, [1 - 2 * (j * j + k * k), 2 * (i * j + w * k), 2 * (i * k - w * j)]) +
            dot(y, [2 * (i * j - w * k), 1 - 2 * (i * i + k * k), 2 * (j * k + w * i)]) +
            dot(z, [2 * (i * k + w * j), 2 * (j * k - w * i), 1 - 2 * (i * i + j * j)]);
        degrees = Math.max(
            degrees,
            (Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180) / Math.PI
        );
        position = Math.max(
            position,
            Math.hypot(...diff(eye, sample(glb.translation, glb.camera.translation, t)))
        );
    }
    return { position, degrees };
}

function camera(tracks, duration = 4) {
    const p = emptyProject();
    p.scenes.main.camera = { position: [0, 0, 0], target: [0, 0, -1], fov: 36 };
    p.clips.shot = { duration, tracks: tracks.map((t) => ({ ...t, node: 'camera' })) };
    p.scenes.main.clips = ['shot'];
    return p;
}

async function shot(p) {
    const compiled = await compileProject(p);
    const bytes = exportGlb(compiled);
    const glb = cameraData(bytes);
    return { stage: compiled.scenes.main, glb, bytes };
}

function verify({ stage, glb }, times) {
    const result = errors(stage, glb, times);
    assert.ok(result.position < 0.00001, JSON.stringify(result));
    assert.ok(result.degrees < 0.004, JSON.stringify(result));
    return result;
}

test('camera position and target can have distinct clocks, delayed first keys and nonuniform curves', async (context) => {
    const p = camera(
        [
            {
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0.5, 5, 4, 8],
                    [1, -1, 2, 7],
                    [2.375, -2, 3, 6],
                    [4.5, -4, 4, 8],
                ],
            },
        ],
        5
    );
    p.scenes.main.nodes.prop = {};
    p.clips.aim = {
        duration: 6,
        tracks: [
            {
                node: 'camera',
                property: 'target',
                interpolation: 'smooth',
                keys: [
                    [0, 1, 1, 0],
                    [1.625, -1, 1, 0],
                    [3.25, 0, 3, -1],
                    [5.75, 2, 2, 1],
                ],
            },
            {
                node: 'prop',
                property: 'position',
                keys: [
                    [0, 0, 0, 0],
                    [2, 1, 1, 1],
                ],
            },
        ],
    };
    p.scenes.main.clips.push('aim');
    const result = await shot(p);
    const { glb } = result;
    assert.deepEqual(glb.camera.translation, [5, 4, 8]);
    assert.deepEqual(glb.translation.times, [0.5, 1, 2.375, 4.5, 5]);
    assert.equal(glb.translation.interpolation, 'CUBICSPLINE');
    assert.equal(glb.rotation.interpolation, 'LINEAR');
    assert.equal(glb.rotation.times[0], 0);
    assert.equal(glb.rotation.times.at(-1), 6);
    assert.equal(glb.doc.cameras[0].perspective.yfov, Math.PI / 5);
    const prop = glb.doc.nodes.findIndex((n) => n.name === 'prop');
    const { channels } = glb.doc.animations[0];
    assert.equal(channels.length, 3);
    assert.ok(channels.some((c) => c.target.node === prop && c.target.path === 'translation'));
    const measured = verify(
        result,
        Array.from({ length: 1441 }, (_, i) => i / 240)
    );
    context.diagnostic(JSON.stringify({ ...measured, keys: glb.rotation.times.length }));
    assert.deepEqual(result.bytes, (await shot(p)).bytes);
});

test('target-only cuts preserve position, square orthographic framing and the alternate up axis at both poles', async () => {
    const p = camera([
        {
            property: 'target',
            interpolation: 'step',
            keys: [
                [0, 0, 0, -1],
                [1, 0, 1, 0],
                [2, 0, -1, 0],
                [3, 0.01, -1, 0.025],
            ],
        },
    ]);
    p.scenes.main.camera.orthographic = 8;
    const result = await shot(p);
    const { glb } = result;
    assert.equal(glb.translation, undefined);
    assert.equal(glb.rotation.interpolation, 'STEP');
    assert.deepEqual(glb.rotation.times, [0, 1, 2, 3, 4]);
    assert.deepEqual(glb.doc.cameras[0].orthographic, {
        xmag: 4,
        ymag: 4,
        znear: 0.07,
        zfar: 4500,
    });
    verify(result, [0, 0.99999, 1, 1.8, 2, 2.99999, 3, 4]);
});

test('a moving eye looking at a fixed point keeps its full turn and its one-pass endpoint', async () => {
    const p = camera([
        {
            property: 'position',
            interpolation: 'cubic',
            keys: [
                [0, 0, 1, 4],
                [1, 4, 1, 0],
                [2, 0, 1, -4],
                [3, -4, 1, 0],
                [4, 0, 1, 4],
            ],
        },
    ]);
    p.scenes.main.camera.target = [0, 0, 0];
    p.scenes.main.camera.position = [0, 0, 5];
    p.clips.shot.loop = true;
    const result = await shot(p);
    const spins = result.glb.rotation.values;
    assert.ok(dot(spins[0], spins.at(-1)) < -0.99999);
    verify(
        result,
        Array.from({ length: 1201 }, (_, i) => i / 300)
    );
});

test('mixed continuous motion and cuts hold to the previous float32 time on either channel', async () => {
    for (const cuts of ['target', 'position']) {
        const result = await shot(
            camera([
                {
                    property: 'target',
                    interpolation: cuts === 'target' ? 'step' : 'smooth',
                    keys: [
                        [0, 0, 0, 0],
                        [1, -1, 1, 0],
                        [2, 1, 0, 1],
                    ],
                },
                {
                    property: 'position',
                    interpolation: cuts === 'position' ? 'step' : 'linear',
                    keys: [
                        [0, 0, 1, 4],
                        [1, 3, 1, 4],
                        [2, 0, 1, 3],
                    ],
                },
            ])
        );
        const times = result.glb.rotation.times;
        assert.ok(times.some((t) => t > 0.99 && t <= 0.9991));
        assert.ok(times.some((t) => t > 1.99 && t <= 1.9991));
        assert.equal(times[times.indexOf(1) - 1], 1 - 2 ** -24);
        assert.equal(times[times.indexOf(2) - 1], 2 - 2 ** -23);
        verify(result, [0, 0.7, 1 - 2 ** -24, 1, 1.15, 2 - 2 ** -23, 2, 4]);
    }
});

test('brief excursions into the pole cone are not lost between samples', async () => {
    const radius = Math.sqrt(1 / 0.999 ** 2 - 1);
    // A cubic passing just inside the cone at 1.13, outside even at
    // 1, 1.25, 1.5 and 1.75, with almost no change in forward direction.
    const keys = [0, 1, 2, 3].map((t) => [t, 0, 1, radius + 0.0001 * ((t - 1.13) ** 2 - 0.0016)]);
    const result = await shot(camera([{ property: 'target', interpolation: 'cubic', keys }], 3));
    verify(result, [0, 0.75, 1, 1.08, 1.11, 1.13, 1.15, 1.18, 1.25, 2, 3]);
});

test('adjacent float32 keys at long durations remain increasing and every authored pose survives', async () => {
    const keys = [
        [0, 0, 0, -1],
        [65536, 1, 1, -1],
        [65536 + 1 / 128, -1, 0, -1],
        [86400, 0, 0, -1],
    ];
    const result = await shot(camera([{ property: 'target', keys }], 86400));
    verify(
        result,
        keys.map((k) => k[0])
    );
    assert.ok(result.glb.rotation.times.includes(65536 + 1 / 128));
});

test('an eye-to-target collapse and an excessive orientation budget fail explicitly', async () => {
    // At 1.13 only the target distance changes. The orientation probes alone
    // cannot detect that the player would hold its previous pose.
    const keys = [0, 1, 2, 3].map((t) => [t, 0, 0, -0.00315 - 0.05 * (t - 1.13) ** 2]);
    await assert.rejects(
        shot(camera([{ property: 'target', interpolation: 'cubic', keys }], 3)),
        /distinct target/
    );
    const turns = Array.from({ length: 512 }, (_, i) => [i, i % 2 ? 1 : -1, 0, -0.2]);
    await assert.rejects(shot(camera([{ property: 'target', keys: turns }], 512)), /sample budget/);
});
