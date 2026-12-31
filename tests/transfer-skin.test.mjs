import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh } from '../src/geometry/index.ts';
import { topology } from '../src/geometry/topology.ts';
import { bindSkin } from '../src/skin.ts';
import { transferSkin, validateTransferSkinOptions } from '../src/skin/transfer.ts';

function sheet(n = 1, y = 0) {
    const plane = buildMesh({ kind: 'plane', segments: n, rings: n, size: [2, 2] });
    for (let i = 1; i < plane.positions.length; i += 3) plane.positions[i] = y;
    return plane;
}
const anchors = Array.from({ length: 2 }, () => ({ start: [0, 0, 0], radius: 2 }));
const one = { bones: anchors, paint: [{ vertices: [0, 1, 2, 3], weights: [[0, 1]] }] };
const plane = sheet();

test('the first compatible side wins between closely spaced opposite-facing layers', () => {
    const source = buildMesh({
        kind: 'mesh',
        positions: [...plane.positions, ...sheet(1, 0.1).positions],
        indices: [...plane.indices, ...plane.indices.map((i) => i + 4).reverse()],
    });
    const donor = {
        bones: anchors,
        paint: [one.paint[0], { vertices: [4, 5, 6, 7], weights: [[1, 1]] }],
    };
    const target = sheet(2, 0.08);
    const fit = transferSkin(source, target, donor, { minAlignment: 1 });
    assert.equal(fit.report.realigned, 9);
    assert.ok(Math.abs(fit.report.meanDistance - 0.08) < 1e-7);
    assert.deepEqual(fit.binding.paint[0].weights, [[0, 1]]);
    const inside = transferSkin(source, target, donor, { minAlignment: -1 });
    assert.equal(inside.report.realigned, 0);
    assert.ok(Math.abs(inside.report.maxDistance - 0.02) < 1e-7);
    assert.deepEqual(inside.binding.paint[0].weights, [[1, 1]]);
    assert.throws(() => transferSkin(source, target, donor, { maxDistance: 0.03 }), /missed 9/);
    const automatic = transferSkin(source, target, donor, {
        maxDistance: 0.03,
        fallback: 'anchors',
    });
    assert.equal(automatic.report.missed, 9);
    assert.equal(automatic.report.fallback, 9);
    assert.equal(automatic.report.matched, 0);
    assert.deepEqual(automatic.binding, { bones: anchors });
});

test('one transfer per welded point across flat normals and UV seams', () => {
    const cube = buildMesh({ kind: 'box', size: [1, 1, 1] });
    const target = buildMesh({ kind: 'box', size: [1.1, 1.1, 1.1] });
    const donor = {
        bones: anchors,
        paint: [
            { vertices: [0, 2, 4, 6], weights: [[0, 1]] },
            { vertices: [1, 3, 5, 7], weights: [[1, 1]] },
        ],
    };
    const copy = structuredClone([cube, target, donor]);
    const vertices = [7, 5, 3, 1, 6, 2, 4, 0];
    const fit = transferSkin(cube, target, donor, { vertices });
    assert.deepEqual(fit, transferSkin(cube, target, donor));
    assert.deepEqual([cube, target, donor], copy);
    assert.equal(fit.report.vertices, 8);
    assert.equal(fit.report.matched, 8);
    assert.equal(fit.report.added, 8);
    assert.equal(fit.binding.paint.length, 2);
    const bound = bindSkin(target, fit.binding);
    const graph = topology(target);
    assert.equal(graph.ids.length, 24);
    graph.ids.forEach((v, i) => {
        assert.equal(bound.bones[4 * i], v % 2);
        assert.equal(bound.weights[4 * i], 1);
    });
});

