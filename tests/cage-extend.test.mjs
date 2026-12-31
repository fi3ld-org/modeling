import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyCageTopologyEdit,
    buildMesh,
    estimateMesh,
    inspectMesh,
    inspectTopology,
    pickMesh,
} from '../src/geometry/index.ts';

const cube = {
    kind: 'cage',
    levels: 0,
    positions: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
    quads: [0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 3, 7, 6, 2, 0, 4, 7, 3, 1, 2, 6, 5],
};
function panel(xs, ys) {
    const positions = [],
        quads = [];
    for (let j = 0; j < ys.length; j++)
        for (let i = 0; i < xs.length; i++) {
            const id = positions.length / 3;
            positions.push(xs[i], ys[j], 0);
            if (j + 1 < ys.length && i + 1 < xs.length)
                quads.push(id, id + 1, id + xs.length + 1, id + xs.length);
        }
    return { kind: 'cage', levels: 0, positions, quads };
}
function extend(cage, quads, distance, inset = 0, sharp = false) {
    return applyCageTopologyEdit(cage, {
        op: 'extendQuads',
        id: 'part',
        quads,
        distance,
        inset,
        sharp,
    });
}
function point(cage, id) {
    return cage.positions.slice(id * 3, id * 3 + 3);
}
function quad(cage, id) {
    return cage.quads.slice(id * 4, id * 4 + 4);
}
function near(a, b) {
    assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);
}
function report(cage) {
    const r = inspectMesh(buildMesh(cage));
    assert.equal(
        r.inconsistentEdges + r.degenerateTriangles + r.nonManifoldVertices + r.nonManifoldEdges,
        0
    );
    assert.ok(r.bytes <= estimateMesh(cage).bytes);
    return r;
}

test('extrusion and recess preserve the cap ID and chart, with signed volume and outward wall normals', () => {
    const cornerUVs = Array.from({ length: 48 }, (_, i) => i / 50);
    const original = { ...cube, cornerUVs };
    for (const distance of [0.5, -0.5]) {
        const result = extend(original, [1], distance, 0.25, true);
        const r = report(result);
        assert.equal(r.closed, true);
        assert.equal(r.eulerCharacteristic, 2);
        near(r.signedVolume, 8 + distance * 1.5 ** 2);
        near(r.area, 27);
        assert.deepEqual(result.positions.slice(0, 24), original.positions);
        assert.deepEqual(result.cornerUVs.slice(0, 48), cornerUVs);
        assert.deepEqual(quad(result, 1), [12, 13, 14, 15]);
        for (const id of [0, 2, 3, 4, 5]) assert.deepEqual(quad(result, id), quad(original, id));
        const m = buildMesh(result);
        const hit = pickMesh(m, [0.2, 0.3, 3], [0, 0, -1]);
        assert.equal(Math.floor(hit.triangle / 2), 1);
        near(hit.point[2], 1 + distance);
        const [rim, wall] = inspectTopology(m, { ids: [12, 20] }).items;
        assert.equal(rim.normal[2], 1);
        assert.equal(wall.normal[1], -Math.sign(distance));
        assert.deepEqual(result.cornerUVs.slice(48, 56), [0, 0, 0.25, 0, 0.25, 1 / 3, 0, 1 / 3]);
        assert.deepEqual(result.cornerUVs.slice(80, 88), [0, 1 / 3, 0.25, 1 / 3, 0.25, 1, 0, 1]);
    }
    const raised = extend(cube, [1], 0.5);
    near(report(raised).signedVolume, 10);
    assert.equal(raised.quads.length / 4, 10);
    const inset = extend(cube, [1], 0, 0.25);
    near(report(inset).signedVolume, 8);
    assert.equal(inset.quads.length / 4, 10);
});

test('mean-value coordinates move interior controls in place, keep their IDs and transfer creases', () => {
    const grid = {
        ...panel([0, 0.5, 2], [0, 1.5, 2]),
        creases: [
            [0, 1],
            [1, 4],
            [4, 7],
        ],
    };
    const saved = structuredClone(grid);
    const moved = extend(grid, [3, 1, 0, 2], 0.5, 0.25);
    assert.deepEqual(grid, saved);
    assert.deepEqual(moved, extend(grid, [0, 1, 2, 3], 0.5, 0.25));
    assert.equal(moved.positions.length / 3, 25);
    assert.equal(moved.quads.length / 4, 20);
    assert.equal(new Set(moved.quads).size, 25);
    for (let i = 0; i < 9; i++) if (i !== 4) assert.deepEqual(point(moved, i), point(grid, i));
    const [x, y, z] = point(moved, 4);
    near(x, 0.625);
    near(y, 1.375);
    near(z, 0.5);
    for (let i = 0; i < 4; i++) assert.equal(quad(moved, i).indexOf(4), quad(grid, i).indexOf(4));
    assert.deepEqual(moved.creases, [
        [0, 1],
        [9, 10],
        [17, 18],
        [18, 4],
        [4, 22],
    ]);
    const r = report(moved);
    assert.equal(r.boundaryEdges, 8);
    assert.equal(r.eulerCharacteristic, 1);
    near(r.area, 7);
    const inset = extend(grid, [0, 1, 2, 3], 0, 0.25);
    assert.equal(inset.positions.length / 3, 17);
    assert.equal(new Set(inset.quads).size, 17);
    near(point(inset, 4)[0], 0.625);
    near(point(inset, 4)[2], 0);
    near(report(inset).area, 4);
});

