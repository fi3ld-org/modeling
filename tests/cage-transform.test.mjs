import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyCageTransform,
    buildMesh,
    inspectMesh,
    inspectTopology,
} from '../src/geometry/index.ts';
import { bindSkin } from '../src/skin.ts';

const panel = {
    kind: 'cage',
    levels: 1,
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    quads: [0, 1, 2, 3],
};

function shape(cage, points, transform) {
    return applyCageTransform(cage, { op: 'shapeCage', id: 'part', points, ...transform });
}
function point(cage, id) {
    return cage.positions.slice(id * 3, id * 3 + 3);
}
function near(a, b) {
    assert.ok(Math.abs(a - b) < 1e-12, a + ' != ' + b);
}

function grid(width, height) {
    const positions = [],
        quads = [];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const id = positions.length / 3;
            positions.push(
                x + 0.15 * Math.sin(id),
                y + 0.14 * Math.cos(2 * id),
                0.1 * Math.sin(id * 4)
            );
            if (x + 1 < width && y + 1 < height) quads.push(id, id + 1, id + 1 + width, id + width);
        }
    }
    return { kind: 'cage', levels: 0, positions, quads };
}

test('sparse controls move around their own mean and the rest of the authored cage stays exact', () => {
    const source = structuredClone(panel);
    const corner = shape(source, [2], { move: [0, 0, 0.2] });
    assert.deepEqual(corner, { ...panel, positions: [0, 0, 0, 1, 0, 0, 1, 1, 0.2, 0, 1, 0] });
    const edge = shape(source, [2, 1], { scale: [1, 3, 1], move: [0.5, 0, 0] });
    assert.deepEqual(edge.positions, [0, 0, 0, 1.5, -1, 0, 1.5, 2, 0, 0, 1, 0]);
    assert.deepEqual(source, panel);
    // Preserve untransformed coordinates when adding a far-away pivot loses low bits.
    const narrow = { ...panel, positions: [1e-12, 0, 0, ...panel.positions.slice(3)] };
    assert.equal(
        shape(narrow, [0], { move: [0, 0.1, 0], pivot: [100000, 0, 0] }).positions[0],
        1e-12
    );
});

test('local scale, Godot YXZ Euler rotation and translation apply in order around an explicit pivot', () => {
    const right = Math.PI / 2;
    const rotated = shape(panel, [0, 1, 2, 3], {
        scale: [2, 3, 4],
        rotation: [right, right, right],
        move: [10, -3, 2],
        pivot: [1, 0, 1],
    });
    // For z=0 the combined mapping is [2*x+9, 1, 3*y+3].
    assert.deepEqual(rotated.positions, [9, 1, 3, 11, 1, 3, 11, 1, 6, 9, 1, 6]);
    assert.equal(inspectMesh(buildMesh(rotated)).degenerateTriangles, 0);
    const flipped = shape(panel, [2, 3, 0, 1], { rotation: [Math.PI, 0, 0] });
    assert.deepEqual(flipped.positions, [0, 1, 0, 1, 1, 0, 1, 0, 0, 0, 0, 0]);
});

test('the influence weights angles, scale from unity, and displacement before moving a point', () => {
    const result = shape(panel, [0, 3], {
        pivot: [0, 0, 0],
        rotation: [0, Math.PI / 2, 0],
        scale: [2, 1, 1],
        move: [0, 0, 0.1],
        radius: 2,
        falloff: 'linear',
    });
    near(point(result, 0)[2], 0.1);
    const [x, y, z] = point(result, 2);
    near(x, 1.5 / Math.SQRT2);
    near(y, 1);
    near(z, 0.05 - 1.5 / Math.SQRT2);
    near(Math.hypot(x, z - 0.05), 1.5);
});