test('combines common joints across a triangle before ranking, tie breaking and renormalizing', () => {
    const triangle = (positions) => buildMesh({ kind: 'mesh', positions, indices: [0, 1, 2] });
    const source = triangle([0, 0, 0, 3, 0, 0, 0, 3, 0]),
        target = triangle([1, 1, 0.1, 1.125, 1, 0.1, 1, 1.125, 0.1]);
    const strokes = (rows) =>
        rows.map((row, id) => ({ vertices: [id], weights: row.map((i) => [i, 1]) }));
    const both = transferSkin(
        source,
        target,
        { bones: anchors, paint: strokes([[0], [1], [0, 1]]) },
        { vertices: [0] }
    );
    assert.equal(both.report.added, 0);
    assert.equal(both.report.maxError, 0);
    const bones = Array.from({ length: 12 }, (_, i) => ({
        start: [0, 0, 0],
        radius: i >= 8 ? 3 : 1,
    }));
    const donor = {
        bones,
        paint: strokes([
            [8, 4, 0, 11],
            [1, 3, 5, 7],
            [2, 6, 9, 10],
        ]),
    };
    const result = transferSkin(source, target, donor, { vertices: [0], tolerance: 0 });
    assert.equal(result.report.truncated, 1);
    assert.ok(Math.abs(result.report.maxDiscarded - 2 / 3) < 1e-7);
    assert.deepEqual(result.binding.paint, [
        {
            vertices: [0],
            weights: [
                [0, 0.25],
                [1, 0.25],
                [2, 0.25],
                [3, 0.25],
            ],
        },
    ]);
    const bound = bindSkin(target, result.binding);
    assert.deepEqual([...bound.bones.slice(0, 4)], [0, 1, 2, 3]);
    assert.deepEqual([...bound.weights.slice(0, 4)], [0.25, 0.25, 0.25, 0.25]);
});

test('existing painted points are protected, and all unselected points keep their binding', () => {
    const current = { bones: anchors, paint: [{ vertices: [0], weights: [[1, 1]] }] };
    const copy = structuredClone(current);
    const target = sheet(2);
    const { binding, report } = transferSkin(plane, target, one, { vertices: [1, 0] }, current);
    assert.deepEqual(current, copy);
    assert.notEqual(binding.bones, current.bones);
    assert.notEqual(binding.paint[0], current.paint[0]);
    assert.deepEqual(binding.paint, [current.paint[0], { vertices: [1], weights: [[0, 1]] }]);
    assert.equal(report.selected, 2);
    assert.equal(report.protected, 1);
    assert.equal(report.matched, 1);
    assert.equal(report.added, 1);
    assert.equal(report.painted, 2);
    const before = bindSkin(target, current),
        after = bindSkin(target, binding);
    for (const key of ['bones', 'weights'])
        assert.deepEqual(before[key].slice(8), after[key].slice(8));
    const repeated = transferSkin(plane, target, one, { vertices: [0, 1] }, binding);
    assert.deepEqual(repeated.binding, binding);
    assert.equal(repeated.report.protected, 2);
    assert.equal(repeated.report.work, 0);
    for (const field of [{ start: [0.1, 0, 0] }, { end: [0, 1, 0] }, { radius: 3 }]) {
        const bones = [{ ...anchors[0], ...field }, anchors[1]];
        assert.throws(
            () => transferSkin(plane, target, one, {}, { bones }),
            /matching target anchors/
        );
    }
});

test('surface fallback carries smoothing, reseeds a different topology and respects local seeds', () => {
    const source = sheet(5);
    const donor = { bones: anchors, surface: { smooth: 2, seeds: [{ bone: 0, vertices: [32] }] } };
    const fit = transferSkin(source, plane, donor, { fallback: 'surface' });
    assert.deepEqual(fit.binding.surface, { smooth: 2 });
    assert.equal(fit.report.matched, 4);
    assert.equal(fit.report.fallback, 0);
    const current = { bones: anchors, surface: { smooth: 0, seeds: [{ bone: 0, vertices: [1] }] } };
    const masked = transferSkin(source, plane, donor, { vertices: [2] }, current);
    assert.deepEqual(masked.binding.surface, current.surface);
    assert.throws(
        () => transferSkin(source, plane, donor, { fallback: 'anchors' }, current),
        /existing target profile/
    );
    assert.throws(
        () =>
            transferSkin(
                plane,
                sheet(2),
                one,
                { vertices: [4] },
                { bones: anchors, surface: { smooth: 2 } }
            ),
        /unselected weights/
    );
    assert.throws(() => transferSkin(plane, source, donor), /seed ID outside/);
});

test('a dense fit must request fallback or tolerate the measured error above the paint ceiling', () => {
    const target = sheet(64);
    assert.throws(() => transferSkin(plane, target, one), /4225 overrides with 4096 remaining/);
    const { binding, report } = transferSkin(plane, target, one, { fallback: 'anchors' });
    assert.equal(report.matched, 4225);
    assert.equal(report.fallback, 129);
    assert.equal(report.painted, 4096);
    assert.equal(report.maxError, 0.5);
    assert.ok(Math.abs(report.meanError - (0.5 * 129) / 4225) < 1e-10);
    assert.ok(JSON.stringify(report).length < 500);
    assert.equal(binding.paint.length, 16);
    assert.ok(binding.paint.every((stroke) => stroke.vertices.length === 256));
    assert.deepEqual(
        binding.paint.flatMap((row) => row.vertices),
        Array.from({ length: 4096 }, (_, id) => id)
    );
    const sparse = transferSkin(plane, target, one, { tolerance: 0.5 });
    assert.equal(sparse.report.added, 0);
    assert.equal(sparse.report.fallback, 0);
    assert.equal(sparse.report.maxError, 0.5);
    assert.deepEqual(sparse.binding, { bones: anchors });
});

