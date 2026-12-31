import assert from 'node:assert/strict';
import test from 'node:test';
import { checkInkIsland } from '../src/inkIsland.ts';

// One tile per character. Give every corner its own render ID to model UV
// and shading splits, using only the packed fields the check consumes.
function tiles(rows) {
    const indices = [],
        uvs = [],
        faces = [];
    rows.forEach((row, j) => {
        for (let i = 0; i < row.length; i++) {
            if (row[i] === '.') continue;
            const x = i / row.length,
                y = j / rows.length;
            const u = (i + 1) / row.length,
                v = (j + 1) / rows.length;
            uvs.push(x, y, u, y, u, v, x, y, u, v, x, v);
            for (let k = 0; k < 6; k++) indices.push(indices.length);
            const id = Number(row[i]);
            faces.push(id, id);
        }
    });
    return { indices, uvs, atlas: { islandByFace: Uint16Array.from(faces) } };
}

const ink = (points, radius = 1 / 64) => ({ points, radius, color: '#ffaa00' });
const dot = (u, v, radius) => ink([[u, v]], radius);
const square = tiles(['0']);

test('dots, open paths, repeated points and erasers pass through split internal edges', () => {
    const marks = [
        dot(0.5, 0.5, 0.125),
        dot(0.125, 0.25, 0.125),
        ink([
            [0.75, 0.25],
            [0.25, 0.75],
            [0.25, 0.75],
        ]),
        {
            erase: true,
            radius: 0.1,
            points: [
                [0.75, 0.5],
                [0.25, 0.5],
            ],
        },
    ];
    const before = structuredClone(marks);
    checkInkIsland(square, 0, marks);
    checkInkIsland(tiles(['0000', '0000', '0000', '0000']), 0, marks);
    assert.deepEqual(marks, before);
    assert.throws(() => checkInkIsland(square, 0, [dot(0.125, 0.25, 0.12501)]), /UV island/);
    assert.throws(() => checkInkIsland(square, 0, [dot(0, 0.25)]), /UV island/);
    assert.throws(
        () =>
            checkInkIsland(square, 0, [
                ink(
                    [
                        [0.5, 0.5],
                        [0.1, 0.2],
                    ],
                    0.11
                ),
            ]),
        /UV island/
    );
});

test('a hole excludes dots, erasers and crossings even when both segment ends are well inside', () => {
    const ring = tiles(['0000', '0..0', '0..0', '0000']);
    const line = ink([
        [0.125, 0.375],
        [0.875, 0.375],
    ]);
    checkInkIsland(
        ring,
        0,
        line.points.map(([u, v]) => dot(u, v))
    );
    for (const mark of [
        dot(0.5, 0.5),
        line,
        { erase: true, points: line.points, radius: 1 / 64 },
        ink([
            [0.125, 0.5],
            [0.875, 0.5],
        ]),
        ink([
            [0.125, 0.25],
            [0.875, 0.25],
        ]),
    ]) {
        assert.throws(() => checkInkIsland(ring, 0, [mark]), /UV island/);
    }
});

test('concave notches test the whole brush radius, including edge tips nearest the middle of a segment', () => {
    const notch = tiles(['0000', '0..0', '0..0', '0..0']);
    const turn = [
        [0.125, 0.275],
        [0.275, 0.125],
    ];
    checkInkIsland(notch, 0, [
        ink([
            [0.125, 0.875],
            [0.125, 0.125],
            [0.875, 0.125],
            [0.875, 0.875],
        ]),
        ink(turn, 0.065),
        dot(0.2, 0.2, 0.065),
    ]);
    for (const mark of [
        ink(turn, 0.075),
        dot(0.2, 0.2, 0.075),
        ink([
            [0.125, 0.875],
            [0.875, 0.875],
        ]),
        dot(0.3, 0.5),
    ]) {
        assert.throws(() => checkInkIsland(notch, 0, [mark]), /UV island/);
    }
});

test('sloped boundaries constrain the brush at its normal distance', () => {
    const mesh = {
        indices: [0, 1, 2],
        uvs: [0, 0, 1, 0, 0, 1],
        atlas: { islandByFace: new Uint16Array([0]) },
    };
    const diagonal = [
        [0.2, 0.7],
        [0.7, 0.2],
    ];
    checkInkIsland(mesh, 0, [ink(diagonal, 0.07)]);
    assert.throws(() => checkInkIsland(mesh, 0, [ink(diagonal, 0.071)]), /UV island/);
    assert.throws(() => checkInkIsland(mesh, 0, [dot(0.7, 0.7)]), /UV island/);
});

test('only the selected chart contributes, regardless of winding', () => {
    const mesh = tiles(['01']);
    mesh.indices.reverse();
    mesh.atlas.islandByFace.reverse();
    const left = dot(0.25, 0.25),
        right = dot(0.75, 0.25);
    checkInkIsland(mesh, 0, [left]);
    checkInkIsland(mesh, 1, [right]);
    assert.throws(() => checkInkIsland(mesh, 1, [right, left]), /UV island/);
    assert.throws(() => checkInkIsland(mesh, 0, [dot(0.49, 0.25, 0.02)]), /UV island/);
    assert.throws(() => checkInkIsland(mesh, 2, [left]), /UV island/);
    assert.throws(() => checkInkIsland(square, 0, [{ ...left, wrap: true }]), /UV island/);
});

test('reject excessive contour work before scanning a long path', () => {
    const mesh = tiles(['0'.repeat(1024)]);
    const layer = ink(Array(256).fill([0.5, 0.5]));
    assert.throws(() => checkInkIsland(mesh, 0, Array(6).fill(layer)), /budget.*Simplify/);
});
