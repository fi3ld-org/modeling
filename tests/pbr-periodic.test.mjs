import assert from 'node:assert/strict';
import test from 'node:test';
import { photoMaps, validatePhotoOptions } from '../src/pbr/photo/index.ts';
import { encodePhoto, developPhoto } from '../src/pbr/photoSource.ts';
const tau = 2 * Math.PI;
function tile(size, f) {
    const base = new Uint8Array(3 * size * size);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            for (let c = 0; c < 3; c++)
                base[(y * size + x) * 3 + c] = Math.max(
                    0,
                    Math.min(255, Math.round(f(x, y, c, size)))
                );
    return { size, base, credit: 'Synthetic' };
}
function copper(size) {
    return tile(size, (x, y, c) => {
        x = 95.5 + ((x + 0.5) * 192) / size;
        y = ((y + 0.5) * 192) / size - 0.5;
        const l = 0.48 + (0.51 * (x - 96)) / 192;
        return [235, 145, 64][c] * l * (0.94 + 0.06 * Math.cos(y / 2 + Math.cos(x * 0.07) * 4));
    });
}
function periodic(size = 128) {
    return tile(
        size,
        (x, y, c) =>
            125 +
            50 * Math.cos((tau * x * 4) / size) +
            30 * Math.sin((tau * y * 12) / size) +
            22 * Math.cos((tau * (x * 9 - y * 3)) / size + c) +
            15 * (((x + y) % 2) * 2 - 1)
    );
}
function noisy(size = 128) {
    let seed = 127;
    const v = Array.from(
        { length: size * size },
        () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * 18
    );
    return tile(
        size,
        (x, y, c) =>
            50 +
            (80 * x) / size +
            (35 * y) / size +
            18 * Math.sin((tau * x) / 25.35) +
            10 * Math.cos((tau * y) / 12.3) +
            27 * Math.sin((tau * (16.75 * x + 1.6 * y)) / size + c) +
            16 * Math.cos((tau * (4 * x - y * 1.3)) / size) +
            v[y * size + x]
    );
}
const opts = { delight: 1, metallic: 0.45, relief: 1.75, roughness: 0.24 };

// Same central 192x192 copper motif as the web playground. The compact
// reference uses an area filter for the 3:2 resize, independent of canvas.
function cameraTile() {
    const raw = copper(192).base;
    return tile(128, (x, y, c) => {
        const sx = Math.floor(1.5 * x),
            sy = Math.floor(1.5 * y),
            u = x % 2 ? 2 : 1,
            v = y % 2 ? 2 : 1;
        const at = (i, j) => raw[3 * ((sy + j) * 192 + sx + i) + c];
        return (
            ((3 - v) * ((3 - u) * at(0, 0) + u * at(1, 0)) +
                v * ((3 - u) * at(0, 1) + u * at(1, 1))) /
            9
        );
    });
}

// RMS per scanline across the seam and the next four texels on either
// side. Checking just the two outermost samples misses secondary bands.
function changes(map, size, axis = 0, order = 1, channel = -1) {
    const channels = map.length / (size * size),
        start = channel < 0 ? 0 : channel,
        end = channel < 0 ? channels : channel + 1;
    const columns = [];
    for (let x = 0; x < size; x++) {
        let sum = 0;
        for (let y = 0; y < size; y++)
            for (let c = start; c < end; c++) {
                const at = (k) =>
                    map[
                        channels *
                            (axis
                                ? ((x + k + size) % size) * size + y
                                : y * size + ((x + k + size) % size)) +
                            c
                    ];
                const v = order === 1 ? at(0) - at(-1) : at(-1) - 2 * at(0) + at(1);
                sum += v * v;
            }
        columns.push(Math.sqrt(sum / ((end - start) * size)));
    }
    const border = [...columns.slice(-4), ...columns.slice(0, 5)];
    const inner = columns.slice(5, -4);
    const mean = inner.reduce((s, v) => s + v, 0) / inner.length;
    return { edge: columns[0], peak: Math.max(...border), mean, inside: Math.max(...inner) };
}
function stats({ base, height, normal, size }, axis) {
    return {
        color: changes(base, size, axis),
        relief: changes(height, size, axis, 2),
        lighting: changes(normal, size, axis, 1, axis),
    };
}

