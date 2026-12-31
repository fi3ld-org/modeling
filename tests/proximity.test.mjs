import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, pickMesh } from '../src/geometry/index.ts';
import { cross, dot, offset, position } from '../src/geometry/math.ts';
import { SurfaceIndex } from '../src/geometry/proximity.ts';

const origin = [0, 0, 0],
    X = [1, 0, 0],
    Y = [0, 1, 0],
    Z = [0, 0, 1];
const tri = (a, b, c) =>
    buildMesh({ kind: 'mesh', positions: [...a, ...b, ...c], indices: [0, 1, 2] });
const base = tri(origin, X, Y);
const lift = (m, x, y, z) => ({ ...m, positions: m.positions.map((p, k) => p + [x, y, z][k % 3]) });
function random(seed) {
    const number = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
    return (s = 1, b = 0) => [number() * s + b, number() * s + b, number() * s + b];
}

// Independent brute-force oracle. Solve a Gram system for face and
// segment projection and use an ordinary determinant for ray piercing.
function pointDistance(p, [a, b, c]) {
    const ab = offset(b, a, -1),
        ac = offset(c, a, -1),
        ap = offset(p, a, -1);
    const aa = dot(ab, ab),
        cc = dot(ac, ac),
        acp = dot(ab, ac);
    const det = aa * cc - acp * acp;
    const u = (dot(ap, ab) * cc - dot(ap, ac) * acp) / det;
    const v = (dot(ap, ac) * aa - dot(ap, ab) * acp) / det;
    if (u >= 0 && v >= 0 && u + v <= 1) return Math.abs(dot(ap, cross(ab, ac))) / Math.sqrt(det);
    const points = [a, b, c];
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
        const start = points[i],
            d = offset(points[(i + 1) % 3], start, -1),
            w = offset(p, start, -1);
        const t = Math.max(0, Math.min(1, dot(w, d) / dot(d, d)));
        best = Math.min(best, Math.hypot(...offset(w, d, -t)));
    }
    return best;
}
function segmentHit(p, q, [a, b, c]) {
    const d = offset(q, p, -1),
        ab = offset(b, a, -1),
        ac = offset(c, a, -1),
        delta = offset(p, a, -1);
    const h = cross(d, ac),
        det = dot(ab, h);
    if (!det) return false;
    const u = dot(delta, h) / det;
    if (u < 0 || u > 1) return false;
    const r = cross(delta, ab),
        v = dot(d, r) / det;
    if (v < 0 || u + v > 1) return false;
    const t = dot(ac, r) / det;
    return t >= 0 && t <= 1;
}
function triangleDistance(a, b) {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3;
        if (segmentHit(a[i], a[j], b) || segmentHit(b[i], b[j], a)) return 0;
        best = Math.min(best, pointDistance(a[i], b), pointDistance(b[i], a));
        const d = offset(a[j], a[i], -1);
        for (let k = 0; k < 3; k++) {
            const w = offset(a[i], b[k], -1),
                e = offset(b[(k + 1) % 3], b[k], -1);
            const aa = dot(d, d),
                cc = dot(e, e),
                ac = dot(d, e);
            const denom = aa * cc - ac * ac;
            if (!denom) continue;
            const u = (ac * dot(e, w) - cc * dot(d, w)) / denom,
                v = (aa * dot(e, w) - ac * dot(d, w)) / denom;
            if (u < 0 || u > 1 || v < 0 || v > 1) continue;
            best = Math.min(best, Math.hypot(...offset(offset(w, d, u), e, -v)));
        }
    }
    return best;
}
const triangles = (m) =>
    Array.from({ length: m.indices.length / 3 }, (_, i) =>
        m.indices.slice(i * 3, i * 3 + 3).map((id) => position(m.positions, id).map(Math.fround))
    );

