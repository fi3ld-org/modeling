import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    estimateMesh,
    inspectMesh,
    inspectTopology,
    pickMesh,
} from '../src/geometry/index.ts';

const cube = { kind: 'box', size: [2, 2, 2] };
const plane = { kind: 'plane', size: [4, 4], segments: 4 };
function edit(shape, ...modifiers) {
    const recipe = { ...shape, modifiers };
    const original = structuredClone(recipe);
    const budget = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    assert.deepEqual(recipe, original);
    const report = inspectMesh(mesh);
    assert.ok(
        report.vertices <= budget.vertices &&
            report.triangles <= budget.triangles &&
            report.bytes <= budget.bytes
    );
    assert.equal(
        report.degenerateTriangles +
            report.nonManifoldVertices +
            report.nonManifoldEdges +
            report.inconsistentEdges,
        0
    );
    return mesh;
}
function transform(kind, ids, options) {
    return { kind: 'transformSelection', selection: { kind, ids }, ...options };
}
function vertex(mesh, id) {
    return inspectTopology(mesh, { kind: 'vertex', ids: [id] }).items[0];
}

test('transformSelection moves welded vertex copies and leaves sharp normals and source slots intact', () => {
    const source = buildMesh(cube);
    const mesh = edit(cube, transform('vertex', [0], { translation: [0, 0.5, 0] }));
    const point = vertex(mesh, 0);
    assert.deepEqual(point.position, [-1, 1.5, -1]);
    assert.deepEqual(mesh.uvs, source.uvs);
    assert.deepEqual(mesh.indices, source.indices);
    assert.equal(point.renderCount, 3);
    assert.equal(new Set(point.copies.map((c) => c.normal.join())).size, 3);
    for (const { id, normal } of point.copies) {
        assert.deepEqual(mesh.positions.slice(id * 3, id * 3 + 3), point.position);
        assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-8);
    }
    assert.equal(inspectMesh(mesh).closed, true);
    assert.deepEqual(vertex(mesh, 1), vertex(source, 1));
});

test('face centroids use unique welded points and edge and boundary transforms move entire sets once', () => {
    const options = { scale: [0.5, 1, 0.75], translation: [0, 0.5, 0] };
    const mesh = edit(cube, transform('face', [6, 7], options));
    assert.deepEqual(vertex(mesh, 0).position, [-0.5, 1.5, -0.75]);
    assert.deepEqual(vertex(mesh, 7).position, [0.5, 1.5, 0.75]);
    assert.deepEqual(mesh, edit(cube, transform('face', [7, 6], options)));
    assert.deepEqual(mesh, edit(cube, transform('edge', [4, 13, 6, 15], options)));
    const moved = edit(plane, transform('boundary', [0], { translation: [0, 0.25, 0] }));
    for (const p of inspectTopology(moved, { kind: 'vertex', limit: 32 }).items)
        assert.equal(p.position[1], p.boundary === null ? 0 : 0.25);
    assert.equal(inspectMesh(moved).boundaryEdges, 16);
});

test('pivot scaling precedes local Z, X, Y rotations, allowing complete faces to rotate beyond a right angle', () => {
    const mesh = edit(
        { kind: 'plane', size: [2, 2] },
        transform('face', [0, 1], {
            scale: [2, 1, 1],
            rotation: [Math.PI / 2, Math.PI / 2, Math.PI / 2],
            pivot: [0, 0, 0],
            translation: [1, 2, 3],
        })
    );
    assert.deepEqual(vertex(mesh, 0).position, [-1, 1, 3]);
    const inverted = edit(
        { kind: 'plane', size: [2, 2] },
        transform('face', [0, 1], { rotation: [Math.PI, 0, 0] })
    );
    assert.equal(inspectTopology(inverted).items[0].normal[1], -1);
    assert.throws(
        () => edit(plane, transform('vertex', [12], { translation: [2.5, 0, 0] })),
        /invert/
    );
    assert.throws(
        () => edit(plane, transform('vertex', [12], { translation: [1, 0, 0] })),
        /Collapsed|Degenerate/
    );
});

test('explicit extrusion raises exactly the requested connected faces of a larger coplanar grid', () => {
    const before = buildMesh(plane);
    const top = pickMesh(before, [-0.25, 2, 0.75], [0, -1, 0]);
    assert.equal(top.triangle, 10);
    const result = edit(plane, {
        kind: 'extrudeFaces',
        faces: [10, 11],
        distance: 0.75,
        inset: 0.1,
    });
    const report = inspectMesh(result);
    assert.equal(report.triangles, 32 + 16);
    assert.equal(report.weldedVertices, 25 + 8);
    assert.equal(report.boundaryEdges, 16);
    assert.equal(report.eulerCharacteristic, 1);
    assert.deepEqual(result.positions.slice(0, before.positions.length), before.positions);
    assert.deepEqual(result.indices.slice(0, 30), before.indices.slice(0, 30));
    assert.deepEqual(result.indices.slice(36, 96), before.indices.slice(36, 96));
    assert.equal(pickMesh(result, [-0.25, 2, 0.75], [0, -1, 0]).triangle, 10);
    assert.ok(Math.abs(pickMesh(result, [-0.25, 2, 0.75], [0, -1, 0]).point[1] - 0.75) < 1e-8);
    assert.equal(pickMesh(result, [0.25, 2, 0.75], [0, -1, 0]).point[1], 0);
    assert.throws(
        () => edit(plane, { kind: 'extrudeFaces', faces: [10, 30], distance: 0.2 }),
        /connected/
    );
    assert.throws(
        () => edit(cube, { kind: 'extrudeFaces', faces: [1, 6], distance: 0.2 }),
        /coplanar/
    );
    assert.throws(
        () => edit(plane, { kind: 'extrudeFaces', faces: [10, 11], distance: 0.2, inset: 1 }),
        RangeError
    );
});

