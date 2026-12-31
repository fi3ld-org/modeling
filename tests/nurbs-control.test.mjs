import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleNurbs } from '../src/geometry/nurbs.ts';
import { inspectNurbs, pullSurface, validateNurbsQuery } from '../src/nurbsControl.ts';

function patch(columns, rows, z = 0) {
    const positions = [];
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) positions.push(x, y, z);
    }
    return { kind: 'nurbs', columns, rows, positions };
}

const pull = { op: 'pullSurface', id: 'cloth', uv: [0.5, 0.5], move: [0, 0, 1] };

function near(actual, expected) {
    assert.ok(Math.abs(actual - expected) < 1e-11, actual + ' != ' + expected);
}

function checkMovement(before, after, { uv, move }) {
    const from = sampleNurbs(before, ...uv).position;
    const to = sampleNurbs(after, ...uv).position;
    for (let k = 0; k < 3; k++) near(to[k] - from[k], move[k]);
}

test('rational pull reaches the picked point with minimum squared pole movement', () => {
    const mesh = {
        ...patch(2, 2),
        weights: [1, 2, 4, 8],
        modifiers: [{ kind: 'mirror', axis: 'x' }],
    };
    const original = structuredClone(mesh);
    const edit = { ...pull, uv: [0.2, 0.6], move: [0.02, -0.05, 0.26] };
    const next = pullSurface(mesh, edit);
    checkMovement(mesh, next, edit);
    // Independent rational bilinear basis. The shift in each axis must lie
    // along the basis vector, orthogonal to all displacements with zero effect.
    const sums = [0.8 * 0.4, 0.2 * 0.4 * 2, 0.8 * 0.6 * 4, 0.2 * 0.6 * 8];
    const denominator = sums.reduce((a, b) => a + b);
    const norm2 = sums.reduce((sum, n) => sum + n * n, 0);
    next.positions.forEach((v, i) => {
        const gain = (sums[Math.floor(i / 3)] * denominator) / norm2;
        near(v - mesh.positions[i], edit.move[i % 3] * gain);
    });
    assert.deepEqual(next.weights, mesh.weights);
    assert.deepEqual(next.modifiers, mesh.modifiers);
    next.weights[0] = 3;
    next.modifiers[0].axis = 'y';
    assert.deepEqual(mesh, original);
});

test('pinning preserves all four edges and restricts a pull to its local knot support', () => {
    const mesh = {
        ...patch(7, 5),
        degree: [3, 2],
        knotsU: [0, 0, 0, 0, 0.3, 0.5, 0.8, 1, 1, 1, 1],
        weights: Array.from({ length: 35 }, (_, i) => 1 + ((i * 7) % 11) / 8),
    };
    const edit = { ...pull, uv: [0.21, 0.77], pinBoundary: true };
    const next = pullSurface(mesh, edit);
    checkMovement(mesh, next, edit);
    for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 7; x++) {
            const i = 3 * (7 * y + x);
            if (x > 0 && x <= 3 && y >= 2 && y < 4) assert.ok(next.positions[i + 2] > 0);
            else assert.deepEqual(next.positions.slice(i, i + 3), mesh.positions.slice(i, i + 3));
        }
    }
    for (const t of [0, 0.1, 0.3, 0.5, 0.72, 1]) {
        for (const uv of [
            [0, t],
            [1, t],
            [t, 0],
            [t, 1],
        ]) {
            checkMovement(mesh, next, { uv, move: [0, 0, 0] });
        }
    }
    const center = pullSurface(patch(3, 3), { ...pull, pinBoundary: true });
    near(center.positions[4 * 3 + 2], 4);
});

test('endpoint pulls touch only their pole and singular or unstable pulls fail atomically', () => {
    const mesh = patch(4, 4);
    const saved = structuredClone(mesh);
    const next = pullSurface(mesh, { ...pull, uv: [1, 1] });
    assert.deepEqual(next.positions, [...mesh.positions.slice(0, -1), 1]);
    const pinned = { ...pull, pinBoundary: true };
    assert.throws(() => pullSurface(mesh, { ...pinned, uv: [0, 0.4] }), /no free poles/);
    assert.throws(() => pullSurface(patch(2, 5), pinned), /no free poles/);
    assert.throws(() => pullSurface(mesh, { ...pinned, uv: [1e-5, 0.5] }), /insufficient/);
    const weak = { ...patch(3, 3), weights: Array(9).fill(1e4) };
    weak.weights[4] = 1e-4;
    assert.throws(() => pullSurface(weak, pinned), /insufficient/);
    checkMovement(weak, pullSurface(weak, pull), pull);
    assert.throws(() => pullSurface(patch(3, 3, 99999), pinned), /range/);
    assert.throws(() => pullSurface(mesh, { ...pull, move: [0, 0, 0] }), /no effect/);
    assert.throws(() => pullSurface(patch(4, 4, 1), { ...pull, move: [0, 0, 1e-10] }), /no effect/);
    assert.throws(() => pullSurface(patch(2, 2), { ...pull, uv: [0, 0], move: [1, 0, 0] }));
    assert.deepEqual(mesh, saved);
});

