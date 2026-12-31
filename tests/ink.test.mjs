import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { INK_BUDGET, validateInk } from '../src/ink.ts';
import { texturePixels } from '../src/texture.ts';
import { emptyProject, editProject, readProject } from '../src/project.ts';
import { ProjectCompiler } from '../src/compile.ts';
import { packProject } from '../src/pack.ts';

const solid = { kind: 'clouds', size: 32, colors: ['#000000', '#000000'] };
const center = (x, y) => [(x + 0.5) / 32, (y + 0.5) / 32];
const dot = { points: [center(12, 12)], radius: 3 / 32, color: '#ffffff' };
const pixels = (...strokes) => texturePixels({ ...solid, strokes }).data;
const red = (data, x, y) => data[(y * 32 + x) * 3];

test('all original generators retain their unpainted RGB bytes', () => {
    const hashes = {
        grain: '28d207022957d804f4b7f12af0f8eea040c818b91836363ce7295c6cd5409914',
        ridges: '585ff3cc8020b74ddbed59c33a8ecbab593c1ba0b270d08ea31ab5ba41f58653',
        tiles: '2fa5b7001f9e4e7d3a7633c28b5724a69fd3ebc124c4976fd5535d842086a045',
        marble: 'fbee9dbfc2a61d79af07181b975b8e2586cd005086f3a3678239b4d54be7dfbe',
        clouds: 'a8402b36c146a0b5b56a6f0b1e45a7c5733a71588f74dbbb740959155b20ff76',
    };
    for (const [kind, digest] of Object.entries(hashes)) {
        const recipe = { kind, size: 32, colors: ['#a35c08', '#28c7f3'], seed: 17, frequency: 7.5 };
        const { data } = texturePixels(recipe);
        assert.equal(createHash('sha256').update(data).digest('hex'), digest);
        assert.deepEqual(texturePixels({ ...recipe, strokes: [] }).data, data);
        assert.deepEqual(
            texturePixels({ ...recipe, strokes: [{ ...dot, opacity: 0 }] }).data,
            data
        );
        const fill = texturePixels({ ...recipe, colors: ['#102030', '#102030'] }).data;
        assert.ok(fill.every((v, i) => v === 16 * ((i % 3) + 1)));
    }
});

test('UV coordinates address texel centers with soft or antialiased hard edges, dots and round caps', () => {
    const hard = pixels(dot),
        soft = pixels({ ...dot, softness: 1 });
    assert.deepEqual(
        [0, 2, 3, 4].map((d) => red(hard, 12 + d, 12)),
        [255, 255, 128, 0]
    );
    assert.deepEqual(
        [0, 2, 4].map((d) => red(soft, 12, 12 + d)),
        [255, 109, 0]
    );
    assert.deepEqual(pixels({ ...dot, points: [...dot.points, ...dot.points] }), hard);
    const points = [center(4, 4), center(12, 4), center(12, 12)];
    const line = { ...dot, radius: 2 / 32, points };
    const open = pixels(line);
    assert.equal(red(open, 3, 3), 255);
    assert.equal(red(open, 2, 2), 0);
    assert.equal(red(open, 8, 4), 255);
    assert.equal(red(open, 8, 8), 0);
    assert.equal(red(pixels({ ...line, points: [...points, points[0]] }), 8, 8), 255);
});

test('translucent self-crossings, joins and retracing blend only once per stroke', () => {
    const points = [center(4, 4), center(24, 24), center(24, 4), center(4, 24)];
    const cross = { ...dot, points, opacity: 0.5 };
    const data = pixels(cross);
    for (const i of [4, 14, 24]) assert.equal(red(data, i, i), 128);
    assert.deepEqual(pixels({ ...cross, points: [...points, ...points.toReversed()] }), data);
    assert.equal(red(pixels(cross, cross), 14, 14), 192);
    assert.equal(
        red(
            pixels(cross, cross, {
                points: [center(14, 14)],
                radius: 2 / 32,
                opacity: 0.5,
                erase: true,
            }),
            14,
            14
        ),
        96
    );
});

