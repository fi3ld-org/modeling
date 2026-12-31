import assert from 'node:assert/strict';
import test from 'node:test';
import { generateField, validateField } from '../src/fields/index.ts';

const one = [{ model: 'tower' }];
const grid = { kind: 'grid', count: [6, 5], spacing: [4, 3], origin: [-10, 2, -6] };
const tile = { kind: 'tile', rows: ['##.', '##.', '...'] };
const points = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 3, 4],
    [2, 3, 5],
];
const recipe = (source, options = {}) => ({ source, prototypes: one, ...options });
const items = (source, options) => Object.values(generateField(recipe(source, options)).nodes);
function near(a, b, tolerance = 1e-10) {
    for (let i = 0; i < b.length; i++) assert.ok(Math.abs(a[i] - b[i]) < tolerance, `${a} vs ${b}`);
}

test('street rows and columns retain stable local IDs, source order and shared references', () => {
    const field = recipe(grid, { select: [tile] });
    const { nodes, diagnostics } = generateField(field, 'lot_');
    assert.deepEqual(diagnostics, { candidates: 30, selected: 16, omitted: 14, counts: [16] });
    assert.deepEqual(nodes.lot_0, { position: [-10, 2, -6], model: 'tower' });
    assert.deepEqual(nodes.lot_28, { position: [6, 2, 6], model: 'tower' });
    for (const i of [2, 5, 12, 13, 14, 15, 16, 17, 29]) assert.ok(!nodes['lot_' + i]);
    const roads = generateField({ ...field, select: [{ ...tile, exclude: true }] }, 'lot_');
    assert.equal(roads.diagnostics.selected, 14);
    assert.deepEqual({ ...nodes, ...roads.nodes }, generateField(recipe(grid), 'lot_').nodes);
    const mesh = { mesh: 'facade', material: 'brick', scale: [2, 3, 1], yaw: 0.5 };
    const blocks = items(grid, { prototypes: [mesh], variation: { scale: [2, 2] } });
    assert.deepEqual(blocks[0], {
        mesh: 'facade',
        material: 'brick',
        position: [-10, 2, -6],
        rotation: [0, 0.5, 0],
        scale: [4, 6, 2],
    });
    blocks[0].scale[0] = 42;
    blocks[0].position[0] = 42;
    assert.equal(blocks[1].scale[0], 4);
    assert.equal(mesh.scale[0], 2);
    assert.equal(grid.origin[0], -10);
});

test('changing masks never redraws surviving prototypes, elevation or variations', () => {
    const field = recipe(
        { ...grid, count: [64, 32] },
        {
            prototypes: [
                { model: 'shop', weight: 1 },
                { mesh: 'tower', material: 'glass', weight: 3 },
                { model: 'park', weight: 0 },
            ],
            seed: 42,
            variation: { jitter: [0.6, 0.4, 0.2], yaw: 1, scale: [0.6, 1.3] },
            elevation: { kind: 'noise', amplitude: 2, frequency: 0.16, octaves: 8 },
        }
    );
    const before = JSON.stringify(field);
    const base = generateField(field);
    assert.equal(base.diagnostics.candidates, 2048);
    const [shops, towers, parks] = base.diagnostics.counts;
    assert.ok(shops > 425 && shops < 600 && towers + shops === 2048 && parks === 0);
    const chance = { kind: 'chance', density: 0.64 };
    const select = [
        tile,
        { kind: 'box', min: [-10, -6], max: [128, 90] },
        { kind: 'disk', center: [32, 14], radius: 11, exclude: true },
        chance,
    ];
    const cropped = generateField({ ...field, select });
    assert.ok(cropped.diagnostics.selected > 100);
    assert.deepEqual(cropped, generateField({ ...field, select: select.toReversed() }));
    for (const [id, part] of Object.entries(cropped.nodes)) {
        assert.deepEqual(part, base.nodes[id]);
        const [x, , z] = part.position;
        assert.ok(x >= -10 && x <= 128 && z >= -6 && z <= 90 && Math.hypot(x - 32, z - 14) > 11);
        assert.ok(Math.abs(part.rotation[1]) <= 1 && part.scale[0] >= 0.6 && part.scale[0] <= 1.3);
    }
    assert.equal(before, JSON.stringify(field));
    assert.deepEqual(generateField(JSON.parse(before)), base);
    assert.notDeepEqual(generateField({ ...field, seed: 42 + 2 ** 32 }).nodes.p1, base.nodes.p1);
    const tiny = items(grid, {
        prototypes: [
            { model: 'off', weight: 0 },
            { model: 'on', weight: Number.MIN_VALUE },
        ],
    });
    assert.ok(tiny.every((t) => t.model === 'on'));
});

