import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    inspectTopology,
    pickMesh,
    validateTopologySelector,
} from '../src/geometry/index.ts';

const cube = buildMesh({ kind: 'box', size: [2, 2, 2] });
const around = (mesh, kind, seed, id) =>
    inspectTopology(mesh, { kind, around: { kind: seed, id }, limit: 32 }).items;
const ids = (items) => items.map((item) => item.id);

test('a ray hit identifies the same face, ordered edges, neighbors and welded vertices', () => {
    const snapshot = structuredClone(cube);
    const hit = pickMesh(cube, [0, 3, 0], [0, -1, 0]);
    const {
        counts,
        items: [face],
    } = inspectTopology(cube, { ids: [hit.triangle] });
    assert.deepEqual(counts, {
        vertices: 8,
        edges: 18,
        faces: 12,
        boundaries: 0,
        renderVertices: 24,
    });
    assert.equal(face.id, 6);
    assert.deepEqual(face.normal, hit.faceNormal);
    assert.equal(face.area, 2);
    assert.deepEqual(face.renderVertices, cube.indices.slice(3 * face.id, 3 * face.id + 3));
    face.renderVertices.forEach((v, i) => {
        assert.deepEqual(face.uvs[i], cube.uvs.slice(2 * v, 2 * v + 2));
        assert.deepEqual(face.positions[i], cube.positions.slice(3 * v, 3 * v + 3));
    });
    const edges = around(cube, 'edge', 'face', face.id);
    assert.deepEqual(ids(edges), face.edges);
    assert.deepEqual(ids(around(cube, 'face', 'face', face.id)), face.neighbors);
    assert.deepEqual(ids(around(cube, 'vertex', 'face', face.id)), face.vertices);
    assert.deepEqual(around(cube, 'boundary', 'face', face.id), []);
    for (const [i, edge] of edges.entries()) {
        assert.equal(edge.boundary, null);
        assert.equal(edge.length, edge.split ? 2 : Math.hypot(2, 2));
        assert.equal(edge.normalSeam, edge.split);
        assert.equal(edge.uvSeam, edge.split);
        assert.deepEqual(new Set(edge.faces), new Set([face.id, face.neighbors[i]]));
        assert.deepEqual(ids(around(cube, 'vertex', 'edge', edge.id)), edge.vertices);
        assert.deepEqual(ids(around(cube, 'face', 'edge', edge.id)), edge.faces);
        const adjacent = around(cube, 'edge', 'edge', edge.id);
        assert.ok(
            adjacent.length > 2 &&
                adjacent.every(
                    (e) => e.id !== edge.id && e.vertices.some((v) => edge.vertices.includes(v))
                )
        );
    }
    const [point] = around(cube, 'vertex', 'face', face.id);
    assert.equal(point.renderCount, 3);
    assert.equal(new Set(point.copies.map((c) => c.normal.join())).size, 3);
    assert.deepEqual(ids(around(cube, 'face', 'vertex', point.id)), point.faces);
    assert.deepEqual(ids(around(cube, 'edge', 'vertex', point.id)), point.edges);
    assert.deepEqual(ids(around(cube, 'vertex', 'vertex', point.id)), point.neighbors);
    assert.equal(point.valence, point.neighbors.length);
    point.position[0] = 42;
    face.uvs[0][0] = 42;
    assert.deepEqual(cube, snapshot);
});

