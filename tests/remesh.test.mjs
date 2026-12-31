import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMesh,
    estimateMesh,
    inspectMesh,
    inspectTopology,
    pickMesh,
} from '../src/geometry/index.ts';

const request = (shape, length, options = {}) => ({
    ...shape,
    modifiers: [...(shape.modifiers ?? []), { kind: 'remesh', length, ...options }],
});
const p = (mesh, i) => mesh.positions.slice(3 * i, 3 * i + 3);
const uv = (mesh, i) => mesh.uvs.slice(2 * i, 2 * i + 2);
const minus = (a, b) => a.map((value, i) => value - b[i]);
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const close = (value, expected, tolerance = 1e-6) =>
    assert.ok(Math.abs(value - expected) <= tolerance, value + ' vs ' + expected);

// Evaluate the actual indexed result independently from the modifier's quality function.
function measure(mesh, length) {
    const edges = new Map(),
        ratios = [];
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const [a, b, c] = mesh.indices.slice(i, i + 3).map((id) => p(mesh, id));
        const area2 = Math.hypot(...cross(minus(b, a), minus(c, a)));
        let sum = 0;
        for (const [x, y] of [
            [a, b],
            [b, c],
            [c, a],
        ]) {
            const distance = Math.hypot(...minus(x, y));
            edges.set([x.join(','), y.join(',')].sort().join('/'), distance);
            sum += distance ** 2;
        }
        ratios.push((2 * Math.sqrt(3) * area2) / sum);
    }
    return {
        lengths: [...edges.values()],
        ratio: ratios.reduce((a, b) => a + b) / ratios.length,
        within:
            [...edges.values()].filter((x) => x >= length * 0.75 && x <= length * 1.35).length /
            edges.size,
    };
}

function grid(n, m, position) {
    const positions = [],
        indices = [],
        uvs = [];
    for (let y = 0; y <= m; y++)
        for (let x = 0; x <= n; x++) {
            const u = x / n,
                v = y / m;
            positions.push(...position(u, v));
            uvs.push(u, v);
            if (x < n && y < m) {
                const a = y * (n + 1) + x,
                    b = a + n + 1;
                indices.push(a, a + 1, b + 1, a, b + 1, b);
            }
        }
    return { kind: 'mesh', positions, indices, uvs };
}

test('a sphere becomes isotropic without changing genus or reversing any faces', () => {
    const source = { kind: 'sphere', radius: 1, segments: 32, rings: 16 };
    const shape = request(source, 0.2),
        original = structuredClone(shape);
    const before = buildMesh(source),
        after = buildMesh(shape);
    assert.deepEqual(shape, original);
    assert.deepEqual(buildMesh(shape), after);
    const a = inspectMesh(before),
        b = inspectMesh(after);
    assert.ok(b.closed && b.components === 1 && b.eulerCharacteristic === 2);
    assert.ok(Math.abs(b.signedVolume / a.signedVolume - 1) < 0.02);
    assert.ok(Math.abs(b.area / a.area - 1) < 0.015);
    const quality = measure(after, 0.2);
    assert.ok(quality.ratio > 0.93 && quality.ratio > measure(before, 0.2).ratio + 0.15);
    assert.ok(quality.within > 0.93);
    for (let i = 0; i < after.indices.length; i += 3) {
        const [a, b, c] = after.indices.slice(i, i + 3).map((id) => p(after, id));
        assert.ok(dot(cross(minus(b, a), minus(c, a)), a) > 0);
    }
});

test('projected contractions coarsen a planar scan while preserving boundary samples and UVs', () => {
    const shape = request({ kind: 'plane', size: [2, 2], segments: 24 }, 0.13, { maxSplits: 0 });
    const result = buildMesh(shape),
        report = inspectMesh(result);
    assert.ok(report.triangles < 800 && report.triangles > 400);
    assert.equal(report.boundaryEdges, 96);
    close(report.area, 4);
    assert.equal(inspectTopology(result, { kind: 'boundary' }).total, 1);
    assert.ok(measure(result, 0.13).within > 0.75);
    for (let i = 0; i < report.vertices; i++) {
        const [x, y, z] = p(result, i),
            [u, v] = uv(result, i);
        close(y, 0);
        close(u, x * 0.5 + 0.5);
        close(v, -z * 0.5 + 0.5);
    }
});

