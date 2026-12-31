import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, inspectTopology } from '../src/geometry/index.ts';
import { bindSkin, validateSkin } from '../src/skin.ts';

const triangle = buildMesh({
    kind: 'mesh',
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
});
const cube = buildMesh({ kind: 'box', size: [2, 2, 2] });
const point = { start: [0, 0, 0], radius: 1 };
const read = (buffer, id) => Array.from(buffer.slice(4 * id, 4 * id + 4));

function normalized(mesh, binding) {
    const original = structuredClone({ mesh, binding });
    const result = bindSkin(mesh, binding);
    assert.deepEqual({ mesh, binding }, original);
    assert.ok(result.bones instanceof Uint32Array && result.weights instanceof Float32Array);
    assert.equal(result.bones.length, (4 * mesh.positions.length) / 3);
    assert.equal(result.weights.length, result.bones.length);
    for (let i = 0; i < result.bones.length; i += 4) {
        let sum = 0;
        const active = new Set();
        for (let j = i; j < i + 4; j++) {
            const id = result.bones[j],
                w = result.weights[j];
            assert.ok(id < binding.bones.length && Number.isFinite(w) && w >= 0 && w <= 1);
            if (w === 0) assert.equal(id, 0);
            else {
                assert.ok(!active.has(id));
                active.add(id);
            }
            if (j > i) assert.ok(w <= result.weights[j - 1]);
            sum += w;
        }
        assert.ok(Math.abs(sum - 1) < 1e-7);
    }
    return result;
}

test('radius-normalized segment distances select four influences with stable ties and Gaussian weights', () => {
    const bones = [
        { start: [20, 0, 0], radius: 10 },
        { start: [0.3, 0, 0], radius: 0.1 },
        { start: [-5, 0, 0], end: [5, 0, 0], radius: 0.1 },
        { start: [0, 1, 0], radius: 2 },
        { start: [0, 0, 1], radius: 1 },
        { start: [0, 0, -1], radius: 1 },
        { start: [1, 0, 0], radius: 1 },
    ];
    const result = normalized(triangle, { bones });
    assert.deepEqual(read(result.bones, 0), [2, 3, 4, 5]);
    const raw = [1, Math.exp(-0.5), Math.exp(-2), Math.exp(-2)];
    const total = raw.reduce((a, b) => a + b, 0);
    assert.deepEqual(
        read(result.weights, 0),
        raw.map((x) => Math.fround(x / total))
    );
    assert.deepEqual(result, bindSkin(triangle, { bones: structuredClone(bones) }));
    const ties = normalized(triangle, { bones: Array(64).fill(point) });
    assert.deepEqual(read(ties.bones, 0), [0, 1, 2, 3]);
    assert.deepEqual(read(ties.weights, 0), [0.25, 0.25, 0.25, 0.25]);
    assert.equal(ties.uncovered, 0);
    assert.equal(ties.painted, 0);
});

test('segment endpoints clamp, coincident endpoints act as points and reversing a segment is deterministic', () => {
    const segment = { start: [-0.125, 0, 0], end: [0.25, 0, 0], radius: 0.5 };
    const right = { start: [1, 0, 0], radius: 1 };
    const result = normalized(triangle, { bones: [segment, right] });
    assert.equal(result.uncovered, 1);
    assert.deepEqual(read(result.bones, 1), [1, 0, 0, 0]);
    assert.equal(result.weights[4], Math.fround(1 / (1 + Math.exp(-4.5))));
    const reversed = { ...segment, start: segment.end, end: segment.start };
    assert.deepEqual(
        result,
        bindSkin(triangle, { bones: [reversed, { ...right, end: right.start }] })
    );
    const edge = normalized(triangle, { bones: [point] });
    assert.equal(edge.uncovered, 0);
    assert.deepEqual(read(edge.weights, 1), [1, 0, 0, 0]);
});

test('distant tiny-radius bones remain finite and the nearest bone still wins outside every radius', () => {
    const far = { start: [-100000, -100000, -100000], radius: 0.00001 };
    const nearest = { start: [99999, 0, 0], radius: 0.00001 };
    const result = normalized(cube, { bones: [far, nearest] });
    assert.equal(result.uncovered, 8);
    assert.equal(result.painted, 0);
    for (let i = 0; i < 24; i++) {
        assert.deepEqual(read(result.bones, i), [1, 0, 0, 0]);
        assert.deepEqual(read(result.weights, i), [1, 0, 0, 0]);
    }
});

test('explicit paint overrides all hard-edge copies, canonicalizes ratios, and counts welded IDs once', () => {
    const { items } = inspectTopology(cube, { kind: 'vertex' });
    const bones = [point, point, point, point];
    const vertices = [1, 2, 4, 7],
        weights = [
            [2, 1],
            [3, 3],
            [0, 2],
            [1, 2],
        ];
    const paint = [{ vertices, weights }];
    const skin = normalized(cube, { bones, paint });
    assert.equal(skin.painted, 4);
    assert.equal(skin.uncovered, 4);
    assert.deepEqual(
        skin,
        bindSkin(cube, {
            bones,
            paint: [{ vertices: [...vertices].reverse(), weights: [...weights].reverse() }],
        })
    );
    for (const v of items) {
        const ids = vertices.includes(v.id) ? [3, 0, 1, 2] : [0, 1, 2, 3];
        const expected = vertices.includes(v.id)
            ? [0.375, 0.25, 0.25, 0.125]
            : [0.25, 0.25, 0.25, 0.25];
        for (const { id } of v.copies) {
            assert.deepEqual(read(skin.bones, id), ids);
            assert.deepEqual(read(skin.weights, id), expected);
        }
    }
    const huge = normalized(cube, {
        bones,
        paint: [
            {
                vertices: [0],
                weights: [
                    [2, Number.MAX_VALUE],
                    [1, Number.MAX_VALUE],
                ],
            },
        ],
    });
    assert.deepEqual(read(huge.weights, 0), [0.5, 0.5, 0, 0]);
});

