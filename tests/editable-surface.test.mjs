import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMesh, estimateMesh, inspectMesh, pickMesh } from '../src/geometry/index.ts';

const plane = { kind: 'plane', size: [2, 2] };
const tetra = {
    kind: 'mesh',
    positions: [1, 1, 1, 1, -1, -1, -1, 1, -1, -1, -1, 1],
    indices: [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2],
};
const round = { kind: 'loop', levels: 1 };
const shell = { kind: 'solidify', thickness: 0.25 };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≠ ' + b);
const point = (mesh, index) => mesh.positions.slice(index * 3, index * 3 + 3);
function check(recipe) {
    const limit = estimateMesh(recipe),
        result = buildMesh(recipe),
        m = inspectMesh(result);
    for (const key of ['vertices', 'triangles', 'bytes']) assert.ok(m[key] <= limit[key]);
    assert.equal(m.degenerateTriangles, 0);
    assert.equal(m.inconsistentEdges, 0);
    assert.equal(m.nonManifoldVertices, 0);
    assert.equal(m.nonManifoldEdges, 0);
    return result;
}

test('Loop even and odd rules on all four faces of a tetrahedron', () => {
    const result = check({ ...tetra, modifiers: [round] });
    const m = inspectMesh(result);
    assert.ok(m.closed && m.signedVolume > 0);
    assert.equal(m.vertices, 10);
    assert.equal(m.triangles, 16);
    assert.equal(m.eulerCharacteristic, 2);
    // Valence three has beta 3/16. The first edge neighbors are the two opposite vertices.
    assert.deepEqual(point(result, 0), [0.25, 0.25, 0.25]);
    assert.deepEqual(point(result, 4), [0.5, 0, 0]);
    assert.deepEqual(point(result, 5), [0, 0, -0.5]);
    assert.deepEqual(point(result, 6), [0, 0.5, 0]);
    assert.deepEqual(tetra.positions.slice(0, 3), [1, 1, 1]);
});

test('Loop uses its valence-dependent cosine weight, cubic boundary and interior stencils', () => {
    const n = 5,
        ring = Array.from({ length: n }, (_, i) => [
            Math.cos((2 * Math.PI * i) / n),
            Math.sin((2 * Math.PI * i) / n),
            0,
        ]);
    const recipe = {
        kind: 'mesh',
        positions: [0, 0, 1, ...ring.flat()],
        indices: ring.flatMap((_, i) => [0, i + 1, ((i + 1) % n) + 1]),
        modifiers: [round],
    };
    const cone = check(recipe);
    close(point(cone, 0)[2], 3 / 8 + (3 / 8 + Math.cos((2 * Math.PI) / n) / 4) ** 2);
    close(point(cone, 1)[0], 0.75 + 0.25 * Math.cos((2 * Math.PI) / n));
    const grid = check({ ...plane, modifiers: [round] });
    assert.deepEqual(point(grid, 0), [-0.75, 0, 0.75]);
    assert.deepEqual(point(grid, 4), [0, 0, 1]);
    assert.deepEqual(grid.uvs.slice(8, 10), [0.5, 0]);
    assert.equal(inspectMesh(grid).boundaryEdges, 8);
});

test('Loop smooths split cube normals across islands while linear subdivision keeps flat planes', () => {
    const cube = { kind: 'box', size: [2, 2, 2] };
    const linear = buildMesh({ ...cube, modifiers: [{ kind: 'subdivide', levels: 2 }] });
    assert.deepEqual(inspectMesh(linear).size, [2, 2, 2]);
    const smoothed = check({ ...cube, modifiers: [{ ...round, levels: 2 }] });
    const m = inspectMesh(smoothed);
    assert.ok(m.closed);
    assert.ok(m.size.every((n) => n < 2));
    assert.equal(m.weldedVertices, 98);
    assert.equal(m.vertices, 150);
    assert.deepEqual(smoothed.uvs, linear.uvs);
    const normals = new Map();
    for (let i = 0; i < m.vertices; i++) {
        const key = point(smoothed, i).join(','),
            normal = smoothed.normals.slice(i * 3, i * 3 + 3);
        if (normals.has(key)) assert.deepEqual(normal, normals.get(key));
        normals.set(key, normal);
    }
});

