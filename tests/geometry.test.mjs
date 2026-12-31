import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh } from '../src/geometry/index.ts';

function near(actual, expected, tolerance = 1e-6) {
    assert.ok(
        Math.abs(actual - expected) < tolerance,
        actual + ' should be within ' + tolerance + ' of ' + expected
    );
}

function check(recipe, { closed = true, euler = 2 } = {}) {
    const budget = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    const info = inspectMesh(mesh);
    assert.ok(info.vertices <= budget.vertices && info.bytes <= budget.bytes);
    assert.equal(info.triangles, budget.triangles);
    if (!recipe.modifiers?.some((m) => m.kind === 'subdivide'))
        assert.equal(info.bytes, budget.bytes);
    assert.equal(info.closed, closed);
    assert.equal(info.nonManifoldVertices, 0);
    assert.equal(info.inconsistentEdges, 0);
    assert.equal(info.components, 1);
    assert.equal(info.eulerCharacteristic, euler);
    assert.equal(info.degenerateTriangles, 0);
    assert.ok(!closed || info.signedVolume > 0);
    for (let i = 0; i < mesh.normals.length; i += 3)
        near(Math.hypot(...mesh.normals.slice(i, i + 3)), 1);
    return { mesh, info };
}

test('hard normals, welded topology, orientation and dimensions agree on a box', () => {
    const { mesh, info } = check({ kind: 'box', size: [2, 3, 4] });
    assert.deepEqual(info.size, [2, 3, 4]);
    assert.deepEqual(info.center, [0, 0, 0]);
    assert.equal(info.area, 52);
    assert.equal(info.vertices, 24);
    assert.equal(info.weldedVertices, 8);
    near(info.signedVolume, 24);
    assert.ok(mesh.normals.every((v) => Number.isInteger(v)));
});

test('rounded box preserves face extent, smooth seams and flat centers', () => {
    const { mesh, info } = check({ kind: 'box', size: [2, 3, 4], bevel: 0.25, segments: 4 });
    assert.deepEqual(info.size, [2, 3, 4]);
    assert.ok(info.signedVolume < 24 && info.signedVolume > 23);
    for (let i = 0; i < mesh.positions.length; i += 3) {
        const [x, y, z] = mesh.positions.slice(i, i + 3);
        if (x === 1 && Math.abs(y) <= 1.25 && Math.abs(z) <= 1.75) {
            assert.deepEqual(mesh.normals.slice(i, i + 3), [1, 0, 0]);
        }
    }
});

test('revolutions preserve poles, normals, cap boundaries and genus', () => {
    const { mesh, info } = check({ kind: 'sphere', radius: 2, segments: 64 });
    near(info.signedVolume, (4 / 3) * Math.PI * 8, 0.15);
    mesh.normals.forEach((v, i) => near(v, mesh.positions[i] / 2));
    near(check({ kind: 'cylinder', radius: 1, height: 3, segments: 4 }).info.signedVolume, 6);
    near(
        check({ kind: 'cylinder', radius: 1, topRadius: 0, height: 3, segments: 4 }).info
            .signedVolume,
        2
    );
    check({ kind: 'torus', radius: 2, tube: 0.4 }, { euler: 0 });
    check({
        kind: 'lathe',
        profile: [
            [0, -1],
            [1, 0],
            [0.5, 1],
        ],
    });
    const result = check(
        {
            kind: 'lathe',
            profile: [
                [1, -1],
                [0.5, 1],
            ],
            capped: false,
            segments: 12,
        },
        { closed: false, euler: 0 }
    );
    assert.equal(result.info.boundaryEdges, 24);
});

test('plane faces up and keeps independent subdivision counts', () => {
    const { mesh, info } = check(
        { kind: 'plane', size: [5, 6], segments: 10, rings: 3 },
        { closed: false, euler: 1 }
    );
    assert.equal(info.area, 30);
    assert.equal(info.boundaryEdges, 26);
    assert.ok(mesh.normals.every((v, i) => v === Number(i % 3 === 1)));
});

