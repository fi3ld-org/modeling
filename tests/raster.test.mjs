import assert from 'node:assert/strict';
import test from 'node:test';
import { finiteJson } from '../src/checks.ts';
import { encodeRaster, decodeRaster, validateRaster } from '../src/pbr/raster/index.ts';

const compact = { mode: 'compact' };
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const read = (value) => decodeRaster(JSON.parse(JSON.stringify(value)));

// Each block is identical. Mix a short ramp with wide ranges, one
// constant band, one exact binary mask and non-flat normals.
function fixture(size = 64, withHeight = true) {
    const base = new Uint8Array(3 * size * size),
        orm = base.slice(),
        normal = base.slice();
    const height = withHeight ? new Uint8Array(size * size) : undefined;
    for (let i = 0; i < size * size; i++) {
        const t = 4 * (Math.floor(i / size) % 4) + (i % 4);
        base.set([17 * t, 255 - t * 2, (t * 37) % 256], 3 * i);
        orm.set([255, t ** 2 % 255, t % 2 ? 255 : 0], 3 * i);
        normal.set([100 + t, 120 + t, 253], 3 * i);
        if (height) height[i] = t * 3;
    }
    return { size, base, orm, normal, credit: 'Synthetic', ...(height ? { height } : {}) };
}

test('lossless planes match independent unpadded base64 and remain byte exact through JSON', () => {
    for (const size of [64, 128, 256])
        for (const height of [true, false]) {
            const maps = fixture(size, height);
            const raster = encodeRaster(maps);
            assert.equal(raster.mode, 'lossless');
            assert.equal(raster.height, height);
            const expected = [maps.base, maps.orm, maps.normal];
            if (height) expected.push(maps.height);
            assert.equal(
                raster.data.join(''),
                Buffer.concat(expected).toString('base64').replace(/=+$/, '')
            );
            assert.ok(raster.data.every((chunk) => chunk.length <= 1024));
            finiteJson(raster);
            assert.deepEqual(read(raster), maps);
            assert.deepEqual(encodeRaster(maps), raster);
            const independent = decodeRaster(raster);
            independent.base.fill(18);
            assert.deepEqual(decodeRaster(raster), maps);
        }
});

test('fixed compact layout interoperates for six or seven scalar planes', () => {
    for (const [height, hex] of [
        [
            false,
            '00ffe1ff00e1ffff00e1ff001032547698badcfeff002075ca0f53a8fd30001021325487bafd5555d4aa59bb964ddb366edebe851b57ce1c3a75f4ecddcba78f5fbf7f010712348850e1c286',
        ],
        [
            true,
            '00ffe1ff00e1ffff00e1ff00002d1032547698badcfebfaa55012075ca0f53a8fd30001021325487bafd55554055aafed4aa59bb964ddb366edebe851b57ce1c3a75f4ecddcba78f5fbf7f010712348850e1c286',
        ],
    ]) {
        const maps = fixture(64, height);
        const raster = encodeRaster(maps, compact);
        assert.deepEqual(raster, encodeRaster(maps, compact));
        const expected = Buffer.from(hex.repeat((64 * 64) / 16), 'hex');
        assert.equal(raster.data.join(''), expected.toString('base64').replace(/=+$/, ''));
        const restored = read(raster);
        assert.equal(!!restored.height, height);
        for (let i = 0; i < maps.orm.length; i += 3) {
            assert.equal(restored.orm[i], 255);
            assert.equal(restored.orm[i + 2], maps.orm[i + 2]);
            assert.equal(restored.base[i], maps.base[i]);
        }
    }
});

test('size budgets include credit and chunk punctuation and never silently lose precision', () => {
    const maps = { ...fixture(128), credit: 'Pátina "Nácar" · 漆' };
    const precise = encodeRaster(maps);
    const small = encodeRaster(maps, compact);
    assert.ok(bytes(small) < 118_000);
    assert.deepEqual(encodeRaster(maps, { mode: 'auto', maxBytes: bytes(precise) }), precise);
    assert.throws(() => encodeRaster(maps, { maxBytes: bytes(precise) - 1 }), /budget/);
    assert.deepEqual(encodeRaster(maps, { mode: 'auto', maxBytes: bytes(precise) - 1 }), small);
    assert.deepEqual(encodeRaster(maps, { ...compact, maxBytes: bytes(small) }), small);
    assert.throws(() => encodeRaster(maps, { mode: 'auto', maxBytes: bytes(small) - 1 }), /budget/);
    const large = fixture(512);
    assert.throws(() => encodeRaster(large), /budget/);
    const compactLarge = encodeRaster(large, { mode: 'auto' });
    assert.equal(compactLarge.mode, 'compact');
    assert.ok(bytes(compactLarge) < 2_000_000);
    finiteJson(compactLarge);
    assert.equal(read(compactLarge).height.length, 512 * 512);
});

