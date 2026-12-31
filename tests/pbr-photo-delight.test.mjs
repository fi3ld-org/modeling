import assert from 'node:assert/strict';
import test from 'node:test';
import { photoMaps, validatePhotoOptions } from '../src/pbr/photo/index.ts';

const tau = 2 * Math.PI;
const linear = (b) => (b <= 10 ? b / (255 * 12.92) : ((b / 255 + 0.055) / 1.055) ** 2.4);
const encode = (x) =>
    Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));

// A woven dielectric in linear RGB under neutral, multiplicative light. The
// woven signal and mean-one light have different spatial frequencies.
function cloth(size, light = () => 1) {
    const base = new Uint8Array(size * size * 3);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
            const u = (x + 0.5) / size,
                v = (y + 0.5) / size;
            const threads =
                1 +
                0.11 * Math.sin(tau * (16 * u + 8 * v)) +
                0.09 * Math.cos(tau * 16 * v) +
                ((x + y) % 2 ? 0.06 : -0.06);
            const intensity = threads * light(u, v);
            base.set(
                [encode(0.41 * intensity), encode(0.195 * intensity), encode(0.065 * intensity)],
                3 * (y * size + x)
            );
        }
    return { size, base, credit: 'Synthetic cloth' };
}

function uneven(u, v) {
    return 1 + 0.43 * Math.cos(tau * u) + 0.22 * Math.sin(tau * v) + 0.12 * Math.cos(tau * (u + v));
}

function error(a, b) {
    return a.reduce((s, n, i) => s + Math.abs(n - b[i]), 0) / a.length;
}

// Average absolute differences across neighboring texels. Count wrap
// edges separately so joining two brightly lit borders cannot hide a seam.
function contrast({ base, size }) {
    let total = 0,
        edges = 0;
    for (let i = 0; i < base.length; i++) {
        const p = Math.floor(i / 3);
        const right = p % size === size - 1,
            bottom = p >= size * (size - 1);
        const dx = Math.abs(base[i] - base[i + 3 * (right ? 1 - size : 1)]);
        const dy = Math.abs(base[i] - base[i + 3 * size * (bottom ? 1 - size : 1)]);
        total += dx + dy;
        if (right) edges += dx;
        if (bottom) edges += dy;
    }
    return { all: total / (2 * base.length), edge: edges / (6 * size) };
}

test('broad multiplicative light is removed while preserving linear hue and grain', (context) => {
    const truth = cloth(128);
    const input = cloth(128, uneven);
    const original = structuredClone(input);
    const plain = photoMaps(input, { seam: 0 });
    const half = photoMaps(input, { seam: 0, delight: 0.5 });
    const full = photoMaps(input, { seam: 0, delight: 1 });
    assert.deepEqual(input, original);
    assert.deepEqual(plain, photoMaps(input, { seam: 0, delight: 0 }));
    assert.deepEqual(full, photoMaps(input, { seam: 0, delight: 1 }));
    assert.equal(full.credit, input.credit);
    for (const key of ['normal', 'height', 'orm']) assert.deepEqual(full[key], plain[key]);
    const before = error(plain.base, truth.base);
    const middle = error(half.base, truth.base);
    const after = error(full.base, truth.base);
    assert.ok(before > 15 && middle < before * 0.6 && middle > before * 0.4);
    assert.ok(after < 0.5);
    const detail = contrast(full).all / contrast(truth).all;
    assert.ok(Math.abs(1 - detail) < 0.02);
    let hue = 0;
    for (let i = 0; i < full.base.length; i += 3) {
        const rgb = [0, 1, 2].map((c) => linear(full.base[i + c]));
        const sum = rgb[0] + rgb[1] + rgb[2];
        for (const [k, v] of [0.41, 0.195, 0.065].entries())
            hue += Math.abs(rgb[k] / sum - v / 0.67);
    }
    hue /= full.base.length;
    assert.ok(hue < 0.002);
    context.diagnostic(JSON.stringify({ before, middle, after, detail, hue }));
});

test('a nonperiodic ramp is corrected before joining the edges of the photograph', (context) => {
    const truth = cloth(128);
    const input = cloth(128, (u, v) => 1 + 0.98 * (u - 0.5) + 0.46 * (v - 0.5));
    const result = photoMaps(input, { delight: 1 });
    const before = contrast(input),
        after = contrast(result);
    const mae = error(result.base, truth.base);
    assert.ok(mae < 1);
    assert.ok(after.edge < before.edge * 0.2 && after.edge < after.all * 1.25);
    assert.ok(Math.abs(after.all / contrast(truth).all - 1) < 0.02);
    context.diagnostic(JSON.stringify({ before, after, mae }));
});

test('without edge balancing the lighting estimate follows wrapped tile translations', () => {
    const n = 64;
    const input = cloth(n, uneven);
    const shift = (base) =>
        Uint8Array.from(base, (_, i) => {
            const p = Math.floor(i / 3);
            const row = (Math.floor(p / n) + 27) % n;
            const col = (p + 43) % n;
            return base[3 * (row * n + col) + (i % 3)];
        });
    const options = { seam: 0, delight: 0.75 };
    const a = photoMaps(input, options);
    const b = photoMaps({ ...input, base: shift(input.base) }, options);
    assert.deepEqual(b.base, shift(a.base));
});

test('flat swatches, black pixels, saturated colors and highlights stay well behaved', () => {
    const input = cloth(64);
    for (const swatch of [
        [0, 0, 0],
        [255, 255, 255],
        [2, 5, 10],
        [23, 157, 251],
        [240, 0, 0],
    ]) {
        for (let i = 0; i < input.base.length; i += 3) input.base.set(swatch, i);
        assert.deepEqual(photoMaps(input, { delight: 1 }).base, input.base);
    }
    input.base.fill(63);
    input.base.set([255, 255, 255], 123);
    input.base.set([0, 0, 0], 1773);
    const { base } = photoMaps(input, { delight: 1, seam: 0 });
    assert.ok(base[123] > 240);
    assert.equal(base[1773], 0);
    assert.ok(base.every((v, i) => input.base[i] !== 63 || Math.abs(v - 63) <= 2));
});

test('shadow recovery is capped at two stops and the first saturated channel limits the whole gain', () => {
    const input = cloth(128);
    for (let y = 0; y < 128; y++) {
        const row = y * 128 * 3;
        input.base.fill(20, row, row + 64 * 3);
        input.base.fill(205, row + 64 * 3, row + 128 * 3);
    }
    const p = 3 * (64 * 128 + 32);
    input.base.set([210, 124, 80], p);
    const { base } = photoMaps(input, { delight: 1, seam: 0 });
    assert.equal(base[p - 1], encode(4 * linear(20)));
    assert.equal(base[p], 255);
    for (const k of [1, 2]) {
        const ratio = linear(input.base[p + k]) / linear(input.base[p]);
        assert.equal(base[p + k], encode(ratio));
    }
});

test('delight rejects malformed values and runs at the largest supported size', (context) => {
    for (const delight of [undefined, null, -0.001, 1.001, NaN, Infinity, '0', [], true]) {
        assert.throws(() => validatePhotoOptions({ delight }), /photo delight/);
    }
    const source = cloth(512, uneven);
    const start = performance.now();
    const out = photoMaps(source, { delight: 1 });
    const elapsed = performance.now() - start;
    assert.equal(out.base.length, 512 * 512 * 3);
    assert.ok(error(out.base, cloth(512).base) < 1);
    context.diagnostic('512² complete material in ' + elapsed.toFixed(1) + ' ms');
});