function near(a, b, epsilon = 1e-10) {
    assert.ok(Math.abs(a - b) < epsilon, String(a) + ' versus ' + b);
}
function check(faceList, hit) {
    assert.ok(hit.barycentric.every((w) => w >= -1e-12 && w <= 1 + 1e-12));
    near(
        hit.barycentric.reduce((a, b) => a + b),
        1
    );
    const face = faceList[hit.triangle];
    const p = face.reduce((p, v, k) => offset(p, v, hit.barycentric[k]), origin);
    near(Math.hypot(...offset(hit.point, p, -1)), 0);
    near(Math.hypot(...hit.normal), 1);
    near(Math.hypot(...hit.faceNormal), 1);
    const [a, b, c] = face;
    assert.ok(dot(cross(offset(b, a, -1), offset(c, a, -1)), hit.faceNormal) > 0);
}

test('nearest points, clipped queries and batches agree with a linear face oracle', () => {
    const mesh = buildMesh({ kind: 'torus', radius: 0.83, tube: 0.3, segments: 24, rings: 11 });
    const faces = triangles(mesh),
        index = new SurfaceIndex(mesh);
    const sample = random(9003);
    const points = Array.from({ length: 128 }, () => sample(3, -1.5));
    const distances = index.distances(points),
        limited = index.distances(points, 0.5);
    for (const [i, p] of points.entries()) {
        const distance = Math.min(...faces.map((face) => pointDistance(p, face)));
        const hit = index.closest(p);
        check(faces, hit);
        near(hit.distance, distance);
        near(Math.hypot(...offset(hit.point, p, -1)), distance);
        near(distances[i], distance);
        assert.equal(limited[i], distance > 0.5 ? Infinity : distances[i]);
        assert.equal(index.closest(p, distance * 0.99), null);
    }
});

test('rays agree with the standalone picker from either side, including shading at UV cuts', () => {
    const mesh = buildMesh({ kind: 'sphere', segments: 28, radius: 1 });
    const index = new SurfaceIndex(mesh),
        faces = triangles(mesh),
        sample = random(81439);
    for (let i = 0; i < 200; i++) {
        const p = sample(4, -2),
            d = sample(2, -1);
        const dir = i < 100 ? d : offset(d, p, -1);
        const ray = index.ray(p, dir),
            expected = pickMesh(mesh, p, dir);
        assert.equal(!!ray, !!expected);
        assert.equal(index.occluded(p, dir, 1), !!expected && expected.distance <= 1);
        if (!ray) continue;
        check(faces, ray);
        assert.equal(ray.triangle, expected.triangle);
        near(ray.distance, expected.distance);
        near(dot(ray.normal, expected.normal), 1);
        near(dot(ray.faceNormal, expected.faceNormal), 1);
        assert.equal(index.ray(p, dir, ray.distance * 0.99), null);
    }
    // Both rays and projections should recognize a reconstructed point
    // exactly at the origin of a new query, even on an inclined triangle.
    for (const face of faces.slice(0, 100)) {
        const p = face.reduce((v, w) => offset(v, w)).map((c) => c / 3);
        assert.equal(index.ray(p, sample(2, -1), 0).distance, 0);
        assert.equal(index.closest(p, 0).distance, 0);
    }
});

test('closed ray interval uses local units, supports a near clip and counts contacts at zero', () => {
    const mesh = buildMesh({ kind: 'box', size: [2, 2, 2] });
    const index = new SurfaceIndex(mesh);
    const p = [0, 0, -1];
    assert.equal(index.ray(p, Z).distance, 0);
    assert.equal(index.occluded(p, Z, 0), true);
    assert.equal(index.occluded(p, Z, 1.9, 0.00001), false);
    assert.equal(index.ray(p, [0, 0, 8], 2, 2).distance, 2);
    assert.equal(index.ray(p, [0, 0, Number.MIN_VALUE], 2, 1).distance, 2);
    assert.equal(index.ray([2, 0, -1], Z), null);
    assert.equal(index.ray([1, 0, -3], Z).distance, 2);
    for (const v of [X, Y, Z]) {
        assert.equal(index.ray(origin, v).triangle, pickMesh(mesh, origin, v).triangle);
    }
    assert.equal(index.closest(origin).triangle, 0);
    assert.equal(new SurfaceIndex(base).ray([0.25, 0.25, 1], Z), null);
    assert.equal(new SurfaceIndex(base).ray([0.25, 0.25, 0], Y, 0).distance, 0);
    assert.equal(new SurfaceIndex(base).ray([0.25, 0.25, 0], Y, 1, 0.01), null);
});