test('compact colors, scalar maps and flat normals remain exact on uniform material', () => {
    const maps = fixture();
    maps.base.fill(128);
    maps.orm.fill(0);
    maps.height.fill(76);
    maps.normal.fill(128);
    for (let i = 2; i < maps.normal.length; i += 3) maps.normal[i] = 255;
    assert.deepEqual(read(encodeRaster(maps, compact)), maps);
});

test('credit is plain text, with the approved Poly Haven link reduced to its public ID', () => {
    const maps = fixture();
    const credit = 'Poly Haven · CC0 · https://polyhaven.com/a/example_02';
    const raster = encodeRaster({ ...maps, credit });
    assert.equal(read(raster).credit, 'Poly Haven · CC0 · example_02');
    assert.ok(!JSON.stringify(raster).includes('://'));
    for (const bad of [
        credit,
        '',
        ' name',
        'name\nline',
        './map',
        'file:asset',
        'www.invalid.test',
        'a'.repeat(241),
        'ab\u202ecd',
    ]) {
        assert.throws(() => validateRaster({ ...raster, credit: bad }), /credit/);
        if (bad !== credit) assert.throws(() => encodeRaster({ ...maps, credit: bad }), /credit/);
    }
});

test('legacy URL-safe chunks retain their exact values without mixing alphabets', () => {
    const maps = fixture();
    const raster = encodeRaster(maps);
    const legacy = raster.data.map((chunk) => chunk.replaceAll('+', '-').replaceAll('/', '_'));
    assert.notEqual(legacy[0], raster.data[0]);
    assert.deepEqual(read({ ...raster, data: legacy }), maps);
    for (const data of [
        [legacy[0], ...raster.data.slice(1)],
        [raster.data[0], ...legacy.slice(1)],
        ['_+' + legacy[0].slice(2), ...legacy.slice(1)],
        ['A'.repeat(1024), legacy[1], ...raster.data.slice(2)],
    ])
        assert.throws(() => validateRaster({ ...raster, data }), /mixed raster chunk/);
});

test('reject malformed maps, settings, chunk sizes, alphabet and noncanonical trailing bits', () => {
    const maps = fixture();
    for (const patch of [
        { size: 2048 },
        { size: '64' },
        { size: -1 },
        { base: maps.orm.subarray(1) },
        { normal: new Float32Array(maps.normal) },
        { orm: null },
        { height: maps.normal },
        { path: 'local' },
    ])
        assert.throws(() => encodeRaster({ ...maps, ...patch }));
    for (const options of [
        null,
        { mode: 'raw' },
        { maxBytes: 0 },
        { maxBytes: Infinity },
        { maxBytes: 2000001 },
        { force: true },
    ])
        assert.throws(() => encodeRaster(maps, options));
    const raster = encodeRaster(maps);
    const { data } = raster;
    const last = data.at(-1);
    for (const patch of [
        { size: 512 },
        { size: 1e10 },
        { mode: 'rle' },
        { mode: 'compact' },
        { height: 1 },
        { height: false },
        { extra: 1 },
        { data: null },
        { data: [] },
        { data: [...data, 'A'] },
        { data: data.slice(0, -1) },
        { data: ['A'.repeat(1025), ...data.slice(1)] },
        { data: [null, ...data.slice(1)] },
        { data: [data[0].slice(0, -1) + '=', ...data.slice(1)] },
        { data: [...data.slice(0, -1), last.slice(0, -1) + 'B'] },
    ]) {
        assert.throws(() => validateRaster({ ...raster, ...patch }), /Invalid simulation/);
        assert.throws(() => decodeRaster({ ...raster, ...patch }), /Invalid simulation/);
    }
});
