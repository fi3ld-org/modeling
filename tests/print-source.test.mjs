import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePrint, decodePrint, validatePrint } from '../src/print.ts';
import { encodeChunks } from '../src/pbr/raster/chunks.ts';

function fixture(size) {
    const data = new Uint8Array(3 * size * size),
        alpha = new Uint8Array(size * size);
    for (let i = 0; i < alpha.length; i++) {
        const x = (i % size) / (size - 1),
            y = Math.floor(i / size) / (size - 1);
        data[3 * i] = Math.round(255 * x);
        data[3 * i + 1] = Math.round(255 * y);
        data[3 * i + 2] = Math.round(255 * Math.sqrt(x * y));
        alpha[i] = x < 0.1 ? 0 : x > 0.25 ? 255 : Math.round((x - 0.1) * 1700);
    }
    return { size, credit: 'Gradient', data, alpha };
}

test('truecolor 1024² artwork preserves independent RGB and straight alpha without quantization', () => {
    const source = fixture(1024);
    const print = encodePrint(source);
    assert.equal(print.colors, undefined);
    assert.equal(print.alpha, true);
    assert.ok(print.data.slice(0, -1).every((row) => row.length === 1024));
    assert.deepEqual(decodePrint(JSON.parse(JSON.stringify(print))), source);
    const decoded = decodePrint(print);
    decoded.data.fill(0);
    decoded.alpha.fill(255);
    assert.deepEqual(decodePrint(print), source);
    const compact = encodePrint(source, { colors: 256 });
    assert.ok(JSON.stringify(compact).length < JSON.stringify(print).length * 0.251);
});

test('indexed artwork uses first occurrence order and round-trips exactly whenever it fits', () => {
    for (const limit of [1, 2, 47, 256]) {
        const source = fixture(64);
        for (let i = 0; i < source.alpha.length; i++) {
            const id = i % limit;
            source.alpha[i] = 255 - id;
            source.data.set([id, 255 - id, 91], 3 * i);
        }
        const encoded = encodePrint(source, { colors: limit });
        assert.equal(encoded.colors, limit);
        assert.equal(encoded.alpha, true);
        const wire = Buffer.from(encoded.data.join(''), 'base64url');
        assert.equal(wire.length, limit * 4 + 64 * 64);
        for (let i = 0; i < limit; i++) {
            assert.deepEqual([...wire.subarray(4 * i, 4 * i + 4)], [i, 255 - i, 91, 255 - i]);
            assert.equal(wire[limit * 4 + i], i);
        }
        validatePrint(encoded);
        assert.deepEqual(decodePrint(encoded), source);
        delete source.alpha;
        const rgb = encodePrint(source, { colors: limit });
        assert.equal(rgb.alpha, false);
        assert.deepEqual(decodePrint(rgb), source);
        assert.deepEqual(decodePrint(encodePrint(source)), source);
    }
});

test('palette fitting reduces error with more colors and protects alpha endpoints on antialiased artwork', () => {
    const source = fixture(256);
    let previous = Infinity;
    for (const colors of [16, 64, 256]) {
        const encoded = encodePrint(source, { colors });
        assert.ok(encoded.colors <= colors);
        assert.deepEqual(encodePrint(source, { colors }), encoded);
        const actual = decodePrint(encoded);
        let rgbError = 0,
            alphaError = 0,
            count = 0;
        for (let i = 0; i < source.alpha.length; i++) {
            if (source.alpha[i] === 255 || !source.alpha[i])
                assert.equal(actual.alpha[i], source.alpha[i]);
            if (source.alpha[i]) {
                count++;
                for (let j = 3 * i; j < 3 * i + 3; j++)
                    rgbError += (source.data[j] - actual.data[j]) ** 2;
            }
            alphaError += (source.alpha[i] - actual.alpha[i]) ** 2;
        }
        const rms = Math.sqrt(rgbError / (3 * count));
        assert.ok(rms < previous);
        previous = rms;
        if (colors === 256) {
            assert.ok(rms < 8);
            assert.ok(Math.sqrt(alphaError / source.alpha.length) < 3);
        }
    }
});

test('malformed print dimensions, channels, options, encodings and palette indices fail closed', () => {
    const f = fixture(64);
    for (const options of [{ colors: 0 }, { colors: 257 }, { colors: 1.5 }, { extra: 1 }]) {
        assert.throws(() => encodePrint(f, options));
    }
    for (const change of [
        { size: 63 },
        { size: 2048 },
        { credit: '../data' },
        { data: f.alpha },
        { alpha: f.data },
        { alpha: false },
        { kind: 'print' },
    ])
        assert.throws(() => encodePrint({ ...f, ...change }));
    const print = encodePrint(f, { colors: 2 });
    const bytes = Buffer.from(print.data.join(''), 'base64url');
    bytes[8] = 2;
    for (const bad of [
        { colors: 0 },
        { colors: 1 },
        { colors: 1.5 },
        { alpha: 0 },
        { alpha: false },
        { data: encodeChunks(bytes) },
        { data: print.data.map((s, i) => (i === 1 ? '*' + s.slice(1) : s)) },
        { data: [] },
        { data: [...print.data, ''] },
        { external: 'unused' },
    ]) {
        for (const fn of [decodePrint, validatePrint])
            assert.throws(() => fn({ ...print, ...bad }));
    }
});
