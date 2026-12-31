import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMesh, estimateMesh, inspectMesh, pickMesh } from '../src/geometry/index.ts';

const box = { kind: 'box', size: [2, 2, 2] };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' ≠ ' + b);
const top = (mesh, x = 0, z = 0) => pickMesh(mesh, [x, 5, z], [0, -1, 0]);
const raise = (triangle, distance, inset = 0) => ({
    kind: 'extrudeRegion',
    triangle,
    distance,
    inset,
});
const frame = {
    kind: 'mesh',
    positions: [-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0, -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
    indices: [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
};

function apply(shape, ...modifiers) {
    const recipe = { ...shape, modifiers },
        before = structuredClone(recipe);
    const estimate = estimateMesh(recipe),
        result = buildMesh(recipe),
        report = inspectMesh(result);
    for (const key of ['vertices', 'triangles', 'bytes']) assert.ok(report[key] <= estimate[key]);
    assert.deepEqual(before, recipe);
    assert.equal(report.degenerateTriangles, 0);
    assert.equal(report.nonManifoldVertices, 0);
    assert.equal(report.nonManifoldEdges, 0);
    assert.equal(report.inconsistentEdges, 0);
    return result;
}

test('an entry ray selects an entire connected flat top while keeping the rim, UVs and downstream face IDs', () => {
    const source = buildMesh(box),
        hit = top(source);
    const wall = raise(hit.triangle, 1, 0.25);
    const mesh = apply(box, wall);
    const r = inspectMesh(mesh);
    assert.ok(r.closed);
    assert.equal(r.weldedVertices, 16);
    assert.equal(r.eulerCharacteristic, 2);
    close(r.signedVolume, 8 + 1.5 ** 2);
    for (const [x, z] of [
        [0.68, 0.37],
        [-0.65, -0.5],
        [0.67, -0.63],
        [-0.73, 0.67],
    ]) {
        const sample = top(mesh, x, z);
        close(sample.point[1], 2);
        assert.deepEqual(sample.normal, [0, 1, 0]);
    }
    close(top(mesh, 0.8).point[1], 1);
    assert.equal(top(mesh).triangle, hit.triangle);
    assert.deepEqual(top(mesh).uv, hit.uv);
    assert.deepEqual(pickMesh(mesh, [4, 1.5, 0], [-1, 0, 0]).normal, [1, 0, 0]);
    assert.ok(mesh.uvs.every((u) => u >= 0 && u <= 1));
    const second = apply(box, wall, raise(hit.triangle, 0.3, 0.2));
    close(inspectMesh(second).signedVolume, r.signedVolume + 1.1 ** 2 * 0.3);
    close(top(second).point[1], 2.3);
    assert.deepEqual(source, buildMesh(box));
});

test('inset is a local distance even for non-square faces, collinear samples and a deep pocket', () => {
    for (const segments of [1, 3, 6, 11]) {
        const shape = { ...box, size: [4, 2, 3], segments };
        const triangle = top(buildMesh(shape), 0.3, -0.17).triangle;
        const mesh = apply(shape, raise(triangle, -0.5, 0.4));
        const report = inspectMesh(mesh);
        assert.ok(report.closed);
        close(report.signedVolume, 24 - 3.2 * 2.2 * 0.5);
        close(top(mesh).point[1], 0.5);
        close(top(mesh, 1.59, 1.09).point[1], 0.5);
        close(top(mesh, 1.61, 1.11).point[1], 1);
        assert.deepEqual(pickMesh(mesh, [0, 0.77, 0], [1, 0, 0]).faceNormal, [-1, 0, 0]);
    }
});

test('a circular region retains its center and offsets edges in the cap plane', () => {
    const shape = { kind: 'cylinder', height: 2, radius: 1, segments: 24 };
    const m = buildMesh(shape);
    const edit = raise(top(m).triangle, 0.25, 0.125);
    const result = apply(shape, edit);
    const r = inspectMesh(result);
    const apothem = Math.cos(Math.PI / 24) - 0.125;
    const insetArea = 24 * apothem ** 2 * Math.tan(Math.PI / 24);
    close(r.signedVolume, inspectMesh(m).signedVolume + 0.25 * insetArea);
    assert.ok(r.closed);
    close(top(result).point[1], 1.25);
    assert.deepEqual(top(result).uv, [0.5, 0.5]);
    const insetOnly = inspectMesh(apply(shape, raise(edit.triangle, 0, 0.125)));
    close(insetOnly.signedVolume, inspectMesh(m).signedVolume);
    assert.equal(insetOnly.triangles, m.indices.length / 3 + 48);
});

test('an extrusion can carry a hole or concave contour while preserving disconnected sheets', () => {
    const raised = apply(frame, raise(0, 1));
    const report = inspectMesh(raised);
    assert.equal(report.boundaryEdges, 8);
    assert.equal(report.components, 1);
    assert.equal(report.eulerCharacteristic, 0);
    close(report.area, 36);
    assert.equal(pickMesh(raised, [0, 0, 3], [0, 0, -1]), null);
    const l = {
        kind: 'extrude',
        depth: 1,
        polygon: [
            [0, 0],
            [2, 0],
            [2, 1],
            [1, 1],
            [1, 2],
            [0, 2],
        ],
    };
    const seed = pickMesh(buildMesh(l), [0.25, 0.25, 3], [0, 0, -1]).triangle;
    const lMesh = apply(l, raise(seed, 2));
    assert.ok(inspectMesh(lMesh).closed);
    close(inspectMesh(lMesh).signedVolume, 9);
    const pair = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0],
        indices: [0, 1, 2, 3, 4, 5],
    };
    const one = apply(pair, raise(0, 1));
    assert.equal(inspectMesh(one).components, 2);
    close(pickMesh(one, [0.25, 0.25, 2], [0, 0, -1]).distance, 1);
    close(pickMesh(one, [2.25, 0.25, 2], [0, 0, -1]).distance, 2);
});