test('render diagonals, neighboring folds and disconnected layers never shortcut a control path', () => {
    const radial = shape(panel, [0], { move: [0, 0, 0.125], radius: 2 });
    assert.deepEqual(
        [0, 1, 2, 3].map((id) => point(radial, id)[2]),
        [0.125, 0.0625, 0, 0.0625]
    );
    const hard = shape(panel, [0], { move: [0, 0, 0.125], radius: 1, falloff: 'constant' });
    assert.deepEqual(hard, shape(panel, [0], { move: [0, 0, 0.125] }));
    const folded = {
        kind: 'cage',
        levels: 0,
        positions: [0, 0, 0, 1, 0, 0, 1, 0, 0.1, 0, 0, 0.1, 0, 1, 0, 1, 1, 0, 1, 1, 0.1, 0, 1, 0.1],
        quads: [0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6],
        creases: [[1, 5]],
    };
    const bent = shape(folded, [0, 4], { move: [0, 0.12, 0], radius: 1.5, falloff: 'linear' });
    near(point(bent, 1)[1], 0.04);
    near(point(bent, 2)[1], 0.032);
    assert.deepEqual(point(bent, 3), point(folded, 3));
    const layers = {
        ...panel,
        positions: [...panel.positions, ...panel.positions.map((v, i) => (i % 3 === 2 ? 0.01 : v))],
        quads: [0, 1, 2, 3, 4, 5, 6, 7],
    };
    const lifted = shape(layers, [0], { move: [0.1, 0, 0], radius: 10000, falloff: 'constant' });
    assert.deepEqual(lifted.positions.slice(12), layers.positions.slice(12));
    assert.deepEqual(point(lifted, 2), [1.1, 1, 0]);
    assert.equal(inspectMesh(buildMesh(lifted)).components, 2);
});

// Independent Bellman-Ford oracle using only raw quad corner data.
function reference(cage, seeds) {
    const d = new Array(cage.positions.length / 3).fill(Infinity);
    for (const id of seeds) d[id] = 0;
    for (let n = 0; n < d.length - 1; n++) {
        let changed = false;
        for (let i = 0; i < cage.quads.length; i++) {
            const a = cage.quads[i],
                b = cage.quads[i % 4 === 3 ? i - 3 : i + 1];
            const q = point(cage, b);
            const length = Math.hypot(...point(cage, a).map((v, k) => v - q[k]));
            if (d[b] > d[a] + length) {
                d[b] = d[a] + length;
                changed = true;
            }
            if (d[a] > d[b] + length) {
                d[a] = d[b] + length;
                changed = true;
            }
        }
        if (!changed) break;
    }
    return d;
}

test('multi-source shortest paths on irregular grids agree with independent relaxations in all falloff modes', () => {
    const sheet = grid(11, 7);
    for (const seeds of [[64, 27, 73], [10], [0, 65, 41, 38, 53, 22]]) {
        const d = reference(sheet, seeds);
        const radius = 4.2;
        for (const falloff of ['smooth', 'linear', 'constant']) {
            const options = { move: [0, 0, 0.1], radius, falloff };
            const lifted = shape(sheet, seeds, options);
            assert.deepEqual(lifted, shape(sheet, [...seeds].reverse(), options));
            if (falloff === 'smooth')
                assert.deepEqual(lifted, shape(sheet, seeds, { move: options.move, radius }));
            for (let i = 0; i < d.length; i++) {
                const t = Math.max(0, 1 - d[i] / radius);
                const weight =
                    falloff === 'smooth'
                        ? t * t * (3 - 2 * t)
                        : falloff === 'linear'
                          ? t
                          : Number(t > 0);
                near(point(lifted, i)[2] - point(sheet, i)[2], weight * 0.1);
            }
        }
    }
});

test('closed subdivided cages retain original point, face, UV, crease and painted seam identities', () => {
    const cube = {
        kind: 'cage',
        levels: 2,
        positions: [
            -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
        ],
        quads: [0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 3, 7, 6, 2, 0, 4, 7, 3, 1, 2, 6, 5],
        creases: [
            [0, 1],
            [0, 3],
            [0, 4],
        ],
        cornerUVs: Array.from({ length: 6 }, (_, i) => [i, 0, i + 0.8, 0, i + 0.8, 1, i, 1]).flat(),
        modifiers: [{ kind: 'twist', angle: 0.025 }],
    };
    const source = structuredClone(cube);
    const edited = shape(source, [0], { radius: 4, move: [0, 0, -0.25] });
    assert.deepEqual(source, cube);
    assert.deepEqual({ ...edited, positions: cube.positions }, cube);
    for (const key of ['quads', 'cornerUVs', 'creases', 'modifiers', 'positions'])
        assert.notEqual(edited[key], source[key]);
    assert.notEqual(edited.creases[0], source.creases[0]);
    assert.notEqual(edited.modifiers[0], source.modifiers[0]);
    for (let i = 0; i < 8; i++) {
        const displacement = i === 0 ? -0.25 : [1, 3, 4].includes(i) ? -0.125 : 0;
        near(point(edited, i)[2] - point(cube, i)[2], displacement);
    }
    const before = buildMesh(source),
        after = buildMesh(edited);
    assert.equal(inspectMesh(after).closed, true);
    assert.deepEqual(after.indices, before.indices);
    assert.deepEqual(after.uvs, before.uvs);
    const binding = {
        bones: [
            { start: [0, 0, 0], radius: 4 },
            { start: [1, 1, 1], radius: 1 },
        ],
        paint: [{ vertices: [0], weights: [[1, 1]] }],
    };
    const ids = (mesh) =>
        inspectTopology(mesh, { kind: 'vertex', ids: [0] }).items[0].copies.map((c) => c.id);
    assert.ok(ids(after).length > 1);
    assert.deepEqual(ids(after), ids(before));
    const skin = bindSkin(after, binding);
    for (const id of ids(after)) {
        assert.equal(skin.bones[4 * id], 1);
        assert.equal(skin.weights[4 * id], 1);
    }
});