test('open one-rings include both end edges and ordered contour neighborhoods', () => {
    const plane = buildMesh({ kind: 'plane', size: [2, 4] });
    const {
        items: [rim],
    } = inspectTopology(plane, { kind: 'boundary' });
    assert.equal(rim.size, 4);
    assert.equal(rim.length, 12);
    const edges = around(plane, 'edge', 'boundary', 0);
    assert.deepEqual(ids(edges), rim.edges);
    assert.deepEqual(ids(around(plane, 'vertex', 'boundary', 0)), rim.vertices);
    assert.deepEqual(ids(around(plane, 'face', 'boundary', 0)), [0, 1]);
    for (const [i, edge] of edges.entries()) {
        const v = rim.vertices[i];
        assert.deepEqual(edge.vertices, [v, rim.vertices[(i + 1) % rim.size]]);
        assert.equal(edge.boundary, 0);
        assert.deepEqual(ids(around(plane, 'boundary', 'edge', edge.id)), [0]);
        assert.deepEqual(ids(around(plane, 'boundary', 'vertex', v)), [0]);
        assert.deepEqual(ids(around(plane, 'boundary', 'face', edge.faces[0])), [0]);
        const ring = around(plane, 'edge', 'vertex', v);
        assert.equal(ring[0].id, edge.id);
        assert.equal(ring.at(-1).id, rim.edges[(i + rim.size - 1) % rim.size]);
        assert.equal(ring.length, around(plane, 'face', 'vertex', v).length + 1);
    }
    const [first] = inspectTopology(plane).items;
    assert.deepEqual(first.neighbors, [null, null, 1]);
    assert.deepEqual(around(plane, 'boundary', 'edge', first.edges[2]), []);
});

test('previews stay bounded while cursors page through the full one-ring in winding order', () => {
    const mesh = buildMesh({ kind: 'sphere', segments: 64, rings: 5, radius: 1 });
    const [pole] = inspectTopology(mesh, { kind: 'vertex', ids: [0] }).items;
    assert.equal(pole.valence, 64);
    assert.equal(pole.neighbors.length, 12);
    const around = { kind: 'vertex', id: 0 };
    const collected = [];
    let cursor = 0,
        short = false;
    do {
        const page = inspectTopology(mesh, { kind: 'face', around, limit: 32, offset: cursor });
        assert.equal(page.total, 64);
        assert.equal(page.offset, collected.length);
        assert.ok(JSON.stringify(page).length < 12000);
        assert.ok(page.items.length > 0 && page.items.length <= 32);
        if (page.nextOffset !== undefined && page.items.length < 32) short = true;
        collected.push(...ids(page.items));
        cursor = page.nextOffset;
    } while (cursor !== undefined);
    assert.equal(short, true);
    assert.equal(new Set(collected).size, pole.valence);
    assert.deepEqual(collected.slice(0, 12), pole.faces);
    assert.deepEqual(ids(inspectTopology(mesh, { ids: [8, 2, 5], offset: 1 }).items), [2, 5]);
    assert.equal(inspectTopology(mesh).items.length, 8);
    assert.deepEqual(inspectTopology(mesh, { offset: 1000 }).items, []);
});

test('selector shape and cost validate before indexing, actual IDs validate against the mesh', () => {
    for (const query of [
        null,
        [],
        { kind: 'shape' },
        { ids: [1, 1] },
        { ids: [] },
        { ids: [-1] },
        { limit: 33 },
        { limit: 0 },
        { limit: 1.5 },
        { offset: -1 },
        { ids: null },
        { ids: Array.from({ length: 257 }, (_, i) => i) },
        { around: null },
        { around: { id: 0 } },
        { around: { kind: 'edge', id: 0 }, ids: [1] },
        { around: { kind: 'vertex', id: 1, cost: 0 } },
        { unused: true },
    ]) {
        assert.throws(() => validateTopologySelector(query), RangeError);
    }
    for (const query of [
        { kind: 'boundary', ids: [0] },
        { kind: 'vertex', ids: [8] },
        { around: { kind: 'edge', id: 18 } },
        { ids: [12], offset: 20 },
    ]) {
        assert.doesNotThrow(() => validateTopologySelector(query));
        assert.throws(() => inspectTopology(cube, query), RangeError);
    }
    assert.throws(() => inspectTopology({ ...cube, indices: [0, 1, 1] }), /Collapsed|Degenerate/);
    assert.throws(() => inspectTopology({ ...cube, normals: [] }), RangeError);
});
