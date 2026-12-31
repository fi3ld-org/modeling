import assert from 'node:assert/strict';
import test from 'node:test';
import { photoMaps, validatePhotoOptions } from '../src/pbr/photo/index.ts';
import { encodeRaster, decodeRaster } from '../src/pbr/raster/index.ts';

const tau = 2 * Math.PI;
function tile(size, sample) {
    const base = new Uint8Array(3 * size * size);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            for (let k = 0; k < 3; k++) base[3 * (y * size + x) + k] = Math.round(sample(x, y, k));
    return { size, base, credit: 'Synthetic test tile' };
}

function isSolid(plane, bytes) {
    assert.ok(plane.every((b, i) => b === bytes[i % bytes.length]));
}

// Average absolute byte step at the wrap and across interior neighbors.
function jumps(data, size) {
    const channels = data.length / (size * size);
    let edge = 0,
        inside = 0;
    for (const step of [1, size])
        for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++)
                for (let k = 0; k < channels; k++) {
                    const i = ((y * size) / step + x * step) * channels + k;
                    const next = i + (x === size - 1 ? 1 - size : 1) * step * channels;
                    const delta = Math.abs(data[i] - data[next]);
                    if (x === size - 1) edge += delta;
                    else inside += delta;
                }
    return {
        edge: edge / (2 * size * channels),
        inside: inside / (2 * size * channels * (size - 1)),
    };
}

test('flat input gives neutral maps, exact author controls, attributed bytes and an independent lossless round trip', () => {
    const input = tile(64, (_x, _y, k) => [35, 76, 150][k]);
    input.credit = 'Poly Haven · CC0 · https://polyhaven.com/a/asset_name_2';
    input.base = Buffer.from(input.base);
    const maps = photoMaps(input, { roughness: 0.25, metallic: 0.8 });
    assert.equal(maps.credit, 'Poly Haven · CC0 · asset_name_2');
    isSolid(maps.base, [35, 76, 150]);
    isSolid(maps.height, [128]);
    isSolid(maps.normal, [128, 128, 255]);
    isSolid(maps.orm, [255, 64, 204]);
    assert.deepEqual(decodeRaster(encodeRaster(maps)), maps);
    maps.base.fill(0);
    isSolid(input.base, [35, 76, 150]);
    const defaults = photoMaps(input, { seam: 0 });
    defaults.base.fill(0);
    isSolid(input.base, [35, 76, 150]);
    isSolid(defaults.orm, [255, 112, 0]);
});

test('opposite relief directions preserve albedo, with the expected OpenGL red and green signs', () => {
    const wave = tile(
        64,
        (x, y) => 128 + 55 * Math.sin((tau * x) / 64) + 45 * Math.sin((tau * y) / 64)
    );
    const infer = (opts) => photoMaps(wave, { seam: 0, detail: 0, ...opts });
    const light = infer({ direction: 'light' }),
        dark = infer({ direction: 'dark' });
    assert.deepEqual(light.base, wave.base);
    assert.deepEqual(dark.base, wave.base);
    assert.ok(light.normal[0] < 128 && light.normal[1] > 128);
    assert.ok(dark.normal[0] > 128 && dark.normal[1] < 128);
    assert.ok(light.height[16 * 64 + 16] > light.height[48 * 64 + 48]);
    assert.ok(dark.height[16 * 64 + 16] < dark.height[48 * 64 + 48]);
    const low = infer({ contrast: 0.25 });
    assert.ok(Math.max(...low.height) - Math.min(...low.height) < 66);
    isSolid(infer({ contrast: 0 }).height, [128]);
    const noRelief = infer({ relief: 0 });
    assert.deepEqual(noRelief.height, light.height);
    isSolid(noRelief.normal, [128, 128, 255]);
    assert.ok(noRelief.orm.every((x, i) => i % 3 || x === 255));
});

test('visibility follows depressions and the grain-based roughness yields to explicit values', () => {
    const pit = tile(64, (x, y) => (x === 32 && y === 32 ? 10 : 210));
    const center = 3 * (32 * 64 + 32);
    const sample = (occlusion, direction = 'light') =>
        photoMaps(pit, { detail: 0, occlusion, direction }).orm;
    const deep = sample(1);
    assert.equal(deep[0], 255);
    assert.ok(deep[center] < 120);
    assert.equal(sample(0)[center], 255);
    assert.ok(Math.abs(sample(0.5)[center] - (deep[center] + 255) / 2) <= 1);
    assert.equal(sample(1, 'dark')[center], 255);
    const cloth = tile(64, (x, y) => (x < 32 ? 128 : (x + y) % 2 ? 90 : 166));
    const { orm } = photoMaps(cloth);
    assert.ok(orm[3 * (32 * 64 + 48) + 1] > orm[3 * (32 * 64 + 16) + 1] + 30);
    isSolid(photoMaps(cloth, { roughness: 0, metallic: 1, occlusion: 0 }).orm, [255, 0, 255]);
});

