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
const strip = {
    kind: 'cage',
    levels: 0,
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 2, 0],
    quads: [0, 1, 3, 2, 2, 3, 5, 4],
    cornerUVs: [0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 2, 0, 2],
};

function cut(cage, edge, fractions) {
    return applyCageTopologyEdit(cage, { op: 'cutLoop', id: 'part', edge, fractions });
}
function point(cage, id) {
    return cage.positions.slice(id * 3, id * 3 + 3);
}
function quad(cage, id) {
    return cage.quads.slice(id * 4, id * 4 + 4);
}
function keys(cage) {
    return new Set(
        cage.creases.map((pair) =>
            pair
                .slice()
                .sort((a, b) => a - b)
                .join()
        )
    );
}

test('directed cut through both sides of an open strip preserves chart interpolation, IDs and sampled UVs', () => {
    const source = structuredClone(strip);
    const result = cut(source, [2, 3], [0.2, 0.7]);
    assert.deepEqual(source, strip);
    assert.deepEqual(result.positions.slice(0, source.positions.length), source.positions);
    assert.deepEqual(point(result, 6), [0.2, 1, 0]);
    assert.deepEqual(point(result, 7), [0.7, 1, 0]);
    assert.equal(result.positions.length / 3, 12);
    assert.equal(result.quads.length / 4, 6);
    assert.deepEqual(quad(result, 0), [0, 8, 6, 2]);
    assert.deepEqual(quad(result, 1), [2, 6, 10, 4]);
    const mesh = buildMesh(result),
        r = inspectMesh(mesh);
    assert.equal(r.weldedVertices, 12);
    assert.equal(r.vertices, 12);
    assert.equal(r.boundaryEdges, 10);
    assert.equal(r.eulerCharacteristic, 1);
    assert.equal(r.area, 2);
    for (let i = 0; i < result.quads.length; i++) {
        assert.deepEqual(
            result.cornerUVs.slice(2 * i, 2 * i + 2),
            point(result, result.quads[i]).slice(0, 2)
        );
    }
    const reversed = cut(source, [3, 2], [0.125, 0.75]);
    assert.deepEqual(point(reversed, 6), [0.875, 1, 0]);
    assert.deepEqual(point(reversed, 7), [0.25, 1, 0]);
    assert.deepEqual(point(cut(source, [0, 1]), 6), [0.5, 0, 0]);
    const hit = pickMesh(mesh, [0.4, 1.7, 2], [0, 0, -1]);
    assert.ok(Math.abs(hit.uv[0] - 0.4) < 1e-6 && Math.abs(hit.uv[1] - 1.7) < 1e-6);
});

test('directed loop preserves authored seams and splits every crossed crease into a chain', () => {
    const folded = {
        ...strip,
        positions: [...strip.positions.slice(0, 12), 0, 2, 1, 1, 2, 1],
        creases: [
            [3, 2],
            [0, 2],
            [4, 5],
        ],
    };
    const uv = [...strip.cornerUVs.slice(0, 8), 4, 2, 6, 2, 6, 4, 4, 4];
    const result = cut({ ...folded, cornerUVs: uv }, [2, 3], [0.25, 0.5]);
    assert.deepEqual(keys(result), new Set(['0,2', '2,6', '6,7', '3,7', '4,10', '10,11', '5,11']));
    const mesh = buildMesh(result);
    const vertex = inspectTopology(mesh, { kind: 'vertex', ids: [6] }).items[0];
    assert.equal(vertex.renderCount, 2);
    assert.deepEqual(new Set(vertex.copies.map((c) => c.uv.join())), new Set(['0.25,1', '4.5,2']));
    assert.equal(new Set(vertex.copies.map((c) => c.normal.join())).size, 2);
    const smooth = cut({ ...strip, cornerUVs: uv }, [2, 3], [0.25]);
    const midpoint = inspectTopology(buildMesh(smooth), { kind: 'vertex', ids: [6] }).items[0];
    assert.equal(midpoint.renderCount, 2);
    assert.deepEqual(midpoint.copies[0].normal, midpoint.copies[1].normal);
    assert.deepEqual(result, cut({ ...folded, cornerUVs: uv }, [2, 3], [0.25, 0.5]));
});

