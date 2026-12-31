import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh, pickMesh } from '../src/geometry/index.ts';

const iris = { kind: 'dome', radius: 0.3296, radii: [0.123, 0.207], offset: [0, -0.021] };

function near(a, b) {
    assert.ok(Math.abs(a - b) < 1e-7, `${a} vs ${b}`);
}

test('an offset iris follows the sphere with radial normals, shared UVs and CCW faces', () => {
    const recipe = { ...iris, rings: 6, segments: 32 };
    const mesh = buildMesh(recipe);
    assert.deepEqual(buildMesh(iris), mesh);
    assert.deepEqual(estimateMesh(recipe), { vertices: 193, triangles: 352, bytes: 10400 });
    const info = inspectMesh(mesh);
    assert.equal(info.weldedVertices, 193);
    assert.equal(info.boundaryEdges, 32);
    assert.equal(info.eulerCharacteristic, 1);
    assert.equal(info.inconsistentEdges + info.degenerateTriangles + info.nonManifoldVertices, 0);
    const { positions, indices, normals, uvs } = mesh;
    assert.deepEqual(indices.slice(0, 3), [0, 1, 2]);
    assert.deepEqual(indices.slice(93, 102), [0, 32, 1, 1, 33, 34, 34, 2, 1]);
    assert.deepEqual(indices.slice(-6), [160, 192, 161, 161, 129, 160]);
    for (let i = 0; i < info.vertices; i++) {
        const [x, y, z] = positions.slice(i * 3, i * 3 + 3);
        const t = Math.ceil(i / 32) / 6;
        const theta = (((i - 1) % 32) / 32) * 2 * Math.PI;
        near(x, 0.123 * Math.cos(theta) * t);
        near(y, -0.021 + 0.207 * Math.sin(theta) * t);
        near(Math.hypot(x, y, z), iris.radius);
        assert.ok(z > 0);
        near(uvs[i * 2], 0.5 + x / (2 * iris.radius));
        near(uvs[i * 2 + 1], 0.5 + y / (2 * iris.radius));
        for (let j = 3 * i; j < 3 * i + 3; j++) near(normals[j], positions[j] / iris.radius);
    }
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.slice(i, i + 3).map((id) => 3 * id);
        const x = (k) => positions[k] - positions[a];
        const y = (k) => positions[k + 1] - positions[a + 1];
        assert.ok(x(b) * y(c) > y(b) * x(c));
    }
    const hit = pickMesh(mesh, [0.04, -0.15, 1], [0, 0, -1]);
    near(hit.uv[0], 0.5 + 0.02 / iris.radius);
    near(hit.uv[1], 0.5 - 0.075 / iris.radius);
});

test('containment checks the continuous ellipse, including extrema between segments', () => {
    const disk = { kind: 'dome', radius: 1, radii: [1, 1], segments: 4, rings: 1 };
    const hemisphere = buildMesh(disk);
    assert.deepEqual(hemisphere.positions.slice(0, 3), [0, 0, 1]);
    assert.equal(hemisphere.positions[5], 0);
    assert.equal(inspectMesh(hemisphere).boundaryEdges, 4);
    // At 45 degrees the radius exceeds one even though all four samples fit.
    for (const offset of [
        [0.25, 0.25],
        [-0.25, 0.25],
        [-0.25, -0.25],
    ]) {
        assert.throws(() => estimateMesh({ ...disk, offset, radii: [0.7, 0.7] }), /ellipse/);
    }
    // A conservative enclosing circle would reject this valid ellipse.
    const narrow = buildMesh({ ...disk, offset: [0, 0.5], radii: [0.8, 0.1] });
    assert.deepEqual(narrow.uvs.slice(0, 2), [0.5, 0.75]);
    buildMesh({ ...disk, offset: [-0.3, 0.4], radii: [0.5, 0.5] });
});

test('dome topology supports exact refinement and a closed solidified lens', () => {
    const mesh = buildMesh(iris);
    const subdivided = { ...iris, modifiers: [{ kind: 'subdivide', levels: 1 }] };
    const estimate = estimateMesh(subdivided);
    const info = inspectMesh(buildMesh(subdivided));
    assert.equal(estimate.vertices, info.vertices);
    assert.equal(estimate.triangles, info.triangles);
    assert.equal(info.boundaryEdges, 64);
    const lens = { ...iris, modifiers: [{ kind: 'solidify', thickness: 0.003 }] };
    const solid = inspectMesh(buildMesh(lens));
    assert.equal(solid.closed, true);
    assert.ok(solid.signedVolume > 0);
    assert.equal(solid.bytes, estimateMesh(lens).bytes);
    assert.deepEqual(buildMesh(iris), mesh);
});

test('dome parameters and size are checked before allocating geometry', () => {
    for (const values of [
        { radius: 0 },
        { radius: Infinity },
        { radii: [0.2] },
        { radii: [0.1, -0.1] },
        { radii: [0.1, NaN] },
        { radii: [1, 1] },
        { offset: [0.2, 0.3, 0] },
        { offset: null },
        { offset: [0, 1] },
        { offset: ['0', 0] },
        { rings: 1.5 },
        { rings: 0 },
        { segments: 2 },
        { segments: 257 },
        { rings: 256, segments: 256 },
        { opaque: true },
    ]) {
        assert.throws(() => estimateMesh({ ...iris, ...values }), RangeError);
    }
});

test('a tiny patch at a large offset cannot fold over when quantized to Float32', () => {
    const far = { ...iris, radius: 10000, offset: [5217, 8034], radii: [0.01, 0.01] };
    assert.throws(() => buildMesh(far), /dome face .* at render precision/);
    buildMesh({ ...far, offset: [0, 0] });
});
