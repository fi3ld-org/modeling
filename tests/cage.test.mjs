import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    estimateMesh,
    inspectMesh,
    inspectTopology,
    pickMesh,
} from '../src/geometry/index.ts';

const cube = {
    kind: 'cage',
    levels: 1,
    positions: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
    quads: [0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 3, 7, 6, 2, 0, 4, 7, 3, 1, 2, 6, 5],
};
const grid = {
    kind: 'cage',
    levels: 1,
    positions: [
        -1, 0, 1, 0, 0, 1, 1, 0, 1, -1, 0, 0, 0, 1, 0, 1, 0, 0, -1, 0, -1, 0, 0, -1, 1, 0, -1,
    ],
    quads: [0, 1, 4, 3, 1, 2, 5, 4, 3, 4, 7, 6, 4, 5, 8, 7],
};

function checked(recipe) {
    const original = structuredClone(recipe);
    const budget = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    const r = inspectMesh(mesh);
    assert.deepEqual(recipe, original);
    assert.equal(r.vertices, budget.vertices);
    assert.equal(r.triangles, budget.triangles);
    assert.equal(r.bytes, budget.bytes);
    assert.equal(
        r.degenerateTriangles + r.inconsistentEdges + r.nonManifoldVertices + r.nonManifoldEdges,
        0
    );
    return mesh;
}
const point = (mesh, id) => mesh.positions.slice(id * 3, id * 3 + 3);
function near(value, expected) {
    assert.ok(Math.abs(value - expected) < 1e-6, value + ' vs ' + expected);
}

test('Catmull–Clark samples the face, edge and vertex masks on the original quadrilateral net', () => {
    const mesh = checked(grid);
    const r = inspectMesh(mesh);
    assert.equal(r.weldedVertices, 25);
    assert.equal(r.boundaryEdges, 16);
    assert.equal(r.eulerCharacteristic, 1);
    // F=.25, R=.5, P=1, n=4. The central result is invariant to triangulation.
    assert.deepEqual(point(mesh, 4), [0, 0.5625, 0]);
    assert.deepEqual(point(mesh, 0), [-0.875, 0, 0.875]);
    const ids = [9, 10, 21];
    const samples = inspectTopology(mesh, { kind: 'vertex', ids }).items.map((v) => v.position);
    assert.deepEqual(samples, [
        [-0.5, 0, 1],
        [0, 0.375, 0.5],
        [-0.5, 0.25, 0.5],
    ]);
    const rotated = grid.quads.map((_, i) => grid.quads[i % 4 === 3 ? i - 3 : i + 1]);
    const other = checked({ ...grid, quads: rotated });
    assert.deepEqual(
        other.positions.slice(0, grid.positions.length),
        mesh.positions.slice(0, grid.positions.length)
    );
    near(inspectMesh(other).area, r.area);
});

test('one hard edge leaves a dart, two form a cubic crease and three pin the vertex', () => {
    const dart = checked({ ...grid, creases: [[4, 1]] });
    assert.deepEqual(point(dart, 4), [0, 0.5625, 0]);
    // Both endpoints of an isolated interior crease still have one render slot at level zero.
    const single = checked({
        ...cube,
        levels: 0,
        creases: [[0, 1]],
        cornerUVs: Array(48).fill(0),
        modifiers: [{ kind: 'subdivide', levels: 1 }],
    });
    assert.equal(single.positions.length / 3, 26);
    const sharp = checked({
        ...grid,
        creases: [
            [1, 4],
            [4, 7],
        ],
    });
    assert.deepEqual(point(sharp, 4), [0, 0.75, 0]);
    assert.deepEqual(
        inspectTopology(sharp, { kind: 'vertex', ids: [10] }).items[0].position,
        [0, 0.5, 0.5]
    );
    const pinned = checked({
        ...grid,
        levels: 3,
        creases: [
            [1, 4],
            [4, 7],
            [4, 5],
        ],
    });
    assert.deepEqual(point(pinned, 4), [0, 1, 0]);
    assert.deepEqual(
        checked({
            ...grid,
            creases: [
                [7, 4],
                [4, 1],
            ],
        }),
        sharp
    );
    assert.deepEqual(
        point(
            checked({
                ...grid,
                levels: 2,
                creases: [
                    [4, 1],
                    [7, 4],
                ],
            }),
            4
        ),
        [0, 0.6875, 0]
    );
});

