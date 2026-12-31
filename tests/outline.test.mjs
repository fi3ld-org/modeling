import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMesh, estimateMesh, inspectMesh } from '../src/geometry/index.ts';
import { planOutline } from '../src/geometry/outline.ts';
import { verifyAtlasCharts } from '../src/geometry/atlasCharts.ts';
import { dot, position, renderedNormal } from '../src/geometry/math.ts';
import { finish } from '../src/geometry/surface.ts';

function rectangle(x, y, w, h) {
    return [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
    ];
}
function circle(x, y, r) {
    const k = (4 / 3) * (Math.sqrt(2) - 1) * r;
    return [
        [x + r, y],
        [x + r, y + k, x + k, y + r, x, y + r],
        [x - k, y + r, x - r, y + k, x - r, y],
        [x - r, y - k, x - k, y - r, x, y - r],
        [x + k, y - r, x + r, y - k, x + r, y],
    ];
}
function outline(outer, holes = [], steps = 6) {
    return { kind: 'outline', depth: 1, steps, islands: [{ outer, holes }] };
}

function near(a, b, tolerance = 1e-6) {
    assert.ok(Math.abs(a - b) < tolerance, a + ' differs from ' + b);
}

function check(recipe) {
    const snapshot = structuredClone(recipe);
    const plan = planOutline(recipe);
    const mesh = buildMesh(recipe);
    assert.deepEqual(recipe, snapshot);
    assert.deepEqual(mesh, finish(plan.create()));
    const report = inspectMesh(mesh);
    assert.ok(report.closed && report.signedVolume > 0);
    const holes = recipe.islands.reduce((n, island) => n + (island.holes?.length ?? 0), 0);
    assert.equal(report.components, recipe.islands.length);
    assert.equal(report.eulerCharacteristic, 2 * (report.components - holes));
    assert.equal(report.bytes, estimateMesh(recipe).bytes);
    near(report.min[2], -recipe.depth / 2);
    near(report.max[2], recipe.depth / 2);
    const { indices, uvs, positions, normals } = mesh;
    const cornerUV = [],
        edges = new Set();
    for (let i = 0; i < indices.length; i += 3) {
        const face = renderedNormal(positions, indices, i);
        for (let j = 0; j < 3; j++) {
            const id = indices[i + j],
                next = indices[i + ((j + 1) % 3)];
            const n = position(normals, id);
            near(Math.hypot(...n), 1, 1e-12);
            assert.ok(dot(face, n) > 0);
            edges.add(65536 * Math.min(id, next) + Math.max(id, next));
            cornerUV.push(uvs[2 * id], uvs[2 * id + 1]);
        }
        const [u, v, x, y, a, b] = cornerUV.slice(-6);
        assert.ok((x - u) * (b - v) > (y - v) * (a - u));
    }
    assert.equal(edges.size, plan.renderEdges);
    assert.ok(uvs.every((u) => u >= 0 && u <= 1));
    verifyAtlasCharts(cornerUV, [{ faces: Array.from({ length: report.triangles }, (_, i) => i) }]);
    return { mesh, report };
}

function sideNormals(mesh, x, y, z = 0.5) {
    const result = [];
    for (let i = 0; i < mesh.positions.length; i += 3)
        if (
            mesh.positions[i] === x &&
            mesh.positions[i + 1] === y &&
            mesh.positions[i + 2] === z &&
            mesh.normals[i + 2] === 0
        )
            result.push(mesh.normals.slice(i, i + 2));
    return result;
}

test('extrude multiple islands and counters, including an island inside a hole, in either winding', () => {
    for (const reverse of [false, true]) {
        const orient = (p) => (reverse ? p.toReversed() : p);
        const recipe = {
            kind: 'outline',
            depth: 0.5,
            islands: [
                { outer: orient(rectangle(0, 0, 10, 10)), holes: [orient(rectangle(1, 1, 7, 7))] },
                { outer: orient(rectangle(2, 2, 2, 2)) },
                {
                    outer: orient([
                        [11, 0],
                        [14, 0],
                        [14, 1],
                        [12, 1],
                        [12, 2],
                        [11, 2],
                    ]),
                },
            ],
        };
        const { report } = check(recipe);
        near(report.signedVolume, 0.5 * (100 - 49 + 4 + 4));
    }
});

