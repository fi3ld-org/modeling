import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMesh, pickMesh } from '../src/geometry/index.ts';

const plane = buildMesh({ kind: 'plane', size: [2, 2] });
const box = buildMesh({ kind: 'box', size: [2, 2, 2] });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≠ ' + b);

test('nearest local ray hit is independent of ray magnitude and resolves shared edges by face ID', () => {
    const hit = pickMesh(plane, [0, 3, 0], [0, -12, 0]);
    assert.deepEqual(hit, pickMesh(plane, [0, 3, 0], [0, -1, 0]));
    assert.equal(hit.triangle, 0);
    assert.equal(hit.distance, 3);
    assert.deepEqual(hit.point, [0, 0, 0]);
    assert.deepEqual(hit.barycentric, [0.5, 0, 0.5]);
    assert.deepEqual(hit.uv, [0.5, 0.5]);
    assert.deepEqual(hit.normal, [0, 1, 0]);
    assert.deepEqual(hit.faceNormal, [0, 1, 0]);
    assert.equal(hit.frontFacing, true);
    const back = pickMesh(plane, [0, -3, 0], [0, 2, 0]);
    assert.equal(back.triangle, 0);
    assert.equal(back.frontFacing, false);
    assert.deepEqual(back.normal, [0, 1, 0]);
    assert.deepEqual(back.faceNormal, [0, 1, 0]);
    assert.equal(pickMesh(plane, [-1, 3, 1], [0, -1, 0]).triangle, 0);
    assert.equal(pickMesh(plane, [0, 0, 0], [0, 1, 0]).distance, 0);
});

test('rays distinguish nearest faces, signed orientation, inside, grazing and missed rays', () => {
    const before = structuredClone(box);
    for (let axis = 0; axis < 3; axis++)
        for (const sign of [-1, 1]) {
            const d = [0, 0, 0],
                p = [0, 0, 0];
            d[axis] = -sign;
            p[axis] = sign * 3;
            const hit = pickMesh(box, p, d);
            assert.equal(hit.distance, 2);
            assert.equal(hit.point[axis], sign);
            assert.equal(hit.faceNormal[axis], sign);
            assert.equal(hit.frontFacing, true);
            const inside = pickMesh(box, [0, 0, 0], d);
            assert.equal(inside.distance, 1);
            assert.equal(inside.point[axis], -sign);
            assert.equal(inside.frontFacing, false);
        }
    assert.equal(pickMesh(box, [0, 4, 0], [0, 1, 0]), null);
    assert.equal(pickMesh(plane, [0, 1, 0], [1, 0, 0]), null);
    assert.equal(pickMesh(plane, [0, 0, 0], [1, 0, 0]), null);
    assert.equal(pickMesh(plane, [1.00001, 1, 0], [0, -1, 0]), null);
    assert.deepEqual(box, before);
});

test('oblique ray reconstructs a point and interpolated UV and unit shading normal', () => {
    const mesh = buildMesh({ kind: 'sphere', segments: 16, rings: 8, radius: 1 });
    const hit = pickMesh(mesh, [3.17, -1, 2], [-2.8, 0.91, -1.7]);
    assert.ok(hit.frontFacing);
    assert.ok(hit.barycentric.every((x) => x > 0));
    close(
        hit.barycentric.reduce((a, b) => a + b),
        1
    );
    const ids = mesh.indices.slice(3 * hit.triangle, 3 * hit.triangle + 3);
    function mix(values, stride, k) {
        return ids.reduce((s, id, i) => s + values[stride * id + k] * hit.barycentric[i], 0);
    }
    const n = [0, 1, 2].map((k) => mix(mesh.normals, 3, k));
    for (let k = 0; k < 3; k++) {
        close(hit.point[k], mix(mesh.positions, 3, k));
        close(hit.normal[k], n[k] / Math.hypot(...n));
        if (k < 2) close(hit.uv[k], mix(mesh.uvs, 2, k));
    }
    close(Math.hypot(...hit.normal), 1);
    close(Math.hypot(...hit.faceNormal), 1);
    assert.notDeepEqual(hit.normal, hit.faceNormal);
});

test('invalid ray requests and malformed buffers are rejected, including when a ray would miss', () => {
    const o = [0, 2, 0],
        d = [0, -1, 0];
    for (const bad of [[NaN, 0, 1], [Infinity, 0, 0], [], null, [0, 1, 0, 1]]) {
        assert.throws(() => pickMesh(box, o, bad), RangeError);
        assert.throws(() => pickMesh(box, bad, d), RangeError);
    }
    assert.throws(() => pickMesh(box, o, [0, 0, 0]), RangeError);
    for (const bad of [
        { positions: [Infinity, ...box.positions.slice(1)] },
        { indices: [3, 0, 999] },
        { uvs: [] },
        { normals: [] },
    ]) {
        assert.throws(() => pickMesh({ ...box, ...bad }, o, [0, 1, 0]), RangeError);
    }
});
