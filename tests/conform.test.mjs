import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh, inspectTopology } from '../src/geometry/index.ts';
import { conformMesh, conformRecipe, validateConformOptions } from '../src/geometry/conform.ts';
import { dot, offset, position } from '../src/geometry/math.ts';
import { SurfaceIndex } from '../src/geometry/proximity.ts';
import { topology } from '../src/geometry/topology.ts';
import { bindSkin } from '../src/skin.ts';

const arm = buildMesh({
    kind: 'implicit',
    resolution: 64,
    blend: 0.08,
    parts: [
        { kind: 'capsule', start: [0, -1, 0], end: [0, 0, 0], radius: [0.18, 0.24] },
        { kind: 'capsule', start: [0, 0, 0], end: [0, 1, 0], radius: [0.24, 0.165] },
        { kind: 'ellipsoid', center: [0.09, 0.39, 0], radii: [0.21, 0.4, 0.21] },
    ],
});
function sleeve(radius, rings = 24, segments = 32, modifiers = []) {
    return buildMesh({
        kind: 'lathe',
        capped: false,
        segments,
        modifiers,
        profile: Array.from({ length: rings + 1 }, (_, i) => [radius, -0.85 + (i * 1.7) / rings]),
    });
}
const sheet = (n = 8, size = 2) =>
    buildMesh({ kind: 'plane', segments: n, rings: n, size: [size, size] });
const floor = sheet(2, 4);
const raised = (mesh, amount) => ({
    ...mesh,
    positions: mesh.positions.map((v, k) => (k % 3 === 1 ? v + amount : v)),
});

test('a sleeve follows the muscle and preserves skin weights, IDs and shading across its UV cut', () => {
    const source = sleeve(0.324),
        copy = structuredClone(source);
    const { mesh, report } = conformMesh(source, arm, { gap: 0.024 });
    assert.deepEqual(source, copy);
    assert.equal(report.vertices, 800);
    assert.equal(report.matched, 800);
    assert.equal(report.moved, 800);
    assert.equal(report.missed, 0);
    assert.ok(report.meanErrorAfter < report.meanErrorBefore * 0.01);
    assert.ok(report.minGap > 0.0235 && report.maxErrorAfter < 0.003);
    assert.ok(report.work < 200000);
    assert.deepEqual(mesh.uvs, source.uvs);
    assert.deepEqual(mesh.indices, source.indices);
    const before = topology(source),
        after = topology(mesh);
    assert.deepEqual(after.ids, before.ids);
    assert.deepEqual(after.boundary, before.boundary);
    const actual = new SurfaceIndex(mesh).clearance(new SurfaceIndex(arm));
    assert.ok(actual.distance > 0.02 && actual.distance <= report.minGap);
    const recipe = conformRecipe(mesh);
    assert.equal(recipe.smoothSeams.length, 25);
    const reopened = buildMesh(JSON.parse(JSON.stringify(recipe)));
    assert.deepEqual(reopened.uvs, mesh.uvs);
    const skin = bindSkin(reopened, {
        bones: [
            { start: [0, -1, 0], end: [0, 0, 0], radius: 0.55 },
            { start: [0, 0, 0], end: [0, 1, 0], radius: 0.55 },
        ],
    });
    assert.equal(skin.uncovered, 0);
    for (const [a, b] of recipe.smoothSeams) {
        assert.notEqual(mesh.uvs[2 * a], mesh.uvs[2 * b]);
        assert.deepEqual(position(mesh.normals, a), position(mesh.normals, b));
        assert.deepEqual(position(reopened.normals, a), position(reopened.normals, b));
        assert.deepEqual(position(reopened.positions, a), position(reopened.positions, b));
        assert.deepEqual(
            skin.weights.slice(4 * a, 4 * a + 4),
            skin.weights.slice(4 * b, 4 * b + 4)
        );
        assert.deepEqual(skin.bones.slice(4 * a, 4 * a + 4), skin.bones.slice(4 * b, 4 * b + 4));
    }
});

test('push removes local penetrations, leaves already clear points untouched and does not cross the body', () => {
    const source = sleeve(0.23),
        gap = 0.024;
    const { mesh, report } = conformMesh(source, arm, {
        gap,
        mode: 'push',
        smooth: 0.8,
        iterations: 4,
    });
    assert.ok(report.moved > 500 && report.moved < 600);
    assert.equal(report.belowGap, 0);
    assert.ok(report.maxErrorAfter < 1e-7);
    const index = new SurfaceIndex(arm);
    const before = topology(source).points,
        after = topology(mesh).points;
    let unchanged = 0;
    for (let i = 0; i < before.length; i++) {
        const hit = index.closest(before[i]);
        if (dot(offset(before[i], hit.point, -1), hit.normal) < gap) continue;
        unchanged++;
        assert.deepEqual(after[i], before[i]);
    }
    assert.equal(unchanged, report.vertices - report.moved);
    assert.equal(index.clearance(new SurfaceIndex(source), 0).distance, 0);
    assert.ok(index.clearance(new SurfaceIndex(mesh)).distance > 0.019);
});