test('path spacing follows 3D length, including slopes, corners and open endpoints', () => {
    const path = { kind: 'path', count: 5, points };
    const nodes = items(path);
    const expected = [
        [0, 0, 0],
        [2, 0, 0],
        [2, 1.2, 1.6],
        [2, 2.4, 3.2],
        [2, 3, 5],
    ];
    const tangents = [
        [1, 0, 0],
        [0, 0.6, 0.8],
        [0, 0.6, 0.8],
        [0, 0.6, 0.8],
        [0, 0, 1],
    ];
    for (let i = 0; i < nodes.length; i++) {
        near(nodes[i].position, expected[i]);
        const [rx, ry] = nodes[i].rotation;
        near(
            [-Math.sin(ry) * Math.cos(rx), Math.sin(rx), -Math.cos(ry) * Math.cos(rx)],
            tangents[i]
        );
    }
    assert.ok(items({ ...path, align: false }).every((node) => !node.rotation));
    assert.deepEqual(items({ ...path, count: 1 })[0], nodes[0]);
    assert.deepEqual(
        items({
            ...path,
            points: [
                [0, 0, 0],
                [0, 2, 0],
            ],
        })[0].rotation,
        [Math.PI / 2, 0, 0]
    );
    const square = [
        [0, 0, 0],
        [1, 0, 0],
        [1, 0, 1],
        [0, 0, 1],
    ];
    const loop = items({ ...path, points: square, closed: true, count: 8 });
    assert.deepEqual(
        loop.filter((_, i) => !(i % 2)).map((n) => n.position),
        square
    );
    assert.deepEqual(loop.at(-1).position, [0, 0, 0.5]);
    const corner = items({
        kind: 'path',
        count: 23,
        points: [
            [0, 0, 0],
            [0, 0, -15],
            [7, 0, -15],
        ],
    })[15];
    assert.deepEqual(corner.position, [0, 0, -15]);
    near(corner.rotation, [0, -Math.PI / 2, 0]);
});

test('bilinear map extends edges, follows final coordinates, and offsets authored altitude', () => {
    const source = {
        kind: 'points',
        points: [
            [0, 1, 0],
            [1, 3, 1],
            [2, 1, 2],
            [-1, 0, 1],
            [3, 0, 1],
            [1.5, 0, 0],
        ],
    };
    const elevation = {
        kind: 'map',
        origin: [0, 0],
        size: [2, 2],
        rows: [
            [0, 1, 6],
            [4, 9, 10],
        ],
    };
    const mapped = items(source, { elevation });
    assert.deepEqual(
        mapped.map((n) => n.position[1]),
        [1, 8, 11, 2, 8, 3.5]
    );
    const exact = { kind: 'box', min: [0, 0], max: [2, 2] };
    assert.equal(items(source, { select: [exact] }).length, 4);
    const jittered = items(source, { elevation, variation: { jitter: [0.5, 0, 0.5] } });
    const resampled = items(
        {
            ...source,
            points: jittered.map(({ position: [x, , z] }, i) => [x, source.points[i][1], z]),
        },
        { elevation }
    );
    assert.deepEqual(jittered, resampled);
    mapped[0].position[0] = 99;
    assert.equal(source.points[0][0], 0);
});

test('noise has spatial continuity across both sides of negative coordinates', () => {
    const source = {
        kind: 'points',
        points: [
            [-1 - 1e-8, 0, 2],
            [-1, 0, 2],
            [-1 + 1e-8, 0, 2],
            [-1, 7, 2],
        ],
    };
    const elevation = { kind: 'noise', amplitude: 4, frequency: 1, octaves: 6 };
    const heights = items(source, { elevation }).map((n) => n.position[1]);
    near([heights[0], heights[1], heights[2], heights[3] - 7], Array(4).fill(heights[1]), 1e-9);
    assert.ok(Math.abs(heights[1]) <= 4);
    assert.notEqual(heights[1], items(source, { elevation, seed: 200 })[1].position[1]);
});

