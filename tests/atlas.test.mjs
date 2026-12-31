import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildMesh,
    estimateMesh,
    inspectMesh,
    islandAtTriangle,
    cageAtTriangle,
    nurbsAtHit,
    probeUV,
    probeUVs,
    inspectUV,
    compileProject,
    emptyProject,
    exportGlb,
    packProject,
    surfaceAtHit,
} from '../dist/index.js';

const box = { kind: 'box', size: [2, 2, 2] };
const packed = (recipe, props = {}) => ({
    ...recipe,
    modifiers: [...(recipe.modifiers ?? []), { kind: 'packUV', ...props }],
});
const one = (m, i) => m.indices.slice(3 * i, 3 * i + 3);
function center(m, i) {
    return [0, 1].map((k) => one(m, i).reduce((s, j) => s + Math.fround(m.uvs[2 * j + k]) / 3, 0));
}

function sameSurface(a, b) {
    assert.equal(a.indices.length, b.indices.length);
    for (const key of ['positions', 'normals']) {
        for (let i = 0; i < a.indices.length; i++) {
            for (let d = 0; d < 3; d++)
                assert.equal(
                    a[key][3 * a.indices[i] + d],
                    b[key][3 * b.indices[i] + d],
                    key + ' at corner ' + i
                );
        }
    }
    const before = inspectMesh(a),
        after = inspectMesh(b);
    for (const k of ['signedVolume', 'weldedVertices', 'boundaryEdges', 'area', 'closed'])
        assert.equal(before[k], after[k]);
}

test('split opposite sides, keep the same triangles and use normalized chart padding', () => {
    const raw = buildMesh(box);
    const recipe = packed(box, { padding: 1 / 128 });
    const p = buildMesh(recipe);
    assert.deepEqual(p, buildMesh(recipe));
    assert.equal(islandAtTriangle(raw, 0), undefined);
    assert.equal(p.atlas.islands.length, 6);
    assert.equal(p.atlas.source, 'box');
    assert.ok(p.atlas.coverage > 0.6 && p.atlas.coverage <= 2 / 3);
    sameSurface(raw, p);
    for (const v of p.uvs) {
        assert.ok(v >= 1 / 128 && v <= 1 - 1 / 128);
        assert.equal(Math.fround(v), v);
    }
    const q = { points: Array.from({ length: 12 }, (_, i) => center(p, i)), repeat: 1 };
    assert.deepEqual(probeUVs(p, q).counts, Array(12).fill(1));
    for (let i = 0; i < 12; i++) {
        const info = inspectUV(p, { triangle: i }).island;
        const hit = inspectUV(p, { point: center(p, i) }).hits[0];
        assert.equal(hit.triangle, i);
        assert.equal(hit.island, info.id);
        assert.equal(info.triangles, 2);
    }
    assert.throws(() => islandAtTriangle(p, 12));
    assert.throws(() => inspectUV(raw, { triangle: 0 }), /no packed/);
});

const curved = [
    { kind: 'sphere', segments: 16, rings: 8, radius: 1 },
    { kind: 'torus', radius: 2, tube: 0.4, segments: 24, rings: 10 },
    { kind: 'cylinder', radius: 2, height: 4, segments: 16 },
    {
        kind: 'plane',
        segments: 6,
        size: [2, 2],
        modifiers: [{ kind: 'displace', frequency: 0.01, amplitude: 0.45 }],
    },
    {
        kind: 'cage',
        levels: 2,
        positions: [-1, -1, 0, 1, -1, 1, 1, 1, 1, -1, 1, 0],
        quads: [0, 1, 2, 3],
    },
    {
        kind: 'nurbs',
        rows: 2,
        columns: 3,
        degree: [2, 1],
        positions: [1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 2, 1, 1, 2, 0, 1, 2],
        weights: [1, Math.SQRT1_2, 1, 1, Math.SQRT1_2, 1],
        segments: [8, 3],
    },
];
test('an atlas keeps cut normals, UV islands, parametric hits, and welded neighborhoods distinct', () => {
    for (const recipe of curved) {
        const p = packed(recipe);
        const src = buildMesh(recipe),
            dest = buildMesh(p);
        sameSurface(src, dest);
        const { triangles, vertices } = estimateMesh(p);
        assert.equal(triangles, dest.indices.length / 3);
        assert.ok(vertices >= dest.positions.length / 3);
        const atlas = dest.atlas;
        assert.ok(atlas.coverage > 0 && atlas.coverage < 1);
        for (let f = 0; f < triangles; f += Math.max(1, Math.floor(triangles / 37))) {
            const { hits, collapsed } = probeUV(dest, { point: center(dest, f) });
            assert.equal(collapsed, 0);
            assert.equal(hits.length, 1);
            assert.equal(hits[0].triangle, f);
            if (recipe.kind === 'nurbs')
                assert.deepEqual(
                    nurbsAtHit(recipe, f, hits[0].barycentric),
                    nurbsAtHit(p, f, hits[0].barycentric)
                );
            if (recipe.kind === 'cage')
                assert.deepEqual(cageAtTriangle(recipe, f), cageAtTriangle(p, f));
        }
    }
});

