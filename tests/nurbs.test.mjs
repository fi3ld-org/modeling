import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    estimateMesh,
    inspectMesh,
    nurbsLayout,
    sampleNurbs,
} from '../src/geometry/index.ts';
import { planNurbs } from '../src/geometry/nurbs.ts';

const plane = {
    kind: 'nurbs',
    columns: 2,
    rows: 2,
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
};
const tube = {
    kind: 'nurbs',
    columns: 3,
    rows: 2,
    segments: [7, 3],
    positions: [1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 3, 1, 1, 3, 0, 1, 3],
    weights: [1, Math.SQRT1_2, 1, 1, Math.SQRT1_2, 1],
};
function close(actual, expected, epsilon = 1e-12) {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++)
        assert.ok(
            Math.abs(actual[i] - expected[i]) <= epsilon,
            'component ' + i + ' of ' + actual + ' did not match ' + expected
        );
}
function xyz(data, i) {
    return data.slice(3 * i, 3 * i + 3);
}
function grid(columns, rows) {
    const positions = [],
        weights = [];
    for (let j = 0; j < rows; j++)
        for (let i = 0; i < columns; i++) {
            positions.push(i * 0.25, j * 0.4, 0.12 * Math.sin(i * 0.8) * Math.cos(0.6 * j));
            weights.push(0.8 + 0.07 * ((i + 3 * j) % 7));
        }
    return { kind: 'nurbs', columns, rows, positions, weights };
}

test('the rational quadratic quarter cylinder has exact radius, speed, orientation and corner controls', () => {
    for (const u of [0, 1e-10, 0.125, 0.5, 0.75, 1 - 1e-9, 1]) {
        const a = (1 - u) ** 2,
            b = Math.SQRT2 * u * (1 - u),
            c = u * u;
        const den = a + b + c,
            x = (a + b) / den,
            y = (b + c) / den,
            speed = Math.SQRT2 / den;
        for (const v of [0, 0.3, 1]) {
            const { position, normal, tangentU, tangentV, controls } = sampleNurbs(tube, u, v);
            close(position, [x, y, 3 * v]);
            close(normal, [x, y, 0]);
            close(tangentU, [-speed * y, speed * x, 0]);
            close(tangentV, [0, 0, 3]);
            close([Math.hypot(position[0], position[1])], [1]);
            assert.ok(controls.every(([id, c]) => Number.isSafeInteger(id) && c > 0));
            assert.ok(controls.length <= 6);
            const recovered = [0, 0, 0];
            let sum = 0;
            for (const [id, w] of controls) {
                for (let k = 0; k < 3; k++) recovered[k] += tube.positions[3 * id + k] * w;
                sum += w;
            }
            close([sum, ...recovered], [1, ...position]);
            assert.deepEqual(
                controls,
                controls.toSorted((a, b) => b[1] - a[1] || a[0] - b[0])
            );
        }
    }
    for (const [u, v, id] of [
        [0, 0, 0],
        [1, 0, 2],
        [0, 1, 3],
        [1, 1, 5],
    ]) {
        assert.deepEqual(sampleNurbs(tube, u, v).controls, [[id, 1]]);
    }
    assert.deepEqual(sampleNurbs(plane, 0.5, 0.5).controls, [
        [0, 0.25],
        [1, 0.25],
        [2, 0.25],
        [3, 0.25],
    ]);
});

test('rows advance along V and U is fast in controls, UVs and the CCW render mesh', () => {
    const mesh = buildMesh(tube);
    assert.deepEqual(mesh.indices.slice(0, 6), [0, 1, 9, 0, 9, 8]);
    assert.deepEqual(mesh.indices.slice(-6), [22, 23, 31, 22, 31, 30]);
    const report = inspectMesh(mesh);
    assert.equal(report.vertices, 32);
    assert.equal(report.triangles, 42);
    assert.equal(report.boundaryEdges, 20);
    assert.equal(report.inconsistentEdges, 0);
    for (let i = 0; i < 32; i++) {
        const u = (i % 8) / 7,
            v = Math.floor(i / 8) / 3;
        const sample = sampleNurbs(tube, u, v);
        assert.deepEqual(mesh.uvs.slice(2 * i, 2 * i + 2), [u, v]);
        close(xyz(mesh.positions, i), sample.position, 1e-7);
        close(xyz(mesh.normals, i), sample.normal);
    }
    const cut = buildMesh({
        ...tube,
        modifiers: [
            { kind: 'projectUV', projection: 'planar', axis: 'x', faces: [0], offset: [0.1, 0.2] },
        ],
    });
    assert.ok(cut.positions.length > mesh.positions.length);
    for (let i = 32; i < cut.positions.length / 3; i++) {
        const index = Array.from({ length: 32 }, (_, k) => k).find(
            (k) => xyz(mesh.positions, k).join() === xyz(cut.positions, i).join()
        );
        assert.ok(index !== undefined);
        close(xyz(cut.normals, i), xyz(mesh.normals, index));
    }
});

