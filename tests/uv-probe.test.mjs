import assert from 'node:assert/strict';
import test from 'node:test';
import { surfaceAtHit } from '../src/surface.ts';
import { probeUV, probeUVs, validateUVBatch, validateUVQuery } from '../src/uvProbe.ts';

const quad = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
    indices: [0, 1, 2, 2, 1, 3],
    uvs: [0, 0, 1, 0, 0, 1, 1, 1],
};

function near(actual, expected) {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++)
        assert.ok(Math.abs(actual[i] - expected[i]) < 1e-11, actual + ' differs from ' + expected);
}

function surface(mesh, hit, scale = 1) {
    return surfaceAtHit(
        {
            meshes: { panel: mesh },
            materials: { paint: { texture: 'ink', uvScale: scale } },
            textures: { ink: { size: 1, data: new Uint8Array(3) } },
        },
        {
            mesh: 'panel',
            material: 'paint',
            localPoint: hit.point,
            triangle: hit.triangle,
            barycentric: hit.barycentric,
        }
    );
}

test('opposite windings at one UV give distinct Float32 bind points in index order', () => {
    const mesh = {
        positions: [0, 0, 0.1, 1, 0, 0.1, 0, 1, 0.1, 0, 0, 0.7, 1, 0, 0.7, 0, 1, 0.7],
        indices: [0, 1, 2, 5, 4, 3],
        uvs: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    };
    const q = { point: [0.5, 0.375] };
    const original = structuredClone({ mesh, q });
    const { total, collapsed, hits } = probeUV(mesh, q);
    assert.equal(total, 2);
    assert.equal(collapsed, 0);
    assert.deepEqual(hits, [
        {
            triangle: 0,
            barycentric: [0.125, 0.5, 0.375],
            uv: q.point,
            point: [0.5, 0.375, Math.fround(0.1)],
        },
        {
            triangle: 1,
            barycentric: [0.375, 0.5, 0.125],
            uv: q.point,
            point: [0.5, 0.375, Math.fround(0.7)],
        },
    ]);
    for (const h of hits) {
        assert.deepEqual(surface(mesh, h).uv, h.uv);
        assert.deepEqual(surface(mesh, { ...h, barycentric: undefined }).uv, h.uv);
    }
    hits[0].point.fill(1);
    hits[0].uv.fill(-1);
    hits[0].barycentric.fill(0);
    assert.deepEqual({ mesh, q }, original);
    assert.deepEqual(probeUV(mesh, { point: [2, 2] }), { total: 0, collapsed: 0, hits: [] });
});

test('include all incident faces on shared edges and vertices without bleeding across a gap', () => {
    const shared = probeUV(quad, { point: [0.5, 0.5] });
    assert.deepEqual(
        shared.hits.map((h) => h.barycentric),
        [
            [0, 0.5, 0.5],
            [0.5, 0.5, 0],
        ]
    );
    assert.deepEqual(JSON.parse(JSON.stringify(shared)), shared);
    assert.equal(probeUV(quad, { point: [1, 0] }).total, 2);
    assert.equal(probeUV(quad, { point: [0.5, 0.5 - 1e-12] }).hits[0].triangle, 0);
    const above = probeUV(quad, { point: [0.5, 0.5 + 1e-12] });
    assert.equal(above.total, 1);
    assert.equal(above.hits[0].triangle, 1);
    const next = 0.5 + 2 ** -24;
    const cuts = {
        ...quad,
        positions: [...quad.positions, 1, 0, 1, 1, 1, 1],
        indices: [0, 1, 2, 3, 4, 5],
        uvs: [0, 0, 0.5, 0, 0.5, 1, next, 0, 1, 0, next, 1],
    };
    const gap = [(0.5 + next) / 2, 0.5];
    assert.deepEqual(probeUVs(cuts, { points: [[0.5, 0.5], gap, [next, 0.5], gap] }), {
        counts: [1, 0, 1, 0],
        collapsed: 0,
    });
});

