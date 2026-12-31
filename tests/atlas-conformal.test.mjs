import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyCageTopologyEdit,
    buildMesh,
    estimateMesh,
    inspectTopology,
} from '../src/geometry/index.ts';
import { cross, dot } from '../src/geometry/math.ts';
import { conformMesh } from '../src/geometry/conform.ts';
import { indexed } from '../src/geometry/selection.ts';
import { topology, next } from '../src/geometry/topology.ts';
import { inspectUV } from '../src/uvInspection.ts';

const pack = (m, opts = {}) => ({
    ...m,
    modifiers: [{ kind: 'packUV', source: 'conformal', ...opts }],
});
const sheet = { kind: 'plane', segments: 4, rings: 4, size: [2, 2] };
const tube = {
    kind: 'nurbs',
    rows: 2,
    columns: 3,
    degree: [2, 1],
    positions: [1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 2, 1, 1, 2, 0, 1, 2],
    weights: [1, Math.SQRT1_2, 1, 1, Math.SQRT1_2, 1],
    segments: [28, 28],
};
const arm = {
    kind: 'implicit',
    resolution: 36,
    blend: 0.08,
    parts: [
        { kind: 'capsule', start: [0, -1, 0], end: [0, 0, 0], radius: [0.18, 0.24] },
        { kind: 'capsule', start: [0, 0, 0], end: [0, 1, 0], radius: [0.24, 0.165] },
        { kind: 'ellipsoid', center: [0.09, 0.39, 0], radii: [0.21, 0.4, 0.21] },
    ],
};
const sub = (a, b) => a.map((v, k) => v - b[k]);

// Measure singular values of the inverse UV map on the final Float32
// triangles. An undistorted mapping has ratio 1 regardless of texel scale.
function distortion({ indices, uvs, positions, atlas }) {
    let peak = 0,
        sum = 0,
        area = 0,
        mapped = 0;
    const point = (i) => positions.slice(i * 3, i * 3 + 3).map(Math.fround);
    const tex = (i) => uvs.slice(i * 2, i * 2 + 2);
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.slice(i, i + 3);
        const p = sub(point(b), point(a)),
            q = sub(point(c), point(a));
        const u = sub(tex(b), tex(a)),
            v = sub(tex(c), tex(a));
        const s = Math.hypot(...cross(p, q));
        const det = u[0] * v[1] - u[1] * v[0];
        assert.ok(det > 0, 'flipped triangle ' + i / 3);
        const x = p.map((_, k) => (v[1] * p[k] - u[1] * q[k]) / det);
        const y = p.map((_, k) => (u[0] * q[k] - v[0] * p[k]) / det);
        const trace = dot(x, x) + dot(y, y);
        const delta = Math.hypot(dot(x, x) - dot(y, y), 2 * dot(x, y));
        const ratio = Math.sqrt((trace + delta) / (trace - delta));
        sum += s * ratio;
        area += s;
        mapped += det;
        peak = Math.max(peak, ratio);
    }
    return { mean: sum / area, peak, density: mapped / (area * atlas.scale ** 2) };
}

function surfaceUnchanged(raw, packed) {
    const before = topology(raw),
        after = topology(packed);
    assert.deepEqual(after.points, before.points);
    assert.deepEqual(after.corners, before.corners);
    assert.deepEqual(after.twin, before.twin);
    for (let i = 0; i < raw.indices.length; i++) {
        for (let d = 0; d < 3; d++)
            assert.equal(
                packed.normals[3 * packed.indices[i] + d],
                raw.normals[3 * raw.indices[i] + d]
            );
    }
    for (const v of packed.uvs) {
        assert.equal(v, Math.fround(v));
        assert.ok(v >= packed.atlas.padding && v <= 1 - packed.atlas.padding);
    }
}