test('extrusion and topology changes compose into a deterministic editable model', () => {
    const edits = [
        raise(top(buildMesh(box)).triangle, 0.5, 0.25),
        { kind: 'loop', levels: 2 },
        {
            kind: 'sculpt',
            strokes: [{ mode: 'inflate', center: [0, 1.5, 0], radius: 0.8, amount: 0.14 }],
        },
        { kind: 'mirror', axis: 'x' },
    ];
    const mesh = apply(box, ...edits);
    const r = inspectMesh(mesh);
    assert.ok(r.signedVolume > 0 && r.closed);
    assert.deepEqual(apply(box, ...edits), mesh);
    assert.ok(r.max[1] > 1.45);
});

test('invalid regions, collapsed insets and ambiguous overlapping walls are rejected', () => {
    const t = top(buildMesh(box)).triangle;
    for (const edit of [
        raise(-1, 1),
        raise(0.1, 1),
        raise(12, 1),
        raise(t, 0),
        raise(t, NaN),
        raise(t, 1, -0.1),
    ]) {
        assert.throws(() => estimateMesh({ ...box, modifiers: [edit] }), RangeError);
    }
    assert.throws(() => apply(box, raise(t, 1, 1)), /collapse/i);
    assert.throws(() => apply(box, raise(t, -0.5)), /overlap/i);
    assert.throws(() => apply(box, raise(t, -2, 0.2)), /opposite/i);
    assert.throws(() => apply(frame, raise(0, 1, 0.25)), /single convex/i);
    // The true contour has only four edges, fewer than the upper bound during preflight.
    const stack = [raise(t, 0.15), raise(28, 0.2)];
    assert.doesNotThrow(() => estimateMesh({ ...box, modifiers: stack }));
    assert.throws(() => apply(box, ...stack), RangeError);
});