test('zero-area UVs are counted once per mesh, even when they collapse only at Float32 precision', () => {
    const tiny = 2 ** -72;
    const mesh = {
        positions: [...quad.positions, 1, 1, 0, 2, 2, 0, 3, 3, 0, 3, 0, 0, 0, 3, 0],
        indices: [0, 1, 2, 3, 4, 5, 6, 7, 8],
        uvs: [0, 0, tiny, 0, 0, tiny, -1, -1, 0, 0, 1, 1, 1, 0, 1 + 1e-9, 0, 1, 1],
    };
    const point = [tiny * 0.25, tiny * 0.25];
    const result = probeUV(mesh, { point });
    assert.equal(result.collapsed, 2);
    assert.equal(result.total, 1);
    assert.deepEqual(result.hits[0].point, [0.25, 0.25, 0]);
    assert.deepEqual(probeUVs(mesh, { points: [point, [10, 20], [0, 0]] }), {
        counts: [1, 0, 1],
        collapsed: 2,
    });
    const narrow = { ...quad, indices: [0, 1, 2], uvs: [1, 1, 0, 0, tiny, 0, 0, 0] };
    assert.deepEqual(probeUV(narrow, { point: [0, 0] }).hits[0].barycentric, [0, 1, 0]);
    assert.deepEqual(probeUV(narrow, { point: [1, 1] }).hits[0].barycentric, [1, 0, 0]);
    assert.deepEqual(probeUV(narrow, { point: [0.25, 0.25] }).hits[0].barycentric, [0.25, 0.75, 0]);
});

test('fractional repeat visits negative tiles in stable order, with exact continuation pages', () => {
    const mesh = { ...quad, uvs: [-1, -1, 1, -1, -1, 1, 1, 1] };
    const q = { point: [0.25, 0.5], repeat: 1.5 };
    const first = probeUV(mesh, q);
    assert.equal(first.total, 12);
    assert.equal(first.hits.length, 8);
    assert.equal(first.nextOffset, 8);
    const last = probeUV(mesh, { ...q, offset: first.nextOffset, limit: 32 });
    assert.equal(last.hits.length, 4);
    assert.ok(!('nextOffset' in last));
    const all = [...first.hits, ...last.hits];
    assert.deepEqual(all, probeUV(mesh, { ...q, limit: 12 }).hits);
    assert.deepEqual(probeUV(mesh, { ...q, offset: 12 }), { total: 12, collapsed: 0, hits: [] });
    assert.throws(() => probeUV(mesh, { ...q, offset: 13 }), /offset/);
    const expected = [];
    for (const v of [-1, -1 / 3, 1 / 3, 1])
        for (const u of [-0.5, 1 / 6, 5 / 6]) expected.push([u, v]);
    expected.sort(([a, b], [c, d]) => Number(a + b > 0) - Number(c + d > 0));
    for (const [i, h] of all.entries()) {
        near(h.uv, expected[i]);
        near(h.point, [(h.uv[0] + 1) / 2, (h.uv[1] + 1) / 2, 0]);
        const sampled = surface(mesh, h, q.repeat);
        assert.deepEqual(sampled.uv, h.uv);
        near(sampled.textureUV, q.point);
    }
    const points = Array.from({ length: 64 }, (_, i) => [i / 64, 1 - i / 64]);
    const batch = probeUVs(mesh, { points, repeat: q.repeat });
    assert.deepEqual(
        batch.counts,
        points.map((point) => probeUV(mesh, { ...q, point }).total)
    );
});

test('wrapped corners close the unit interval and return the final tile at maximum scale', () => {
    assert.equal(probeUV(quad, { point: [1, 1] }).total, 1);
    const corners = probeUV(quad, { point: [0, 0], repeat: 1 });
    assert.deepEqual(probeUV(quad, { point: [1, 1], repeat: 1 }), corners);
    assert.deepEqual(
        corners.hits.map((h) => h.uv),
        [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 0],
            [0, 1],
            [1, 1],
        ]
    );
    // (n+1)^2 lattice points plus n+1 extra incidents on the common diagonal.
    const total = 1001 * 1002;
    const last = probeUV(quad, { point: [1, 0], repeat: 1000, offset: total - 1, limit: 1 });
    assert.deepEqual(last, {
        total,
        collapsed: 0,
        hits: [{ triangle: 1, uv: [1, 1], point: [1, 1, 0], barycentric: [0, 0, 1] }],
    });
});

