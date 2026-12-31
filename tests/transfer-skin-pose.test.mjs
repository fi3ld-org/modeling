import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh } from '../src/geometry/index.ts';
import { topology } from '../src/geometry/topology.ts';
import { SurfaceIndex } from '../src/geometry/proximity.ts';
import { offset, position } from '../src/geometry/math.ts';
import { conformMesh } from '../src/geometry/conform.ts';
import { bindSkin } from '../src/skin.ts';
import { transferSkin } from '../src/skin/transfer.ts';

// The lower joint stays put. The upper joint flexes about the elbow.
function bend([x, y, z], w) {
    const c = Math.cos(1.1),
        s = Math.sin(1.1);
    return [x + w * (x * (c - 1) - s * y), y + w * (s * x + y * (c - 1)), z];
}
function upper(skin, i) {
    for (let k = 4 * i; k < 4 * i + 4; k++) if (skin.bones[k] === 1) return skin.weights[k];
    return 0;
}
const distance = (a, b) => Math.hypot(...offset(a, b, -1));

test('a fitted garment follows the painted joint as the muscle bends, including across its UV cut', () => {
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
    const cylinder = buildMesh({
        kind: 'lathe',
        capped: false,
        segments: 32,
        profile: Array.from({ length: 25 }, (_, i) => [0.324, -0.85 + (i * 1.7) / 24]),
    });
    const { mesh } = conformMesh(cylinder, arm, { gap: 0.024 });
    const bones = [
        { start: [0, -1, 0], end: [0, 0, 0], radius: 0.34 },
        { start: [0, 0, 0], end: [0, 1, 0], radius: 0.34 },
    ];
    const vertices = topology(arm).points.flatMap(([x, y], id) =>
        Math.abs(y - 0.12) < 0.04 && x > 0.124 ? [id] : []
    );
    assert.ok(vertices.length > 40);
    const donor = { bones, surface: { smooth: 3 }, paint: [{ vertices, weights: [[0, 1]] }] };
    const tolerance = 0.0001;
    const { binding, report } = transferSkin(arm, mesh, donor, { tolerance, maxDistance: 0.025 });
    assert.equal(report.matched, 800);
    assert.equal(report.fallback, 0);
    assert.equal(report.uncovered, 0);
    assert.ok(report.painted < 700);
    assert.ok(report.maxError <= tolerance);
    assert.ok(Math.abs(report.meanDistance - 0.024) < 0.0001);
    assert.ok(report.work < 100000);
    const fit = bindSkin(mesh, JSON.parse(JSON.stringify(binding)));
    const anchors = bindSkin(mesh, { bones });
    const reference = bindSkin(arm, donor);
    const index = new SurfaceIndex(arm);
    const count = mesh.positions.length / 3;
    assert.equal(count, 825);
    let before = 0,
        after = 0,
        peak = 0;
    for (let i = 0; i < count; i++) {
        const point = position(mesh.positions, i);
        const hit = index.closest(point);
        // Pose the donor triangle first, then carry the garment offset
        // through its blended frame. Comparing rest positions alone would
        // miss a joint attached to the wrong side of the elbow.
        let expected = 0,
            posed = [0, 0, 0];
        for (let j = 0; j < 3; j++) {
            const k = arm.indices[hit.triangle * 3 + j],
                w = upper(reference, k);
            expected += w * hit.barycentric[j];
            posed = offset(posed, bend(position(arm.positions, k), w), hit.barycentric[j]);
        }
        const desired = offset(posed, bend(offset(point, hit.point, -1), expected));
        assert.ok(Math.abs(upper(fit, i) - expected) < tolerance + 1e-7);
        const gap = distance(bend(point, upper(fit, i)), desired);
        before += distance(bend(point, upper(anchors, i)), desired);
        after += gap;
        peak = Math.max(peak, gap);
    }
    assert.ok(after / count < 0.0002);
    assert.ok(peak < 0.005);
    assert.ok(after * 100 < before);
    for (let i = 0; i < count; i += 33) {
        assert.deepEqual(position(mesh.positions, i), position(mesh.positions, i + 32));
        for (const key of ['bones', 'weights']) {
            assert.deepEqual(
                fit[key].slice(i * 4, i * 4 + 4),
                fit[key].slice((i + 32) * 4, (i + 33) * 4)
            );
        }
    }
});