test('restore collinear vertices and bridges across aligned holes without T junctions', () => {
    const outer = [
        [0, 0],
        [0.5, 0],
        [20, 0],
        [20, 10],
        [0, 10],
        [0, 0],
    ];
    const holes = Array.from({ length: 3 }, (_, i) => rectangle(i * 3 + 1, 1, 2, 7));
    const { report } = check(outline(outer, holes));
    assert.equal(report.weldedVertices, 34);
    near(report.signedVolume, 158);
    const slots = Array.from({ length: 255 }, (_, i) => rectangle(i * 3 + 0.25, 0.25, 2, 2));
    const crowded = inspectMesh(buildMesh(outline(rectangle(0, 0, 765, 3), slots)));
    assert.ok(crowded.closed);
    near(crowded.signedVolume, 1275);
    assert.equal(crowded.eulerCharacteristic, 2 - 2 * 255);
});

test('slanted H sections retain the profile without slivers along parallel stems', () => {
    const beam = [
        [0, 0],
        [0.1, 0],
        [0.1, 0.4],
        [0.9, 0.4],
        [0.9, 0],
        [1, 0],
        [1, 1],
        [0.9, 1],
        [0.9, 0.6],
        [0.1, 0.6],
        [0.1, 1],
        [0, 1],
    ];
    for (const [slant, width] of [
        [-1, 0.25],
        [0.22, 1],
        [-0.27, 0.1],
    ]) {
        const { mesh, report } = check(outline(beam.map(([x, y]) => [x * width + slant * y, y])));
        near(report.signedVolume, 0.36 * width);
        for (let i = 0; i < mesh.indices.length; i += 3) {
            const [, , area2] = renderedNormal(mesh.positions, mesh.indices, i);
            if (area2 !== 0) assert.ok(Math.abs(area2) > 0.01 * width);
        }
    }
});

test('quadratic tangents join straight sides smoothly while corners and caps stay sharp', () => {
    const recipe = outline([
        [0, 0],
        [2, 0],
        [3, 0, 3, 1],
        [3, 2],
        [0, 2],
    ]);
    delete recipe.steps;
    const { mesh } = check(recipe);
    assert.deepEqual(sideNormals(mesh, 2, 0), [[0, -1]]);
    assert.deepEqual(sideNormals(mesh, 3, 1), [[1, 0]]);
    const [normal] = sideNormals(mesh, 2.75, 0.25);
    near(normal[0], Math.SQRT1_2);
    near(normal[1], -Math.SQRT1_2);
    assert.equal(sideNormals(mesh, 3, 2).length, 2);
    assert.deepEqual(mesh, buildMesh({ ...recipe, steps: 6 }));
});

test('cubic loops close at their original seam and orient normals into the aperture', () => {
    const source = outline(circle(0, 0, 2), [circle(0, 0, 1)]);
    const { mesh, report } = check(source);
    assert.equal(report.weldedVertices, 96);
    for (const [x, sign] of [
        [2, 1],
        [1, -1],
    ]) {
        const normals = sideNormals(mesh, x, 0);
        assert.equal(normals.length, 2);
        for (const n of normals) {
            near(n[0], sign);
            near(n[1], 0);
        }
    }
    const coarse = inspectMesh(buildMesh({ ...source, steps: 1 }));
    const fine = inspectMesh(buildMesh({ ...source, steps: 32 }));
    const error = (m) => Math.abs(m.signedVolume - 3 * Math.PI);
    assert.ok(error(fine) < 0.01 && error(fine) < error(report) && error(report) < error(coarse));
    check(
        outline([
            [0, 0],
            [1, 1, -1, 1, 0, 0],
        ])
    );
});

