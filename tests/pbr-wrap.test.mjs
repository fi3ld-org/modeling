import assert from 'node:assert/strict';
import test from 'node:test';
import { validateWrapOptions, wrapTexture } from '../src/pbr/wrap/index.ts';

const size = 64;
const points = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
];
const flat = [128, 128, 255],
    slope = [190, 95, 234];
const rgb = (colors) => Uint8Array.from({ length: 3 * size * size }, (_, i) => colors[i % 3]);
const source = {
    size,
    data: Uint8Array.from(
        { length: size * size * 3 },
        (_, i) => (i * 31 + Math.floor(i / 192) * 19) % 256
    ),
    orm: Uint8Array.from({ length: size * size * 3 }, (_, i) => (i * 13) % 256),
    normal: rgb(slope),
    height: Uint8Array.from({ length: size * size }, (_, i) => i % 256),
};
const solid = {
    size,
    data: rgb([57, 155, 232]),
    orm: rgb([201, 45, 158]),
    normal: rgb(slope),
    height: new Uint8Array(size * size).fill(234),
};
const identity = (u, v) => [u, v];
function plane(position = (u, v) => [u, v, 0], normal = [0, 0, 1], uv = identity) {
    return {
        positions: points.flatMap(([u, v]) => position(u, v)),
        indices: [0, 1, 2, 0, 2, 3],
        normals: points.flatMap(() => normal),
        uvs: points.flatMap(([u, v]) => uv(u, v)),
    };
}
function read(map, x, y) {
    const p = 3 * (y * size + x);
    return [...map.subarray(p, p + 3)];
}

test('all six signed axes preserve the source tile in their right-handed frames', async () => {
    const axes = [
        plane((u, v) => [0, v, -u], [1, 0, 0]),
        plane((u, v) => [0, v, u], [-1, 0, 0]),
        plane((u, v) => [u, 0, -v], [0, 1, 0]),
        plane((u, v) => [u, 0, v], [0, -1, 0]),
        plane(),
        plane((u, v) => [-u, v, 0], [0, 0, -1]),
    ];
    const before = structuredClone({ axes, source });
    for (const mesh of axes) {
        const { pixels, report } = await wrapTexture(mesh, source, size);
        assert.deepEqual(pixels, source);
        assert.deepEqual(report, {
            occupied: size * size,
            dilated: 0,
            overlaps: 0,
            degenerateUV: 0,
            occupancy: 1,
        });
        pixels.data[0] ^= 255;
    }
    assert.deepEqual({ axes, source }, before);
});

test('mirror or rotate the receiving UV frame without turning the object-space relief', async () => {
    for (const [uv, expected] of [
        [(u, v) => [1 - u, v], [65, 95, 234]],
        [(u, v) => [u, 1 - v], [190, 160, 234]],
        [(u, v) => [v, 1 - u], [95, 65, 234]],
    ]) {
        const mesh = plane(undefined, undefined, uv);
        const { pixels } = await wrapTexture(mesh, source, size);
        assert.deepEqual(pixels.normal, rgb(expected));
        const [u, v] = uv(9.5 / size, 22.5 / size);
        const x = Math.floor(u * size),
            y = Math.floor(v * size);
        for (const key of ['data', 'orm'])
            assert.deepEqual(read(pixels[key], x, y), read(source[key], 9, 22));
        assert.equal(pixels.height[y * size + x], source.height[22 * size + 9]);
    }
});

const unit = (v) => v.map((x) => x / Math.hypot(...v));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = ([x, y, z], [i, j, k]) => [y * k - z * j, z * i - x * k, x * j - y * i];

test('a tilted face agrees with independent axis-angle reorientation and a neutral tile stays flat', async () => {
    const n = unit([2, -1, 3]),
        t = unit([1, 2, 0]),
        b = cross(n, t);
    const mesh = plane((u, v) => t.map((x, i) => x * u + b[i] * v), n);
    const [x, y, z] = slope.map((v) => v - 127.5);
    for (const sharpness of [1, 4, 9.5]) {
        const result = [0, 0, 0];
        for (const [axis, detail] of [
            [
                [1, 0, 0],
                [z, y, -x],
            ],
            [
                [0, -1, 0],
                [x, -z, y],
            ],
            [
                [0, 0, 1],
                [x, y, z],
            ],
        ]) {
            const k = unit(cross(axis, n)),
                cosine = dot(axis, n);
            const sine = Math.sqrt(1 - cosine * cosine);
            const side = cross(k, detail);
            for (let c = 0; c < 3; c++)
                result[c] +=
                    cosine ** sharpness *
                    (detail[c] * cosine + side[c] * sine + k[c] * dot(k, detail) * (1 - cosine));
        }
        const expected = [t, b, n].map((v) => Math.round(127.5 * (1 + dot(unit(result), v))));
        const { pixels } = await wrapTexture(mesh, solid, size, { sharpness });
        assert.deepEqual(pixels.normal, rgb(expected));
    }
    const { pixels } = await wrapTexture(mesh, { ...solid, normal: rgb(flat) }, size);
    assert.deepEqual(pixels.normal, rgb(flat));
});

