import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, inspectMesh, inspectTopology } from '../src/geometry/index.ts';
import { bindSkin } from '../src/skin.ts';

// Independent CPU reference for two rigid transforms at the origin. Only positions are used
// in the measurements. The original vertex streams remain available for seam comparisons.
function pose(mesh, skin, angle, twist = false) {
    const c = Math.cos(angle),
        s = Math.sin(angle),
        positions = [];
    for (let i = 0; i < mesh.positions.length / 3; i++) {
        const [x, y, z] = mesh.positions.slice(3 * i, 3 * i + 3);
        const moved = twist ? [c * x + s * z, y, c * z - s * x] : [c * x - s * y, c * y + s * x, z];
        const point = [0, 0, 0];
        for (let j = 4 * i; j < 4 * i + 4; j++) {
            const p = skin.bones[j] === 0 ? [x, y, z] : moved;
            for (let k = 0; k < 3; k++) point[k] += skin.weights[j] * p[k];
        }
        positions.push(...point.map(Math.fround));
    }
    return { ...mesh, positions };
}

function faceAreas({ indices, positions }) {
    const areas = [];
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.slice(i, i + 3).map((v) => positions.slice(v * 3, v * 3 + 3));
        const [ax, ay, az] = b.map((v, k) => v - a[k]),
            [bx, by, bz] = c.map((v, k) => v - a[k]);
        areas.push(0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx));
    }
    return areas;
}

const cylinder = buildMesh({
    kind: 'lathe',
    segments: 16,
    profile: Array.from({ length: 33 }, (_, i) => [0.1, (i - 16) / 16]),
});
const bones = [
    { start: [0, -1, 0], end: [0, 0, 0], radius: 0.25 },
    { start: [0, 0, 0], end: [0, 1, 0], radius: 0.25 },
];

function paintedEnds(mesh) {
    const ends = [[], []];
    let cursor = 0;
    do {
        const page = inspectTopology(mesh, { kind: 'vertex', offset: cursor, limit: 32 });
        for (const v of page.items) {
            if (v.position[1] === -1) ends[0].push(v.id);
            if (v.position[1] === 1) ends[1].push(v.id);
        }
        cursor = page.nextOffset;
    } while (cursor !== undefined);
    return ends.map((vertices, i) => ({ vertices, weights: [[i, 1]] }));
}

function upperWeight(skin, id) {
    for (let j = 4 * id; j < 4 * id + 4; j++) if (skin.bones[j] === 1) return skin.weights[j];
    return 0;
}

function sectionArea(mesh) {
    const ring = [];
    for (let i = 0; i < cylinder.positions.length; i += 3)
        if (cylinder.positions[i + 1] === 0) ring.push(mesh.positions.slice(i, i + 3));
    const area = [0, 0, 0];
    for (let i = 1; i < ring.length; i++) {
        const [x, y, z] = ring[i - 1],
            [a, b, c] = ring[i];
        area[0] += y * c - z * b;
        area[1] += z * a - x * c;
        area[2] += x * b - y * a;
    }
    return Math.hypot(...area) / 2;
}

function verifyPose(mesh, angle, twist) {
    const c = Math.cos(angle),
        s = Math.sin(angle);
    const copies = new Map();
    for (let i = 0; i < cylinder.positions.length; i += 3) {
        const [x, y, z] = cylinder.positions.slice(i, i + 3);
        const p = mesh.positions.slice(i, i + 3);
        const key = [x, y, z].join();
        if (copies.has(key)) assert.deepEqual(p, copies.get(key));
        else copies.set(key, p);
        if (y === -1) assert.deepEqual(p, [x, y, z]);
        if (y === 1) {
            const expected = twist
                ? [c * x + s * z, y, c * z - s * x]
                : [c * x - s * y, c * y + s * x, z];
            assert.ok(Math.hypot(...p.map((v, k) => v - expected[k])) < 1e-7);
        }
    }
    const report = inspectMesh(mesh);
    assert.equal(report.closed, true);
    assert.equal(report.degenerateTriangles, 0);
    assert.equal(report.weldedVertices, copies.size);
    const restAreas = faceAreas(cylinder);
    const ratios = faceAreas(mesh).map((a, i) => a / restAreas[i]);
    assert.ok(Math.min(...ratios) > 0.46);
    assert.ok(Math.max(...ratios) < 1.46);
    // Linear blending contracts the midpoint section. Check the expected amount for a
    // two-bone elbow and for axial twist, independently of total enclosed volume.
    const expected = Math.cos(angle / 2) ** (twist ? 2 : 1);
    assert.ok(Math.abs(sectionArea(mesh) / sectionArea(cylinder) - expected) < 1e-6);
    return report.signedVolume / inspectMesh(cylinder).signedVolume;
}