test('preflight captures an independent shape and predicts indexed refinement exactly', () => {
    const recipe = outline(circle(0, 0, 2), [rectangle(-1, -1, 2, 2)]);
    const plan = planOutline(recipe);
    const expected = buildMesh(recipe);
    const refined = { ...recipe, modifiers: [{ kind: 'subdivide', levels: 2 }] };
    const report = inspectMesh(buildMesh(refined));
    assert.ok(report.closed);
    assert.equal(report.bytes, estimateMesh(refined).bytes);
    recipe.depth = 7;
    recipe.islands[0].outer[0][0] = 200;
    assert.deepEqual(finish(plan.create()), expected);
});

test('handle the full budget of 128 islands, 256 loops and 4096 curve samples together', () => {
    const islands = Array.from({ length: 128 }, (_, i) => ({
        outer: circle(3 * i, 0, 1),
        holes: [circle(3 * i, 0, 0.7)],
    }));
    const recipe = { kind: 'outline', islands, depth: 0.1, steps: 4 };
    const estimate = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    assert.equal(mesh.positions.length / 3, estimate.vertices);
    assert.equal(mesh.indices.length / 3, 16384);
    assert.throws(() => estimateMesh({ ...recipe, steps: 5 }), /4096/);
    assert.throws(() => estimateMesh({ ...recipe, islands: [...islands, islands[0]] }), RangeError);
    const extra = structuredClone(islands);
    extra[127].holes.push(rectangle(0, 0, 1, 1));
    assert.throws(() => estimateMesh({ ...recipe, islands: extra }), /256/);
});

test('reject crossings, pinches, containment errors, overlapping islands and touching loops', () => {
    const plate = rectangle(0, 0, 10, 10),
        slot = rectangle(1, 1, 3, 3);
    const island = (outer) => ({
        kind: 'outline',
        islands: [{ outer: plate }, { outer }],
        depth: 1,
    });
    for (const recipe of [
        outline([
            [0, 0],
            [2, 2],
            [0, 2],
            [2, 0],
        ]),
        outline([
            [0, 0],
            [4, 0],
            [4, 4],
            [2, 0],
            [0, 4],
        ]),
        outline([
            [0, 0],
            [2, 0],
            [1, 0],
            [1, 1],
            [0, 1],
        ]),
        outline(plate, [slot, rectangle(2, 2, 1, 1)]),
        outline(plate, [rectangle(12, 1, 1, 1)]),
        outline(plate, [rectangle(0, 0, 1, 1)]),
        outline(plate, [rectangle(8, 9, 2, 2)]),
        outline(plate, [slot, rectangle(4, 4, 1, 1)]),
        island(slot),
        island(rectangle(8, 8, 4, 4)),
    ])
        assert.throws(() => estimateMesh(recipe), RangeError);
});

test('a coarse curve cannot hide a true tangent contact or a crossing between samples', () => {
    const source = (h) =>
        outline(
            [
                [0, 0],
                [1, h, 2, 0],
                [2, 2],
                [0, 2],
            ],
            [],
            1
        );
    check(source(3.8));
    for (const h of [4, 5]) assert.throws(() => estimateMesh(source(h)), /Bézier/);
});

test('reject malformed controls and precision loss before returning a compromised mesh', () => {
    const shape = outline(rectangle(0, 0, 1, 1));
    for (const recipe of [
        { ...shape, depth: 0 },
        { ...shape, steps: 33 },
        { ...shape, steps: null },
        { ...shape, steps: 1.5 },
        { ...shape, islands: [] },
        { ...shape, islands: [{ outer: rectangle(0, 0, 1, 1), unknown: 1 }] },
        outline([
            [0, 0, 0, 1],
            [1, 0],
            [1, 1],
        ]),
        outline([
            [0, 0],
            [1, 0, 2],
            [1, 1],
        ]),
        outline([
            [0, 0],
            [1, 0],
            [Infinity, 1],
        ]),
        outline([
            [0, 0],
            [1, 0],
            [1 + 1e-9, 0],
            [0, 1],
        ]),
        outline([
            [0, 0],
            [1, 0],
            [1, 0],
            [1, 1],
        ]),
        outline([
            [0, 0],
            [1, 0],
            [0, 0],
        ]),
    ])
        assert.throws(() => estimateMesh(recipe), RangeError);
});