test('edge refinement interpolates the two UV charts in opposite directions and keeps a sharp seam', () => {
    const source = buildMesh(cube);
    const mesh = edit(cube, { kind: 'splitEdges', edges: [4], ratio: 0.25 });
    const middle = vertex(mesh, 8);
    assert.deepEqual(middle.position, [-1, 1, 0.5]);
    assert.equal(middle.renderCount, 2);
    assert.equal(new Set(middle.copies.map((c) => c.normal.join())).size, 2);
    const faces = inspectTopology(source, { ids: [1, 6] }).items;
    for (const face of faces) {
        const { uvs, vertices } = face;
        const a = vertices.indexOf(2),
            b = vertices.indexOf(0);
        const uv = uvs[a].map((x, i) => x * 0.75 + uvs[b][i] * 0.25);
        assert.ok(middle.copies.some((copy) => copy.uv.every((v, i) => v === uv[i])));
    }
    assert.deepEqual(mesh.positions.slice(0, source.positions.length), source.positions);
    assert.deepEqual(mesh.indices.slice(6, 18), source.indices.slice(6, 18));
    assert.equal(mesh.indices.length, 14 * 3);
});

test('one, two or three cuts per triangle are conforming and selection order does not matter', () => {
    const src = buildMesh(cube);
    const { counts } = inspectTopology(src);
    const all = Array.from({ length: counts.edges }, (_, i) => i);
    for (const edges of [[0], [0, 1], [0, 2], [1, 2], [0, 1, 2], all]) {
        const mesh = edit(cube, { kind: 'splitEdges', edges, ratio: 0.3 });
        const r = inspectMesh(mesh);
        assert.equal(r.weldedVertices, 8 + edges.length);
        assert.equal(r.triangles, 12 + 2 * edges.length);
        assert.equal(r.closed, true);
        assert.ok(Math.abs(r.area - 24) < 1e-6);
        assert.ok(Math.abs(r.signedVolume - 8) < 1e-6);
        assert.deepEqual(
            mesh,
            edit(cube, { kind: 'splitEdges', edges: [...edges].reverse(), ratio: 0.3 })
        );
    }
    const cut = edit(plane, { kind: 'splitEdges', edges: [0, 1, 2] });
    assert.equal(inspectMesh(cut).boundaryEdges, 17);
    assert.equal(inspectMesh(cut).triangles, 37);
    const thick = edit(
        plane,
        { kind: 'splitEdges', edges: [0, 1, 2] },
        { kind: 'solidify', thickness: 0.1 }
    );
    assert.equal(inspectMesh(thick).closed, true);
});

test('a split that would turn a thin triangle inside out at float32 precision is rejected', () => {
    const step = 1 / 65536;
    const raw = {
        kind: 'mesh',
        positions: [128, 128, 0, 128 + step, 128 + 2 * step, 0, 128 + step, 128 + 3 * step, 0],
        indices: [0, 1, 2],
    };
    assert.throws(() => edit(raw, { kind: 'splitEdges', edges: [0] }), /invert face/);
    const unusedAlias = { ...raw, positions: [...raw.positions, 128, 128, 0] };
    assert.throws(
        () => edit(unusedAlias, { kind: 'projectUV', projection: 'planar' }),
        /Unused render vertex/
    );
});

test('indexed edits reject unknown fields, oversized selections and invalid element IDs', () => {
    for (const mod of [
        transform('edge', [1], {}),
        transform('face', [], { scale: [1, 2, 1] }),
        transform('vertex', [1, 1], { translation: [0, 0, 1] }),
        transform('face', [1], { scale: [1, 0, 1] }),
        transform('renderVertex', [0], { rotation: [0, 1, 0] }),
        transform('vertex', [0], { translation: [NaN, 0, 0] }),
        transform('vertex', [0], { rotation: [0, 0, 90] }),
        transform('face', [0], { scale: [1, 1, 1], other: true }),
        { kind: 'splitEdges', edges: [0], ratio: 0 },
        { kind: 'splitEdges', edges: [0], ratio: 1 },
        { kind: 'splitEdges', edges: Array.from({ length: 257 }, (_, i) => i) },
        { kind: 'extrudeFaces', faces: [0, 0], distance: 1 },
        { kind: 'extrudeFaces', faces: [0], distance: 0 },
    ])
        assert.throws(() => estimateMesh({ ...cube, modifiers: [mod] }), RangeError);
    assert.throws(
        () => edit(cube, transform('vertex', [8], { translation: [1, 0, 0] })),
        RangeError
    );
    assert.throws(() => edit(cube, { kind: 'splitEdges', edges: [18] }), RangeError);
});