// Independent homogeneous de Boor evaluation. Differentiate it numerically to
// check both rational derivative axes against positions, including repeated knots.
function deBoor(points, knots, p, t) {
    let k = points.length - 1;
    while (k > p && knots[k] > t) k--;
    const tmp = points.slice(k - p, k + 1);
    for (let round = 1; round <= p; round++)
        for (let j = p; j >= round; j--) {
            const i = k - p + j;
            const a = (t - knots[i]) / (knots[i + p + 1 - round] - knots[i]);
            tmp[j] = tmp[j].map((x, c) => (1 - a) * tmp[j - 1][c] + a * x);
        }
    return tmp[p];
}

function oracle(recipe, u, v) {
    const { columns, rows, positions, weights, knotsU, knotsV, degree } = recipe;
    const square = Array.from({ length: rows }, (_, j) => {
        const row = Array.from({ length: columns }, (_, i) => {
            const index = j * columns + i,
                w = weights[index];
            return [...xyz(positions, index).map((x) => w * x), w];
        });
        return deBoor(row, knotsU, degree[0], u);
    });
    const h = deBoor(square, knotsV, degree[1], v);
    return h.slice(0, 3).map((x) => x / h[3]);
}

test('asymmetric knots and degrees agree with independent position and derivative evaluation', () => {
    const patch = {
        ...grid(9, 5),
        degree: [4, 2],
        knotsU: [0, 0, 0, 0, 0, 0.12, 0.42, 0.42, 0.82, 1, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0.33, 0.75, 1, 1, 1],
    };
    const delta = 1e-6;
    for (const u of [0.05, 0.12, 0.42, 0.67, 0.91])
        for (const v of [0.1, 0.45, 0.72, 0.93]) {
            const sample = sampleNurbs(patch, u, v);
            close(sample.position, oracle(patch, u, v));
            for (const [du, dv, tan] of [
                [delta, 0, sample.tangentU],
                [0, delta, sample.tangentV],
            ]) {
                const hi = oracle(patch, u + du, v + dv),
                    lo = oracle(patch, u - du, v - dv);
                close(
                    tan,
                    hi.map((n, k) => (n - lo[k]) / (2 * delta)),
                    2e-8
                );
            }
            assert.ok(sample.controls.length <= 15);
        }
    for (const [u, v] of [
        [0, 0],
        [1, 1],
        [0.42, 0.33],
        [0.82, 0.75],
    ])
        close(sampleNurbs(patch, u, v).position, oracle(patch, u, v));
    assert.equal(inspectMesh(buildMesh(patch)).boundaryEdges, 96);
});

test('linear breaks use the right derivative and the last endpoint uses its left derivative', () => {
    const angle = {
        kind: 'nurbs',
        columns: 3,
        rows: 2,
        degree: [1, 1],
        knotsU: [0, 0, 0.25, 1, 1],
        positions: [0, 0, 0, 1, 0, 0, 2, 1, 0, 0, 0, 1, 1, 0, 1, 2, 1, 1],
    };
    close(sampleNurbs(angle, 0.25 - 1e-7, 0.5).tangentU, [4, 0, 0]);
    const edge = sampleNurbs(angle, 0.25, 0.5);
    assert.deepEqual(edge.controls, [
        [1, 0.5],
        [4, 0.5],
    ]);
    close(edge.tangentU, [4 / 3, 4 / 3, 0]);
    close(sampleNurbs(angle, 1, 0.5).tangentU, edge.tangentU);
    close(sampleNurbs(angle, 0.6, 1).tangentV, [0, 0, 1]);
});
test('lattice defaults and explicit arrays are deterministic independent snapshots', () => {
    const source = grid(6, 3);
    const resolved = nurbsLayout(source);
    assert.deepEqual(resolved, {
        degree: [3, 2],
        segments: [24, 24],
        knotsU: [0, 0, 0, 0, 1 / 3, 2 / 3, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 1, 1, 1],
    });
    const explicit = { ...source, ...resolved };
    const original = structuredClone(explicit);
    const out = nurbsLayout(explicit);
    for (const a of Object.values(out)) a.fill(5);
    const sample = sampleNurbs(explicit, 0.6, 0.32);
    sample.position.fill(3);
    sample.controls[0].fill(42);
    assert.deepEqual(explicit, original);
    assert.deepEqual(sampleNurbs(explicit, 0.6, 0.32), sampleNurbs(source, 0.6, 0.32));
    assert.deepEqual(buildMesh(source), buildMesh(explicit));
    const max = { ...grid(32, 32), degree: [5, 5] };
    const details = sampleNurbs(max, 0.4537, 0.2784);
    assert.equal(details.controls.length, 36);
    close([details.controls.reduce((s, [, weight]) => s + weight, 0)], [1]);
    const concentrated = {
        ...grid(10, 2),
        degree: [5, 1],
        knotsU: [0, 0, 0, 0, 0, 0, 0.4, 0.4, 0.4, 0.4, 1, 1, 1, 1, 1, 1],
    };
    close(
        sampleNurbs(concentrated, 0.4, 0.3).tangentU,
        sampleNurbs(concentrated, 0.4 - 1e-10, 0.3).tangentU,
        1e-7
    );
});

