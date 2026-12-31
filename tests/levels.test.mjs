import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { buildMesh, inspectMesh, MAX_TRIANGLES, MAX_VERTICES } from '../src/geometry/index.ts';
import { generateLevels, validateLevels } from '../src/levels.ts';

const settings = [
    { ratio: 0.5, error: 0.01 },
    { ratio: 0.25, error: 0.04 },
    { ratio: 0.125, error: 0.09 },
];

// Keep UV cuts and material borders distinct by comparing original vertex IDs,
// including direction, before the topology inspector joins coincident points.
function boundary(indices) {
    const edges = new Set();
    for (let i = 0; i < indices.length; i += 3)
        for (let k = 0; k < 3; k++) {
            const a = indices[i + k],
                b = indices[i + ((k + 1) % 3)];
            if (!edges.delete(b * 65536 + a)) edges.add(a * 65536 + b);
        }
    return edges;
}

function usedMesh(mesh, indices) {
    const vertices = [...new Set(indices)];
    const ids = new Map(vertices.map((v, i) => [v, i]));
    const select = (array, size) => vertices.flatMap((v) => array.slice(v * size, (v + 1) * size));
    return {
        positions: select(mesh.positions, 3),
        normals: select(mesh.normals, 3),
        uvs: select(mesh.uvs, 2),
        indices: Array.from(indices, (v) => ids.get(v)),
    };
}

function checkUv(mesh, indices, sign) {
    const uv = Float32Array.from(mesh.uvs);
    for (let i = 0; i < indices.length; i += 3) {
        const a = 2 * indices[i],
            b = 2 * indices[i + 1],
            c = 2 * indices[i + 2];
        const area =
            (uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[b + 1] - uv[a + 1]) * (uv[c] - uv[a]);
        assert.equal(Math.sign(area), sign);
    }
}

test('one lazy simplifier import serves concurrent and repeated immutable snapshots', async (t) => {
    let loads = 0;
    const hooks = registerHooks({
        resolve(name, context, next) {
            if (name === 'meshoptimizer/simplifier') loads++;
            return next(name, context);
        },
    });
    t.after(() => hooks.deregister());
    const { generateLevels } = await import('../src/levels.ts?fresh');
    const mesh = buildMesh({ kind: 'plane', size: [4, 3], segments: 24, rings: 24 });
    const before = structuredClone(mesh);
    const options = structuredClone(settings);
    await assert.rejects(generateLevels(mesh, []));
    assert.equal(loads, 0);
    const first = generateLevels(mesh, options);
    const second = generateLevels(before, settings);
    mesh.indices.fill(0);
    mesh.positions.fill(0);
    mesh.normals.fill(0);
    mesh.uvs.fill(0);
    options[0].ratio = 0;
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.levels.length, 3);
    assert.deepEqual(a, b);
    a.levels[0].indices.fill(0);
    assert.deepEqual(await generateLevels(before, settings), b);
    assert.equal(loads, 1);
});

test('curved levels keep the original seams, winding, closed topology and bounded shape error', async () => {
    for (const recipe of [
        { kind: 'sphere', radius: 1, segments: 64, rings: 32 },
        { kind: 'torus', radius: 2, tube: 0.45, segments: 128, rings: 64 },
    ]) {
        const mesh = buildMesh(recipe);
        const original = structuredClone(mesh);
        const cuts = boundary(mesh.indices);
        assert.ok(cuts.size > 0);
        const { levels, skipped } = await generateLevels(mesh, settings);
        assert.deepEqual(skipped, []);
        assert.equal(levels.length, settings.length);
        let count = mesh.indices.length / 3;
        let threshold = 0;
        for (const [k, level] of levels.entries()) {
            const { indices } = level;
            assert.ok(indices instanceof Uint32Array);
            assert.equal(indices.length, 3 * level.triangles);
            assert.equal(level.ratio, indices.length / mesh.indices.length);
            assert.ok(level.triangles <= count * 0.95);
            assert.ok(level.error >= 0 && level.error <= settings[k].error);
            assert.ok(Number.isFinite(level.threshold) && Math.fround(level.threshold) > threshold);
            count = level.triangles;
            threshold = level.threshold;
            assert.deepEqual(boundary(indices), cuts);
            checkUv(mesh, indices, 1);
            const info = inspectMesh(usedMesh(mesh, indices));
            assert.ok(info.closed && info.signedVolume > 0);
            assert.equal(info.eulerCharacteristic, recipe.kind === 'sphere' ? 2 : 0);
            // Check independently against the analytic shape at every face center.
            for (let i = 0; i < indices.length; i += 3) {
                const center = (axis) =>
                    (mesh.positions[indices[i] * 3 + axis] +
                        mesh.positions[indices[i + 1] * 3 + axis] +
                        mesh.positions[indices[i + 2] * 3 + axis]) /
                    3;
                const x = center(0),
                    y = center(1),
                    z = center(2);
                const offset = recipe.tube
                    ? Math.hypot(Math.hypot(x, z) - recipe.radius, y) - recipe.tube
                    : Math.hypot(x, y, z) - recipe.radius;
                const extent = 2 * (recipe.radius + (recipe.tube ?? 0));
                assert.ok(Math.abs(offset) <= settings[k].error * extent);
            }
        }
        assert.deepEqual(mesh, original);
    }
});

