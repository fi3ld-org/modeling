import assert from 'node:assert/strict';
import test from 'node:test';
import { clothBasis } from '../src/gltf/clothBasis.ts';

const f = Math.fround;
const channels = ['positions', 'normals'];
const shift = (values, baseX = 0) => {
    const base = {
        positions: [baseX, 0, 0, 0, 1, 0, 0, 0, 1],
        normals: [1, 0, 0, 1, 0, 0, 1, 0, 0],
    };
    const frames = {
        positions: Float32Array.from(values.flatMap((x) => [x, ...base.positions.slice(1)])),
        normals: Float32Array.from(values.flatMap(() => base.normals)),
    };
    return { base, frames };
};

function wind({ count = 1009, amplitude = 0.08, offset = 0, width = 31, height = 9 } = {}) {
    const size = width * height * 3;
    const base = { positions: new Float32Array(size), normals: new Float32Array(size) };
    const frames = {
        positions: new Float32Array(size * count),
        normals: new Float32Array(size * count),
    };
    for (let i = 0; i < width * height; i++) {
        const u = (i % width) / (width - 1),
            v = Math.floor(i / width) / (height - 1);
        base.positions[3 * i] = u;
        base.positions[3 * i + 1] = v;
        base.positions[3 * i + 2] = offset;
        base.normals[3 * i + 2] = 1;
        for (let t = 0; t < count; t++) {
            const k = t * size + 3 * i,
                a = (t * Math.PI * 2) / (count - 1),
                s = Math.sin(a + Math.PI * u),
                c = Math.cos(a + Math.PI * u);
            frames.positions[k] = u;
            frames.positions[k + 1] = v;
            frames.positions[k + 2] = offset + amplitude * (u * u * s + 0.25 * u * Math.sin(2 * a));
            const dz = amplitude * (2 * u * s + Math.PI * u * u * c + 0.25 * Math.sin(2 * a));
            const r = 1 / Math.hypot(dz, 1);
            frames.normals[k] = -dz * r;
            frames.normals[k + 2] = r;
        }
    }
    return { base, frames };
}

// Independent reader, including each rounding in GLB shape subtraction.
// Compare three legal accumulation orders and measure the angular error
// with unit-vector chord length instead of a cross product.
function checkClip({ base, frames }, basis) {
    assert.ok(basis);
    const { targets, weights } = basis;
    const size = base.positions.length;
    assert.equal(weights.length, frames.positions.length / size);
    assert.ok(targets.length >= 1 && targets.length <= 96);
    for (const row of weights) {
        assert.equal(row.length, targets.length);
        for (const x of row) assert.ok(x >= 0 && x <= 1 && f(x) === x);
    }
    let position = 0,
        degrees = 0;
    for (const key of channels) {
        const original = Float32Array.from(base[key]);
        const deltas = targets.map((target) => {
            assert.equal(target[key].length, size);
            return Float32Array.from(target[key], (x, i) => f(x) - original[i]);
        });
        const xyz = new Float64Array(3);
        for (const [t, row] of weights.entries()) {
            for (let i = 0; i < size; i += 3)
                for (let method = 0; method < 3; method++) {
                    for (let j = 0; j < 3; j++) {
                        const k = i + j;
                        let value = method === 2 ? 0 : original[k];
                        for (let r = 0; r < row.length; r++) {
                            const change = row[r] * deltas[r][k];
                            value = method === 0 ? value + change : f(value + f(change));
                        }
                        xyz[j] = method === 2 ? f(value + original[k]) : value;
                    }
                    const offset = t * size + i;
                    const x = frames[key][offset],
                        y = frames[key][offset + 1],
                        z = frames[key][offset + 2];
                    if (key === 'positions') {
                        position = Math.max(
                            position,
                            Math.hypot(x - xyz[0], y - xyz[1], z - xyz[2])
                        );
                    } else {
                        const a = Math.hypot(x, y, z),
                            b = Math.hypot(xyz[0], xyz[1], xyz[2]);
                        const chord = Math.hypot(
                            x / a - xyz[0] / b,
                            y / a - xyz[1] / b,
                            z / a - xyz[2] / b
                        );
                        degrees = Math.max(degrees, (2 * Math.asin(chord / 2) * 180) / Math.PI);
                    }
                }
        }
    }
    assert.ok(position < 0.001 && degrees < 1);
    assert.ok(Math.abs(position - basis.maxPositionError) < 1e-11);
    assert.ok(Math.abs(degrees - basis.maxNormalDegrees) < 1e-10);
}

test('small clips use exact absolute targets and reuse base or duplicate poses', () => {
    const clip = shift([0, 0.5, -0.5, 0.5, 0]);
    const snapshot = structuredClone(clip);
    const result = clothBasis(clip.base, clip.frames);
    assert.deepEqual(result.weights, [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 0],
        [0, 0],
    ]);
    assert.deepEqual(result.targets[0].positions, [0.5, 0, 0, 0, 1, 0, 0, 0, 1]);
    assert.deepEqual(result.targets[1].normals, clip.base.normals);
    checkClip(clip, result);
    assert.deepEqual(clip, snapshot);
    result.targets[0].positions[0] = 10;
    assert.deepEqual(clip, snapshot);
});

test('one frame and a stationary maximum-duration track retain a valid shape channel', () => {
    for (const count of [1, 1441]) {
        const { base, frames } = shift(Array(count).fill(0));
        const result = clothBasis(base, frames);
        assert.equal(result.targets.length, 1);
        assert.deepEqual(result.targets[0], base);
        assert.equal(result.weights.length, count);
        assert.ok(result.weights.every((row) => row[0] === 0));
        assert.equal(result.maxPositionError, 0);
        assert.equal(result.maxNormalDegrees, 0);
    }
});