test('extraordinary cube corners follow the trivalent mask and all levels retain contiguous source picks', () => {
    const refined = checked(cube);
    for (const v of point(refined, 0)) near(v, -5 / 9);
    near(inspectMesh(refined).signedVolume, 10 / 3);
    const rays = [
        [
            [0.11, 0.07, -3],
            [0, 0, 1],
        ],
        [
            [0.11, 0.07, 3],
            [0, 0, -1],
        ],
        [
            [0.11, -3, 0.07],
            [0, 1, 0],
        ],
        [
            [0.11, 3, 0.07],
            [0, -1, 0],
        ],
        [
            [-3, 0.07, 0.11],
            [1, 0, 0],
        ],
        [
            [3, 0.07, 0.11],
            [-1, 0, 0],
        ],
    ];
    for (let levels = 0; levels <= 4; levels++) {
        const recipe = { ...cube, levels };
        const mesh = checked(recipe);
        const info = inspectMesh(mesh);
        assert.equal(info.weldedVertices, 6 * 4 ** levels + 2);
        assert.equal(info.triangles, 12 * 4 ** levels);
        assert.equal(info.eulerCharacteristic, 2);
        assert.equal(info.closed, true);
        assert.ok(info.signedVolume > 0);
        if (!levels) assert.deepEqual(mesh.positions.slice(0, 24), cube.positions);
        for (const [id, [origin, direction]] of rays.entries()) {
            const hit = pickMesh(mesh, origin, direction);
            assert.ok(hit.frontFacing);
            assert.equal(Math.floor(hit.triangle / (2 * 4 ** levels)), id);
        }
        assert.deepEqual(buildMesh(recipe), mesh);
    }
});

test('permanent creases on every cube edge preserve the full dimensions, sharp shading and exact volume', () => {
    const creases = [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
        [4, 5],
        [5, 6],
        [6, 7],
        [7, 4],
        [0, 4],
        [1, 5],
        [2, 6],
        [3, 7],
    ];
    for (let levels = 0; levels <= 3; levels++) {
        const mesh = checked({ ...cube, creases, levels });
        const r = inspectMesh(mesh);
        assert.equal(r.vertices, 6 * (2 ** levels + 1) ** 2);
        near(r.area, 24);
        near(r.signedVolume, 8);
        assert.deepEqual(mesh.positions.slice(0, 24), cube.positions);
        const first = inspectTopology(mesh, { kind: 'vertex', ids: [0] }).items[0];
        assert.equal(first.renderCount, 3);
        assert.equal(new Set(first.copies.map((c) => c.normal.join())).size, 3);
        for (const n of mesh.normals) assert.ok(n === 0 || Math.abs(n) === 1);
    }
});

test('the evaluated mesh feeds existing linear, Loop, sculpt, projection, transform and shell modifiers', () => {
    const folded = {
        ...grid,
        levels: 2,
        creases: [
            [1, 4],
            [4, 7],
        ],
    };
    for (const kind of ['loop', 'subdivide']) {
        const mesh = checked({ ...folded, modifiers: [{ kind, levels: 1 }] });
        assert.equal(inspectMesh(mesh).boundaryEdges, 64);
    }
    const recipe = {
        ...folded,
        modifiers: [
            {
                kind: 'transformSelection',
                selection: { kind: 'vertex', ids: [4] },
                translation: [0, 0.02, 0],
            },
            {
                kind: 'sculpt',
                strokes: [{ mode: 'inflate', center: [0, 0.7, 0], amount: 0.04, radius: 0.4 }],
            },
            { kind: 'solidify', thickness: 0.025 },
            { kind: 'projectUV', projection: 'box' },
        ],
    };
    const mesh = buildMesh(recipe),
        r = inspectMesh(mesh);
    assert.equal(r.closed, true);
    assert.ok(r.signedVolume > 0 && r.bytes <= estimateMesh(recipe).bytes);
});