test('page, id and UV queries return independent pole data in the requested order', () => {
    const mesh = patch(5, 4);
    const page = inspectNurbs(mesh);
    assert.deepEqual([page.columns, page.rows, page.total, page.offset], [5, 4, 20, 0]);
    assert.deepEqual(page.degree, [3, 3]);
    assert.deepEqual(page.knotsU, [0, 0, 0, 0, 0.5, 1, 1, 1, 1]);
    assert.deepEqual(page.knotsV, [0, 0, 0, 0, 1, 1, 1, 1]);
    assert.deepEqual(page.segments, [24, 24]);
    assert.equal(page.items.length, 16);
    assert.equal(page.nextOffset, 16);
    const last = inspectNurbs(mesh, { offset: page.nextOffset, limit: 6 });
    assert.deepEqual(
        last.items.map((p) => p.id),
        [16, 17, 18, 19]
    );
    assert.ok(!('nextOffset' in last));
    assert.deepEqual(inspectNurbs(mesh, { offset: 20 }).items, []);
    const full = patch(32, 32);
    const end = inspectNurbs(full, { offset: 988, limit: 36 });
    assert.equal(end.items.length, 36);
    assert.deepEqual(end.items.at(-1), { id: 1023, position: [31, 31, 0], weight: 1 });
    assert.deepEqual(inspectNurbs(full, { offset: 1024 }).items, []);
    assert.throws(() => inspectNurbs(mesh, { offset: 21 }), /offset/);
    assert.throws(() => inspectNurbs(mesh, { ids: [20] }), /id/);
    const explicit = inspectNurbs(mesh, { ids: [19, 0, 8] });
    assert.deepEqual(explicit.items, [
        { id: 19, position: [4, 3, 0], weight: 1 },
        { id: 0, position: [0, 0, 0], weight: 1 },
        { id: 8, position: [3, 1, 0], weight: 1 },
    ]);
    assert.ok(!('offset' in explicit || 'nextOffset' in explicit));
    explicit.items[1].position[0] = 123;
    assert.equal(mesh.positions[0], 0);

    const heavy = {
        ...patch(6, 6),
        degree: [5, 5],
        weights: Array.from({ length: 36 }, (_, i) => i + 1),
    };
    const uv = [0.47, 0.31];
    const result = inspectNurbs(heavy, { uv });
    assert.equal(result.items.length, 36);
    assert.deepEqual(result.sample, sampleNurbs(heavy, ...uv));
    assert.deepEqual(
        result.items.map((p) => [p.id, p.coefficient]),
        result.sample.controls
    );
    assert.ok(result.items.every((p) => p.weight === p.id + 1));
    assert.deepEqual(
        inspectNurbs(heavy, { ids: result.items.map((p) => p.id) }).items,
        result.items.map(({ id, position, weight }) => ({ id, position, weight }))
    );
    assert.deepEqual(inspectNurbs(heavy, { uv: [1, 0] }).items, [
        { id: 5, position: [5, 0, 0], weight: 6, coefficient: 1 },
    ]);
});

test('queries and pulls reject unknown fields, invalid values and mixed modes', () => {
    const mesh = patch(3, 3);
    for (const uv of [
        [],
        [0],
        [0, 0, 0],
        [0, -0.1],
        [1.01, 1],
        [0, NaN],
        [Infinity, 0],
        ['0', 0],
    ]) {
        assert.throws(() => validateNurbsQuery({ uv }));
        assert.throws(() => pullSurface(mesh, { ...pull, uv }));
    }
    for (const query of [
        null,
        [],
        'ids',
        new Date(),
        { extra: 1 },
        { ids: [] },
        { ids: [0, 0] },
        { ids: [1024] },
        { ids: [0.1] },
        { ids: ['0'] },
        { ids: Array.from({ length: 37 }, (_, i) => i) },
        { ids: [1], limit: 1 },
        { offset: -1 },
        { offset: 1025 },
        { offset: 1.5 },
        { limit: 0 },
        { limit: 37 },
        { limit: 0.1 },
        { uv: [0, 1], ids: [0] },
        { uv: [1, 0], offset: 0 },
    ])
        assert.throws(() => validateNurbsQuery(query));
    for (const field of [
        { op: 'pull' },
        { id: '.bad' },
        { pinBoundary: 1 },
        { unknown: true },
        { move: [0, 1] },
        { move: [0, 0, NaN] },
        { move: [0, 0, 10001] },
    ])
        assert.throws(() => pullSurface(mesh, { ...pull, ...field }));
});