test('two-bone blending stays symmetric, monotone and bounded across neighboring rings', () => {
    const skin = bindSkin(cylinder, { bones });
    assert.equal(skin.uncovered, 0);
    const rows = new Map();
    let maxStep = 0;
    for (let i = 0; i < cylinder.positions.length / 3; i++) {
        const y = cylinder.positions[3 * i + 1],
            w = upperWeight(skin, i);
        if (rows.has(y)) assert.ok(Math.abs(rows.get(y) - w) < 1e-7);
        rows.set(y, w);
    }
    assert.equal(rows.get(0), 0.5);
    for (const [y, w] of rows) {
        assert.ok(Math.abs(1 - w - rows.get(-y)) < 1e-7);
        if (y > -1) assert.ok(w >= rows.get(y - 1 / 16));
    }
    for (let i = 0; i < cylinder.indices.length; i++) {
        const j = i % 3 === 2 ? i - 2 : i + 1;
        const delta =
            upperWeight(skin, cylinder.indices[i]) - upperWeight(skin, cylinder.indices[j]);
        maxStep = Math.max(maxStep, Math.abs(delta));
    }
    assert.ok(maxStep < 0.14);
});

test('a capped sleeve remains welded through flexion and torsion, with measured thickness and volume loss', () => {
    const skin = bindSkin(cylinder, { bones, paint: paintedEnds(cylinder) });
    assert.equal(skin.painted, 34);
    assert.equal(skin.uncovered, 0);
    for (const angle of [0, Math.PI / 4, Math.PI / 2]) {
        const bent = verifyPose(pose(cylinder, skin, angle), angle, false);
        const twisted = verifyPose(pose(cylinder, skin, angle, true), angle, true);
        assert.ok(bent > 0.938 && bent <= 1.000001);
        assert.ok(twisted > 0.877 && twisted <= 1.000001);
    }
});

test('painting isolates two close surfaces when distance alone would pull the other panel along', () => {
    const mesh = buildMesh({
        kind: 'mesh',
        positions: [
            -0.1, -1, -0.1, 0.1, -1, -0.1, 0.1, 1, -0.1, -0.1, 1, -0.1, -0.1, -1, 0.1, 0.1, -1, 0.1,
            0.1, 1, 0.1, -0.1, 1, 0.1,
        ],
        indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
    });
    const layers = [-0.1, 0.1].map((z) => ({ start: [0, -1, z], end: [0, 1, z], radius: 0.5 }));
    const auto = pose(mesh, bindSkin(mesh, { bones: layers }), Math.PI / 2);
    assert.ok(Math.abs(auto.positions[0] - mesh.positions[0]) > 0.4);
    const paint = [
        { vertices: [0, 1, 2, 3], weights: [[0, 1]] },
        { vertices: [4, 5, 6, 7], weights: [[1, 1]] },
    ];
    const rigid = pose(mesh, bindSkin(mesh, { bones: layers, paint }), Math.PI / 2);
    assert.deepEqual(rigid.positions.slice(0, 12), mesh.positions.slice(0, 12));
    assert.equal(rigid.positions[12], 1);
    assert.equal(rigid.positions[13], mesh.positions[12]);
});
