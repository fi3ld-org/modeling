import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh, inspectTopology } from '../src/geometry/index.ts';

const cube = { kind: 'box', size: [2, 2, 2] };
const grid = { kind: 'plane', size: [4, 4], segments: 4 };
const disks = {
    kind: 'mesh',
    positions: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7],
};
const remove = (...faces) => ({ kind: 'deleteFaces', faces });
const fill = (boundary = 0) => ({ kind: 'fillBoundary', boundary });
const bridge = (offset = 0) => ({ kind: 'bridgeBoundaries', boundaries: [0, 1], offset });
const rims = (mesh) => inspectTopology(mesh, { kind: 'boundary' }).items;
function run(shape, ...modifiers) {
    const recipe = { ...shape, modifiers },
        size = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    const r = inspectMesh(mesh);
    assert.ok(
        r.vertices <= size.vertices && r.triangles <= size.triangles && r.bytes <= size.bytes
    );
    assert.equal(
        r.inconsistentEdges + r.nonManifoldVertices + r.nonManifoldEdges + r.degenerateTriangles,
        0
    );
    return mesh;
}
function closed(mesh, volume) {
    const r = inspectMesh(mesh);
    assert.equal(r.closed, true);
    assert.equal(r.components, 1);
    assert.equal(r.eulerCharacteristic, 2);
    assert.ok(Math.abs(r.signedVolume - volume) < 1e-6);
}

test('deleteFaces retains the order, positions and UVs of surviving triangles and drops unused render vertices', () => {
    const source = buildMesh(cube),
        open = run(cube, remove(7, 6));
    const { items: original } = inspectTopology(source, { limit: 12 }),
        { items: after } = inspectTopology(open, { limit: 12 });
    assert.equal(open.positions.length, 60);
    assert.equal(after.length, 10);
    for (const [i, face] of after.entries()) {
        const before = original[i < 6 ? i : i + 2];
        assert.deepEqual(face.positions, before.positions);
        assert.deepEqual(face.uvs, before.uvs);
        assert.deepEqual(face.normal, before.normal);
    }
    const [rim] = rims(open);
    assert.equal(rim.size, 4);
    assert.equal(rim.length, 8);
    const capped = run(cube, remove(6, 7), fill());
    closed(capped, 8);
    assert.deepEqual(capped.indices.slice(0, 30), open.indices);
    for (const face of inspectTopology(capped, { ids: [10, 11] }).items) {
        assert.equal(face.normal[1], 1);
        assert.ok(face.uvs.flat().every((v) => v === 0 || v === 1));
    }
});

test('planar fill triangulates concave loops and preserves collinear rim samples', () => {
    const bracket = {
        kind: 'extrude',
        polygon: [
            [0, 0],
            [3, 0],
            [3, 1],
            [1, 1],
            [1, 3],
            [0, 3],
        ],
        depth: 2,
    };
    const lid = remove(1, 3, 5, 7);
    assert.equal(rims(run(bracket, lid))[0].size, 6);
    closed(run(bracket, lid, fill()), 10);
    const shape = { ...cube, segments: 4 };
    const top = remove(...Array.from({ length: 32 }, (_, i) => 96 + i));
    const [rim] = rims(run(shape, top));
    assert.equal(rim.size, 16);
    assert.equal(rim.vertices.length, 12);
    closed(run(shape, top, fill()), 8);
});

test('holes and open shells can be repaired, transformed and thickened in a single stack', () => {
    const hole = remove(10, 11);
    assert.deepEqual(
        rims(run(grid, hole)).map((r) => r.size),
        [16, 4]
    );
    const repaired = run(grid, hole, fill(1));
    assert.equal(inspectMesh(repaired).area, 16);
    const body = run(grid, hole, fill(1), { kind: 'solidify', thickness: 0.25 });
    closed(body, 4);
    const shell = {
        kind: 'lathe',
        profile: [
            [1, -1],
            [1, 1],
        ],
        segments: 8,
        capped: false,
    };
    const expand = {
        kind: 'transformSelection',
        selection: { kind: 'boundary', ids: [1] },
        scale: [1.2, 1, 1.2],
    };
    const vase = run(shell, expand, fill(), fill());
    assert.equal(inspectMesh(vase).closed, true);
    assert.ok(inspectMesh(vase).signedVolume > 5.6);
});

test('bridge reverses the second open contour and registers the closest corresponding vertices', () => {
    const source = buildMesh(disks);
    assert.equal(inspectMesh(source).components, 2);
    const joined = run(disks, bridge());
    closed(joined, 8);
    assert.equal(inspectMesh(joined).area, 24);
    assert.deepEqual(joined.indices.slice(0, 12), disks.indices);
    assert.deepEqual(joined.uvs.slice(-8), [0.75, 0, 1, 0, 1, 1, 0.75, 1]);
    closed(run(disks, { kind: 'bridgeBoundaries', boundaries: [1, 0] }), 8);
    closed(run({ ...disks, indices: [0, 2, 1, 0, 3, 2, 6, 7, 4, 6, 4, 5] }, bridge()), 8);
});

test('bridge offsets can phase a pair of aligned regular rings with independent wall UVs', () => {
    const drum = { kind: 'cylinder', radius: 1, height: 2, segments: 8 };
    const mesh = buildMesh(drum),
        sides = [];
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const y = mesh.indices.slice(i, i + 3).map((v) => mesh.positions[3 * v + 1]);
        if (new Set(y).size > 1) sides.push(i / 3);
    }
    const open = remove(...sides);
    closed(run(drum, open, bridge()), 4 * Math.SQRT2);
    const twisted = run(drum, open, bridge(1));
    assert.ok(inspectMesh(twisted).signedVolume > 4);
    assert.equal(inspectMesh(twisted).closed, true);
    assert.notDeepEqual(twisted.positions, run(drum, open, bridge(-1)).positions);
    assert.deepEqual(twisted, run(drum, open, bridge(-7)));
    assert.throws(() => run(drum, open, bridge(4)), /folds/);
});

test('destructive or invalid edits fail before returning an unusable surface', () => {
    assert.throws(() => run(cube, fill()), /open boundary/);
    assert.throws(() => run(grid, fill()), /overlaps/);
    assert.throws(() => run(grid, remove(10, 20)), /Non-manifold/);
    assert.throws(() => run(grid, remove(10, 11), bridge()), /equal size/);
    assert.throws(() => run(disks, { kind: 'bridgeBoundaries', boundaries: [0, 0] }), /Duplicate/);
    assert.throws(() => run(cube, remove(6, 7), fill(1)), RangeError);
    assert.throws(
        () =>
            run(
                grid,
                {
                    kind: 'transformSelection',
                    selection: { kind: 'vertex', ids: [0] },
                    translation: [0, 0.5, 0],
                },
                fill()
            ),
        /planar/
    );
    assert.throws(
        () =>
            run(
                {
                    kind: 'lathe',
                    profile: [
                        [1, -1],
                        [1, 1],
                    ],
                    capped: false,
                },
                bridge()
            ),
        /overlap/
    );
    assert.throws(() => run({ kind: 'plane', size: [1, 1] }, remove(0, 1)), /every face/);
    assert.throws(() => run({ ...grid, segments: 129, rings: 1 }, fill()), RangeError);
    for (const mod of [
        fill(-1),
        remove(),
        remove(0, 0),
        bridge(1.5),
        bridge(513),
        { kind: 'bridgeBoundaries', boundaries: [0] },
        { kind: 'deleteFaces', faces: [0], all: true },
    ]) {
        assert.throws(() => estimateMesh({ ...disks, modifiers: [mod] }), RangeError);
    }
});