test('loft interpolates controls exactly and never overshoots radial extrema', () => {
    const { mesh } = check({
        kind: 'loft',
        segments: 8,
        steps: 6,
        sections: [
            [-2, 0, 0],
            [-1, 1.5, 1, 0.5, -0.5],
            [1, 1, 1.5],
            [2, 0, 0],
        ],
    });
    for (let i = 0; i < mesh.positions.length; i += 3) {
        const [x, y, z] = mesh.positions.slice(i, i + 3);
        assert.ok(x >= -1.5 && x <= 2 && y >= -2 && y <= 1.5);
        if (z === -1) near(((x - 0.5) / 1.5) ** 2 + (y + 0.5) ** 2, 1);
    }
    check({
        kind: 'loft',
        sections: [
            [0, 1, 2],
            [5, 1, 2],
        ],
    });
});

test('tube transports frames through bends and closes a nonplanar path without a seam', () => {
    const path = [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 1],
        [0, 2, -1],
    ];
    check({ kind: 'tube', path, radius: [0.1, 0.2, 0.3, 0.2], steps: 6 });
    const { mesh } = check(
        { kind: 'tube', path, radius: 0.1, closed: true, segments: 8, steps: 6 },
        { euler: 0 }
    );
    for (const a of [mesh.positions, mesh.normals]) assert.deepEqual(a.slice(0, 27), a.slice(-27));
    const { info } = check({
        kind: 'tube',
        path: [
            [0, 0, 0],
            [0, 0, 2],
        ],
        radius: 1,
        segments: 4,
    });
    near(info.signedVolume, 4);
});

test('concave extrusion handles either winding without altering the source polygon', () => {
    const polygon = [
        [0, 0],
        [2, 0],
        [2, 1],
        [1, 1],
        [1, 2],
        [0, 2],
    ];
    const cw = polygon.slice().reverse();
    const a = check({ kind: 'extrude', polygon, depth: 2 });
    const b = check({ kind: 'extrude', polygon: cw, depth: 2 });
    assert.deepEqual(a, b);
    near(a.info.signedVolume, 6);
    near(a.info.area, 22);
    assert.deepEqual(cw, polygon.slice().reverse());
});

test('stacked modifiers preserve shared positions and UV splits and are deterministic', () => {
    const recipe = {
        kind: 'box',
        size: [1, 3, 1],
        modifiers: [
            { kind: 'subdivide', levels: 3 },
            { kind: 'taper', factor: 0.5 },
            { kind: 'twist', angle: 0.6 },
            { kind: 'bend', towards: 'z', angle: 0.75 },
            { kind: 'mirror', axis: 'x' },
            { kind: 'displace', amplitude: 0.08, frequency: 1, seed: 123 },
        ],
    };
    const before = structuredClone(recipe);
    const { mesh, info } = check(recipe);
    assert.deepEqual(recipe, before);
    assert.equal(info.triangles, 12 * 4 ** 3);
    assert.deepEqual(mesh, buildMesh(recipe));
    recipe.modifiers.at(-1).seed = 42;
    assert.notDeepEqual(mesh.positions, buildMesh(recipe).positions);
});

test('taper fixes the lower plane and scales the upper plane around its center', () => {
    const { mesh } = check({
        kind: 'box',
        size: [2, 4, 2],
        modifiers: [{ kind: 'taper', factor: 0.25 }],
    });
    for (let i = 0; i < mesh.positions.length; i += 3) {
        const [x, y, z] = mesh.positions.slice(i, i + 3);
        assert.equal(Math.abs(x), y < 0 ? 1 : 0.25);
        assert.equal(Math.abs(x), Math.abs(z));
    }
});

test('raw triangles copy input, preserve UVs and reverse mirrored winding', () => {
    const recipe = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        indices: [0, 1, 2],
        uvs: [0, 0, 1, 0, 0, 1],
        modifiers: [{ kind: 'mirror', axis: 'x' }],
    };
    const before = structuredClone(recipe);
    const { mesh, info } = check(recipe, { closed: false, euler: 1 });
    assert.equal(info.area, 0.5);
    assert.equal(mesh.positions[3], -1);
    assert.equal(mesh.normals[2], 1);
    assert.deepEqual(mesh.uvs, before.uvs);
    assert.deepEqual(recipe, before);
});