test('welded selection, pins and an initial distance gate are stable over multiple passes', () => {
    const source = sheet(4);
    for (let i = 0; i < 25; i++) source.positions[3 * i + 1] = 0.5 + 0.25 * source.positions[3 * i];
    const opts = {
        gap: -0.125,
        strength: 0.5,
        iterations: 2,
        maxDistance: 0.5,
        vertices: [14, 10, 12, 11, 13],
        pinned: [11],
    };
    const result = conformMesh(source, floor, opts);
    assert.deepEqual(
        result,
        conformMesh(source, floor, { ...opts, vertices: [10, 11, 12, 13, 14] })
    );
    const { mesh, report } = result;
    assert.equal(report.selected, 4);
    assert.equal(report.pinned, 1);
    assert.equal(report.matched, 2);
    assert.equal(report.missed, 2);
    assert.equal(report.moved, 2);
    assert.equal(mesh.positions[31], -0.03125);
    assert.equal(mesh.positions[37], 0.03125);
    for (let i = 0; i < 25; i++)
        if (i !== 10 && i !== 12)
            assert.deepEqual(position(mesh.positions, i), position(source.positions, i));
    const negative = conformMesh(raised(sheet(), 0.25), floor, { gap: -0.125 });
    assert.equal(negative.report.minGap, -0.125);
    assert.equal(negative.report.meanErrorAfter, 0);
});

test('smoothing relaxes displacements without shrinking a translation or overshooting a nearby sheet', () => {
    const plane = raised(sheet(), 0.5);
    const moved = conformMesh(plane, floor, { smooth: 1, gap: 0.125 });
    assert.equal(moved.report.minGap, 0.125);
    assert.equal(moved.report.maxMove, 0.375);
    assert.deepEqual(moved.mesh.normals, plane.normals);
    const ridge = sheet();
    ridge.positions[121] = 0.5;
    const smooth = conformMesh(ridge, floor, { smooth: 1 });
    assert.equal(smooth.report.moved, 1);
    assert.equal(smooth.mesh.positions[121], 0.25);
    assert.equal(smooth.report.belowGap, 0);
    const pinned = conformMesh(plane, floor, { smooth: 0.9, pinned: [40] });
    assert.equal(pinned.mesh.positions[121], 0.5);
    assert.ok(pinned.mesh.positions[118] > 0 && pinned.mesh.positions[118] < 0.5);
});

test('hard seams stay separate and UV chart metadata remains independent', () => {
    const box = buildMesh({ kind: 'box', size: [1, 1, 1] });
    const sphere = buildMesh({ kind: 'sphere', radius: 0.9, segments: 32 });
    const fit = conformMesh(box, sphere, { gap: 0.02 });
    const recipe = conformRecipe(fit.mesh);
    assert.ok(!('smoothSeams' in recipe));
    const copies = inspectTopology(buildMesh(recipe), { kind: 'vertex', ids: [0] }).items[0].copies;
    assert.equal(copies.length, 3);
    assert.ok(Math.abs(dot(copies[0].normal, copies[1].normal)) < 0.01);
    // The local gap is measured at corners. A coarse face can still cut
    // through the sphere, independently detectable by triangle clearance.
    assert.ok(fit.report.minGap > 0.019);
    assert.equal(new SurfaceIndex(fit.mesh).clearance(new SurfaceIndex(sphere), 0).distance, 0);
    const uv = sleeve(0.3, 10, 16, [{ kind: 'packUV' }]);
    const { mesh } = conformMesh(uv, arm, { gap: 0.024 });
    assert.deepEqual(mesh.atlas, uv.atlas);
    assert.notEqual(mesh.atlas.islandByFace, uv.atlas.islandByFace);
    assert.notEqual(mesh.atlas.islands[0].origin, uv.atlas.islands[0].origin);
    assert.deepEqual(mesh.uvs, uv.uvs);
    assert.equal(conformRecipe(mesh).smoothSeams.length, 55);
});

