import assert from 'node:assert/strict';
import test from 'node:test';
import { finishPixels, normalFromHeight, validateFinish } from '../src/pbr/index.ts';
import { surface } from '../src/pbr/surface.ts';

const finishes = [
    'wood',
    'hammered',
    'brushed',
    'patina',
    'enamel',
    'fabric',
    'stone',
    'leather',
].map((kind) => ({ kind }));
finishes.push({ kind: 'brushed', direction: 'radial' });
const colors = ['#aa651a', '#6dd4bc'];
const pixels = (f, size = 64, seed = 246) => finishPixels(f, size, colors, seed);

test('all finishes are repeatable, isolated and produce aligned RGB, ORM, normal and height channels', () => {
    for (const f of finishes) {
        const source = structuredClone(f);
        const first = pixels(f);
        const next = pixels(JSON.parse(JSON.stringify(f)));
        assert.deepEqual(first, next);
        assert.deepEqual(f, source);
        assert.notDeepEqual(first.height, pixels(f, 64, 771).height);
        assert.ok(new Set(first.height).size >= 8);
        for (const [name, map] of Object.entries(first)) {
            assert.ok(map instanceof Uint8Array);
            assert.equal(map.length, 64 * 64 * (name === 'height' ? 1 : 3));
            assert.notEqual(map.buffer, next[name].buffer);
        }
        assert.deepEqual(first.normal, normalFromHeight(first.height, 64, 1));
        for (let i = 0; i < first.normal.length; i += 3) {
            const x = first.normal[i] / 127.5 - 1,
                y = first.normal[i + 1] / 127.5 - 1,
                z = first.normal[i + 2] / 127.5 - 1;
            assert.ok(z > 0 && Math.abs(Math.hypot(x, y, z) - 1) < 0.007);
        }
    }
});

test('both values and first derivatives join at opposite sides of every tile', () => {
    const h = 1e-7;
    for (const f of finishes) {
        const sample = surface(256, 4097, {
            direction: 'u',
            ...f,
            detail: 0.8,
            scale: 2,
            wear: 0.33,
            roughness: 0.5,
            metallic: 0.5,
        });
        for (const flip of [true, false])
            for (const t of [0, 0.072, 0.126, 0.31, 0.39, 0.5, 0.518, 0.72, 0.95, 1]) {
                // Second-order one-sided derivatives, without using the renderer's wrap.
                const at = (x) => ({ ...(flip ? sample(x, t) : sample(t, x)) });
                const [a, b, l, r, ll, rr] = [0, 1, 1 - h, h, 1 - 2 * h, 2 * h].map(at);
                for (const key of ['tone', 'tint', 'height', 'cavity', 'roughness', 'metallic']) {
                    assert.ok(Math.abs(a[key] - b[key]) < 1e-10, f.kind + ' seam ' + key);
                    const right = (4 * r[key] - rr[key] - 3 * a[key]) / (2 * h);
                    const left = (3 * b[key] - 4 * l[key] + ll[key]) / (2 * h);
                    assert.ok(Math.abs(right - left) < 1e-4, f.kind + ' slope ' + key);
                }
            }
    }
});

test('height conversion uses wrapped neighbors and OpenGL positive green for a rise down the image', () => {
    const h = new Uint8Array(32 * 32).fill(128);
    h[1] = h[32] = 240;
    h[31] = h[31 * 32] = 16;
    const source = h.slice();
    const [r, g, b] = normalFromHeight(h, 32, 1);
    assert.ok(r < 128 && g > 128 && b > 220);
    assert.ok(normalFromHeight(h, 32, 3)[0] < r);
    const flat = normalFromHeight(h, 32, 0);
    assert.deepEqual(flat, normalFromHeight(new Uint8Array(h.length), 32, 3));
    assert.deepEqual([...flat.slice(0, 3)], [128, 128, 255]);
    const shifted = new Uint8Array(h.length);
    for (let i = 0; i < h.length; i++)
        shifted[((Math.floor(i / 32) + 16) % 32) * 32 + ((i + 16) % 32)] = h[i];
    const center = 3 * (16 * 32 + 16);
    assert.deepEqual([...normalFromHeight(shifted, 32, 1).slice(center, center + 3)], [r, g, b]);
    assert.deepEqual(h, source);
});

function mean(map, channel) {
    let v = 0;
    for (let i = channel; i < map.length; i += 3) v += map[i];
    return (v * 3) / map.length;
}