test('paint reaches every duplicate pole beyond the inspection preview and float32 aliases share automatic slots', () => {
    const mesh = buildMesh({
        kind: 'sphere',
        segments: 32,
        rings: 8,
        radius: 1,
        modifiers: [{ kind: 'projectUV', projection: 'spherical' }],
    });
    const [pole] = inspectTopology(mesh, { kind: 'vertex', ids: [0] }).items;
    assert.equal(pole.renderCount, 32);
    const bones = [point, { start: [0, 2, 0], radius: 2 }];
    const skin = normalized(mesh, { bones, paint: [{ vertices: [pole.id], weights: [[1, 1]] }] });
    let copies = 0;
    for (let i = 0; i < mesh.positions.length / 3; i++) {
        if (mesh.positions[3 * i + 1] !== pole.position[1]) continue;
        copies++;
        assert.deepEqual(read(skin.bones, i), [1, 0, 0, 0]);
        assert.deepEqual(read(skin.weights, i), [1, 0, 0, 0]);
    }
    assert.equal(copies, pole.renderCount);
    assert.equal(skin.painted, 1);
    const alias = structuredClone(cube);
    const [v] = inspectTopology(cube, { kind: 'vertex', ids: [0] }).items;
    const slot = v.copies[1].id;
    alias.positions[slot * 3] += 1e-9;
    assert.deepEqual(bindSkin(alias, { bones }), bindSkin(cube, { bones }));
});

test('one paint budget covers 4096 welded points in bounded strokes', () => {
    const sources = buildMesh({ kind: 'plane', size: [2, 2], segments: 63 });
    const paint = Array.from({ length: 16 }, (_, i) => ({
        vertices: Array.from({ length: 256 }, (_, j) => 256 * i + j),
        weights: [[0, 1]],
    }));
    assert.equal(bindSkin(sources, { bones: [point], paint }).painted, 4096);
    assert.throws(
        () =>
            validateSkin({
                bones: [point],
                paint: [...paint, { vertices: [4096], weights: [[0, 1]] }],
            }),
        /paint budget/
    );
    const oversize = Array.from({ length: 257 }, (_, i) => i);
    assert.throws(
        () => validateSkin({ bones: [point], paint: [{ vertices: oversize, weights: [[0, 1]] }] }),
        /stroke size/
    );
});

test('validation rejects malformed records, invalid weights and ambiguous strokes before accessing the mesh', () => {
    const paint = (vertices, weights = [[0, 1]]) => ({
        bones: [point, point],
        paint: [{ vertices, weights }],
    });
    for (const value of [
        null,
        [],
        {},
        { bones: null },
        { bones: [] },
        { bones: [null] },
        { bones: Array(65).fill(point) },
        { bones: [point], extra: true },
        { bones: [{ ...point, extra: 1 }] },
        { bones: [{ ...point, start: [1, 2] }] },
        { bones: [{ ...point, start: [0, 0, NaN] }] },
        { bones: [{ ...point, end: [1, Infinity, 3] }] },
        { bones: [{ ...point, end: [1, 0, 100001] }] },
        ...[NaN, Infinity, -1, 0, 0.0000001, 100001].map((radius) => ({
            bones: [{ ...point, radius }],
        })),
        { bones: [point], paint: null },
        paint([]),
        paint([0, 0]),
        paint([0.1]),
        paint([-1]),
        paint([65536]),
        paint([0], []),
        paint(
            [0],
            [
                [0, 1],
                [0, 2],
            ]
        ),
        paint([0], [[1, 1, 1]]),
        paint([0], [[2, 1]]),
        paint([0], [[0.1, 1]]),
        paint(
            [0],
            [
                [0, Number.MIN_VALUE],
                [1, 1],
            ]
        ),
        ...[0, -1, NaN, Infinity, '1'].map((w) => paint([0], [[0, w]])),
        {
            bones: Array(5).fill(point),
            paint: [
                {
                    vertices: [1],
                    weights: [
                        [0, 1],
                        [1, 1],
                        [2, 1],
                        [3, 1],
                        [4, 1],
                    ],
                },
            ],
        },
        {
            bones: [point],
            paint: [
                { vertices: [0], weights: [[0, 1]] },
                { vertices: [0], weights: [[0, 1]] },
            ],
        },
        { bones: [point], paint: [{ vertices: [0], weights: [[0, 1]], extra: true }] },
    ])
        assert.throws(() => validateSkin(value), /Invalid simulation/);
    assert.doesNotThrow(() => validateSkin(paint([8])));
    assert.throws(() => bindSkin(cube, paint([8])), /welded mesh/);
    assert.throws(
        () => bindSkin({ ...triangle, indices: [0, 1, 3] }, { bones: [point] }),
        RangeError
    );
    assert.throws(
        () => bindSkin({ ...triangle, positions: Array(9).fill(NaN) }, { bones: [point] }),
        RangeError
    );
});
