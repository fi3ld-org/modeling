import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyCageTopologyEdit,
    applyCageTransform,
    buildMesh,
    inspectMesh,
    inspectQuadPlan,
    pickMesh,
    quadCage,
} from '../src/geometry/index.ts';

function signature(mesh) {
    const triangles = [];
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const corners = mesh.indices
            .slice(i, i + 3)
            .map((id) =>
                [
                    ...mesh.positions.slice(3 * id, 3 * id + 3),
                    ...mesh.uvs.slice(2 * id, 2 * id + 2),
                ].join(',')
            );
        const rotations = corners.map((_, k) =>
            [...corners.slice(k), ...corners.slice(0, k)].join('/')
        );
        triangles.push(rotations.sort()[0]);
    }
    return triangles.sort();
}

function scan(columns, rows, { warp = false, chart = false, alternate = false, tab } = {}) {
    const positions = [],
        indices = [],
        uvs = [];
    function add(u, v) {
        positions.push(u, warp ? 0.2 * u * v : 0, -v);
        uvs.push(u, chart ? v * (1 + 0.2 * u) : v);
    }
    for (let j = 0; j <= rows; j++)
        for (let i = 0; i <= columns; i++) {
            add(i / columns, j / rows);
            if (i === columns || j === rows) continue;
            const a = j * (columns + 1) + i,
                b = a + columns + 1;
            if (alternate && (i + j) % 2) indices.push(a, a + 1, b, b, a + 1, b + 1);
            else indices.push(a, a + 1, b + 1, a, b + 1, b);
        }
    if (tab) {
        const id = positions.length / 3,
            a = tab === 'top' ? 5 : 5 * (columns + 1);
        if (tab === 'top') {
            add(5.5 / columns, -1 / rows);
            indices.push(a + 1, a, id);
        } else {
            add(-1 / columns, 5.5 / rows);
            indices.push(a, a + columns + 1, id);
        }
    }
    return buildMesh({ kind: 'mesh', positions, indices, uvs });
}

test('a warped scan recovers the complete rectangular quad flow across alternating diagonals', () => {
    const mesh = scan(32, 24, { warp: true, alternate: true });
    const before = structuredClone(mesh);
    const plan = inspectQuadPlan(mesh);
    assert.deepEqual(plan, {
        triangles: 1536,
        pairs: 768,
        unmatched: 0,
        splitPairs: 0,
        points: 825,
        quads: 768,
        creases: 0,
    });
    const cage = quadCage(mesh, { mode: 'pairs' });
    assert.deepEqual(mesh, before);
    assert.deepEqual(cage, quadCage(mesh));
    assert.deepEqual(signature(buildMesh(cage)), signature(mesh));
    for (let i = 0; i < cage.quads.length; i += 4) {
        const quad = cage.quads.slice(i, i + 4).sort((a, b) => a - b);
        const a = quad[0];
        assert.deepEqual(quad, [a, a + 1, a + 33, a + 34]);
    }
});

test('a converted sharp box can be cut, extruded, shaped and subdivided', () => {
    const source = buildMesh({ kind: 'box', size: [2, 2, 2] });
    const box = quadCage(source, { levels: 1 });
    assert.equal(box.positions.length / 3, 8);
    assert.equal(box.quads.length / 4, 6);
    assert.equal(box.creases.length, 12);
    assert.deepEqual(signature(buildMesh({ ...box, levels: 0 })), signature(source));
    const cut = applyCageTopologyEdit(box, {
        op: 'cutLoop',
        id: 'box',
        edge: box.quads.slice(0, 2),
    });
    assert.equal(cut.quads.length / 4, 10);
    const raised = applyCageTopologyEdit(cut, {
        op: 'extendQuads',
        id: 'box',
        quads: [0],
        distance: 0.25,
        sharp: true,
    });
    const moved = applyCageTransform(raised, {
        op: 'shapeCage',
        id: 'box',
        points: [0],
        move: [0.01, 0.01, 0.01],
    });
    const report = inspectMesh(buildMesh(moved));
    assert.ok(report.closed && report.eulerCharacteristic === 2 && report.signedVolume > 8);
});

test('round UV seams and polar fans retain exact oriented triangles with no cuts', () => {
    for (const recipe of [
        { kind: 'sphere', radius: 1 },
        { kind: 'torus', radius: 1, tube: 0.3 },
    ]) {
        const mesh = buildMesh(recipe);
        const cage = quadCage(mesh, { mode: 'pairs' });
        assert.equal(cage.creases, undefined);
        assert.equal(cage.quads.length / 4, mesh.indices.length / 6);
        assert.deepEqual(signature(buildMesh(cage)), signature(mesh));
        const refined = buildMesh(quadCage(mesh, { levels: 1 }));
        assert.ok(inspectMesh(refined).closed);
        const slots = new Map();
        let seam = 0;
        for (let i = 0; i < refined.positions.length; i += 3) {
            const key = refined.positions.slice(i, i + 3).join();
            if (slots.has(key)) {
                const j = slots.get(key);
                assert.deepEqual(refined.normals.slice(i, i + 3), refined.normals.slice(j, j + 3));
                seam++;
            }
            slots.set(key, i);
        }
        assert.ok(seam >= 8);
    }
});