test('two signed orthogonal motions use only three targets with legal individual sliders', () => {
    const count = 121;
    const clip = shift(Array.from({ length: count }, (_, i) => Math.sin(i * 0.07)));
    for (let i = 0; i < count; i++) clip.frames.positions[i * 9 + 4] += Math.cos(i * 0.13);
    const result = clothBasis(clip.base, clip.frames);
    assert.equal(result.targets.length, 3);
    assert.ok(result.weights.some((row) => row.reduce((x, y) => x + y, 0) > 1));
    checkClip(clip, result);
    assert.deepEqual(result, clothBasis(clip.base, clip.frames));
});

test('a travelling cloth wave preserves every vertex and analytical normal within tolerance', () => {
    const clip = wind({ width: 17, height: 4, count: 241 });
    const result = clothBasis(clip.base, clip.frames);
    checkClip(clip, result);
    const packed = (2 * clip.base.positions.length + result.weights.length) * result.targets.length;
    const raw = 2 * clip.frames.positions.length;
    assert.ok(packed < 0.1 * raw);
    assert.ok(result.maxNormalDegrees > 0);
});

test('preserve a small signed motion across large excursions and reject unsafe cancellation', () => {
    const clip = shift([-90000, -1, 0, 0.002, 1, 90000, -90000, -1, 0, 0.002, 1, 90000]);
    const result = clothBasis(clip.base, clip.frames);
    checkClip(clip, result);
    assert.equal(result.targets.length, 2);
    assert.ok(result.maxPositionError < 1e-6);
    // Relative to this large rest position, the requested displacement
    // cannot be represented even with one raw target per frame.
    const unsafe = shift([0.002], 100000);
    for (const exact of [false, true])
        assert.throws(() => clothBasis(unsafe.base, unsafe.frames, exact), /precision/);
});

test('retry in signed pairs when one shared offset would erase millimetre details', () => {
    const clip = shift([-90000, 0, 0.002, 0, 90000, 0, -1, 0, 1, 0, 0, 0]);
    for (const [t, x] of [75000, -75000, 0.003, 1, -1, 0].entries())
        clip.frames.positions[9 * (2 * t + 1) + 3] = x;
    const result = clothBasis(clip.base, clip.frames);
    checkClip(clip, result);
    assert.equal(result.targets.length, 4);
    assert.ok(result.maxPositionError < 1e-6);
});

test('do not classify a normal-only animation as stationary', () => {
    const clip = shift(Array(64).fill(0));
    for (let i = 0; i < 64; i++) {
        const a = (i * Math.PI) / 32;
        clip.frames.normals[9 * i] = Math.cos(a);
        clip.frames.normals[9 * i + 1] = Math.sin(a);
    }
    const result = clothBasis(clip.base, clip.frames);
    checkClip(clip, result);
    assert.equal(result.maxPositionError, 0);
    assert.ok(result.targets.length <= 3 && result.maxNormalDegrees < 0.0001);
});

test('fall back to sparse raw poses for shifted bases and high-rank motion', () => {
    const shifted = wind({ width: 11, height: 4, count: 100, offset: 90000 });
    assert.equal(clothBasis(shifted.base, shifted.frames), null);
    const positions = new Float32Array(129),
        normals = new Float32Array(129);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    const frames = { positions: new Float32Array(129 * 129), normals: new Float32Array(129 * 129) };
    // Every sample moves a different coordinate. There is no low-dimensional subspace.
    for (let t = 0; t < 129; t++) {
        frames.positions[t * 129 + t] = 1;
        frames.normals.set(normals, t * 129);
    }
    assert.equal(clothBasis({ positions, normals }, frames), null);
});

test('exact mode preserves the raw frame indices even when all weights could reduce', () => {
    for (const values of [
        [0],
        [1, 2, 1],
        Array(10).fill(0),
        Array.from({ length: 240 }, (_, i) => i / 240),
    ]) {
        const { base, frames } = shift(values);
        assert.ok(clothBasis(base, frames));
        assert.equal(clothBasis(base, frames, true), null);
    }
});

test('validate buffers, finite data, unit normals and capture bounds before reduction', () => {
    const { base, frames } = shift([0, 1]);
    const oversized = new Float32Array(4000 * 3 * 401);
    const raw = { positions: oversized, normals: oversized };
    const rest = oversized.subarray(0, 4000 * 3);
    assert.throws(() => clothBasis({ positions: rest, normals: rest }, raw), /budget/);
    const long = shift(Array(1442).fill(0));
    assert.throws(() => clothBasis(long.base, long.frames), /budget/);
    assert.throws(() => clothBasis(base, frames, 1), /exact/);
    for (const exact of [false, true]) {
        assert.throws(() =>
            clothBasis(base, { ...frames, normals: Array.from(frames.normals) }, exact)
        );
        assert.throws(() =>
            clothBasis(base, { ...frames, normals: frames.normals.subarray(1) }, exact)
        );
        assert.throws(() =>
            clothBasis({ ...base, positions: base.positions.slice(1) }, frames, exact)
        );
        for (const [where, key, value] of [
            ['base', 'positions', Infinity],
            ['frames', 'positions', NaN],
            ['base', 'normals', 0],
            ['frames', 'normals', 0],
            ['frames', 'normals', 1.5],
        ]) {
            const copy = structuredClone({ base, frames });
            copy[where][key][0] = value;
            assert.throws(() => clothBasis(copy.base, copy.frames, exact), /cloth/);
        }
    }
});