test('two surface queries distinguish piercing, contained faces, touching and skew edge witnesses', () => {
    const index = new SurfaceIndex(base);
    for (const crossing of [
        tri([0.2, 0.2, -1], [0.2, 0.2, 1], [0.5, 0.1, 1]),
        tri([0.2, 0.2, 0], [0.4, 0.2, 0], [0.2, 0.4, 0]),
        tri([0.2, -0.2, 0], [0.3, -0.2, 0], [0.2, 1, 0]),
        tri(X, [2, 0, 0], [2, 1, 0]),
    ]) {
        const other = new SurfaceIndex(crossing);
        const pair = index.clearance(other, 0);
        assert.equal(pair.distance, 0);
        assert.deepEqual(pair.a.point, pair.b.point);
        check(triangles(base), pair.a);
        check(triangles(crossing), pair.b);
        assert.equal(other.work, 0);
        assert.equal(other.clearance(index, 0).distance, 0);
    }
    const tinyGap = new SurfaceIndex(lift(base, 0, 0, 1e-14));
    assert.equal(index.clearance(tinyGap, 0), null);
    near(index.clearance(tinyGap).distance, 1e-14, 1e-20);
    const a = tri([-1, 0, 0], [1, 0, 0], [0, -1, -1]),
        b = tri([0, -1, 0.25], [0, 1, 0.25], [1, 0, 1]);
    const first = new SurfaceIndex(a),
        second = new SurfaceIndex(b);
    const pair = first.clearance(second, 0.25);
    assert.equal(pair.distance, 0.25);
    assert.deepEqual(pair.a.barycentric, [0.5, 0.5, 0]);
    assert.deepEqual(pair.b.barycentric, [0.5, 0.5, 0]);
    assert.equal(first.clearance(second, 0.249), null);
});

test('nested and translated surfaces are compared in the same frame without a solid containment assumption', () => {
    const outer = buildMesh({ kind: 'box', size: [2, 2, 2] });
    const inner = buildMesh({ kind: 'box', size: [1, 1, 1] });
    const a = new SurfaceIndex(outer);
    for (const [x, expected] of [
        [0, 0.5],
        [0.25, 0.25],
        [1, 0],
        [1.5, 0],
        [2, 0.5],
        [3, 1.5],
    ]) {
        const other = lift(inner, x, 0, 0),
            b = new SurfaceIndex(other);
        const pair = a.clearance(b);
        assert.equal(pair.distance, expected);
        assert.equal(pair.a.distance, pair.distance);
        assert.equal(pair.b.distance, pair.distance);
        check(triangles(outer), pair.a);
        check(triangles(other), pair.b);
        near(Math.hypot(...offset(pair.a.point, pair.b.point, -1)), expected);
        assert.equal(!!a.clearance(b, 0), expected === 0);
    }
});

test('independent random triangle soups agree with exhaustive triangle-pair distances and contact tests', () => {
    const sample = random(28342);
    function cloud() {
        const positions = Array.from({ length: 36 }, () => sample()).flat();
        return buildMesh({
            kind: 'mesh',
            positions,
            indices: Array.from({ length: 36 }, (_, i) => i),
        });
    }
    for (let i = 0; i < 36; i++) {
        const a = cloud(),
            b = lift(cloud(), (i % 4) * 0.45, 0.12, -0.1);
        const source = triangles(a),
            other = triangles(b);
        let expected = Infinity;
        for (const x of source)
            for (const y of other) expected = Math.min(expected, triangleDistance(x, y));
        const first = new SurfaceIndex(a),
            second = new SurfaceIndex(b);
        const pair = first.clearance(second);
        check(source, pair.a);
        check(other, pair.b);
        near(pair.distance, expected);
        near(Math.hypot(...offset(pair.a.point, pair.b.point, -1)), expected);
        near(second.clearance(first).distance, expected);
        assert.equal(!!first.clearance(second, 0), expected === 0);
    }
});