test('copper registers the waves across the join, including curvature and tangent-space normals', (context) => {
    const input = cameraTile();
    const copy = structuredClone(input);
    const prior = photoMaps(input, opts);
    const after = photoMaps(input, { ...opts, periodic: true });
    assert.deepEqual(input, copy);
    const before = stats(prior, 0),
        corrected = stats(after, 0);
    assert.ok(corrected.color.peak < before.color.peak * 0.75);
    assert.ok(corrected.relief.peak < before.relief.peak * 0.45);
    assert.ok(corrected.lighting.peak < before.lighting.peak * 0.45);
    for (const axis of [0, 1]) {
        const original = stats(prior, axis);
        for (const [name, v] of Object.entries(stats(after, axis))) {
            assert.ok(v.peak < v.mean * 1.5, name);
            assert.ok(v.edge > v.mean * 0.65, name);
            assert.ok(v.mean > original[name].mean * 0.72, name);
            assert.ok(v.inside < original[name].inside * 1.12, name);
        }
    }
    assert.ok(after.orm.every((v, i) => i % 3 === 0 || v === (i % 3 === 1 ? 61 : 115)));
    context.diagnostic(JSON.stringify({ before, corrected }));
});

test('already periodic sine waves and fine weave are left byte exact in every map', () => {
    for (const size of [64, 128]) {
        const input = periodic(size);
        const reference = photoMaps(input, { seam: 0 });
        assert.deepEqual(photoMaps(input, { periodic: true }), reference);
        assert.deepEqual(photoMaps(input, { periodic: true, seam: 0.25 }), reference);
        assert.deepEqual(
            photoMaps(input, { periodic: true, ...opts }),
            photoMaps(input, { seam: 0, ...opts })
        );
    }
});

test('remove only the exposure trend when a one-texel weave is already aligned', () => {
    const size = 128;
    const input = tile(size, (x, y) => 50 + (140 * x) / size + ((x + y) % 2 ? 32 : -32));
    const { base } = photoMaps(input, { periodic: true });
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
            const k = 3 * (y * size + x);
            assert.ok(Math.abs(base[k] - (120 + ((x + y) % 2 ? 32 : -32))) <= 1);
            assert.equal(base[k], base[k + 1]);
            assert.equal(base[k], base[k + 2]);
        }
});

test('misaligned colored detail keeps local variation on both axes with a noisy lighting ramp', () => {
    const input = noisy();
    const plain = photoMaps(input, opts);
    const result = photoMaps(input, { ...opts, periodic: true });
    for (const axis of [0, 1]) {
        const original = stats(plain, axis);
        for (const [name, v] of Object.entries(stats(result, axis))) {
            assert.ok(v.peak < v.mean * 1.35, name);
            assert.ok(v.edge > v.mean * 0.65, name);
            assert.ok(v.mean > original[name].mean * 0.55, name);
            // The old method overshoots on x but flattens y. In both directions
            // the join should fall inside the envelope of ordinary variation.
            assert.ok(v.peak < v.inside * 1.1, name);
            if (axis === 0) assert.ok(v.peak < original[name].peak * 0.8, name);
        }
    }
});

test('options are strict, default output stays unchanged and the recipe retunes from saved pixels', () => {
    const source = noisy();
    for (const periodic of [0, 1, null, undefined, 'true', [], {}])
        assert.throws(() => validatePhotoOptions({ periodic }), /periodic/);
    const plain = photoMaps(source, opts);
    assert.deepEqual(plain, photoMaps(source, { ...opts, periodic: false }));
    const saved = encodePhoto(source, { ...opts, periodic: true });
    const maps = developPhoto(saved);
    assert.deepEqual(developPhoto(JSON.parse(JSON.stringify(saved))), maps);
    assert.deepEqual(photoMaps(source, { ...opts, seam: 0, periodic: true }), maps);
    assert.deepEqual(developPhoto({ ...saved, options: opts }), plain);
    const neutral = photoMaps(source, {
        periodic: true,
        relief: opts.relief,
        metallic: opts.metallic,
        roughness: opts.roughness,
    });
    assert.notDeepEqual(neutral.base, maps.base);
    for (const key of ['normal', 'height', 'orm']) assert.deepEqual(neutral[key], maps[key]);
});
test('largest source stays deterministic and bounded', (context) => {
    const input = noisy(512);
    const start = performance.now();
    const result = photoMaps(input, { ...opts, periodic: true });
    const elapsed = performance.now() - start;
    assert.equal(result.base.length, 512 * 512 * 3);
    assert.deepEqual(result, photoMaps(input, { ...opts, periodic: true }));
    context.diagnostic('512² complete material in ' + elapsed.toFixed(1) + ' ms');
});