test('the per-island map handles signed UVs and rotated islands without mirroring', () => {
    const positions = [],
        indices = [],
        uvs = [];
    for (let i = 0; i < 8; i++) {
        const x = i * 3,
            a = 4 * i;
        const w = i % 2 ? 7 : 1,
            h = i % 2 ? 1 : 7;
        positions.push(x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0);
        indices.push(a, a + 1, a + 2, a, a + 2, a + 3);
        uvs.push(-2, -4, -2 + w, -4, -2 + w, h - 4, -2, h - 4);
    }
    const m = { kind: 'mesh', positions, indices, uvs };
    const p = buildMesh(packed(m, { source: 'uv' }));
    assert.ok(p.atlas.islands.some((v) => v.rotated));
    assert.ok(
        buildMesh(packed(m, { source: 'uv', rotate: false })).atlas.islands.every((v) => !v.rotated)
    );
    for (let i = 0; i < p.indices.length; i++) {
        const [u, v] = islandAtTriangle(p, Math.floor(i / 3)).matrix;
        const [x, y] = uvs.slice(2 * indices[i], 2 * indices[i] + 2);
        const j = 2 * p.indices[i];
        assert.equal(p.uvs[j], Math.fround(u[0] * x + u[1] * y + u[2]));
        assert.equal(p.uvs[j + 1], Math.fround(v[0] * x + v[1] * y + v[2]));
    }
});

test('one known rectangular chart scales to full resolution without splitting or changing the projection', () => {
    for (const [recipe, source] of [
        [{ kind: 'plane', size: [275, 275], segments: 205 }, 'box'],
        [{ kind: 'plane', size: [275, 81], segments: 255, rings: 240 }, 'uv'],
        [
            {
                kind: 'nurbs',
                rows: 2,
                columns: 2,
                positions: [-1, 0, 0, 1, 0, 0, -1, 1, 1, 1, 1, 1],
                segments: [255, 255],
            },
            'uv',
        ],
        [{ kind: 'torus', radius: 2, tube: 0.3, segments: 172, rings: 123 }, 'uv'],
    ]) {
        const q = packed(recipe, { source });
        assert.deepEqual(estimateMesh(q), estimateMesh(recipe));
        const p = buildMesh(q);
        assert.equal(p.atlas.islands.length, 1);
        assert.equal(p.atlas.islands[0].triangles, p.indices.length / 3);
        const f = Math.floor(p.indices.length / 6);
        const probe = probeUV(p, { point: center(p, f) });
        assert.equal(probe.total, 1);
        assert.equal(probe.hits[0].triangle, f);
        assert.equal(probe.collapsed, 0);
    }
    for (const source of ['box', 'uv']) {
        const a = { kind: 'plane', size: [21, 3.8], segments: 24, rings: 31 };
        const b = { ...a, modifiers: [{ kind: 'projectUV', projection: 'planar', axis: 'y' }] };
        const p = buildMesh(packed(a, { source })),
            r = buildMesh(packed(b, { source }));
        assert.deepEqual(p.indices, r.indices);
        for (let i = 0; i < r.uvs.length; i++) assert.ok(Math.abs(p.uvs[i] - r.uvs[i]) < 1e-7);
        assert.ok(Math.abs(p.atlas.coverage - r.atlas.coverage) < 1e-6);
    }
    assert.throws(
        () => buildMesh(packed({ kind: 'plane', size: [1e-5, 9999], segments: 128 })),
        /collapsed|thin/
    );
});

test('bounds are enforced before expansion and previous projections remain legal', () => {
    for (const props of [
        { padding: 0 },
        { padding: 0.126 },
        { source: 'unknown' },
        { rotate: 2 },
        { faces: [0] },
        { size: 1024 },
    ]) {
        assert.throws(() => estimateMesh(packed(box, props)));
    }
    assert.throws(
        () =>
            estimateMesh(
                packed({
                    kind: 'plane',
                    size: [1, 1],
                    segments: 129,
                    modifiers: [{ kind: 'twist', angle: 0.01 }],
                })
            ),
        /32768/
    );
    const changed = {
        ...packed(box),
        modifiers: [{ kind: 'packUV' }, { kind: 'mirror', axis: 'z' }],
    };
    assert.throws(() => estimateMesh(changed), /last/);
    const projection = {
        ...box,
        modifiers: [{ kind: 'projectUV', projection: 'planar', axis: 'z' }],
    };
    const p = buildMesh(projection);
    assert.equal(probeUV(p, { point: [0.45, 0.32] }).total, 2);
    assert.equal(probeUV(p, { point: [0.45, 0.32] }).collapsed, 8);
    assert.throws(() => buildMesh(packed(projection, { source: 'uv' })), /collapsed|zero.area/i);
    assert.equal(buildMesh(packed(projection)).atlas.islands.length, 6);
});

test('atlas metadata stays with the editor while GLB and Godot receive the same packed coordinates', async () => {
    const p = emptyProject();
    p.meshes.die = packed(box);
    p.scenes.main.nodes.die = { mesh: 'die' };
    const c = await compileProject(p);
    const mesh = c.meshes.die;
    const wire = packProject(c).meshes.die;
    assert.equal(wire.atlas, undefined);
    assert.deepEqual(
        Buffer.from(wire.uv, 'base64'),
        Buffer.from(Float32Array.from(mesh.uvs).buffer)
    );
    const a = surfaceAtHit(c, {
        mesh: 'die',
        triangle: 1,
        localPoint: [0, 0, 0],
        barycentric: [0.3, 0.4, 0.3],
    });
    assert.deepEqual(a.island, islandAtTriangle(mesh, 1));
    const bytes = Buffer.from(exportGlb(c));
    const len = bytes.readUInt32LE(12);
    const data = JSON.parse(bytes.subarray(20, 20 + len).toString());
    const prim = data.meshes[0].primitives[0];
    const attr = data.accessors[prim.attributes.TEXCOORD_0],
        view = data.bufferViews[attr.bufferView];
    const offset = 28 + len + (view.byteOffset ?? 0) + (attr.byteOffset ?? 0);
    assert.equal(attr.count, mesh.uvs.length / 2);
    for (const [i, v] of mesh.uvs.entries()) assert.equal(bytes.readFloatLE(offset + 4 * i), v);
});