test('snapshot, returned arrays and fallback normals do not alias geometry or other queries', () => {
    const source = structuredClone(base);
    source.normals.fill(0);
    const index = new SurfaceIndex(source);
    const witness = index.clearance(new SurfaceIndex(lift(base, 0, 0, 1)));
    witness.a.point.fill(5);
    source.positions.fill(88);
    source.indices.fill(2);
    source.normals.fill(1);
    const first = index.ray([0.2, 0.1, -1], Z);
    assert.deepEqual(first.normal, Z);
    first.normal.fill(8);
    first.point.fill(8);
    first.barycentric.fill(9);
    assert.deepEqual(first.faceNormal, Z);
    const next = index.closest([0.2, 0.1, -1]);
    assert.deepEqual(next.point, [0.2, 0.1, 0]);
    assert.deepEqual(next.normal, Z);
    check(triangles(base), next);
});

test('invalid inputs, oversized batches and adversarial overlap fail within the requested work limit', () => {
    for (const bad of [
        { maxWork: 0 },
        { maxWork: 3.5 },
        { maxWork: 2 ** 29 + 1 },
        { unknown: 3 },
        null,
    ])
        assert.throws(() => new SurfaceIndex(base, bad), RangeError);
    for (const bad of [
        { indices: [0, 1, 20] },
        { positions: [NaN, ...base.positions.slice(1)] },
        { indices: [0, 1, 1] },
    ])
        assert.throws(() => new SurfaceIndex({ ...base, ...bad }), RangeError);
    const index = new SurfaceIndex(base);
    for (const bad of [
        () => index.ray(origin, origin),
        () => index.ray(origin, Z, 1, 2),
        () => index.ray(origin, Z, NaN),
        () => index.closest([Infinity, 0, 0]),
        () => index.distances(Array(65537).fill(origin)),
        () => index.clearance({}, 1),
    ])
        assert.throws(bad, RangeError);
    assert.equal(index.work, 0);
    const overlap = new SurfaceIndex(
        { ...base, indices: Array(1024).fill([0, 1, 2]).flat() },
        { maxWork: 50 }
    );
    assert.throws(() => overlap.ray([0.25, 0.25, -1], Z), /budget/);
    assert.ok(overlap.work <= 50);
    const once = new SurfaceIndex(base, { maxWork: 2 });
    assert.equal(once.closest([0, 0, 1]).distance, 1);
    assert.equal(once.work, 2);
    assert.throws(() => once.distances([origin]), /budget/);
    assert.throws(() => new SurfaceIndex(base, { maxWork: 8 }).clearance(index), /budget/);
});

test('a dense sphere prunes almost all faces for repeated bakes and bounded point samples', () => {
    const sphere = buildMesh({ kind: 'sphere', segments: 224, rings: 112, radius: 1 });
    assert.equal(sphere.indices.length / 3, 49728);
    const index = new SurfaceIndex(sphere),
        sample = random(959);
    for (let i = 0; i < 512; i++) {
        const dir = sample(2, -1),
            p = dir.map((n) => (-1.05 * n) / Math.hypot(...dir));
        const before = index.work;
        const hit = index.ray(p, dir, 0.4);
        const full = index.work - before;
        const prior = index.work;
        assert.equal(index.occluded(p, dir, 0.4), true);
        assert.ok(index.work - prior <= full);
        assert.ok(hit.distance >= 0.049 && hit.distance < 0.051);
        assert.ok(index.closest(p, 0.4).distance <= hit.distance + 1e-12);
    }
    assert.ok(index.work / 512 < 250);
});