for (const shape of [
    tube,
    { kind: 'sphere', segments: 64, rings: 32, radius: 1 },
    { kind: 'torus', radius: 2, tube: 0.4, segments: 48, rings: 20 },
    { kind: 'dome', radius: 1, radii: [0.9, 0.85], rings: 16, segments: 48 },
    arm,
]) {
    test(shape.kind + ' reduces area-weighted angular distortion without changing geometry', () => {
        const old = buildMesh(pack(shape, { source: 'box' })),
            packed = buildMesh(pack(shape));
        const a = distortion(old),
            b = distortion(packed);
        assert.ok(b.mean - 1 < 0.25 * (a.mean - 1));
        assert.ok(b.peak < a.peak);
        assert.ok(Math.abs(1 - b.density) < 1e-6);
        assert.equal(packed.atlas.source, 'conformal');
        assert.ok(packed.atlas.islands.every((island) => !island.fallback));
        assert.ok(packed.atlas.islands.length <= old.atlas.islands.length);
        assert.ok(packed.atlas.coverage > old.atlas.coverage);
        if (shape === tube) {
            assert.equal(packed.atlas.islands.length, 1);
            assert.ok(b.peak < 1.00001);
        }
        surfaceUnchanged(buildMesh(shape), packed);
    });
}

function column(mesh, x) {
    const t = indexed(mesh);
    return t.edges.flatMap((e, id) =>
        [e, next(e)].every((i) => t.points[t.corners[i]][0] === x) ? [id] : []
    );
}

function expectSeams(mesh, ids) {
    const { items } = inspectTopology(mesh, { kind: 'edge', ids, limit: 32 });
    assert.equal(items.length, ids.length);
    for (const edge of items) {
        assert.ok(edge.uvSeam);
        assert.equal(edge.normalSeam, false);
    }
}

test('open a textureless sleeve along one automatic or specified generator', () => {
    const t = topology(
        buildMesh({
            kind: 'lathe',
            segments: 32,
            profile: Array.from({ length: 13 }, (_, i) => [1, -1.8 + i * 0.3]),
            capped: false,
        })
    );
    const sleeve = { kind: 'mesh', positions: t.points.flat(), indices: [...t.corners] };
    const raw = buildMesh(sleeve),
        seams = column(raw, -1);
    assert.equal(seams.length, 12);
    const auto = buildMesh(pack(sleeve));
    const chosen = buildMesh(pack(sleeve, { seams }));
    assert.deepEqual(chosen, buildMesh(pack(sleeve, { seams: seams.toReversed() })));
    expectSeams(chosen, seams);
    for (const packed of [auto, chosen]) {
        assert.equal(packed.atlas.islands.length, 1);
        assert.equal(packed.positions.length, raw.positions.length + 13 * 3);
        assert.ok(distortion(packed).peak < 1.00001);
        surfaceUnchanged(raw, packed);
    }
});

test('preserve sharp caps while unfolding a cylindrical side across several projection axes', () => {
    const shape = { kind: 'cylinder', radius: 1, height: 3, segments: 48 };
    const packed = buildMesh(pack(shape));
    assert.deepEqual(
        packed.atlas.islands.map((v) => v.triangles).sort((a, b) => a - b),
        [48, 48, 96]
    );
    assert.ok(distortion(packed).peak < 1.00001);
    surfaceUnchanged(buildMesh(shape), packed);
});

function center(mesh, triangle) {
    const ids = mesh.indices.slice(3 * triangle, 3 * triangle + 3);
    return [0, 1].map((k) => ids.reduce((sum, id) => sum + mesh.uvs[2 * id + k] / 3, 0));
}

test('authored seam splits a plane along inspected edges with two isolated gutters', () => {
    const raw = buildMesh(sheet),
        seams = column(raw, 0);
    const recipe = pack(sheet, { seams, padding: 0.01, rotate: false });
    const packed = buildMesh(recipe);
    assert.equal(seams.length, 4);
    assert.deepEqual(packed, buildMesh(recipe));
    assert.equal(packed.positions.length - raw.positions.length, 5 * 3);
    assert.deepEqual(
        packed.atlas.islands.map((v) => v.triangles),
        [16, 16]
    );
    expectSeams(packed, seams);
    surfaceUnchanged(raw, packed);
    for (let triangle = 0; triangle < 32; triangle++) {
        const { island } = inspectUV(packed, { triangle });
        const { hits, total } = inspectUV(packed, { point: center(packed, triangle) });
        assert.equal(total, 1);
        assert.equal(hits[0].triangle, triangle);
        assert.equal(hits[0].island, island.id);
        assert.equal(island.source, 'conformal');
        assert.equal(island.fallback, undefined);
    }
});