test('closed cube loops stop after one circuit with directed fractions on every face', () => {
    const source = {
        ...cube,
        creases: [
            [0, 1],
            [2, 3],
            [4, 5],
            [6, 7],
        ],
    };
    const result = cut(source, [1, 0], [0.125, 0.5, 0.75]);
    assert.equal(result.positions.length / 3, 20);
    assert.equal(result.quads.length / 4, 18);
    assert.equal(result.creases.length, 16);
    assert.deepEqual(quad(result, 4), quad(source, 4));
    assert.deepEqual(quad(result, 5), quad(source, 5));
    for (let i = 8; i < 20; i += 3) {
        assert.deepEqual(
            [i, i + 1, i + 2].map((id) => point(result, id)[0]),
            [0.75, 0, -0.5]
        );
    }
    const mesh = buildMesh(result),
        r = inspectMesh(mesh);
    assert.equal(r.closed, true);
    assert.equal(r.eulerCharacteristic, 2);
    assert.ok(Math.abs(r.signedVolume - 8) < 1e-6);
    assert.ok(Math.abs(r.area - 24) < 1e-6);
    const next = cut(result, [0, 4]);
    assert.deepEqual(next.positions.slice(0, result.positions.length), result.positions);
    assert.equal(inspectMesh(buildMesh(next)).closed, true);
    const smooth = { ...next, levels: 2 };
    const high = buildMesh(smooth);
    assert.equal(inspectMesh(high).vertices, estimateMesh(smooth).vertices);
    assert.equal(inspectMesh(high).closed, true);
});

test('a strip returning across the first quad creates a conforming grid and leaves the hole open', () => {
    const ring = {
        kind: 'cage',
        levels: 0,
        positions: [
            0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 3, 0, 0, 2, 1, 0, 3, 3, 0, 2, 2, 0, 0, 3, 0, 1, 2,
            0,
        ],
        quads: [0, 1, 2, 3, 1, 4, 5, 2, 4, 6, 7, 5, 6, 8, 9, 7, 8, 3, 2, 9],
    };
    const result = cut(ring, [0, 3], [0.2, 0.7]);
    assert.equal(result.positions.length / 3, 28);
    assert.equal(result.quads.length / 4, 21);
    assert.deepEqual(
        result.positions.slice(-12),
        [0.2, 0.2, 0, 0.7, 0.2, 0, 0.2, 0.7, 0, 0.7, 0.7, 0]
    );
    const mesh = buildMesh(result),
        report = inspectMesh(mesh);
    assert.equal(report.eulerCharacteristic, 0);
    assert.equal(report.boundaryEdges, 14);
    assert.equal(report.area, 8);
    assert.equal(inspectTopology(mesh, { kind: 'boundary' }).total, 2);
    for (const vertex of inspectTopology(mesh, { kind: 'vertex', ids: [24, 25, 26, 27] }).items) {
        assert.equal(vertex.boundary, null);
        assert.equal(vertex.renderCount, 1);
        assert.deepEqual(vertex.copies[0].uv, point(result, vertex.id).slice(0, 2));
    }
});

test('loop validation rejects stale edges, invalid fractions, oversized edits and precision collapse atomically', () => {
    for (const edge of [null, [], [0], [0, 1, 2], [0, 0], [1, 1.5], [1, 6], [-1, 0], [0, 3]])
        assert.throws(() => cut(strip, edge), RangeError);
    for (const fractions of [
        null,
        [],
        [0],
        [1],
        [-1],
        [0.5, 0.4],
        [0.2, 0.2],
        [Infinity],
        [NaN],
        Array.from({ length: 17 }, (_, i) => (i + 1) / 18),
    ]) {
        assert.throws(() => cut(strip, [0, 1], fractions), RangeError);
    }
    assert.throws(() => cut(strip, [1, 0], [Number.EPSILON]), /Coincident|Collapsed/);
    const wide = cut(
        { ...cube, levels: 4 },
        [0, 1],
        Array.from({ length: 16 }, (_, i) => (i + 1) / 17)
    );
    const saved = structuredClone(wide);
    assert.throws(
        () => cut(wide, [0, 4], [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]),
        RangeError
    );
    assert.deepEqual(wide, saved);
    assert.throws(
        () =>
            applyCageTopologyEdit(strip, { op: 'cutLoop', id: 'panel', edge: [0, 1], extra: true }),
        /Unknown/
    );
    assert.throws(() => applyCageTopologyEdit(strip, { op: 'unknown', id: 'panel' }), /Unknown/);
});
