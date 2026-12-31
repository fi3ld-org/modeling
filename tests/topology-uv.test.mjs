import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh, inspectTopology } from '../src/geometry/index.ts';

const plane = { kind: 'plane', size: [4, 2] };
const sphere = { kind: 'sphere', segments: 16, rings: 8, radius: 1 };
const uv = (projection, options = {}) => ({ kind: 'projectUV', projection, ...options });
function mapped(shape, ...modifiers) {
    const recipe = { ...shape, modifiers },
        budget = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    const report = inspectMesh(mesh);
    assert.ok(report.vertices <= budget.vertices && report.triangles <= budget.triangles);
    assert.ok(mesh.uvs.every(Number.isFinite));
    return mesh;
}
function near(actual, expected) {
    assert.ok(Math.abs(actual - expected) < 1e-6, actual + ' vs ' + expected);
}

test('planar projection normalizes each extent and applies signed scale, rotation and offset around the chart center', () => {
    const source = buildMesh(plane);
    assert.deepEqual(mapped(plane, uv('planar')), source);
    const mappedUV = mapped(
        plane,
        uv('planar', { scale: [2, -3], rotation: Math.PI / 2, offset: [0.25, 0.25] })
    );
    for (let i = 0; i < source.uvs.length; i += 2) {
        near(mappedUV.uvs[i], (source.uvs[i + 1] - 0.5) * 3 + 0.75);
        near(mappedUV.uvs[i + 1], (source.uvs[i] - 0.5) * 2 + 0.75);
    }
    assert.deepEqual(
        mapped(plane, uv('planar', { axis: 'z' })).uvs,
        [0, 0.5, 1, 0.5, 0, 0.5, 1, 0.5]
    );
    assert.deepEqual(
        mapped(plane, uv('planar', { axis: 'x' })).uvs,
        [0, 0.5, 0, 0.5, 1, 0.5, 1, 0.5]
    );
});

test('projecting a selected panel leaves adjacent UVs intact and only splits the shared diagonal', () => {
    const src = buildMesh(plane);
    const projection = uv('planar', { faces: [0], offset: [0.5, 0.25] });
    const mesh = mapped(plane, projection);
    const [before, unselected] = inspectTopology(src).items;
    const [after, unchanged] = inspectTopology(mesh).items;
    assert.deepEqual(unchanged, unselected);
    assert.deepEqual(
        after.uvs,
        before.uvs.map(([u, v]) => [u + 0.5, v + 0.25])
    );
    assert.deepEqual(after.vertices, before.vertices);
    const {
        items: [seam],
    } = inspectTopology(mesh, { kind: 'edge', ids: [before.edges[2]] });
    assert.equal(seam.split, true);
    assert.equal(seam.uvSeam, true);
    assert.equal(seam.normalSeam, false);
    assert.equal(mesh.positions.length, 3 * 6);
    assert.deepEqual(mesh, mapped(plane, projection, projection));
    const split = mapped(plane, projection, { kind: 'splitEdges', edges: [seam.id], ratio: 0.3 });
    const {
        items: [midpoint],
    } = inspectTopology(split, { kind: 'vertex', ids: [4] });
    assert.equal(midpoint.renderCount, 2);
    assert.deepEqual(midpoint.copies[0].normal, midpoint.copies[1].normal);
    near(Math.abs(midpoint.copies[0].uv[0] - midpoint.copies[1].uv[0]), 0.5);
});