test('inspection distinguishes flipped faces, non-manifold edges, bow ties, and degeneracy', () => {
    const raw = buildMesh({ kind: 'box', size: [1, 1, 1] });
    [raw.indices[0], raw.indices[1]] = [raw.indices[1], raw.indices[0]];
    const flipped = inspectMesh(raw);
    assert.equal(flipped.inconsistentEdges, 3);
    assert.equal(flipped.closed, false);
    raw.indices.push(...raw.indices.slice(0, 3));
    assert.equal(inspectMesh(raw).nonManifoldEdges, 3);
    raw.indices.push(0, 0, 0);
    assert.equal(inspectMesh(raw).degenerateTriangles, 1);

    const twin = buildMesh({ kind: 'box', size: [2, 2, 2] });
    const n = twin.positions.length / 3;
    twin.positions.push(...twin.positions.map((v) => v + 2));
    twin.normals.push(...twin.normals);
    twin.uvs.push(...twin.uvs);
    twin.indices.push(...twin.indices.map((i) => i + n));
    const pinch = inspectMesh(twin);
    assert.equal(pinch.nonManifoldVertices, 1);
    assert.equal(pinch.nonManifoldEdges, 0);
    assert.equal(pinch.closed, false);
});

test('preflight rejects malformed shapes, unsafe values and explosive estimates', () => {
    const box = { kind: 'box', size: [1, 1, 1] };
    for (const bad of [
        null,
        [],
        { kind: 'unknown' },
        { ...box, bad: true },
        { ...box, segments: 0.5 },
        { ...box, size: [1, NaN, 1] },
        { ...box, bevel: 0.5 },
        { ...box, modifiers: null },
        { ...box, modifiers: [null] },
        { ...box, modifiers: [{ kind: 'mirror', axis: 'a' }] },
        { ...box, modifiers: [{ kind: 'bend', axis: 'y', towards: 'y', angle: 1 }] },
        { ...box, modifiers: [{ kind: 'displace', frequency: 0, amplitude: 1 }] },
        {
            ...box,
            modifiers: [
                { kind: 'subdivide', levels: 4 },
                { kind: 'subdivide', levels: 4 },
            ],
        },
        { kind: 'sphere', radius: Infinity },
        { kind: 'torus', radius: 1, tube: 2 },
        {
            kind: 'tube',
            path: [
                [0, 0, 0],
                [1, 1, 1],
            ],
            radius: [1],
        },
        {
            kind: 'tube',
            path: [
                [1, 1, 1],
                [1, 1, 1],
            ],
            radius: 1,
        },
        {
            kind: 'lathe',
            profile: [
                [0, 0],
                [0, 1],
            ],
        },
        {
            kind: 'lathe',
            profile: [
                [1, 0],
                [0, 1],
                [1, 2],
            ],
        },
        {
            kind: 'loft',
            sections: [
                [1, 1, 1],
                [0, 1, 1],
            ],
        },
        {
            kind: 'loft',
            sections: [
                [0, 0, 0],
                [1, 0, 0],
            ],
            steps: 2,
        },
        {
            kind: 'loft',
            sections: Array.from({ length: 256 }, (_, i) => [i, 1, 1]),
            steps: 32,
            segments: 256,
        },
        {
            kind: 'extrude',
            polygon: [
                [0, 0],
                [1, 1],
                [0, 1],
                [1, 0],
            ],
            depth: 1,
        },
        { kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 3] },
        { kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 1.5] },
        { kind: 'plane', size: [1, 1], segments: 256, rings: 256 },
    ]) {
        assert.throws(() => estimateMesh(bad), RangeError);
        assert.throws(() => buildMesh(bad), RangeError);
    }
});

test('rejects unusable geometry at render precision, folds, and reverse tangents', () => {
    for (const bad of [
        { kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 2, 0, 0], indices: [0, 1, 2] },
        { kind: 'mesh', positions: [9999, 0, 0, 9999.00001, 0, 0, 9999, 1, 0], indices: [0, 1, 2] },
        { kind: 'box', size: [2, 1, 1], modifiers: [{ kind: 'bend', angle: Math.PI }] },
        {
            kind: 'tube',
            path: [
                [0, 0, 0],
                [1, 0, 0],
                [0, 0, 0],
            ],
            radius: 1,
        },
    ])
        assert.throws(() => buildMesh(bad), RangeError);
});