test('wrapping crosses the short seam only when requested, including corners', () => {
    const line = { ...dot, points: [center(28, 16), center(3, 16)], radius: 2 / 32 };
    const direct = pixels(line),
        wrap = pixels({ ...line, wrap: true });
    assert.deepEqual(
        [0, 16, 31].map((x) => red(direct, x, 16)),
        [0, 255, 0]
    );
    assert.deepEqual(
        [0, 16, 31].map((x) => red(wrap, x, 16)),
        [255, 0, 255]
    );
    const corner = { ...dot, points: [[0, 0]], opacity: 0.5 };
    assert.deepEqual(
        [0, 31].flatMap((y) => [0, 31].map((x) => red(pixels(corner), x, y))),
        [128, 0, 0, 0]
    );
    const tiled = pixels({ ...corner, wrap: true });
    for (const x of [0, 31]) for (const y of [0, 31]) assert.equal(red(tiled, x, y), 128);
    assert.deepEqual(tiled, pixels({ ...corner, wrap: true, points: [[1, 1]] }));
});

// Unaccelerated reference: every pixel against every segment and periodic
// copy. Use the perpendicular distance to the line or an endpoint distance.
function reference({ points, wrap, radius, softness, opacity }) {
    const shifts = wrap ? [0, -1, 1] : [0];
    const segments = [];
    for (let i = 1; i < points.length; i++) {
        const [u, v] = points[i - 1],
            [x, y] = points[i];
        const nearest = (d) =>
            shifts.map((k) => d + k).reduce((a, b) => (Math.abs(a) <= Math.abs(b) ? a : b));
        const dx = nearest(x - u),
            dy = nearest(y - v);
        for (const m of shifts) for (const n of shifts) segments.push([u + m, v + n, dx, dy]);
    }
    return Uint8Array.from({ length: 32 * 32 }, (_, i) => {
        const [u, v] = center(i % 32, Math.floor(i / 32));
        let distance = Infinity;
        for (const [x, y, dx, dy] of segments) {
            const a = u - x,
                b = v - y,
                along = a * dx + b * dy;
            const d =
                along <= 0
                    ? Math.hypot(a, b)
                    : along >= dx * dx + dy * dy
                      ? Math.hypot(a - dx, b - dy)
                      : Math.abs(dx * b - dy * a) / Math.hypot(dx, dy);
            distance = Math.min(distance, d * 32);
        }
        const edge = Math.max(1, radius * 32 * softness + 0.5);
        return Math.round(
            255 *
                opacity *
                Math.max(0, Math.min(1, 64 * radius, (radius * 32 + 0.5 - distance) / edge))
        );
    });
}

test('bounded scan lines match a full image search on thin, steep and tiled paths', () => {
    const points = [
        [0.99, 0.91],
        [0.97, 0.1],
        [0.08, 0.10000001],
        [0.32, 0.82],
        [0.52, 0.31],
        [0.82, 0.74],
    ];
    for (const wrap of [true, false])
        for (const radius of [0.015, 0.071, 0.42]) {
            const stroke = { ...dot, points, wrap, radius, softness: 0.72, opacity: 0.76 };
            assert.deepEqual(
                pixels(stroke).filter((_, i) => i % 3 === 0),
                reference(stroke)
            );
        }
});

