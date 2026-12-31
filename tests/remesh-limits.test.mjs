import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh } from '../src/geometry/index.ts';

const plane = { kind: 'plane', size: [2, 2] };
const request = (shape, options = {}) => ({
    ...shape,
    modifiers: [{ kind: 'remesh', length: 1, ...options }],
});

test('preflight strictly validates the remeshing options and cumulative work', () => {
    for (const options of [
        { length: 0 },
        { length: undefined },
        { length: NaN },
        { length: 10001 },
        { length: '1' },
        { iterations: 0 },
        { iterations: 8.1 },
        { iterations: null },
        { iterations: 2.5 },
        { smoothing: -0.1 },
        { smoothing: 1.1 },
        { smoothing: null },
        { featureAngle: -1 },
        { featureAngle: Math.PI + 0.01 },
        { maxSplits: -1 },
        { maxSplits: 32769 },
        { maxSplits: 1.1 },
        { maxSplits: null },
        { typo: 1 },
    ])
        assert.throws(() => estimateMesh(request(plane, options)), RangeError);
    const largest = request({ ...plane, segments: 128 }, { iterations: 8, maxSplits: 0 });
    assert.equal(estimateMesh(largest).triangles, 32768);
    assert.throws(() => estimateMesh({ ...largest, segments: 129 }), /32768 input triangles/);
    assert.throws(
        () => estimateMesh({ ...largest, modifiers: [...largest.modifiers, ...largest.modifiers] }),
        /work budget/
    );
});

test('one welded diagonal counts once, and two cuts triangulate a trapezoid without cracks', () => {
    const shape = request(plane, { length: 1.6, maxSplits: 1 });
    const out = inspectMesh(buildMesh(shape));
    assert.equal(out.vertices, 5);
    assert.equal(out.triangles, 4);
    assert.equal(out.boundaryEdges, 4);
    assert.equal(out.area, 4);
    assert.equal(estimateMesh(shape).triangles, 4);
    const triangle = { kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 0.5, 2, 0], indices: [0, 1, 2] };
    const pair = inspectMesh(
        buildMesh(request(triangle, { length: 1.125, maxSplits: 2, iterations: 1 }))
    );
    assert.equal(pair.triangles, 3);
    assert.equal(pair.boundaryEdges, 5);
    assert.equal(pair.area, 1);
    assert.equal(pair.eulerCharacteristic, 1);
});

test('split and live face limits give a recovery suggestion without changing the source', () => {
    for (const shape of [
        request(plane, { length: 1.6, maxSplits: 0 }),
        request(plane, { length: 0.1, maxSplits: 5 }),
        request({ ...plane, segments: 128 }, { length: 0.01 }),
    ]) {
        const source = structuredClone(shape);
        assert.throws(
            () => buildMesh(shape),
            /Remesh (maxSplits|triangle) budget exceeded.*Try length [0-9]/
        );
        assert.deepEqual(shape, source);
    }
});

test('tetrahedra and isolated open triangles survive even when every edge is very short', () => {
    const shell = {
        kind: 'mesh',
        positions: [1, 1, 1, 1, -1, -1, -1, 1, -1, -1, -1, 1],
        indices: [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2],
    };
    const sheet = { kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };
    for (const shape of [shell, sheet]) {
        const opts = { length: 100, featureAngle: Math.PI, iterations: 8 };
        assert.deepEqual(buildMesh(request(shape, opts)), buildMesh(shape));
    }
});

test('refinement rejects inverted triangles or unusable UVs at Float32 precision', () => {
    const s = 1 / 65536;
    const base = {
        kind: 'mesh',
        positions: [128, 128, 0, 128 + s, 128 + 2 * s, 0, 128 + 2 * s, 128 + 6 * s, 0],
        indices: [0, 1, 2],
    };
    assert.equal(inspectMesh(buildMesh(base)).degenerateTriangles, 0);
    assert.throws(
        () => buildMesh(request(base, { length: 0.00001 })),
        /invert a face at render precision/
    );
    const uv = {
        ...base,
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        uvs: [1, 0, 1 + 2 ** -23, 0, 1, 1],
    };
    assert.throws(() => buildMesh(request(uv, { length: 0.3 })), /invert UVs at render precision/);
});

test('invalid input connectivity fails before a collapse can hide it', () => {
    const mesh = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
        indices: [0, 1, 2, 1, 2, 3],
    };
    assert.throws(() => buildMesh(request(mesh)), /Inconsistent winding/);
    assert.throws(
        () => buildMesh(request({ ...mesh, indices: [0, 1, 2, 1, 0, 3, 0, 1, 3] })),
        /Non-manifold edge/
    );
    assert.throws(() => buildMesh(request({ ...mesh, indices: [0, 0, 2] })), /Collapsed edge/);
});