test('fallback preserves prior strokes and prioritizes points with the largest per-joint deviation', () => {
    const donor = {
        bones: anchors,
        paint: [
            { vertices: [0, 2], weights: [[0, 1]] },
            { vertices: [1, 3], weights: [[1, 1]] },
        ],
    };
    const current = { bones: anchors, paint: [{ vertices: [32], weights: [[1, 1]] }] };
    const { binding, report } = transferSkin(
        plane,
        sheet(64),
        donor,
        { fallback: 'anchors' },
        current
    );
    assert.deepEqual(binding.paint[0], current.paint[0]);
    assert.equal(report.protected, 1);
    assert.equal(report.added, 4095);
    assert.equal(report.painted, 4096);
    assert.equal(report.fallback, 65);
    assert.equal(report.maxError, 1 / 64);
    const painted = new Set(binding.paint.flatMap((row) => row.vertices));
    // The automatic field is 50:50. Only the center strip can stay automatic.
    for (let id = 0; id < 4225; id++)
        if (!painted.has(id)) assert.ok(Math.abs((id % 65) - 32) <= 1);
});

test('identical fields stay sparse, and fallback distinguishes unanchored points from misses', () => {
    const id = transferSkin(plane, plane, { bones: anchors }, { tolerance: 0, maxDistance: 0 });
    assert.equal(id.report.matched, 4);
    assert.equal(id.report.added, 0);
    assert.equal(id.report.maxError, 0);
    assert.deepEqual(id.binding, { bones: anchors });
    const bones = Array.from({ length: 5 }, (_, i) => ({
        start: [Math.cos(i + 0.51), i * 0.5, Math.sin(i - 0.1)],
        radius: 1 + i * 0.2,
    }));
    const same = transferSkin(sheet(8), sheet(8), { bones }, { tolerance: 0 });
    assert.equal(same.report.added, 0);
    assert.equal(same.report.maxError, 0);
    const far = transferSkin(plane, sheet(2, 5), one, { maxDistance: 1, fallback: 'surface' });
    assert.equal(far.report.missed, 9);
    assert.equal(far.report.uncovered, 9);
    assert.equal(far.report.fallback, 9);
    assert.deepEqual(far.binding, { bones: anchors, surface: { smooth: 4 } });
});

test('rejects invalid options, stale welded IDs, invalid paints, broken meshes and excessive work', () => {
    for (const options of [
        null,
        [],
        { unknown: 1 },
        { maxDistance: NaN },
        { maxDistance: -1 },
        { maxDistance: Infinity },
        { minAlignment: 1.01 },
        { minAlignment: -1.1 },
        { tolerance: 1.1 },
        { tolerance: -1 },
        { fallback: 'maybe' },
        { vertices: [] },
        { vertices: [0, 0] },
        { vertices: [1.2] },
        { vertices: [65536] },
        { vertices: Array(4097).fill(0) },
    ]) {
        assert.throws(() => validateTransferSkinOptions(options), /skin transfer/);
    }
    assert.throws(
        () => transferSkin(plane, plane, one, { vertices: [4] }),
        /outside final welded mesh/
    );
    const bad = { bones: anchors, paint: [{ vertices: [4], weights: [[1, 1]] }] };
    assert.throws(() => transferSkin(plane, plane, bad), /painted vertex ID outside/);
    assert.throws(() => transferSkin(plane, plane, one, {}, bad), /painted vertex ID outside/);
    const flat = { ...plane, indices: [0, 1, 1] };
    assert.throws(() => transferSkin(flat, plane, one), /degenerate/i);
    assert.throws(() => transferSkin(plane, flat, one), /collapsed|degenerate/i);
    assert.throws(() => transferSkin(plane, { ...plane, uvs: [] }, one), /out of range/);
    const huge = {
        ...plane,
        positions: Array(3 * 65536).fill(0),
        uvs: Array(2 * 65536).fill(0),
        normals: Array(3 * 65536).fill(0),
    };
    assert.throws(
        () => transferSkin(huge, huge, { bones: Array(64).fill(anchors[0]) }),
        /pair budget/
    );
});