test('dense open patches retain all join edges and their mirrored curved UV chart', async () => {
    const mesh = buildMesh({ kind: 'plane', size: [16, 1], segments: 192, rings: 4 });
    for (let i = 0; i < mesh.uvs.length; i += 2) {
        const angle = mesh.uvs[i] * Math.PI * 1.7;
        const radius = 1 + mesh.uvs[i + 1];
        mesh.uvs[i] = radius * Math.cos(angle);
        mesh.uvs[i + 1] = radius * Math.sin(angle);
    }
    const edges = boundary(mesh.indices);
    assert.equal(edges.size, 392);
    const options = [
        { ratio: 0.5, error: 0.02 },
        { ratio: 0.1, error: 0.05 },
        { ratio: 0.03, error: 0.075 },
        { ratio: 0.01, error: 0.1 },
    ];
    const { levels, skipped } = await generateLevels(mesh, options);
    assert.ok(levels.length && skipped.length);
    assert.equal(levels.length + skipped.length, options.length);
    for (const { indices } of levels) {
        assert.deepEqual(boundary(indices), edges);
        checkUv(mesh, indices, -1);
        assert.equal(inspectMesh(usedMesh(mesh, indices)).inconsistentEdges, 0);
    }
    for (const { ratio, error, reason } of skipped) {
        assert.ok(reason.length > 0);
        assert.ok(options.some((v) => v.ratio === ratio && v.error === error));
    }
});

test('a hard-edged cube or a zero error cap never falls back to a lossy shortcut', async () => {
    const cube = buildMesh({ kind: 'box', size: [1, 1, 1] });
    const sphere = buildMesh({ kind: 'sphere', radius: 1, segments: 64, rings: 32 });
    for (const [mesh, request] of [
        [cube, settings[2]],
        [sphere, { ratio: 0.25, error: 0 }],
    ]) {
        const { levels, skipped } = await generateLevels(mesh, [request]);
        assert.deepEqual(levels, []);
        assert.deepEqual(skipped, [{ ...request, reason: 'Less than 5% triangle reduction' }]);
    }
});

test('a full 16-bit vertex range retains both directions of the outer boundary', async () => {
    const mesh = buildMesh({ kind: 'plane', size: [8, 8], segments: 255, rings: 255 });
    assert.equal(mesh.positions.length / 3, MAX_VERTICES);
    const { levels } = await generateLevels(mesh, [settings[0]]);
    assert.equal(levels.length, 1);
    const { indices } = levels[0];
    assert.ok(indices.includes(0) && indices.includes(MAX_VERTICES - 1));
    assert.deepEqual(boundary(indices), boundary(mesh.indices));
});

test('malformed, unordered or unbounded requests and meshes are rejected', async () => {
    validateLevels([
        { ratio: 0.99, error: 0 },
        { ratio: 0.01, error: 0.1 },
    ]);
    for (const candidate of [
        null,
        [],
        {},
        [null],
        [settings[1], settings[0]],
        [settings[0], settings[0]],
        [settings[1], { ratio: 0.1, error: 0.02 }],
        Array.from({ length: 5 }, (_, i) => ({ ratio: 0.9 - i * 0.1, error: 0 })),
        [{ ratio: 0.5, error: 0, permissive: true }],
        ...[NaN, Infinity, -1, 0, 0.005, 1, '0.5'].map((ratio) => [{ ratio, error: 0 }]),
        ...[NaN, Infinity, -0.02, 0.2, '0.02'].map((error) => [{ ratio: 0.5, error }]),
    ])
        assert.throws(() => validateLevels(candidate));
    const mesh = buildMesh({ kind: 'plane', size: [1, 1] });
    for (const change of [
        { indices: [0, 1] },
        { indices: [0, 1, 0] },
        { indices: [0, 1, 400] },
        { indices: [...mesh.indices, ...mesh.indices.slice(0, 3)] },
        { indices: mesh.indices.slice(0, 3) },
        { indices: new Array(3 * (MAX_TRIANGLES + 1)) },
        { positions: new Array(3 * (MAX_VERTICES + 1)) },
        { positions: mesh.positions.map(() => 1e-49) },
        { normals: mesh.normals.map(() => 0) },
        { normals: mesh.normals.map((v) => -v) },
        { uvs: mesh.uvs.map(() => NaN) },
        { uvs: [] },
    ])
        await assert.rejects(generateLevels({ ...mesh, ...change }, settings));
});
