import assert from 'node:assert/strict';
import test from 'node:test';
import { wrapTexture } from '../src/pbr/wrap/index.ts';
import { buildMesh } from '../src/geometry/index.ts';
import { MeshoptTangents } from 'meshoptimizer/tangents';
import { cornerTangents } from '../src/tangents.ts';
await MeshoptTangents.ready;
const sphere = () =>
    buildMesh({
        kind: 'sphere',
        segments: 32,
        rings: 16,
        radius: 1,
        modifiers: [{ kind: 'packUV', source: 'conformal' }],
    });
const size = 128;
function tile() {
    const data = new Uint8Array(size * size * 3),
        orm = new Uint8Array(size * size * 3),
        normal = new Uint8Array(size * size * 3),
        height = new Uint8Array(size * size);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
            const p = y * size + x,
                u = ((x + 0.5) * Math.PI * 2) / size,
                v = ((y + 0.5) * Math.PI * 2) / size;
            const r = Math.sin(u),
                g = Math.cos(v),
                b = Math.sin(u + v);
            const a = 0.38 * Math.cos(u),
                d = 0.36 * Math.sin(v);
            data.set([130 + 60 * r, 140 + 85 * g, 105 + 73 * b].map(Math.round), 3 * p);
            orm.set([165 + 69 * r, 140 + 73 * g, 100 + 93 * b].map(Math.round), 3 * p);
            normal.set(
                [127.5 * (1 + a), 127.5 * (1 + d), 127.5 * (1 + Math.sqrt(1 - a * a - d * d))].map(
                    Math.round
                ),
                3 * p
            );
            height[p] = Math.round(140 + 80 * b);
        }
    return { size, data, orm, normal, height };
}
const source = tile();

const linear = (code) =>
    code <= 10 ? code / (255 * 12.92) : ((code / 255 + 0.055) / 1.055) ** 2.4;
const srgb = (x) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
// Independent bilinear lookup and reconstruction of the renderer's signed
// tangent frame at a point on an edge. Compare two cuts in object space.
const unit = (a) => a.map((v) => v / Math.hypot(...a));
const dot = (a, b) => a.reduce((s, n, i) => s + n * b[i], 0);
const cross = ([x, y, z], [i, j, k]) => [y * k - z * j, z * i - x * k, x * j - y * i];
const angle = (a, b) => (Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * 180) / Math.PI;
function filtered(pixels, uv, field, channels = 3) {
    const n = pixels.size,
        x = uv[0] * n - 0.5,
        y = uv[1] * n - 0.5,
        i = Math.floor(x),
        j = Math.floor(y);
    const get = (x, y, k) => {
        const code = pixels[field][channels * (((y + n) % n) * n + ((x + n) % n)) + k];
        return field === 'data' ? linear(code) : code;
    };
    return Array.from({ length: channels }, (_, k) => {
        const a = get(i, j, k) * (i + 1 - x) + get(i + 1, j, k) * (x - i),
            b = get(i, j + 1, k) * (i + 1 - x) + get(i + 1, j + 1, k) * (x - i);
        const value = a * (j + 1 - y) + b * (y - j);
        return field === 'data' ? srgb(value) : value;
    });
}
function evaluate(mesh, pixels, original) {
    const map = new Map(),
        tangents = cornerTangents(MeshoptTangents, mesh);
    const { indices, normals, positions, uvs } = mesh;
    const uv = (a) => uvs.slice(2 * indices[a], 2 * indices[a] + 2),
        point = (a) => positions.slice(3 * indices[a], 3 * indices[a] + 3);
    let checks = 0,
        poles = 0,
        tilt = 0;
    const sums = [0, 0, 0, 0, 0],
        peaks = [0, 0, 0, 0, 0];
    function sample(a, b, t) {
        const pair = (ar, A, B, k) => ar[A + k] * (1 - t) + ar[B + k] * t;
        const p = [0, 1].map((k) => pair(uvs, 2 * indices[a], 2 * indices[b], k));
        const n = unit([0, 1, 2].map((k) => pair(normals, 3 * indices[a], 3 * indices[b], k)));
        const axis = [0, 1, 2].map((k) => pair(tangents, 4 * a, 4 * b, k));
        const T = unit(axis.map((v, k) => v - dot(axis, n) * n[k])),
            B = cross(n, T).map((v) => v * tangents[4 * a + 3]);
        const m = filtered(pixels, p, 'normal').map((v) => v / 127.5 - 1);
        const N = unit(n.map((v, k) => v * m[2] + T[k] * m[0] + B[k] * m[1]));
        return {
            rgb: filtered(pixels, p, 'data'),
            orm: filtered(pixels, p, 'orm'),
            height: filtered(pixels, p, 'height', 1)[0],
            N,
            raw: filtered(original, p, 'data'),
        };
    }
    const delta = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
    for (let a = 0; a < indices.length; a++) {
        const b = a % 3 === 2 ? a - 2 : a + 1,
            k = point(a).join(',') + '|' + point(b).join(','),
            rev = k.split('|').reverse().join('|');
        if (Math.abs(point(a)[1]) === 1) {
            const expected = [0.38, Math.sign(point(a)[1]) * Math.sqrt(1 - 0.38 ** 2), 0];
            tilt = Math.max(tilt, angle(sample(a, b, 0).N, expected));
            poles++;
        }
        if (!map.has(rev)) {
            map.set(k, [a, b]);
            continue;
        }
        const [d, c] = map.get(rev);
        if (uv(a).join(',') === uv(c).join(',') && uv(b).join(',') === uv(d).join(',')) continue;
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const left = sample(a, b, t),
                right = sample(c, d, t);
            const v = [
                delta(left.rgb, right.rgb),
                delta(left.orm, right.orm),
                Math.abs(left.height - right.height),
                angle(left.N, right.N),
                delta(left.raw, right.raw),
            ];
            v.forEach((value, i) => {
                sums[i] += value;
                peaks[i] = Math.max(peaks[i], value);
            });
            checks++;
        }
    }
    return { checks, mean: sums.map((v) => v / checks), peaks, poles, tilt };
}

test('conformal sphere cuts and both poles agree after filtering and normal reconstruction', async (context) => {
    const mesh = sphere();
    assert.equal(mesh.atlas.source, 'conformal');
    assert.ok(mesh.atlas.islands.length > 1);
    const t = performance.now();
    const { pixels, report } = await wrapTexture(mesh, source, 256, { scale: 0.72 });
    const elapsed = performance.now() - t;
    assert.ok(Math.abs(mesh.atlas.coverage - report.occupancy) < 0.005);
    assert.ok(report.dilated > 0);
    assert.equal(report.overlaps, 0);
    assert.equal(report.degenerateUV, 0);
    const result = evaluate(mesh, pixels, source);
    const { checks, mean, peaks, poles, tilt } = result;
    assert.ok(checks >= 300);
    assert.equal(poles, 64);
    assert.ok(tilt < 0.45);
    assert.ok(mean[4] > 30, 'source tile must be visibly discontinuous across the cuts');
    for (let i = 0; i < 3; i++) {
        assert.ok(mean[i] < 0.5);
        assert.ok(peaks[i] < 4);
    }
    assert.ok(mean[3] < 0.25 && peaks[3] < 1);
    const plain = await wrapTexture(mesh, source, 256, { scale: 0.72, dilation: 0 });
    assert.equal(plain.report.dilated, 0);
    assert.ok(evaluate(mesh, plain.pixels, source).mean[0] > mean[0] * 10);
    context.diagnostic(JSON.stringify({ elapsed, report, ...result }));
});