test('solidify seals a plane at exact signed layer offsets with sharp walls and reversed inside faces', () => {
    for (const offset of [-1, 0, 1]) {
        const mesh = check({ ...plane, modifiers: [{ ...shell, offset }] });
        const r = inspectMesh(mesh);
        assert.ok(r.closed);
        assert.equal(r.weldedVertices, 8);
        assert.equal(r.eulerCharacteristic, 2);
        close(r.signedVolume, 1);
        close(r.area, 10);
        close(r.min[1], (offset - 1) * 0.125);
        close(r.max[1], (offset + 1) * 0.125);
        for (const [origin, direction, expected] of [
            [
                [0, 2, 0],
                [0, -1, 0],
                [0, 1, 0],
            ],
            [
                [0, -2, 0],
                [0, 1, 0],
                [0, -1, 0],
            ],
            [
                [2, offset * 0.125, 0],
                [-1, 0, 0],
                [1, 0, 0],
            ],
        ]) {
            const hit = pickMesh(mesh, origin, direction);
            assert.deepEqual(hit.normal, expected);
            assert.deepEqual(hit.faceNormal, expected);
            assert.ok(hit.frontFacing);
        }
        assert.ok(mesh.uvs.every((u) => u >= 0 && u <= 1));
    }
});

test('solidify closes one or two contours without capping the mouth, including curved profiles and tubes', () => {
    const profiles = [
        {
            kind: 'lathe',
            profile: [
                [0, -1],
                [0.7, -0.9],
                [1, -0.1],
                [1.2, 0.7],
            ],
            capped: false,
        },
        {
            kind: 'lathe',
            profile: [
                [0.6, -1],
                [1, -0.7],
                [0.81, 0.4],
                [0.63, 1],
            ],
            capped: false,
        },
        {
            kind: 'loft',
            sections: [
                [-2, 0.3, 0.25],
                [0, 0.66, 1],
                [2, 1, 0.75],
            ],
            steps: 4,
            capped: false,
        },
        {
            kind: 'tube',
            path: [
                [0, 0, 0],
                [1, 0.3, 0],
                [2, 1, 0.5],
            ],
            radius: 0.2,
            steps: 6,
            capped: false,
        },
    ];
    for (const [i, profile] of profiles.entries()) {
        const recipe = { ...profile, modifiers: [{ ...shell, thickness: 0.025, offset: -1 }] };
        const m = inspectMesh(check(recipe));
        assert.equal(m.closed, true);
        assert.equal(m.components, 1);
        assert.ok(m.signedVolume > 0);
        assert.equal(m.eulerCharacteristic, i === 0 ? 2 : 0);
    }
    const pipe = check({ ...profiles[1], modifiers: [shell] });
    assert.equal(pickMesh(pipe, [0, 3, 0], [0, -1, 0]), null);
});

test('Loop and solidify compose with asymmetric UV cuts and stay within the preflight bounds', () => {
    const recipe = { ...plane, segments: 3, rings: 5, modifiers: [round, shell, round] };
    const before = structuredClone(recipe);
    const result = check(recipe);
    assert.deepEqual(buildMesh(recipe), result);
    assert.deepEqual(recipe, before);
    assert.ok(inspectMesh(result).closed);
    const large = estimateMesh({ ...plane, segments: 128, modifiers: [shell] });
    assert.equal(large.vertices, 2 * 129 ** 2 + 4 * (128 * 4));
    assert.equal(large.triangles, 4 * 128 ** 2 + 2 * (128 * 4));
});

test('invalid sheets, winding, vertex fans and excessive refinement fail safely', () => {
    const bow = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0],
        indices: [0, 1, 2, 0, 3, 4],
    };
    assert.throws(() => buildMesh({ ...bow, modifiers: [round] }), /vertex/i);
    assert.throws(() => buildMesh({ ...tetra, modifiers: [shell] }), /boundary/i);
    assert.throws(
        () =>
            buildMesh({
                ...tetra,
                indices: [0, 2, 1, ...tetra.indices.slice(3)],
                modifiers: [round],
            }),
        /winding/i
    );
    assert.throws(
        () => buildMesh({ ...tetra, indices: [...tetra.indices, 0, 1, 2], modifiers: [round] }),
        /manifold/i
    );
    assert.throws(
        () =>
            buildMesh({
                kind: 'lathe',
                profile: [
                    [1, 0],
                    [1, 1],
                ],
                capped: false,
                modifiers: [{ ...shell, thickness: 3 }],
            }),
        /invert/i
    );
    for (const recipe of [
        { ...plane, modifiers: [shell, shell] },
        { ...plane, modifiers: [{ ...shell, thickness: 0 }] },
        { ...plane, modifiers: [{ ...shell, offset: 1.2 }] },
        { ...plane, modifiers: [{ ...round, levels: 5 }] },
        { ...plane, segments: 192, modifiers: [round] },
        { ...plane, segments: 192, modifiers: [shell] },
        { kind: 'sphere', radius: 1, modifiers: [shell] },
    ])
        assert.throws(() => estimateMesh(recipe), RangeError);
});