test('box projection keeps every chart outward facing on a welded cube and retains its interpolated normals', () => {
    const hard = buildMesh({ kind: 'box', size: [2, 4, 8] });
    const vertices = inspectTopology(hard, { kind: 'vertex' }).items;
    const faces = inspectTopology(hard, { limit: 12 }).items;
    const raw = {
        kind: 'mesh',
        positions: vertices.flatMap((v) => v.position),
        indices: faces.flatMap((f) => f.vertices),
    };
    const smooth = buildMesh(raw),
        mesh = mapped(raw, uv('box'));
    assert.equal(inspectMesh(mesh).closed, true);
    assert.equal(inspectMesh(mesh).weldedVertices, 8);
    assert.ok(mesh.positions.length > smooth.positions.length);
    for (const face of inspectTopology(mesh, { kind: 'face', limit: 12 }).items) {
        const [[x, y], [u, v], [p, q]] = face.uvs;
        near((u - x) * (q - y) - (v - y) * (p - x), 1);
    }
    for (const point of inspectTopology(mesh, { kind: 'vertex' }).items) {
        for (const copy of point.copies)
            assert.deepEqual(copy.normal, smooth.normals.slice(point.id * 3, point.id * 3 + 3));
    }
});

test('radial charts split poles and unwrap longitude locally without altering analytic normals', () => {
    const source = buildMesh(sphere);
    for (const projection of ['cylindrical', 'spherical']) {
        for (const axis of ['x', 'y', 'z']) {
            const mesh = mapped(sphere, uv(projection, { axis }));
            assert.equal(inspectMesh(mesh).closed, true);
            assert.deepEqual(mesh.normals.slice(0, source.normals.length), source.normals);
            for (let i = 0; i < mesh.indices.length; i += 3) {
                const corners = mesh.indices.slice(i, i + 3);
                const longitude = corners.map((v) => mesh.uvs[v * 2]);
                assert.ok(Math.max(...longitude) - Math.min(...longitude) <= 0.250001);
                for (const v of corners) {
                    const h = mesh.positions[v * 3 + 'xyz'.indexOf(axis)];
                    const expected =
                        projection === 'spherical' ? Math.asin(h) / Math.PI + 0.5 : (h + 1) / 2;
                    near(mesh.uvs[v * 2 + 1], expected);
                }
            }
            if (axis === 'y') {
                const [pole] = inspectTopology(mesh, { kind: 'vertex', ids: [0] }).items;
                assert.equal(pole.renderCount, 16);
                assert.equal(pole.copies.length, 12);
                assert.equal(new Set(pole.copies.map((c) => c.normal.join())).size, 1);
                assert.equal(new Set(pole.copies.map((c) => c.uv[0])).size, 12);
            }
        }
    }
});

test('UV islands survive subdivision and solidification without introducing holes or artificial normal seams', () => {
    const seam = uv('planar', { faces: [0], offset: [0.5, 0] });
    const sheet = mapped(plane, seam, { kind: 'subdivide', levels: 1 });
    const edges = inspectTopology(sheet, { kind: 'edge', limit: 32 }).items;
    const cuts = edges.filter((edge) => edge.uvSeam);
    assert.equal(cuts.length, 2);
    assert.ok(cuts.every((edge) => !edge.normalSeam && edge.boundary === null));
    const object = mapped(
        plane,
        seam,
        { kind: 'subdivide', levels: 1 },
        { kind: 'solidify', thickness: 0.25 },
        uv('box')
    );
    const r = inspectMesh(object);
    assert.equal(r.closed, true);
    near(r.signedVolume, 2);
});

test('UV preflight bounds every field and rejects stale selections', () => {
    for (const mod of [
        uv('fish'),
        uv('box', { axis: 'a' }),
        uv('planar', { scale: [1, 0] }),
        uv('planar', { offset: [0, Infinity] }),
        uv('planar', { rotation: NaN }),
        uv('box', { faces: [2] }),
        uv('box', { faces: [0, 0] }),
        uv('box', { unused: 1 }),
    ]) {
        assert.throws(() => estimateMesh({ ...plane, modifiers: [mod] }), RangeError);
    }
    assert.throws(() => mapped(plane, uv('planar', { offset: [10000, 0] })), RangeError);
    assert.throws(
        () => mapped(plane, { kind: 'splitEdges', edges: [0] }, uv('planar', { faces: [3] })),
        RangeError
    );
});