test('offsets wrap across negative coordinates, and a minified tile is filtered in linear light', async () => {
    const input = { size, data: source.data };
    const opts = { offset: [-3 / size, 11 / size, 0] };
    const a = await wrapTexture(plane(), input, size, opts);
    assert.deepEqual(Object.keys(a.pixels).sort(), ['data', 'size']);
    assert.deepEqual(read(a.pixels.data, 0, 60), read(input.data, 61, 7));
    assert.deepEqual(a, await wrapTexture(plane(), input, size, opts));
    const grid = Uint8Array.from(
        { length: size * size },
        (_, i) => ((i + Math.floor(i / size)) % 2) * 255
    );
    const data = Uint8Array.from({ length: grid.length * 3 }, (_, i) => grid[Math.floor(i / 3)]);
    const { pixels } = await wrapTexture(plane(), { size, data, orm: data, height: grid }, 32, {
        scale: 8,
        offset: [0.5 / size, 0.5 / size, 0],
    });
    assert.ok(pixels.data.every((v) => v === 188));
    assert.ok(pixels.orm.every((v) => v === 128));
    assert.ok(pixels.height.every((v) => v === 128));
});

test('Euclidean gutters extend every supplied map without filling beyond the margin', async () => {
    const mesh = plane(undefined, undefined, (u, v) => [0.25 + 0.5 * u, 0.25 + 0.5 * v]);
    const { pixels, report } = await wrapTexture(mesh, solid, size, { dilation: 2 });
    assert.equal(report.occupied, 1024);
    assert.equal(report.dilated, 260);
    for (const key of ['data', 'orm', 'normal']) {
        for (const [x, y] of [
            [15, 15],
            [14, 20],
            [19, 48],
            [47, 49],
        ])
            assert.deepEqual(read(pixels[key], x, y), read(solid[key], 0, 0));
        assert.deepEqual(read(pixels[key], 14, 14), key === 'normal' ? flat : [0, 0, 0]);
    }
    assert.equal(pixels.height[14 + 20 * size], 234);
    assert.equal(pixels.height[13 + 20 * size], 0);
});

test('reject invalid charts, including sub-texel collisions without a shared center', async () => {
    const duplicate = plane();
    duplicate.indices.push(0, 1, 2);
    await assert.rejects(wrapTexture(duplicate, source, size), /overlap/);
    const tiny = plane();
    tiny.positions.push(0, 0, 2, 1, 0, 2, 0, 1, 2);
    tiny.normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
    tiny.indices.push(4, 5, 6);
    tiny.uvs.push(0.01, 0.01, 0.011, 0.01, 0.01, 0.011);
    await assert.rejects(wrapTexture(tiny, source, size), /Overlapping/);
    const collapsed = plane();
    collapsed.uvs.splice(2, 2, 0, 0);
    await assert.rejects(wrapTexture(collapsed, source, size), /collapsed/);
    const outside = plane();
    outside.uvs[0] = -0.1;
    await assert.rejects(wrapTexture(outside, source, size), /packed/);
});

test('reject excessive work and malformed maps before producing a target', async () => {
    for (const options of [
        null,
        [],
        { scale: 0 },
        { scale: Infinity },
        { sharpness: 0.99 },
        { sharpness: 17 },
        { dilation: 2.5 },
        { dilation: 17 },
        { offset: [0, 0] },
        { offset: [0, NaN, 0] },
        { extra: 1 },
    ]) {
        assert.throws(() => validateWrapOptions(options));
    }
    for (const extra of [
        { data: [] },
        { normal: new Float32Array(size * size * 3) },
        { height: new Uint8Array(1) },
        { orm: new Uint8Array(size * size) },
        { size: 720 },
        { other: 0 },
    ]) {
        await assert.rejects(wrapTexture(plane(), { ...source, ...extra }, 64));
    }
    await assert.rejects(wrapTexture(plane(), source, 2048), /texture size/);
    const mesh = plane();
    mesh.indices = Array.from({ length: 16 }, () => [0, 1, 2]).flat();
    await assert.rejects(wrapTexture(mesh, source, 512), /work budget/);
    mesh.indices = Array(32769 * 3).fill(0);
    await assert.rejects(wrapTexture(mesh, source, 64), /32768/);
});

test('respect cancellation before and during a bake without exposing a partial result', async () => {
    const stop = new Error('cancel wrap');
    const before = new AbortController();
    before.abort(stop);
    await assert.rejects(wrapTexture(plane(), source, size, {}, before.signal), (e) => e === stop);
    const during = new AbortController();
    const work = wrapTexture(plane(), source, 512, {}, during.signal);
    setTimeout(() => during.abort(stop), 0);
    await assert.rejects(work, (e) => e === stop);
});