test('weight extremes preserve exact endpoints and translated derivative precision', () => {
    const values = [1e4, 1e-4, 1e-4, 1e4];
    const source = { ...plane, weights: values };
    const corner = sampleNurbs(source, 0, 0);
    close(corner.tangentU, [1e-8, 0, 0], 1e-20);
    close(corner.tangentV, [0, 1e-8, 0], 1e-20);
    const move = [99999, -91585.25, 100000];
    const translated = { ...source, positions: source.positions.map((x, i) => x + move[i % 3]) };
    for (const u of [0, 0.001, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999, 1])
        for (const v of [0, 0.2, 0.6, 0.9, 1]) {
            const a = sampleNurbs(source, u, v),
                b = sampleNurbs(translated, u, v);
            close(
                b.position,
                a.position.map((x, i) => x + move[i])
            );
            close(a.tangentU, b.tangentU);
            close(a.tangentV, b.tangentV);
            close(b.normal, [0, 0, 1]);
            assert.deepEqual(a.controls, b.controls);
        }
    const ratio = sampleNurbs({ ...plane, weights: [2, 3, 7, 1] }, 0.5, 0.5);
    assert.deepEqual(ratio.controls, [
        [2, 7 / 13],
        [1, 3 / 13],
        [0, 2 / 13],
        [3, 1 / 13],
    ]);
});

test('shape, degree, endpoint clamping, multiplicity, spacing and finite values are validated before sampling', () => {
    function rejects(mesh) {
        for (const f of [nurbsLayout, estimateMesh, buildMesh, (r) => sampleNurbs(r, 0.5, 0.5)])
            assert.throws(() => f(mesh), RangeError);
    }
    for (const change of [
        { extra: true },
        { rows: 1 },
        { columns: 2.1 },
        { rows: 33 },
        { positions: plane.positions.slice(1) },
        { positions: [...plane.positions, 0, 0, 0] },
        { positions: [NaN, ...plane.positions.slice(1)] },
        { positions: [100001, ...plane.positions.slice(1)] },
        { weights: null },
        { weights: [1, 1, 1] },
        { weights: [1, 1, 1, -1] },
        { weights: [0, 1, 1, 1] },
        { weights: [1, 1, 1, 1e-5] },
        { weights: [1, 1, 1, 10001] },
        { weights: [1, 1, Infinity, 1] },
        { degree: null },
        { degree: [1] },
        { degree: [0, 1] },
        { degree: [1, 2] },
        { degree: [1, 1.5] },
        { segments: [0, 1] },
        { segments: [257, 1] },
        { segments: [2, 1.25] },
        { segments: null },
        { segments: [1, 2, 3] },
        { knotsU: null },
        { knotsV: [0, 1] },
        { knotsU: [0, 0.1, 1, 1] },
        { knotsU: [0, 0, 0.9, 1] },
        { knotsV: [0, 0, 1, 1.01] },
        { knotsV: [NaN, 0, 1, 1] },
        { modifiers: null },
        { modifiers: [{ kind: 'nonsense' }] },
    ])
        rejects({ ...plane, ...change });
    rejects({ ...grid(7, 2), degree: [6, 1] });
    for (const knotsU of [
        [0, 0, 0, 0, 0, 1, 1, 1],
        [0, 0, 0, 0.2, 1, 1, 1, 1],
        [0, 0, 0, 0.2, 0.2, 1, 1, 1],
        [0, 0, 0, 0.6, 0.2, 1, 1, 1],
        [0, 0, 0, 0.3, 0.3000009, 1, 1, 1],
        [0, 0, 0, 0.00000099, 0.2, 1, 1, 1],
    ]) {
        rejects({ ...grid(5, 2), degree: [2, 1], knotsU });
    }
    assert.doesNotThrow(() =>
        nurbsLayout({ ...grid(5, 2), degree: [2, 1], knotsU: [0, 0, 0, 0.3, 0.300001, 1, 1, 1] })
    );
    rejects({ ...grid(4, 2), degree: [1, 1], knotsU: [0, 0, 0.2, 0.2, 1, 1] });
    for (const t of [-1e-12, 1.00001, null, '1', NaN, Infinity]) {
        assert.throws(() => sampleNurbs(plane, t, 0.5), RangeError);
        assert.throws(() => sampleNurbs(plane, 0.5, t), RangeError);
    }
});