test('a fallback for one interior cut leaves other patches conformal through garment fitting', () => {
    const raw = buildMesh(sheet);
    const seams = [column(raw, 0)[1]];
    const shape = {
        kind: 'mesh',
        positions: [...raw.positions, 3, 0, 0, 4, 0.3, 0, 3, 1, 0.4],
        indices: [...raw.indices, 25, 26, 27],
    };
    const packed = buildMesh(pack(shape, { seams }));
    expectSeams(packed, seams);
    assert.equal(packed.atlas.islands.length, 3);
    for (const island of packed.atlas.islands) {
        const info = inspectUV(packed, { triangle: island.firstTriangle }).island;
        assert.equal(info.source, 'conformal');
        assert.equal(info.fallback, island.firstTriangle === 32 ? undefined : 'box');
    }
    const { mesh } = conformMesh(packed, packed, {});
    assert.deepEqual(mesh.atlas, packed.atlas);
    assert.notEqual(mesh.atlas.islands[0], packed.atlas.islands[0]);
});

test('fallback on ill-conditioned but valid geometry is deterministic and visible', () => {
    const recipe = pack(
        { kind: 'mesh', positions: [0, 0, 0, 10000, 0, 0, 0, 1e-6, 0], indices: [0, 1, 2] },
        { padding: 1 / 16384 }
    );
    const mesh = buildMesh(recipe);
    assert.deepEqual(mesh, buildMesh(recipe));
    assert.equal(inspectUV(mesh, { triangle: 0 }).island.fallback, 'box');
    assert.equal(inspectUV(mesh, { point: center(mesh, 0) }).total, 1);
});

test('split a helical strip that overlaps itself in the plane despite local positive area', () => {
    const positions = [],
        indices = [];
    for (let j = 0; j <= 3; j++)
        for (let i = 0; i <= 72; i++) {
            const angle = (Math.PI * i) / 12;
            positions.push((1 + j / 3) * Math.cos(angle), (1 + j / 3) * Math.sin(angle), i / 288);
            if (i === 72 || j === 3) continue;
            const a = j * 73 + i;
            indices.push(a, a + 1, a + 74, a, a + 74, a + 73);
        }
    const mesh = buildMesh(pack({ kind: 'mesh', positions, indices }));
    assert.ok(mesh.atlas.islands.length >= 3);
    const probes = Array.from(mesh.atlas.islandByFace, (_, i) => center(mesh, i));
    for (let i = 0; i < probes.length; i += 64) {
        const { counts, collapsed } = inspectUV(mesh, { points: probes.slice(i, i + 64) });
        assert.equal(collapsed, 0);
        assert.ok(counts.every((n) => n === 1));
    }
});

test('budget before the solve, validate actual edge IDs and guard changes to cage topology', () => {
    for (const seams of [
        [],
        [-1],
        [0.5],
        [1, 1],
        Array.from({ length: 257 }, (_, i) => i),
        [NaN],
        null,
    ]) {
        assert.throws(() => estimateMesh(pack(sheet, { seams })), RangeError);
    }
    for (const source of ['box', 'uv', undefined]) {
        assert.throws(() => estimateMesh(pack(sheet, { source, seams: [0] })), /conformal/);
    }
    assert.throws(() => buildMesh(pack(sheet, { seams: [57] })), /outside welded mesh/);
    const large = { ...sheet, rings: 160, segments: 128 };
    assert.deepEqual(estimateMesh(pack(large)), estimateMesh(large));
    assert.throws(() => estimateMesh(pack(large, { seams: [0] })), /32768/);
    assert.throws(
        () => estimateMesh(pack({ kind: 'sphere', radius: 1, segments: 160, rings: 120 })),
        /32768/
    );
    const cage = {
        kind: 'cage',
        levels: 0,
        positions: [-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, -1],
        quads: [0, 1, 2, 3],
    };
    assert.throws(
        () =>
            applyCageTopologyEdit(pack(cage, { seams: [2] }), {
                op: 'cutLoop',
                id: 'shell',
                edge: [0, 1],
            }),
        /indexed UV seams/
    );
});
