import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNurbsEdit } from '../src/geometry/nurbsEdit.ts';
import { buildMesh, sampleNurbs } from '../src/geometry/index.ts';
import { editProject, emptyProject, readProject } from '../src/project.ts';

function patch(columns, rows) {
    const positions = [],
        weights = [];
    for (let j = 0; j < rows; j++)
        for (let i = 0; i < columns; i++) {
            positions.push(i, j, 0.2 * i + Math.sin(j / 3) * Math.cos(i / 2));
            weights.push(0.5 + ((i + 2 * j) % 5) / 3);
        }
    return { kind: 'nurbs', columns, rows, positions, weights, segments: [12, 8] };
}
const insert = (axis, parameter, count = 1) => ({
    op: 'insertKnot',
    id: 'sail',
    axis,
    parameter,
    count,
});
const poles = (...points) => ({ op: 'nurbs', id: 'sail', points });

function near(actual, expected, epsilon = 1e-10) {
    assert.equal(actual.length, expected.length);
    actual.forEach((v, i) =>
        assert.ok(Math.abs(v - expected[i]) <= epsilon, `${v} != ${expected[i]} at ${i}`)
    );
}

function sameGrid(a, b) {
    const before = buildMesh(a),
        after = buildMesh(b);
    assert.deepEqual(before.indices, after.indices);
    assert.deepEqual(before.uvs, after.uvs);
    near(before.positions, after.positions);
    near(before.normals, after.normals);
}

test('replacing poles respects optional weights, control order and independent source arrays', () => {
    const p = patch(4, 3);
    p.modifiers = [{ kind: 'taper', factor: 0.6 }];
    const before = structuredClone(p);
    const changed = applyNurbsEdit(p, poles([11, 1, 2, 3], [0, 2, 3, 4, 0.2]));
    assert.deepEqual(changed.positions, [2, 3, 4, ...p.positions.slice(3, -3), 1, 2, 3]);
    assert.deepEqual(changed.weights, [0.2, ...p.weights.slice(1)]);
    assert.deepEqual(changed.modifiers, p.modifiers);
    changed.modifiers[0].factor = 2;
    assert.deepEqual(p, before);

    delete p.weights;
    assert.equal(applyNurbsEdit(p, poles([1, 0, 0, 0])).weights, undefined);
    assert.deepEqual(applyNurbsEdit(p, poles([0, 2, 3, 4, 1e-4], [11, 1, 2, 3, 1e4])).weights, [
        1e-4,
        ...Array(10).fill(1),
        1e4,
    ]);
    const large = patch(16, 16);
    const all = Array.from({ length: 256 }, (_, i) => [i, i, 0, 0]);
    assert.equal(applyNurbsEdit(large, poles(...all)).positions.at(-3), 255);
});

test('a rational quarter cylinder keeps its exact arc, radius, normals and grid after U and V insertion', () => {
    const r = Math.SQRT1_2;
    const arc = {
        kind: 'nurbs',
        columns: 3,
        rows: 2,
        positions: [1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 2, 1, 1, 2, 0, 1, 2],
        weights: [1, r, 1, 1, r, 1],
    };
    const t = applyNurbsEdit(arc, { op: 'insertKnot', id: 'sail', axis: 'u', parameter: 0.5 });
    const result = applyNurbsEdit(t, insert('v', 0.25));
    assert.deepEqual([result.columns, result.rows], [4, 3]);
    assert.deepEqual(result.degree, [2, 1]);
    assert.deepEqual(result.knotsU, [0, 0, 0, 0.5, 1, 1, 1]);
    assert.deepEqual(result.knotsV, [0, 0, 0.25, 1, 1]);
    for (let row = 0; row < 3; row++) {
        const z = [0, 0.5, 2][row];
        near(result.weights.slice(4 * row, 4 * row + 4), [1, (1 + r) / 2, (1 + r) / 2, 1]);
        near(result.positions.slice(12 * row, 12 * row + 12), [
            1,
            0,
            z,
            1,
            r / (1 + r),
            z,
            r / (1 + r),
            1,
            z,
            0,
            1,
            z,
        ]);
    }
    for (const u of [0, 0.2, 0.5, 0.7, 1])
        for (const v of [0, 0.25, 0.8, 1]) {
            const {
                position: [x, y, z],
                normal,
            } = sampleNurbs(result, u, v);
            near([Math.hypot(x, y), z], [1, 2 * v]);
            near(normal, [x, y, 0]);
        }
    near(sampleNurbs(result, 0.5, 0.25).position, [r, r, 0.5]);
    sameGrid(arc, result);
});