test('bounds precede allocation and duplicate, malformed and ambiguous transforms fail atomically', () => {
    const source = structuredClone(panel);
    const valid = { op: 'shapeCage', id: 'part', points: [0], move: [0, 0, 0.1] };
    for (const invalid of [
        { op: 'other' },
        { id: 'constructor' },
        { id: '3D' },
        { id: 1 },
        { id: 'a'.repeat(64) },
        { extra: 1 },
        { points: [] },
        { points: [0, 0] },
        { points: [4] },
        { points: [-1] },
        { points: [0.2] },
        { points: [NaN] },
        { points: new Array(1) },
        { points: null },
        { points: '0' },
        { move: undefined },
        { move: [0, 1] },
        { move: [0, 0, Infinity] },
        { move: [0, 0, 10001] },
        { scale: [0, 1, 1] },
        { scale: [-1, 1, 1] },
        { scale: [1, 1, 1001] },
        { scale: [1, 1, null] },
        { rotation: [0, 0, 17 * Math.PI] },
        { rotation: new Array(3) },
        { rotation: null },
        { pivot: [0, 0, -100001] },
        { pivot: [0, 0, NaN] },
        { radius: 0 },
        { radius: 1e-10 },
        { radius: -1 },
        { radius: 10001 },
        { radius: Infinity },
        { radius: null },
        { radius: 1, falloff: 'bell' },
        { falloff: 'linear' },
    ])
        assert.throws(() => applyCageTransform(source, { ...valid, ...invalid }), RangeError);
    const sheet = grid(17, 17);
    const ids = Array.from({ length: 256 }, (_, i) => i);
    assert.doesNotThrow(() => shape(sheet, ids, { move: [0, 0, 0.02], radius: 5 }));
    assert.throws(() => shape(sheet, [...ids, 256], { move: [0, 0, 0.02] }), RangeError);
    for (const bad of [
        { kind: 'box' },
        { levels: 5 },
        { modifiers: null },
        { modifiers: [{ kind: 'bad' }] },
        { positions: new Array(65537 * 3) },
    ])
        assert.throws(() => applyCageTransform({ ...source, ...bad }, valid), RangeError);
    assert.deepEqual(source, panel);
});

test('zero movement, float32 collisions, flipped boundaries and invalid panels are rejected', () => {
    const source = structuredClone(panel);
    assert.throws(() => shape(source, [1], { move: [1e-10, 0, 0] }), /no effect/);
    assert.throws(() => shape(source, [1], { rotation: [0, Math.PI, 0] }), /no effect/);
    assert.throws(() => shape(source, [1], { move: [-1, 0, 0] }), /Coincident/);
    assert.throws(() => shape(source, [0], { move: [1 + 1e-10, 0, 0] }), /Coincident/);
    assert.throws(() => shape(source, [1, 2], { move: [-2, 0, 0] }), /inverted quad/);
    assert.throws(() => shape(source, [1], { move: [-2, 0, 0] }), /crossing/);
    assert.throws(
        () => shape(source, [1], { scale: [1000, 1, 1], pivot: [-100000, 0, 0] }),
        /out of range/
    );
    assert.doesNotThrow(() =>
        shape(source, [1, 2], { rotation: [0, Math.PI / 2, 0], pivot: [0, 0, 0] })
    );
    assert.deepEqual(source, panel);
});