test('patina replaces metal with rough oxide, while chips in enamel expose the underlying metal', () => {
    for (const kind of ['hammered', 'brushed']) assert.equal(mean(pixels({ kind }).orm, 2), 255);
    for (const kind of ['fabric', 'leather', 'stone', 'wood'])
        assert.equal(mean(pixels({ kind }).orm, 2), 0);
    const clean = pixels({ kind: 'patina', wear: 0 });
    const aged = pixels({ kind: 'patina', wear: 1 });
    assert.equal(mean(clean.orm, 2), 255);
    assert.equal(mean(aged.orm, 2), 0);
    assert.ok(mean(aged.orm, 1) > mean(clean.orm, 1) + 100);
    assert.ok(mean(aged.base, 1) > mean(clean.base, 1) + 75);
    const glaze = pixels({ kind: 'enamel', wear: 0 });
    const chips = pixels({ kind: 'enamel', wear: 1 });
    assert.equal(mean(glaze.orm, 2), 0);
    assert.ok(mean(chips.orm, 2) > 180);
    assert.ok(mean(chips.orm, 0) < mean(glaze.orm, 0));
    const alloy = pixels({ kind: 'brushed', metallic: 0.6, roughness: 0.8 });
    assert.equal(mean(alloy.orm, 2), 153);
    assert.ok(mean(alloy.orm, 1) > 170);
});

test('direction rotates grain and roughness together, radial brushing follows the watch face', () => {
    for (const kind of ['wood', 'fabric', 'brushed']) {
        const a = pixels({ kind }),
            b = pixels({ kind, direction: 'v' });
        for (let i = 0; i < 64 * 64; i++) {
            const t = (i % 64) * 64 + Math.floor(i / 64);
            assert.equal(a.height[i], b.height[t]);
            assert.equal(a.base[3 * i], b.base[3 * t]);
            assert.equal(a.orm[3 * i + 1], b.orm[3 * t + 1]);
        }
    }
    const size = 256;
    const rings = pixels({ kind: 'brushed', direction: 'radial' }, size).normal;
    let radial = 0,
        tangential = 0;
    for (let i = 0; i < size * size; i++) {
        const x = (i % size) + 0.5 - size / 2,
            y = Math.floor(i / size) + 0.5 - size / 2;
        if (Math.hypot(x, y) > 0.4 * size) continue;
        const u = rings[3 * i] - 127.5,
            v = 127.5 - rings[3 * i + 1];
        radial += Math.abs(x * u + y * v);
        tangential += Math.abs(x * v - y * u);
    }
    assert.ok(radial > 4 * tangential);
});

test('density, fine grain and normal gain are independent parameters', () => {
    const initial = pixels({ kind: 'wood' });
    const flat = pixels({ kind: 'wood', relief: 0 });
    assert.deepEqual(initial.base, flat.base);
    assert.deepEqual(initial.orm, flat.orm);
    assert.deepEqual(initial.height, flat.height);
    assert.notDeepEqual(initial.normal, flat.normal);
    assert.notDeepEqual(initial.height, pixels({ kind: 'wood', scale: 3 }).height);
    assert.notDeepEqual(initial.height, pixels({ kind: 'wood', detail: 0 }).height);
    const largest = pixels({ kind: 'hammered', scale: 8 }, 1024);
    assert.equal(largest.height.byteLength, 1024 * 1024);
    assert.equal(largest.orm.byteLength, 3 * 1024 * 1024);
    assert.equal(pixels({ kind: 'fabric', scale: 8 }, 32).normal.length, 3 * 32 * 32);
});

test('reject unsupported controls and malformed buffers before generating maps', () => {
    const f = { kind: 'wood' };
    for (const value of [
        null,
        [],
        {},
        { kind: 'constructor' },
        { kind: 'other' },
        { ...f, unknown: 1 },
        { ...f, scale: 1.5 },
        { ...f, scale: 0 },
        { ...f, scale: 9 },
        { ...f, detail: NaN },
        { ...f, wear: -0.01 },
        { ...f, roughness: 1.2 },
        { ...f, metallic: '1' },
        { ...f, relief: 3.01 },
        { ...f, direction: 'radial' },
        { ...f, direction: 'x' },
        { kind: 'stone', direction: 'v' },
    ]) {
        assert.throws(() => validateFinish(value), /Invalid simulation/);
        assert.throws(() => pixels(value), /Invalid simulation/);
    }
    for (const n of [0, 16, 63, 512.5, 2048, Infinity]) {
        assert.throws(() => pixels(f, n), /size/);
        assert.throws(() => normalFromHeight(new Uint8Array(), n, 1), /size/);
    }
    for (const palette of [null, [], ['#eeeeee'], ['#ffeecc', 'bad'], ['#ff00ab', '#12345678']]) {
        assert.throws(() => finishPixels(f, 32, palette, 2));
    }
    for (const seed of [0.5, NaN, Number.MAX_SAFE_INTEGER + 1])
        assert.throws(() => pixels(f, 32, seed), /seed/);
    for (const data of [null, new Uint8Array(1023), new Float32Array(1024)])
        assert.throws(() => normalFromHeight(data, 32, 1), /height/);
    for (const relief of [-1, NaN, 3.01])
        assert.throws(() => normalFromHeight(new Uint8Array(1024), 32, relief), /relief/);
});
