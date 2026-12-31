import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMesh, estimateMesh, inspectMesh } from '../src/geometry/index.ts';

const sphere = { kind: 'sphere', segments: 32, rings: 16, radius: 1 };
const sheet = { kind: 'plane', segments: 4, rings: 4, size: [2, 2] };
const stamp = { mode: 'drag', center: [0, 0, 0], radius: 1, delta: [0, 1, 0] };
const sculpt = (shape, strokes, symmetry) =>
    buildMesh({ ...shape, modifiers: [{ kind: 'sculpt', strokes, symmetry }] });
const point = (mesh, index) => mesh.positions.slice(index * 3, index * 3 + 3);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≠ ' + b);

test('a sculpted UV seam stays welded but retains its two texture coordinates', () => {
    const source = buildMesh(sphere);
    const ids = [];
    for (let i = 0; i < source.positions.length / 3; i++) {
        const [x, y, z] = point(source, i);
        if (x > 0.999 && !y && !z) ids.push(i);
    }
    assert.equal(ids.length, 2);
    const stroke = { mode: 'inflate', amount: 0.3, center: [1, 0, 0], radius: 0.38 };
    const mesh = sculpt(sphere, [stroke], 'x');
    const report = inspectMesh(mesh);
    assert.ok(report.closed);
    close(report.max[0], 1.3);
    close(report.min[0], -1.3);
    assert.equal(report.weldedVertices, inspectMesh(source).weldedVertices);
    assert.deepEqual(point(mesh, ids[0]), point(mesh, ids[1]));
    assert.deepEqual(mesh.uvs, source.uvs);
    assert.deepEqual(mesh.indices, source.indices);
    assert.deepEqual(
        ids.map((i) => mesh.uvs[i * 2]),
        [0, 1]
    );
    assert.deepEqual(...ids.map((i) => mesh.normals.slice(i * 3, i * 3 + 3)));
    const dent = sculpt(sphere, [{ ...stroke, amount: -0.1 }]);
    assert.ok(inspectMesh(dent).signedVolume < inspectMesh(source).signedVolume);
});

test('falloff is local, mirrored deltas reflect and overlapping stamps do not double', () => {
    const grid = { ...sheet, segments: 8, rings: 8 };
    for (const [falloff, value] of [
        ['constant', 1],
        ['linear', 0.75],
        ['smooth', 0.84375],
    ]) {
        const mesh = sculpt(grid, [{ ...stamp, falloff }], 'x');
        close(point(mesh, 40)[1], 1);
        close(point(mesh, 41)[1], value);
        assert.equal(point(mesh, 44)[1], 0);
    }
    const dragged = sculpt(
        sheet,
        [{ ...stamp, center: [0.5, 0, 0], radius: 0.97, delta: [0.25, 0.25, 0] }],
        'x'
    );
    assert.deepEqual(point(dragged, 11), [-0.75, 0.25, 0]);
    assert.deepEqual(point(dragged, 13), [0.75, 0.25, 0]);
    assert.equal(point(dragged, 12)[0], 0);
    assert.ok(point(dragged, 12)[1] > 0);
    assert.deepEqual(point(dragged, 2), [0, 0, 1]);
});

test('sequential stamps use the previous result, flatten projects on a plane and smoothing uses a snapshot', () => {
    const lift = { ...stamp, radius: 0.1, delta: [0, 0.25, 0] };
    const flatten = {
        mode: 'flatten',
        normal: [0, 10, 0],
        center: [0, 0.125, 0],
        radius: 0.2,
        falloff: 'constant',
    };
    const smooth = { mode: 'smooth', center: [0, 0.25, 0], radius: 0.1, strength: 0.8 };
    const original = structuredClone([lift, flatten, smooth]);
    const result = sculpt(sheet, [lift, flatten]);
    close(point(result, 12)[1], 0.125);
    close(point(sculpt(sheet, [lift, { ...flatten, strength: 0.5 }]), 12)[1], 0.1875);
    close(point(sculpt(sheet, [lift, smooth]), 12)[1], 0.05);
    const pass = sculpt(sheet, [lift, { ...smooth, radius: 5, falloff: 'constant', strength: 1 }]);
    close(point(pass, 12)[1], 0);
    close(point(pass, 13)[1], 0.25 / 6);
    assert.deepEqual([lift, flatten, smooth], original);
    assert.deepEqual(sculpt(sheet, [lift, flatten]), result);
});

test('component seams and hard shading splits retain continuity through chained operations', () => {
    const raw = { kind: 'box', size: [2, 2, 2], segments: 4 };
    const base = buildMesh(raw),
        corner = [1, 1, 1];
    const ids = [];
    for (let i = 0; i < base.positions.length / 3; i++)
        if (point(base, i).every((x) => x === 1)) ids.push(i);
    assert.equal(ids.length, 3);
    const recipe = {
        ...raw,
        modifiers: [
            {
                kind: 'sculpt',
                strokes: [{ mode: 'inflate', center: corner, radius: 0.35, amount: 0.06 }],
            },
            { kind: 'twist', axis: 'y', angle: 0.15 },
            {
                kind: 'sculpt',
                strokes: [{ ...stamp, center: corner, radius: 0.45, delta: [0, 0.05, 0.1] }],
            },
        ],
    };
    const result = buildMesh(recipe);
    for (const i of ids) assert.deepEqual(point(result, i), point(result, ids[0]));
    assert.notDeepEqual(
        result.normals.slice(ids[0] * 3, ids[0] * 3 + 3),
        result.normals.slice(ids[1] * 3, ids[1] * 3 + 3)
    );
    assert.ok(inspectMesh(result).closed);
    assert.deepEqual(buildMesh(raw), base);
});

test('sculpt rejects malformed strokes, misses, collapsed vertices and excessive work before allocation', () => {
    for (const bad of [
        { ...stamp, delta: [1, Infinity, 0] },
        { ...stamp, radius: 0 },
        { ...stamp, center: [0, NaN, 0] },
        { ...stamp, mode: 'erase' },
        { ...stamp, falloff: 'ease' },
        { ...stamp, extra: 1 },
        { mode: 'smooth', radius: 1, center: [0, 0, 0], strength: -1 },
        { mode: 'inflate', radius: 1, center: [0, 0, 0], amount: NaN },
        { mode: 'flatten', radius: 1, center: [0, 0, 0], normal: [0, 0, 0] },
        { mode: 'flatten', radius: 1, center: [0, 0, 0], normal: [1, 0, 0], strength: 1.1 },
    ]) {
        assert.throws(
            () => estimateMesh({ ...sheet, modifiers: [{ kind: 'sculpt', strokes: [bad] }] }),
            RangeError
        );
    }
    assert.throws(() => sculpt(sheet, []), RangeError);
    assert.throws(() => sculpt(sheet, [stamp], 'w'), RangeError);
    assert.throws(() => sculpt(sheet, [{ ...stamp, center: [5, 5, 5] }]), /missed/i);
    assert.throws(() => sculpt(sheet, [{ ...stamp, radius: 0.1, delta: [0.5, 0, 0] }]), RangeError);
    assert.throws(() => sculpt(sheet, Array(65).fill(stamp)), RangeError);
    const strokes = Array(64).fill({ mode: 'inflate', center: [0, 0, 0], amount: 0.1, radius: 3 });
    assert.throws(
        () =>
            estimateMesh({
                ...sheet,
                rings: 240,
                segments: 240,
                modifiers: [{ kind: 'sculpt', strokes }],
            }),
        /work budget/
    );
});