test('a picked edge or corner survives wrapping at small non-integral scales', () => {
    const mesh = {
        ...quad,
        indices: [0, 1, 2],
        uvs: [-2.109, -0.34, 2.317, -2.229, 1.77, -1.995, 0, 0],
    };
    for (const repeat of [0.001, 0.0062, 0.125]) {
        for (const barycentric of [
            [1, 0, 0],
            [0.2, 0.8, 0],
            [0.3, 0, 0.7],
        ]) {
            const point = [barycentric[1], barycentric[2], 0];
            const sample = surface(mesh, { triangle: 0, barycentric, point }, repeat);
            const back = probeUV(mesh, { point: sample.textureUV, repeat });
            assert.equal(back.total, 1);
            near(back.hits[0].uv, sample.uv);
            near(back.hits[0].point, point);
        }
    }
});

test('reject oversized work across the mesh or batch even for tiny pages and skip empty spans', () => {
    const huge = { ...quad, indices: [0, 1, 2], uvs: [-10000, -10000, 10000, 0, 0, 10000, 0, 0] };
    const q = { point: [0.5, 0.5], repeat: 1000, limit: 1 };
    assert.throws(() => probeUV(huge, q), { name: 'RangeError', message: /budget/ });
    const empty = { ...huge, uvs: [0, -10000, 1e-6, 0, 0, 10000, 0, 0] };
    assert.equal(probeUV(empty, q).total, 0);
    const individual = { ...quad, indices: [0, 1, 2] };
    assert.throws(() => probeUVs(individual, { points: Array(4).fill([0, 0]), repeat: 1000 }), {
        name: 'RangeError',
        message: /budget/,
    });
});

test('reject malformed charts, pages, modes, batch sizes and out-of-domain coordinates', () => {
    for (const point of [
        [NaN, 0],
        [0, Infinity],
        [0, 10001],
        [-10001, 1],
        ['0', 1],
        null,
        [],
        [1],
        [1, 2, 3],
    ]) {
        assert.throws(() => validateUVQuery({ point }));
        assert.throws(() => validateUVBatch({ points: [[0, 0], point] }));
    }
    const point = [0.1, 0.3];
    for (const repeat of [null, false, undefined, 0, -1, 0.0009, 1001, NaN, '1']) {
        assert.throws(() => validateUVQuery({ point, repeat }));
        assert.throws(() => validateUVBatch({ points: [point], repeat }));
    }
    for (const q of [
        null,
        {},
        [],
        { other: true, point },
        { point, limit: 0 },
        { point, limit: 33 },
        { point, limit: 0.5 },
        { point, offset: -1 },
        { point, offset: NaN },
        { point, offset: 1.5 },
        { point, offset: 4_000_001 },
        { point: [1.1, 0], repeat: 1 },
        { point: [0, -1], repeat: 1 },
    ]) {
        assert.throws(() => validateUVQuery(q));
    }
    for (const q of [
        null,
        {},
        [],
        { points: null },
        { points: [] },
        { points: [point], limit: 1 },
        { points: [point], offset: 0 },
        { points: Array(65).fill(point) },
        { points: [[0, -1]], repeat: 1 },
    ]) {
        assert.throws(() => validateUVBatch(q));
    }
    for (const mesh of [
        null,
        {},
        { ...quad, positions: [] },
        { ...quad, indices: [0, 1, -1] },
        { ...quad, indices: [0, 1, 4] },
        { ...quad, uvs: [1, 0] },
        { ...quad, uvs: [NaN, ...quad.uvs.slice(1)] },
    ]) {
        assert.throws(() => probeUV(mesh, { point }), RangeError);
        assert.throws(() => probeUVs(mesh, { points: [point] }), RangeError);
    }
});