test('two near-coincident curved sheets retain separate source projections and UV charts', () => {
    const n = 20,
        height = (u) => 0.085 * Math.sin(6.7 * u),
        separation = 1e-4;
    const a = grid(n, 9, (u, v) => [u, height(u) + 0.04 * v, -v]);
    const shape = {
        kind: 'mesh',
        positions: a.positions.concat(
            a.positions.map((x, i) => (i % 3 === 1 ? x + separation : x))
        ),
        indices: a.indices.concat(a.indices.map((i) => i + a.positions.length / 3)),
        uvs: a.uvs.concat(a.uvs.map((x, i) => (i % 2 === 0 ? 2 + x : x))),
    };
    const mesh = buildMesh(request(shape, 0.047));
    const report = inspectMesh(mesh);
    assert.equal(report.components, 2);
    assert.ok(report.triangles > (2 * a.indices.length) / 3);
    for (let i = 0; i < report.vertices; i++) {
        const [x, y, z] = p(mesh, i),
            [u, v] = uv(mesh, i);
        const second = u > 1.5;
        close(x, u - (second ? 2 : 0));
        close(-z, v);
        const k = Math.floor(x * n),
            w = x * n - k;
        const sourceY = (1 - w) * height(k / n) + w * height((k + 1) / n) - 0.04 * z;
        close(y, sourceY + (second ? separation : 0), 1e-7);
    }
});

test('conforming cuts preserve flat box normals and each copy of a split smooth torus seam', () => {
    const box = buildMesh(request({ kind: 'box', size: [2, 2, 2] }, 0.25));
    const report = inspectMesh(box);
    assert.ok(report.closed && report.vertices > report.weldedVertices);
    close(report.signedVolume, 8);
    for (let i = 0; i < report.vertices; i++) {
        const normal = box.normals.slice(i * 3, i * 3 + 3);
        close(Math.hypot(...normal), 1);
        assert.equal(normal.filter((x) => Math.abs(x) > 1e-6).length, 1);
        close(dot(p(box, i), normal), 1);
    }
    const torus = buildMesh(
        request({ kind: 'torus', radius: 1, tube: 0.3, segments: 16, rings: 8 }, 0.1)
    );
    const t = inspectMesh(torus);
    assert.ok(t.closed && t.eulerCharacteristic === 0);
    assert.ok(t.vertices - t.weldedVertices > 16 + 8 + 1);
    const slots = new Map();
    for (let i = 0; i < t.vertices; i++) {
        const key = p(torus, i).join(',');
        const j = slots.get(key);
        if (j !== undefined) {
            assert.deepEqual(
                torus.normals.slice(3 * i, 3 * i + 3),
                torus.normals.slice(3 * j, 3 * j + 3)
            );
            close(Math.max(...minus(uv(torus, i), uv(torus, j)).map(Math.abs)), 1);
        }
        slots.set(key, i);
    }
});

test('diagonal exchange improves a planar pair but respects protected edges and opposing UV orientations', () => {
    const patch = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 1.8, 1, 0, 0, 1, 0],
        indices: [0, 1, 2, 0, 2, 3],
    };
    const after = buildMesh(request(patch, 2, { smoothing: 0, iterations: 1 }));
    assert.deepEqual(new Set(after.indices.slice(0, 3)), new Set([0, 1, 3]));
    assert.ok(measure(after, 2).ratio > measure(buildMesh(patch), 2).ratio + 0.2);
    assert.deepEqual(buildMesh(request(patch, 2, { featureAngle: 0 })).indices, patch.indices);
    const mirrored = { ...patch, uvs: [0, 0, 1, 0, 1, 1, 1, 0] };
    assert.deepEqual(
        buildMesh(request(mirrored, 2, { featureAngle: Math.PI })).indices,
        patch.indices
    );
});

test('a welded fold keeps its original ridge and interpolated crease samples', () => {
    const folded = grid(4, 2, (u, v) => [u, Math.abs(u - 0.5), -v]);
    const shape = request(folded, 0.12);
    const mesh = buildMesh(shape);
    let ridge = 0;
    for (let i = 0; i < mesh.positions.length / 3; i++) {
        const [x, y] = p(mesh, i);
        close(y, Math.abs(x - 0.5));
        if (x === 0.5) ridge++;
    }
    assert.ok(ridge > 4);
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const x = mesh.indices.slice(i, i + 3).map((j) => p(mesh, j)[0]);
        assert.ok(Math.min(...x) >= 0.5 || Math.max(...x) <= 0.5);
    }
});

test('a remeshed sculpt can be picked, stamped and closed without losing the rim', () => {
    const base = request({ kind: 'plane', size: [2, 2], segments: 3 }, 0.1);
    const hit = pickMesh(buildMesh(base), [0.15, 1, -0.25], [0, -1, 0]);
    const recipe = {
        ...base,
        modifiers: [
            ...base.modifiers,
            {
                kind: 'sculpt',
                strokes: [{ mode: 'inflate', amount: 0.3, center: hit.point, radius: 0.5 }],
            },
            { kind: 'remesh', length: 0.11, maxSplits: 512 },
            { kind: 'solidify', thickness: 0.03, offset: -1 },
        ],
    };
    const mesh = buildMesh(recipe),
        estimate = estimateMesh(recipe),
        report = inspectMesh(mesh);
    assert.ok(report.closed && report.eulerCharacteristic === 2 && report.max[1] > 0.26);
    assert.ok(report.vertices <= estimate.vertices && report.triangles <= estimate.triangles);
});