test('multiple interior vertices stay associated with the same cap corners and leave no orphan points', () => {
    const grid = panel([0, 1, 2, 3], [0, 1, 2, 3]);
    const full = extend(grid, [0, 1, 2, 3, 4, 5, 6, 7, 8], 0.5, 0.25, true);
    assert.equal(new Set(full.quads).size, full.positions.length / 3);
    assert.deepEqual(quad(full, 4), quad(grid, 4));
    for (const p of [5, 6, 9, 10]) {
        const [x, y, z] = point(full, p);
        near(x, 0.25 + (point(grid, p)[0] * 2.5) / 3);
        near(y, 0.25 + (point(grid, p)[1] * 2.5) / 3);
        near(z, 0.5);
    }
    assert.equal(report(full).boundaryEdges, 12);
});

test('a region with an inner contour leaves its center in place and builds opposite-facing walls', () => {
    const grid = panel([0, 1, 2, 3], [0, 1, 2, 3]);
    const ring = [0, 1, 2, 3, 5, 6, 7, 8];
    const moved = extend(grid, ring, 0.5);
    assert.deepEqual(quad(moved, 4), quad(grid, 4));
    const r = report(moved);
    assert.equal(r.boundaryEdges, 12);
    assert.equal(r.eulerCharacteristic, 1);
    near(r.area, 17);
    const mesh = buildMesh(moved);
    const center = pickMesh(mesh, [1.5, 1.5, 2], [0, 0, -1]);
    assert.equal(center.point[2], 0);
    const inward = pickMesh(mesh, [1.5, 1.5, 0.25], [1, 0, 0]);
    assert.equal(inward.faceNormal[0], -1);
    const outward = pickMesh(mesh, [4, 1.5, 0.25], [-1, 0, 0]);
    assert.equal(outward.faceNormal[0], 1);
    assert.throws(() => extend(grid, ring, 0.5, 0.1), /single convex contour/);
});

test('curved selections move coherently along the area-weighted normal, while inset needs a plane', () => {
    const result = extend(cube, [1, 5], 0.5);
    assert.equal(result.quads.length / 4, 12);
    const r = report(result);
    assert.equal(r.closed, true);
    near(r.signedVolume, 8 + 2 * Math.SQRT2);
    const top = point(result, quad(result, 1)[0]);
    near(top[0], -1 + 0.5 / Math.SQRT2);
    near(top[2], 1 + 0.5 / Math.SQRT2);
    const warped = { ...panel([0, 1], [0, 1]) };
    warped.positions[11] = 0.1;
    assert.equal(report(extend(warped, [0], 0.5)).boundaryEdges, 4);
    assert.throws(() => extend(warped, [0], 0.5, 0.1), /coplanar/);
    assert.throws(() => extend(cube, [1, 5], 0.5, 0.1), /coplanar/);
});

test('a hard rim remains square through subdivision, a second extension and a cut across the new walls', () => {
    const creases = [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
        [4, 5],
        [5, 6],
        [6, 7],
        [7, 4],
        [0, 4],
        [1, 5],
        [2, 6],
        [3, 7],
    ];
    const surface = { ...cube, creases, levels: 2 };
    const pedestal = extend(surface, [1], 0.5, 0.25, true);
    assert.equal(pedestal.creases.length, 28);
    near(report(pedestal).signedVolume, 9.125);
    const crown = extend(pedestal, [1], 0.25, 0.25, true);
    near(report(crown).signedVolume, 9.375);
    const bands = applyCageTopologyEdit(crown, {
        op: 'cutLoop',
        id: 'part',
        edge: [8, 12],
        fractions: [0.25, 0.75],
    });
    const r = report(bands);
    assert.equal(r.closed, true);
    near(r.signedVolume, 9.375);
    const hit = pickMesh(buildMesh(bands), [0.1, 0, 4], [0, 0, -1]);
    assert.equal(Math.floor(hit.triangle / (2 * 4 ** bands.levels)), 1);
    const soft = extend(surface, [1], 0.5, 0.25);
    assert.ok(report(soft).signedVolume < 9.125);
});

test('invalid selections, collapsing rims, overdeep cuts and malformed input fail atomically', () => {
    const original = structuredClone(cube);
    for (const quads of [null, [], [1, 1], [6], [1.5], [-1], [0, 1], [0, 1, 2, 3, 4, 5]])
        assert.throws(() => extend(cube, quads, 1), RangeError);
    assert.throws(() => extend(cube, [0, 3, 1], 0.2), /folds/);
    assert.throws(() => extend(cube, [1], -2, 0.1), /opposite/);
    assert.throws(() => extend(cube, [1], -0.2), /folds/);
    assert.throws(() => extend(cube, [1], 0.2, 1), /collapses/);
    assert.throws(() => extend(cube, [1], 0), /nonzero/);
    for (const dist of [Infinity, NaN, null, 10001, 0.000001])
        assert.throws(() => extend(cube, [1], dist), RangeError);
    for (const amount of [Infinity, NaN, null, -0.1])
        assert.throws(() => extend(cube, [1], 0.5, amount), RangeError);
    assert.throws(() => extend(cube, [1], 0.5, 0.1, 1), RangeError);
    const small = panel([0, 1, 2], [0, 1, 2]);
    assert.throws(() => extend(small, [0, 1, 3], 0.5, 0.1), /convex contour/);
    assert.throws(() => extend(small, [0, 3], 0.5), /edge-connected/);
    const dense = {
        ...panel(
            Array.from({ length: 17 }, (_, i) => i),
            Array.from({ length: 16 }, (_, i) => i)
        ),
        levels: 4,
    };
    dense.cornerUVs = dense.quads.flatMap((id) => point(dense, id).slice(0, 2));
    assert.throws(() => extend(dense, [0, 1, 2, 3, 4, 5, 6, 7], 0.5), RangeError);
    assert.deepEqual(cube, original);
});