test('all references checked, including unused prototypes and empty selections', () => {
    const library = {
        models: { tower: { nodes: {} } },
        meshes: { box: {} },
        materials: { stone: {} },
    };
    const field = recipe(grid, {
        select: [{ kind: 'chance', density: 0 }],
        prototypes: [...one, { mesh: 'box', material: 'stone', weight: 0 }],
    });
    validateField(field, library);
    assert.deepEqual(generateField(field), {
        nodes: {},
        diagnostics: { candidates: 30, selected: 0, omitted: 30, counts: [0, 0] },
    });
    for (const resource of Object.keys(library)) {
        assert.throws(() => validateField(field, { ...library, [resource]: {} }), /missing/);
    }
    for (const prefix of ['', null, 'constructor', '0', 'x@', 'a/b', 'a'.repeat(60)]) {
        assert.throws(() => generateField(field, prefix));
    }
    const nodes = generateField(recipe({ ...grid, count: [2048, 1] }), 'a'.repeat(59)).nodes;
    assert.equal(Object.keys(nodes).at(-1).length, 63);
});

test('reject malformed sites, excess work and invalid generated transforms', () => {
    const path = { kind: 'path', count: 3, points };
    for (const source of [
        null,
        {},
        { ...grid, extra: 1 },
        { ...grid, spacing: [1, 0] },
        { ...grid, count: [3.5, 2] },
        { ...grid, count: [1, 0] },
        { ...grid, count: [65, 32] },
        { ...grid, origin: [9999, 1, 1] },
        { kind: 'points', points: [] },
        { kind: 'points', points: [[0, 1]] },
        { kind: 'points', points: Array(2049).fill([0, 0, 0]) },
        { ...path, count: 0 },
        { ...path, count: 2049 },
        { ...path, closed: true, points: points.slice(0, 2) },
        { ...path, align: 'yes' },
        { ...path, closed: true, points: [...points, points[0]] },
        {
            ...path,
            points: [
                [1, 0, 0],
                [1, 0, 0],
            ],
        },
        {
            ...path,
            points: [
                [1, 0, 0],
                [NaN, 0, 1],
            ],
        },
    ])
        assert.throws(() => validateField(recipe(source)), /Invalid simulation/);
    const map = {
        kind: 'map',
        origin: [0, 0],
        size: [1, 1],
        rows: [
            [1, 2],
            [3, 4],
        ],
    };
    for (const options of [
        { unknown: 1 },
        { seed: 1.1 },
        { prototypes: [] },
        { prototypes: Array(33).fill(one[0]) },
        { prototypes: [null] },
        { prototypes: [{ model: '__proto__' }] },
        { prototypes: [{ mesh: 'box' }] },
        { prototypes: [{ model: 'a', mesh: 'box' }] },
        { prototypes: [{ model: 'x', weight: 0 }] },
        { prototypes: [{ model: 'x', weight: -1 }] },
        { prototypes: [{ model: 'x', scale: [2, 1, 1] }], variation: { scale: [1, 600] } },
        { variation: { yaw: -1 } },
        { variation: { scale: [2, 1] } },
        { variation: { jitter: [0, -1, 0] } },
        { variation: { jitter: [9999, 0, 0] } },
        { select: Array(17).fill(tile) },
        { select: [{ ...tile, rows: ['##', '.'] }] },
        { select: [{ ...tile, rows: ['x'] }] },
        { select: [{ ...tile, rows: ['#'.repeat(65)] }] },
        { select: [{ ...tile, exclude: 1 }] },
        { select: [{ kind: 'box', min: [1, 0], max: [0, 0] }] },
        { select: [{ kind: 'disk', center: [0, 0], radius: -1 }] },
        { select: [{ kind: 'chance', density: 2 }] },
        { select: [{ kind: 'expression', code: 'return true' }] },
        {
            elevation: {
                ...map,
                rows: [
                    [0, 1],
                    [2, 3, 4],
                ],
            },
        },
        { elevation: { ...map, size: [0, 1] } },
        {
            elevation: {
                ...map,
                rows: [
                    [0, 1],
                    [2, Infinity],
                ],
            },
        },
        { elevation: { ...map, rows: Array(65).fill([0, 0]) } },
        { elevation: { kind: 'noise', frequency: 0, amplitude: 2 } },
        { elevation: { kind: 'noise', frequency: 2, amplitude: 10000 } },
        { elevation: { kind: 'noise', frequency: 2, amplitude: 0.1, octaves: 9 } },
    ])
        assert.throws(() => generateField(recipe(grid, options)), /Invalid simulation/);
    assert.throws(() => generateField(recipe(path, { select: [tile] })), /requires a grid/);
});
