import assert from 'node:assert/strict';
import test from 'node:test';
import { finishPixels } from '../src/pbr/index.ts';
import { encodeRaster, decodeRaster } from '../src/pbr/raster/index.ts';

function errors(source) {
    const restored = decodeRaster(encodeRaster(source, { mode: 'compact' }));
    const mean = [];
    for (const [key, count] of [
        ['base', 3],
        ['orm', 3],
        ['normal', 3],
        ['height', 1],
    ]) {
        const values = source[key];
        for (let c = 0; c < count; c++) {
            let total = 0;
            for (let i = c; i < values.length; i += count)
                total += Math.abs(values[i] - restored[key][i]);
            mean.push((total * count) / values.length);
        }
    }
    let sum = 0,
        peak = 0;
    for (let i = 0; i < source.normal.length; i += 3) {
        let dot = 0,
            aa = 0,
            bb = 0;
        for (let c = i; c < i + 3; c++) {
            const a = source.normal[c] - 127.5,
                b = restored.normal[c] - 127.5;
            dot += a * b;
            aa += a * a;
            bb += b * b;
        }
        assert.ok(Math.abs(Math.sqrt(bb) - 127.5) < 1, 'unit-length direction');
        const angle =
            (Math.acos(Math.max(-1, Math.min(1, dot / Math.sqrt(aa * bb)))) * 180) / Math.PI;
        sum += angle;
        peak = Math.max(peak, angle);
    }
    return { mean, angle: (sum * 3) / source.normal.length, peak };
}

test('compact material precision on fine fabric, chips, grain and metals', (t) => {
    const kinds = ['wood', 'hammered', 'brushed', 'patina', 'enamel', 'fabric', 'stone', 'leather'];
    const channels = Array(10).fill(0);
    let sum = 0,
        peak = 0;
    for (const kind of kinds) {
        const finish = kind === 'hammered' ? { kind, detail: 0.91, relief: 1.75 } : { kind };
        const maps = finishPixels(finish, 128, ['#14182c', '#ffbe65'], 97);
        const result = errors({ ...maps, size: 128, credit: 'Synthetic sample' });
        assert.ok(
            result.mean.every((v) => v < 2.1),
            kind
        );
        result.mean.forEach((v, i) => (channels[i] += v / kinds.length));
        sum += result.angle / kinds.length;
        peak = Math.max(peak, result.peak);
    }
    t.diagnostic(
        'MAE in RGB, ORM, normal XYZ and height ' + channels.map((x) => x.toFixed(3)).join(', ')
    );
    t.diagnostic(`Normal angle mean ${sum.toFixed(3)}°, peak ${peak.toFixed(3)}°`);
    assert.ok(channels.every((v) => v < 1));
    assert.ok(sum < 0.25 && peak < 1.6);
});

test('uncorrelated high-frequency detail and full-sphere normals retain their local directions', () => {
    const size = 128,
        count = size * size;
    let state = 5154;
    function random() {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    }
    const fill = (length) => Uint8Array.from({ length }, () => random() * 256);
    const normal = new Uint8Array(3 * count);
    for (let i = 0; i < normal.length; i += 3) {
        const z = 2 * random() - 1,
            r = Math.sqrt(1 - z * z),
            phi = random() * Math.PI * 2;
        normal[i] = Math.round(127.5 + 127.5 * r * Math.cos(phi));
        normal[i + 1] = Math.round(127.5 + 127.5 * r * Math.sin(phi));
        normal[i + 2] = Math.round(127.5 + 127.5 * z);
    }
    const result = errors({
        base: fill(3 * count),
        orm: fill(3 * count),
        normal,
        height: fill(count),
        size,
        credit: 'Synthetic noise',
    });
    assert.ok(result.angle < 0.8 && result.peak < 2.2);
    assert.ok(result.mean.every((v) => v < 8));
});
