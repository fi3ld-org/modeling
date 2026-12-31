import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    estimateMesh,
    inspectMesh,
    inspectTopology,
    prepareTopology,
} from '../src/geometry/index.ts';
import { bindSkin } from '../src/skin.ts';

const fold = {
    kind: 'cage',
    positions: [0, 0, 0, 1, 0, 0, 2, 0, 1, 0, 1, 0, 1, 1, 0, 2, 1, 1],
    quads: [0, 1, 4, 3, 1, 2, 5, 4],
    levels: 2,
};
const continuous = [0, 0, 0.5, 0, 0.5, 1, 0, 1, 0.5, 0, 1, 0, 1, 1, 0.5, 1];

function sharedEdges(mesh, levels) {
    const read = prepareTopology(mesh);
    const shared = [];
    let cursor = 0;
    do {
        const page = read({ kind: 'edge', limit: 32, offset: cursor });
        for (const edge of page.items) {
            if (
                edge.faces.length === 2 &&
                edge.faces[0] < 2 * 4 ** levels &&
                edge.faces[1] >= 2 * 4 ** levels
            )
                shared.push(edge);
        }
        cursor = page.nextOffset;
    } while (cursor !== undefined);
    return shared;
}

test('UV discontinuities and hard edges are independent throughout refinement of two folded panels', () => {
    for (const sharp of [false, true])
        for (const seam of [false, true])
            for (const levels of [0, 1, 2, 3]) {
                const n = 2 ** levels;
                const recipe = {
                    ...fold,
                    levels,
                    ...(sharp ? { creases: [[1, 4]] } : {}),
                    ...(seam ? {} : { cornerUVs: continuous }),
                };
                const mesh = buildMesh(recipe);
                const info = inspectMesh(mesh);
                assert.equal(info.weldedVertices, (2 * n + 1) * (n + 1));
                assert.equal(info.vertices, info.weldedVertices + (sharp || seam ? n + 1 : 0));
                assert.equal(info.vertices, estimateMesh(recipe).vertices);
                assert.equal(info.boundaryEdges, 6 * n);
                const edges = sharedEdges(mesh, levels);
                assert.equal(edges.length, n);
                for (const edge of edges) {
                    assert.equal(edge.uvSeam, seam);
                    assert.equal(edge.normalSeam, sharp);
                    assert.equal(edge.split, sharp || seam);
                    if (sharp)
                        for (const p of edge.positions) {
                            assert.equal(p[0], 1);
                            assert.equal(p[2], 0);
                        }
                }
                if (!seam) for (const coord of mesh.uvs) assert.ok(coord >= 0 && coord <= 1);
            }
});

test('bilinear face-varying interpolation preserves control UVs and exact quarter samples across levels', () => {
    const cornerUVs = [0, 0, 3, 0.5, 2, 4, -1, 2];
    const cfg = {
        kind: 'cage',
        positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
        quads: [0, 1, 2, 3],
        cornerUVs,
        levels: 2,
    };
    const mesh = buildMesh(cfg);
    const lookup = (i) => mesh.uvs.slice(2 * i, 2 * i + 2);
    assert.deepEqual(mesh.uvs.slice(0, 8), cornerUVs);
    assert.deepEqual(lookup(4), [1.5, 0.25]);
    assert.deepEqual(lookup(8), [1, 1.625]);
    assert.deepEqual(lookup(mesh.indices[2]), [0.5, 0.71875]);
    assert.equal(Math.min(...mesh.uvs), -1);
    const defaultPanel = buildMesh({ ...cfg, levels: 0, cornerUVs: undefined });
    assert.deepEqual(defaultPanel.uvs, [0, 0, 1, 0, 1, 1, 0, 1]);
});

test('an authored seam persists when its two UV paths meet halfway', () => {
    const split = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 1, 2, 0, 0, 0];
    const mesh = buildMesh({ ...fold, levels: 1, cornerUVs: split });
    const {
        items: [midpoint],
    } = inspectTopology(mesh, { kind: 'vertex', ids: [7] });
    assert.equal(midpoint.renderCount, 2);
    assert.deepEqual(midpoint.copies[0].uv, [0.5, 0.5]);
    assert.deepEqual(midpoint.copies[1].uv, [0.5, 0.5]);
    assert.deepEqual(midpoint.copies[0].normal, midpoint.copies[1].normal);
    assert.ok(sharedEdges(mesh, 1).every((e) => e.uvSeam));
});

test('a reusable tapered organic shell keeps its original IDs, animatable seams and manifold topology', () => {
    const positions = [],
        quads = [0, 3, 2, 1];
    const rings = [
        [-2, 0.3, 0.2, 0],
        [-1, 0.7, 0.5, 0.1],
        [0, 0.8, 0.65, 0.3],
        [1, 0.5, 0.4, 0.15],
        [2, 0.2, 0.2, -0.1],
    ];
    for (const [i, [z, rx, ry, shift]] of rings.entries()) {
        for (const [sx, sy] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
        ])
            positions.push(sx * rx, shift + sy * ry, z);
        if (!i) continue;
        for (let k = 0; k < 4; k++) {
            const a = (i - 1) * 4 + k,
                b = (i - 1) * 4 + ((k + 1) % 4);
            quads.push(a, b, b + 4, a + 4);
        }
    }
    quads.push(16, 17, 18, 19);
    const cfg = {
        kind: 'cage',
        positions,
        quads,
        levels: 3,
        creases: [
            [4, 5],
            [5, 6],
            [6, 7],
            [7, 4],
        ],
    };
    const mesh = buildMesh(cfg),
        r = inspectMesh(mesh);
    assert.ok(r.closed && r.signedVolume > 0 && r.eulerCharacteristic === 2);
    assert.equal(r.vertices, estimateMesh(cfg).vertices);
    const weights = bindSkin(mesh, {
        bones: [
            { start: [0, 0, -2], end: [0, 0, 0], radius: 1.5 },
            { start: [0, 0, 0], end: [0, 0, 2], radius: 1.5 },
        ],
        paint: [{ vertices: [4, 5, 6, 7], weights: [[0, 1]] }],
    });
    const read = prepareTopology(mesh);
    for (const { id, copies } of read({ kind: 'vertex', ids: [4, 5, 6, 7] }).items) {
        assert.ok(copies.length > 1);
        assert.ok(copies.some((c) => c.id === id));
        for (const c of copies) {
            assert.equal(weights.weights[4 * c.id], 1);
            assert.equal(weights.bones[4 * c.id], 0);
        }
    }
    assert.equal(weights.painted, 4);
    assert.equal(weights.uncovered, 0);
});
