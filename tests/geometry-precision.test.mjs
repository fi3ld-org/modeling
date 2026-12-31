import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    estimateMesh,
    inspectTopology,
    prepareTopology,
} from '../src/geometry/index.ts';

test('linear refinement rejects a face inversion from quantizing a thin triangle at a large offset', () => {
    const step = 1 / 65536;
    const raw = {
        kind: 'mesh',
        positions: [0, 0, 0, step, 2 * step, 0, 2 * step, 6 * step, 0],
        indices: [0, 1, 2],
        modifiers: [{ kind: 'subdivide', levels: 1 }],
    };
    const near = buildMesh(raw);
    assert.ok(inspectTopology(near).items.every((f) => f.normal[2] === 1));
    const translated = raw.positions.map((p, i) => (i % 3 === 2 ? p : p + 128));
    assert.equal(buildMesh({ ...raw, positions: translated, modifiers: [] }).normals[2], 1);
    assert.throws(
        () => buildMesh({ ...raw, positions: translated }),
        /invert face 0 at render precision/
    );
});

test('grid preflight reserves each rectangular chart midpoint exactly once through multiple refinement passes', () => {
    const plane = { kind: 'plane', size: [3, 2], segments: 100 };
    const request = { ...plane, modifiers: [{ kind: 'loop', levels: 1 }] };
    const expected = estimateMesh(request);
    assert.equal(expected.vertices, 40401);
    assert.equal(expected.triangles, 80000);
    const mesh = buildMesh(request);
    assert.equal(mesh.positions.length, 3 * expected.vertices);
    assert.equal(mesh.indices.length, 3 * expected.triangles);
    assert.equal(estimateMesh({ ...request, segments: 127 }).vertices, 65025);
    assert.throws(() => estimateMesh({ ...request, segments: 128 }), RangeError);
    for (const shape of [
        { ...plane, segments: 7, rings: 5 },
        { kind: 'box', size: [2, 3, 4], segments: 2 },
        { kind: 'box', size: [2, 3, 4], segments: 2, bevel: 0.3 },
        { kind: 'torus', radius: 2, tube: 0.3, segments: 8, rings: 5 },
    ]) {
        const recipe = {
            ...shape,
            modifiers: [
                { kind: 'subdivide', levels: 1 },
                { kind: 'loop', levels: 2 },
            ],
        };
        assert.equal(estimateMesh(recipe).vertices, buildMesh(recipe).positions.length / 3);
    }
});

test('preflight drops exact chart counts once an edit changes render connectivity', () => {
    const plane = { kind: 'plane', size: [2, 2], segments: 4 };
    for (const first of [
        { kind: 'extrudeFaces', faces: [10, 11], distance: 0.25 },
        { kind: 'splitEdges', edges: [1, 2] },
        { kind: 'projectUV', projection: 'planar', faces: [0, 1], offset: [0.25, 0] },
        { kind: 'solidify', thickness: 0.1 },
    ]) {
        const recipe = { ...plane, modifiers: [first, { kind: 'subdivide', levels: 2 }] };
        const size = estimateMesh(recipe),
            mesh = buildMesh(recipe);
        assert.ok(
            mesh.positions.length <= 3 * size.vertices && mesh.indices.length <= 3 * size.triangles
        );
    }
});

test('a prepared topology reader owns a private snapshot even if page fields or the source mesh change', () => {
    const mesh = buildMesh({ kind: 'box', size: [1, 2, 3] });
    const reference = structuredClone(mesh);
    const read = prepareTopology(mesh);
    const selectors = [
        {},
        { kind: 'vertex', ids: [1, 2] },
        { kind: 'edge', around: { kind: 'face', id: 0 } },
        { kind: 'face', around: { kind: 'edge', id: 1 } },
        { kind: 'boundary' },
    ];
    for (const selector of selectors) {
        const p = read(selector);
        assert.deepEqual(p, inspectTopology(mesh, selector));
        for (const item of p.items) {
            if (item.position) item.position.fill(99);
            for (const xyz of item.positions ?? []) xyz.fill(99);
            for (const copy of item.copies ?? []) {
                copy.normal.fill(99);
                copy.uv.fill(99);
            }
            for (const values of Object.values(item)) if (Array.isArray(values)) values.length = 0;
        }
    }
    for (const values of Object.values(mesh)) values.length = 0;
    for (const selector of selectors)
        assert.deepEqual(read(selector), inspectTopology(reference, selector));
    assert.deepEqual(read(), inspectTopology(reference));
    assert.throws(() => read({ ids: [12] }), RangeError);
    assert.throws(() => read({ limit: 33 }), RangeError);
    assert.throws(() => prepareTopology(mesh), RangeError);
});