test('masks affect every UV copy and an inactive fit returns an independent snapshot', () => {
    const s = sleeve(0.324),
        t = topology(s);
    const id = t.ids[0];
    const { mesh, report } = conformMesh(s, arm, { vertices: [id], strength: 0.1 });
    assert.equal(report.moved, 1);
    const changed = [];
    for (let i = 0; i < t.ids.length; i++) {
        const before = position(s.positions, i),
            after = position(mesh.positions, i);
        if (before.some((v, k) => v !== after[k])) changed.push(i);
    }
    assert.deepEqual(changed, [0, 32]);
    const noop = conformMesh(s, arm, { strength: 0 });
    assert.equal(noop.report.moved, 0);
    assert.deepEqual(noop.mesh, s);
    noop.mesh.positions.fill(0);
    assert.notDeepEqual(noop.mesh, s);
    const saved = conformRecipe(s);
    saved.indices[0] = 23;
    assert.notEqual(saved.indices[0], s.indices[0]);
});

test('an endpoint collapse and a hidden mid-step fold both reject without mutating the source', () => {
    const large = sheet(8, 4);
    assert.throws(() => conformMesh(large, sheet(2, 1)), /fold or collapse/);
    const face = buildMesh({
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        indices: [0, 1, 2],
    });
    const target = { ...face, normals: [0, 0, 1, -0.8, 0, 0.6, 0, -0.8, 0.6] };
    const before = structuredClone(face);
    // Both projected edges reverse. The final normal alone would pass.
    assert.throws(() => conformMesh(face, target, { gap: 2.5 }), /fold or collapse face 0/);
    assert.deepEqual(face, before);
    assert.ok(conformMesh(face, target, { gap: 2.5, strength: 0.1 }).report.moved === 3);
});

test('a folded pleat cannot be pushed through its adjacent face even when both normals remain forward', () => {
    const pleat = buildMesh({
        kind: 'mesh',
        positions: [0, -1, 0, 0, 1, 0, -0.1, 0, 1, 0.1, 0, 1],
        indices: [0, 1, 2, 1, 0, 3],
    });
    const target = buildMesh({
        kind: 'mesh',
        positions: [0.2, -2, -2, 0.2, 2, -2, 0.2, -2, 2, 0.2, 2, 2],
        indices: [0, 1, 2, 1, 3, 2],
    });
    assert.throws(() => conformMesh(pleat, target, { vertices: [2] }), /folded edge/);
    assert.equal(conformMesh(pleat, target, { vertices: [2], strength: 0.25 }).report.moved, 1);
});

test('smooth seam records are sparse, direct and position checked before generation', () => {
    const recipe = conformRecipe(sleeve(0.3, 4, 8));
    assert.equal(inspectMesh(buildMesh(recipe)).boundaryEdges, 16);
    const [slot, first] = recipe.smoothSeams[0];
    const extended = {
        ...recipe,
        positions: [...recipe.positions, ...recipe.positions.slice(0, 3)],
        uvs: [...recipe.uvs, 0, 0],
    };
    const extra = recipe.positions.length / 3;
    assert.throws(() => estimateMesh({ ...extended, smoothSeams: [[extra, 0]] }), /Unused vertex/);
    for (const smoothSeams of [
        null,
        [[slot, slot]],
        [[first, slot]],
        [
            [slot, first],
            [slot, first],
        ],
        [[slot, first + 1]],
        [[slot, first, 1]],
        [
            [extra, slot],
            [slot, first],
        ],
        [[extra + 1, slot]],
    ])
        assert.throws(() => estimateMesh({ ...extended, smoothSeams }), RangeError);
});

test('invalid selectors, unreachable targets and excessive work fail explicitly', () => {
    const s = sheet(4);
    for (const bad of [
        null,
        { mode: 'slide' },
        { smooth: 1.1 },
        { gap: NaN },
        { iterations: 9 },
        { strength: -1 },
        { vertices: [] },
        { vertices: [3, 3] },
        { vertices: [-1] },
        { pinned: [1, 1] },
        { pinned: Array(4097).fill(1) },
        { maxDistance: Infinity },
        { maxDistance: -1 },
        { typo: 1 },
    ]) {
        assert.throws(() => validateConformOptions(bad), RangeError);
    }
    assert.throws(() => conformMesh(s, floor, { vertices: [25] }), RangeError);
    assert.throws(() => conformMesh(s, floor, { vertices: [1], pinned: [1] }), /pinned/);
    assert.throws(() => conformMesh(raised(s, 1), floor, { maxDistance: 0.5 }), /missed/);
    assert.throws(() => conformMesh(sheet(190), floor, { iterations: 8 }), /face budget/);
    assert.throws(() => conformMesh(sheet(175), floor, { iterations: 8 }), /query budget/);
});