test('erase restores procedural RGB locally and removing strokes undoes edits across a reopen', async () => {
    const original = emptyProject();
    original.textures.panel = { ...solid, kind: 'grain', colors: ['#a35c08', '#28c7f3'], seed: 17 };
    original.textures.other = { ...solid };
    const paint = {
        op: 'stroke',
        id: 'panel',
        value: { ...dot, color: '#80ff20', radius: 8 / 32 },
    };
    const erase = {
        op: 'stroke',
        id: 'panel',
        value: { points: dot.points, radius: 3 / 32, erase: true },
    };
    const compiler = new ProjectCompiler();
    const first = await compiler.compile(original);
    const base = first.textures.panel.data.slice();
    const edited = editProject(original, [paint, erase]);
    const reopened = readProject(JSON.stringify(edited));
    const current = await compiler.compile(reopened);
    const delta = packProject(current, first);
    assert.equal(delta.textures.other, null);
    const data = Uint8Array.from(Buffer.from(delta.textures.panel.data, 'base64'));
    const pixel = (bytes, x, y = 12) =>
        Array.from(bytes.slice(3 * (y * 32 + x), 3 * (y * 32 + x + 1)));
    for (const x of [10, 11, 12, 13, 14, 30]) assert.deepEqual(pixel(data, x), pixel(base, x));
    assert.deepEqual(pixel(data, 18), [128, 255, 32]);
    assert.deepEqual(first.textures.panel.data, base);
    assert.deepEqual(reopened, edited);
    const single = editProject(edited, [{ op: 'removeStroke', id: 'panel', index: 1 }]);
    const full = await compiler.compile(single);
    assert.deepEqual(pixel(full.textures.panel.data, 12), [128, 255, 32]);
    const replace = editProject(single, [{ ...paint, index: 0, value: dot }]);
    assert.equal(replace.textures.panel.strokes.length, 1);
    assert.deepEqual(
        pixel((await compiler.compile(replace)).textures.panel.data, 12),
        [255, 255, 255]
    );
    const clean = editProject(replace, [{ op: 'removeStroke', id: 'panel', index: 0 }]);
    assert.deepEqual(clean, original);
    assert.deepEqual((await compiler.compile(clean)).textures.panel.data, base);
});

test('bad paint and overlarge work fail before generating pixels or changing the project', () => {
    const { color, ...plain } = dot;
    for (const input of [
        null,
        {},
        [null],
        [plain],
        [{ ...plain, erase: false }],
        [{ ...dot, erase: true }],
        ...[
            { color: '#abc' },
            { color: 'blue' },
            { erase: 1 },
            { wrap: 0 },
            { mode: 'add' },
            { opacity: -0.01 },
            { opacity: 1.01 },
            { softness: 1.1 },
            { softness: NaN },
            { radius: 0 },
            { radius: -1 },
            { radius: 0.501 },
            { radius: Infinity },
            { radius: '0.3' },
            { points: [] },
            { points: [null] },
            { points: [[-0.1, 0]] },
            { points: [[0, 1.1]] },
            { points: [[0.2, NaN]] },
            { points: [[0, 0, 1]] },
            { points: Array(257).fill([0, 0]) },
        ].map((change) => [{ ...dot, ...change }]),
    ])
        assert.throws(() => validateInk(input, 32));
    assert.throws(() => validateInk([dot], 8192));
    assert.equal(validateInk([], 32), 0);
    const tiny = { points: [[0, 0]], color, radius: 0.001 };
    const repeated = (n) => ({ ...tiny, points: Array(n).fill([0, 0]) });
    const max = [...Array(8).fill(repeated(256)), repeated(9)];
    assert.ok(validateInk(max, 32) > 0);
    assert.throws(() => validateInk([...max, tiny], 32), /segment budget/);
    assert.ok(validateInk(Array(128).fill(tiny), 32) > 0);
    assert.throws(() => validateInk(Array(129).fill(tiny), 32), /stroke count/);
    const thin = {
        ...tiny,
        points: [
            [0, 0],
            [1, 1],
        ],
        radius: 1 / 512,
    };
    assert.ok(validateInk([thin], 512) < 10_000);
    const big = { ...tiny, radius: 0.5, wrap: true };
    const strokes = Array(5).fill(big);
    const work = validateInk(strokes, 512);
    assert.ok(work <= INK_BUDGET && work * 2 > INK_BUDGET);
    assert.throws(
        () =>
            texturePixels({
                ...solid,
                size: 512,
                strokes: [...strokes, ...strokes],
                get colors() {
                    throw new Error('unexpected pattern');
                },
            }),
        /stroke budget/
    );
    const p = emptyProject();
    p.textures.first = { ...solid, size: 512, strokes };
    assert.throws(
        () =>
            editProject(p, [
                { op: 'put', collection: 'textures', id: 'second', value: p.textures.first },
            ]),
        /stroke budget/
    );
    assert.ok(!p.textures.second);
});
