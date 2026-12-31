import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh } from '../src/geometry/index.ts';

const panel = {
    kind: 'cage',
    levels: 1,
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    quads: [0, 1, 2, 3],
};
function invalid(change, reason = RangeError) {
    for (const run of [estimateMesh, buildMesh])
        assert.throws(() => run({ ...panel, ...change }), reason);
}

test('invalid levels, indices, crease endpoints and face-varying input are rejected during preflight', () => {
    for (const levels of [undefined, null, NaN, Infinity, -1, 1.1, 5]) invalid({ levels });
    for (const quads of [
        null,
        [],
        [0, 1, 2],
        [0, 1, 2, 3, 4],
        [0, 1, 2, 4],
        [0, 1, 2, -1],
        [0, 1, 2, 1.5],
        [0, 1, 2, 2],
    ])
        invalid({ quads });
    for (const creases of [
        null,
        {},
        [[0]],
        [[1, 2, 3]],
        [[0, 0]],
        [[0, 2]],
        [[2, 4]],
        [
            [0, 1],
            [1, 0],
        ],
    ])
        invalid({ creases });
    for (const cornerUVs of [
        null,
        [0, 0],
        [0, 0, 1, 0, 1, 1, 0, 1, 0, 0],
        [0, 0, 0, 0, 1, 1, 0, Infinity],
        [0, 0, 0, 0, 1, 1, 0, 10001],
    ])
        invalid({ cornerUVs });
    for (const positions of [
        null,
        [],
        [0, 0, 0, 1, 0, 0, 1, 1, 0],
        [...panel.positions, 1, 2, 3],
        [...panel.positions.slice(0, 11), NaN],
    ])
        invalid({ positions });
    invalid({ unknown: true }, /Unknown/);
});

test('rejects crossed and concave faces, inconsistent winding, adjacent overlap and disconnected fans', () => {
    invalid({ quads: [0, 1, 3, 2] }, /cage quad/);
    invalid({ positions: [0, 0, 0, 1, 0, 0, 0.2, 0.2, 0, 0, 1, 0] }, /concave/);
    invalid(
        { positions: [...panel.positions, 2, 0, 0, 2, 1, 0], quads: [0, 1, 2, 3, 1, 2, 5, 4] },
        /winding/
    );
    invalid(
        { positions: [...panel.positions, 0.5, 0, 0, 0.5, 1, 0], quads: [0, 1, 2, 3, 2, 1, 4, 5] },
        /folds/
    );
    invalid(
        {
            positions: [...panel.positions, 2, 0, 0, 2, 1, 0, 1, 0, 1, 1, 1, 1],
            quads: [0, 1, 2, 3, 2, 1, 4, 5, 2, 1, 6, 7],
        },
        /Non-manifold cage edge/
    );
    invalid(
        {
            positions: [...panel.positions, -1, 0, 0, -1, -1, 0, 0, -1, 0],
            quads: [0, 1, 2, 3, 0, 4, 5, 6],
        },
        /Non-manifold cage vertex/
    );
    const saddle = { ...panel, positions: [-1, -1, 0.3, 1, -1, -0.3, 1, 1, 0.3, -1, 1, -0.3] };
    assert.ok(buildMesh(saddle).indices.length === 24);
});

test('a control point collision or a collapsed generated midpoint fails at float32 precision', () => {
    invalid({ positions: [0, 0, 0, 1, 0, 0, 1 + 1e-10, 0, 0, 0, 1, 0] }, /Coincident cage point/);
    const step = 1 / 65536;
    const thin = {
        ...panel,
        positions: [128, 128, 0, 128 + step, 128, 0, 128 + step, 128 + step, 0, 128, 128 + step, 0],
    };
    assert.doesNotThrow(() => buildMesh({ ...thin, levels: 0 }));
    assert.throws(() => buildMesh(thin), /render precision|cage quad/);
});

function grid(columns, rows) {
    const positions = [],
        quads = [],
        cornerUVs = [];
    for (let j = 0; j <= rows; j++)
        for (let i = 0; i <= columns; i++) {
            positions.push(i, j, 0);
            if (i === columns || j === rows) continue;
            const a = j * (columns + 1) + i;
            quads.push(a, a + 1, a + columns + 2, a + columns + 1);
            cornerUVs.push(i, j, i + 1, j, i + 1, j + 1, i, j + 1);
        }
    return { kind: 'cage', positions, quads, cornerUVs, levels: 4 };
}

test('preflight accounts for interpolation, seam copies, generated closure and triangle budgets', () => {
    const sheet = grid(15, 16);
    const size = estimateMesh(sheet);
    assert.equal(size.vertices, 241 * 257);
    assert.equal(size.triangles, 240 * 2 * 256);
    assert.throws(() => estimateMesh({ ...sheet, cornerUVs: undefined }), RangeError);
    assert.throws(
        () => estimateMesh({ ...sheet, modifiers: [{ kind: 'solidify', thickness: 0.25 }] }),
        RangeError
    );
    assert.throws(() => estimateMesh(grid(16, 16)), RangeError);
    assert.throws(() => estimateMesh(grid(17, 16)), RangeError);
    const seamGrid = { ...grid(3, 5), levels: 2, cornerUVs: undefined };
    assert.equal(estimateMesh(seamGrid).vertices, 15 * 5 * 5);
    assert.equal(buildMesh(seamGrid).positions.length / 3, 15 * 5 * 5);
});