test('lighting suppression removes broad shading while preserving thread-scale contrast', () => {
    const broad = (x) => Math.sin((tau * (x + 0.5)) / 128),
        fine = (x) => (x % 2 === 0 ? 1 : -1);
    const wave = tile(128, (x) => 130 + 75 * broad(x) + 10 * fine(x));
    const before = photoMaps(wave, { detail: 0, seam: 0 });
    const after = photoMaps(wave, { detail: 1, seam: 0 });
    const strength = ({ height }, signal) =>
        height.reduce((sum, v, i) => sum + v * signal(i % 128), 0) / height.length;
    assert.ok(strength(after, broad) < strength(before, broad) * 0.1);
    assert.ok(strength(after, fine) >= strength(before, fine) * 0.95);
    assert.deepEqual(after.base, before.base);
});

test('two-axis edge correction preserves the interior and naturally repeating fine detail', (context) => {
    const size = 128;
    const input = tile(
        size,
        (x, y, k) =>
            24 +
            (125 * x) / size +
            (65 * y) / size +
            15 * Math.sin((tau * x) / 7) +
            7 * Math.cos(y * 0.9 + x * 0.7) +
            k * 5
    );
    const original = input.base.slice();
    const maps = photoMaps(input);
    assert.deepEqual(input.base, original);
    assert.deepEqual(photoMaps(input), maps);
    for (let y = 16; y < size - 16; y++) {
        const start = (y * size + 16) * 3,
            end = (y * size + size - 16) * 3;
        assert.deepEqual(maps.base.subarray(start, end), original.subarray(start, end));
    }
    const before = jumps(original, size),
        after = jumps(maps.base, size);
    assert.ok(after.edge < 0.12 * before.edge);
    assert.ok(after.inside > before.inside * 0.9 && after.inside < before.inside * 1.1);
    for (const channel of ['normal', 'height', 'orm']) {
        const { edge, inside } = jumps(maps[channel], size);
        assert.ok(edge < inside * 1.5, channel);
    }
    const woven = tile(size, (x, y) => ((x + y) % 2) * 255);
    assert.deepEqual(photoMaps(woven).base, woven.base);
    context.diagnostic(JSON.stringify({ before, after }));
});

test('all generated maps are periodic under integer translations when balance is disabled', () => {
    const sample = (x, y, k) => (x * 33 + y * 17 + x * y * 7 + k * 79) % 256;
    const plain = photoMaps(tile(64, sample), { seam: 0 });
    const shifted = photoMaps(
        tile(64, (x, y, k) => sample((x + 47) % 64, (y + 23) % 64, k)),
        { seam: 0 }
    );
    for (const key of ['base', 'height', 'normal', 'orm']) {
        const channels = key === 'height' ? 1 : 3;
        for (let y = 0; y < 64; y++)
            for (let x = 0; x < 64; x++)
                for (let k = 0; k < channels; k++) {
                    const p = channels * (y * 64 + x) + k;
                    const q = channels * (((y + 23) % 64) * 64 + ((x + 47) % 64)) + k;
                    assert.equal(shifted[key][p], plain[key][q], key);
                }
    }
});

test('a strong woven detail does not conceal a broad lighting step from the seam estimate', () => {
    const size = 128;
    const input = tile(size, (x, y) => 50 + (140 * x) / size + ((x + y) % 2 ? 32 : -32));
    const { base } = photoMaps(input);
    // Analyze pairs of threads to separate lighting from the weave itself.
    for (let y = 0; y < size; y += 2) {
        const left = y * size * 3,
            right = left + (size - 1) * 3,
            step = 3 * size;
        const bias = (base[right] + base[right + step] - base[left] - base[left + step]) / 2;
        assert.ok(Math.abs(bias) <= 2);
        assert.equal(Math.abs(base[left + step] - base[left]), 64);
        assert.equal(Math.abs(base[right + step] - base[right]), 64);
    }
});

test('the largest supported tile produces bounded planes without external assets', (context) => {
    const tile512 = tile(512, (x, y, k) => (x * 11 + y * 33 + k * 61) % 256);
    const t = performance.now();
    const maps = photoMaps(tile512, {
        seam: 0.25,
        detail: 1,
        contrast: 3,
        relief: 3,
        occlusion: 1,
    });
    const elapsed = performance.now() - t;
    for (const key of ['base', 'normal', 'orm', 'height']) {
        assert.ok(maps[key] instanceof Uint8Array);
        assert.equal(maps[key].length, 512 * 512 * (key === 'height' ? 1 : 3));
    }
    context.diagnostic('512² conversion time ' + elapsed.toFixed(1) + ' ms');
});

test('invalid input, metadata and options are rejected before map generation', () => {
    const input = tile(64, () => 128);
    for (const extra of [
        { size: 32 },
        { size: 1024 },
        { size: 1e12 },
        { base: new Uint8Array(64 * 64 * 4) },
        { base: new Float32Array(input.base) },
        { normal: new Uint8Array() },
        { credit: '' },
        { credit: 'https://example.invalid' },
        { credit: '../asset.png' },
        { credit: 'bad\nname' },
        { credit: 'Poly Haven · CC0 · https://polyhaven.com/a/untrusted?other' },
    ])
        assert.throws(() => photoMaps({ ...input, ...extra }));
    for (const opts of [
        null,
        [],
        { unknown: 0 },
        { seam: -0.1 },
        { seam: 0.2501 },
        { direction: 'up' },
        { contrast: 3.1 },
        { relief: -1 },
        { roughness: '0' },
        { metallic: Infinity },
        { occlusion: 1.1 },
        { detail: NaN },
        { seam: undefined },
    ])
        assert.throws(() => validatePhotoOptions(opts));
});