test('segments reserve the exact grid budget, including downstream subdivision and shell boundaries', () => {
    const top = { ...plane, segments: [255, 255] };
    assert.equal(estimateMesh(top).vertices, 65536);
    assert.equal(estimateMesh({ ...plane, segments: [256, 254] }).vertices, 65535);
    for (const segments of [
        [256, 255],
        [256, 256],
        [255, 256],
    ]) {
        assert.throws(() => nurbsLayout({ ...plane, segments }), RangeError);
        assert.throws(() => planNurbs({ ...plane, segments }), RangeError);
    }
    assert.throws(
        () => nurbsLayout({ ...top, modifiers: [{ kind: 'subdivide', levels: 1 }] }),
        RangeError
    );
    const source = { ...plane, segments: [9, 7] };
    const { estimate, boundary, renderEdges } = planNurbs(source);
    assert.deepEqual(
        [estimate.vertices, estimate.triangles, boundary, renderEdges],
        [80, 126, 32, 205]
    );
    for (const modifier of [
        { kind: 'subdivide', levels: 2 },
        { kind: 'loop', levels: 1 },
        { kind: 'solidify', thickness: 0.1 },
    ]) {
        const recipe = { ...source, modifiers: [modifier] };
        const estimated = estimateMesh(recipe),
            mesh = buildMesh(recipe);
        assert.equal(estimated.vertices, mesh.positions.length / 3);
        assert.equal(estimated.triangles, mesh.indices.length / 3);
        if (modifier.kind === 'solidify') assert.equal(inspectMesh(mesh).closed, true);
    }
});

test('singular tangents, undersampled reversals and float32 inversions fail deterministically', () => {
    const line = { ...plane, positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0] };
    assert.throws(() => sampleNurbs(line, 0.75, 0.4), /Singular/);
    assert.throws(() => buildMesh(line), /Singular/);
    const cusp = { ...tube, positions: [1, 0, 0, 1, 0, 0, 0, 1, 0, ...tube.positions.slice(9)] };
    assert.throws(() => sampleNurbs(cusp, 0, 0), /Singular/);
    const reversed = {
        kind: 'nurbs',
        rows: 2,
        columns: 4,
        segments: [1, 1],
        positions: [0, 0, 0, -1, 0, 0, 2, 0, 0, 1, 0, 0, 0, 1, 0, -1, 1, 0, 2, 1, 0, 1, 1, 0],
    };
    assert.throws(() => buildMesh(reversed), /opposes/);
    const thin = {
        ...plane,
        segments: [1, 1],
        positions: plane.positions.map((x, i) => (i % 3 === 0 ? 32768 + x * 1e-5 : x)),
    };
    assert.ok(sampleNurbs(thin, 0.5, 0.5).tangentU[0] > 0);
    assert.throws(() => buildMesh(thin), /render precision/);
    const skew = {
        ...plane,
        segments: [1, 1],
        positions: [0, 0, 0, 2.49, 1.51, 0, 2.51, 2.4, 0, 5, 3.91, 0].map((x, i) =>
            i % 3 === 2 ? 0 : 128 + x / 65536
        ),
    };
    close(sampleNurbs(skew, 0.5, 0.5).normal, [0, 0, 1]);
    assert.throws(() => buildMesh(skew), /inverted/);
});
test('cancellation at a rational cusp cannot produce a spurious normal from roundoff', () => {
    for (let columns = 3; columns <= 6; columns++) {
        const cusp = {
            kind: 'nurbs',
            rows: 2,
            columns,
            degree: [columns - 1, 1],
            positions: [],
            weights: [],
        };
        for (let j = 0; j < 2; j++)
            for (let i = 0; i < columns; i++) {
                const x = Math.min(i, columns - 1 - i);
                cusp.positions.push(x, j, 0);
                cusp.weights.push(x * 0.17 + 0.9);
            }
        for (const v of [0.25, 0.3, 0.5]) {
            assert.throws(() => sampleNurbs(cusp, 0.5, v), /Singular/);
            close(sampleNurbs(cusp, 0.5 - 1e-5, v).normal, [0, 0, 1]);
            close(sampleNurbs(cusp, 0.5 + 1e-5, v).normal, [0, 0, -1]);
        }
    }
});