test('one unmatched face triggers only the required strip, preserving the original warped surface and UVs', () => {
    for (const tab of ['top', 'left'])
        for (const options of [{}, { warp: true }, { chart: true }]) {
            const mesh = scan(16, 12, { ...options, tab });
            const plan = inspectQuadPlan(mesh, { mode: 'pairs' });
            const span = tab === 'top' ? 12 : 16;
            assert.equal(plan.unmatched, 1);
            assert.equal(plan.firstUnmatched, 384);
            assert.equal(plan.splitPairs, span);
            assert.equal(plan.quads, 192 + 3 + span * (options.warp || options.chart ? 3 : 1));
            assert.throws(() => quadCage(mesh, { mode: 'pairs' }), /first face 384.*mode auto/);
            const cage = quadCage(mesh);
            assert.equal(cage.positions.length / 3, plan.points);
            const result = buildMesh(cage);
            const a = inspectMesh(mesh),
                b = inspectMesh(result);
            assert.equal(b.eulerCharacteristic, 1);
            assert.equal(b.boundaryEdges, a.boundaryEdges + 3);
            assert.ok(Math.abs(a.area - b.area) < 1e-6);
            for (let i = 0; i < 7; i++) {
                const ray =
                    tab === 'top'
                        ? [(5.16 + 0.1 * i) / 16, 1, -0.078 * i - 0.075]
                        : [0.072 * i + 0.086, 1, -(5.16 + 0.1 * i) / 12];
                const before = pickMesh(mesh, ray, [0, -1, 0]),
                    after = pickMesh(result, ray, [0, -1, 0]);
                assert.ok(Math.abs(before.distance - after.distance) < 1e-6);
                assert.ok(before.uv.every((v, k) => Math.abs(v - after.uv[k]) < 1e-6));
            }
            assert.equal(inspectMesh(buildMesh({ ...cage, levels: 1 })).eulerCharacteristic, 1);
        }
});

test('a split chart retains both UV traces and distinguishes a shading cut from a texture seam', () => {
    const mesh = buildMesh({
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0],
        indices: [0, 1, 2, 3, 4, 5],
        uvs: [0, 0, 1, 0, 1, 1, 2, 0, 3, 1, 2, 1],
    });
    const cage = quadCage(mesh);
    assert.equal(cage.quads.length / 4, 6);
    assert.equal(cage.creases, undefined);
    const trace = [];
    for (let k = 0; k < cage.quads.length; k++) {
        const i = 3 * cage.quads[k];
        if (cage.positions[i] === 0.5 && cage.positions[i + 1] === 0.5)
            trace.push(cage.cornerUVs[2 * k]);
    }
    assert.deepEqual([...new Set(trace)].sort(), [0.5, 2.5]);
    mesh.normals[9] = 1;
    assert.equal(quadCage(mesh).creases.length, 2);
});

test('separate angle thresholds, split mode and capacity limits are explicit', () => {
    const mesh = buildMesh({
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0.2, 0, 1, 0],
        indices: [0, 1, 2, 0, 2, 3],
    });
    assert.equal(inspectQuadPlan(mesh).pairs, 1);
    assert.equal(inspectQuadPlan(mesh, { maxAngle: 0 }).unmatched, 2);
    assert.equal(inspectQuadPlan(mesh, { featureAngle: 0.05 }).creases, 2);
    assert.equal(quadCage(mesh, { mode: 'split' }).quads.length / 4, 6);
    for (const options of [
        { mode: 'bad' },
        { levels: 5 },
        { featureAngle: -1 },
        { maxAngle: NaN },
        { maxQuads: 0 },
        { extra: true },
    ]) {
        assert.throws(() => quadCage(mesh, options), RangeError);
    }
    assert.throws(() => quadCage(mesh, { mode: 'split', maxQuads: 5 }), /needs 6 control quads/);
    assert.throws(() => quadCage(scan(24, 16), { levels: 4 }), /subdivision budget/);
    assert.throws(() => inspectQuadPlan(scan(129, 128)), /32768 input triangles/);
    assert.throws(() => quadCage({ ...mesh, indices: [0, 1, 2, 0, 3, 2] }), /Inconsistent winding/);
});

test('a tiny fallback that collapses at render precision fails explicitly', () => {
    const step = 1 / 65536;
    const mesh = buildMesh({
        kind: 'mesh',
        positions: [128, 128, 0, 128 + step, 128, 0, 128, 128 + step, 0],
        indices: [0, 1, 2],
    });
    assert.throws(() => quadCage(mesh), /render precision/);
});