test('irregular rational spans refine up to full allowed multiplicity in either order', () => {
    const p = {
        ...patch(9, 7),
        degree: [5, 4],
        knotsU: [0, 0, 0, 0, 0, 0, 0.14, 0.42, 0.83, 1, 1, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 0, 0.22, 0.7, 1, 1, 1, 1, 1],
    };
    const before = structuredClone(p);
    const u = insert('u', 0.42, 3),
        v = insert('v', 0.38, 3);
    const uv = applyNurbsEdit(applyNurbsEdit(p, u), v);
    const vu = applyNurbsEdit(applyNurbsEdit(p, v), u);
    assert.deepEqual(p, before);
    assert.equal(uv.knotsU.filter((x) => x === 0.42).length, 4);
    assert.equal(uv.knotsV.filter((x) => x === 0.38).length, 3);
    assert.deepEqual([uv.columns, uv.rows], [12, 10]);
    near(vu.positions, uv.positions);
    near(vu.weights, uv.weights);
    sameGrid(p, uv);
    for (const a of [0, 0.14, 0.41999999, 0.42, 0.42000001, 0.67, 1])
        for (const b of [0, 0.1, 0.22, 0.38, 0.7, 1]) {
            const former = sampleNurbs(p, a, b),
                refined = sampleNurbs(uv, a, b);
            for (const key of ['position', 'normal', 'tangentU', 'tangentV'])
                near(refined[key], former[key]);
        }
    assert.throws(() => applyNurbsEdit(uv, insert('u', 0.42)), /multiplicity/);
    assert.throws(() => applyNurbsEdit(vu, insert('v', 0.38)), /multiplicity/);
});

test('fine knot spacing and extreme weights stay bounded while omitted weights stay implicit', () => {
    const close = patch(2, 2);
    const low = 1e-4,
        high = 1e-4 + 1e-20;
    close.weights = [low, high, high, low];
    const refined = applyNurbsEdit(close, insert('u', 1e-6));
    assert.deepEqual(refined.weights, [low, low, high, high, high, low]);

    const p = patch(5, 2);
    delete p.weights;
    const unweighted = applyNurbsEdit(p, insert('u', 0.500001));
    assert.equal(unweighted.weights, undefined);
    assert.deepEqual(unweighted.knotsU, [0, 0, 0, 0, 0.5, 0.500001, 1, 1, 1, 1]);
    sameGrid(p, unweighted);
    for (const z of [-1e5, 1e5]) {
        p.positions = p.positions.map((n, i) => (i % 3 === 2 ? z : n));
        p.weights = [1e4, 1e-4, 1e-4, 1e4, 1e4, 1e-4, 1e-4, 1e4, 1e4, 1e-4];
        const d = applyNurbsEdit(p, insert('u', 1e-6, 2));
        assert.ok(d.weights.every((w) => w >= 1e-4 && w <= 1e4));
        assert.ok(d.positions.every((n, i) => i % 3 !== 2 || n === z));
    }
});

test('reject malformed fields, bad poles, repetitions and impossible refinements without mutation', () => {
    const p = patch(5, 3);
    const before = structuredClone(p);
    const base = insert('u', 0.25);
    for (const edit of [
        { ...base, id: 'constructor' },
        { ...base, op: 'unknown' },
        { ...base, extra: true },
        { ...base, axis: 'U' },
        ...[-1, 0, 1e-8, 0.5000001, 1, 1.1, NaN, Infinity, '0.5'].map((t) => insert('u', t)),
        ...[0, -1, null, 1.5, 3, Infinity].map((n) => insert('u', 0.25, n)),
        insert('u', 0.5, 2),
        insert('v', 0.5, 2),
        { ...poles([0, 1, 2, 3]), weight: 1 },
        poles(Object.assign([0, 1, 2, 3], { weight: 2 })),
        { ...poles(), points: Object.assign([[0, 1, 2, 3]], { extra: 1 }) },
        poles(),
        poles([0, 1, 2]),
        poles([0, 1, 2, 3, 4, 5]),
        poles([0, 1, 2, 3], [0, 2, 3, 4]),
        poles([0, 1, 2, 3], [15, 0, 0, 0]),
        poles([-1, 1, 2, 3]),
        poles([1.5, 1, 2, 3]),
        poles([0, NaN, 2, 3]),
        poles([0, 1, -100001, 3]),
        ...[0, 1e-5, 1e5, Infinity, undefined].map((w) => poles([0, 1, 2, 3, w])),
    ]) {
        assert.throws(() => applyNurbsEdit(p, edit), RangeError);
        assert.deepEqual(p, before);
    }
    const full = patch(32, 32);
    for (const axis of ['u', 'v'])
        assert.throws(() => applyNurbsEdit(full, insert(axis, 0.5)), /control count/);
    const tooMany = Array.from({ length: 257 }, (_, i) => [i, i, 0, 0]);
    assert.throws(() => applyNurbsEdit(full, poles(...tooMany)), RangeError);
    assert.throws(() => applyNurbsEdit({ ...p, weights: [] }, base), RangeError);
});

test('an edit batch can address newly inserted poles and survives a document reload atomically', () => {
    const p = emptyProject();
    p.meshes.sail = patch(3, 3);
    p.scenes.main.nodes.panel = { mesh: 'sail' };
    const before = structuredClone(p);
    const steps = [insert('u', 0.3), insert('v', 0.5), poles([15, 4, 4, 2, 0.7])];
    const next = editProject(p, steps);
    assert.deepEqual(readProject(JSON.stringify(next)), next);
    assert.deepEqual(next.meshes.sail.positions.slice(-3), [4, 4, 2]);
    assert.equal(next.meshes.sail.weights[15], 0.7);
    assert.throws(() => editProject(p, [...steps, insert('v', 0.5)]), /multiplicity/);
    assert.deepEqual(p, before);
});
