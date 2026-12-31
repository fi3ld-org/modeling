import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, implicitLayout, inspectMesh } from '../src/geometry/index.ts';
import { polygonize } from '../src/geometry/implicitCells.ts';
import { cross, dot, offset, position } from '../src/geometry/math.ts';
import { finish } from '../src/geometry/surface.ts';
import { bindSkin } from '../src/skin.ts';

const oval = (center, radii, options = {}) => ({ kind: 'ellipsoid', center, radii, ...options });
const ball = (center, radius, options) => oval(center, [radius, radius, radius], options);
const capsule = (start, end, radius, options = {}) => ({
    kind: 'capsule',
    start,
    end,
    radius,
    ...options,
});
const volume = (parts, options = {}) => ({ kind: 'implicit', parts, ...options });
const unit = ball([0, 0, 0], 1);
const remove = { operation: 'subtract' };

function check(recipe, components = 1, genus = 0) {
    const mesh = buildMesh(recipe);
    const report = inspectMesh(mesh),
        budget = estimateMesh(recipe);
    assert.ok(report.closed && report.signedVolume > 0);
    assert.equal(report.components, components);
    assert.equal(report.eulerCharacteristic, 2 * (components - genus));
    assert.equal(report.degenerateTriangles, 0);
    assert.ok(report.vertices <= budget.vertices && report.triangles <= budget.triangles);
    assert.ok(mesh.uvs.every((u) => u >= 0 && u <= 1));
    return { mesh, report };
}

test('sphere radial and volume errors fall with pitch, including exact grid hits', () => {
    let radial = Infinity,
        volumeError = Infinity;
    for (const resolution of [12, 24, 48]) {
        const { mesh, report } = check(volume([unit], { resolution }));
        let error = 0;
        for (let i = 0; i < report.vertices; i++) {
            const p = position(mesh.positions, i),
                n = position(mesh.normals, i);
            const r = Math.hypot(...p);
            error = Math.max(error, Math.abs(r - 1));
            assert.ok(dot(p, n) / r > 0.99997);
            assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-12);
        }
        const dv = Math.abs(report.signedVolume - (4 * Math.PI) / 3);
        assert.ok(error < radial * 0.3 && dv < volumeError * 0.3);
        radial = error;
        volumeError = dv;
    }
    assert.ok(radial < 0.00022 && volumeError < 0.005);
});

test('tapered round sweep has the envelope of interpolated balls even when one contains the other', () => {
    const { mesh, report } = check(
        volume([capsule([0, 0, 0], [0, 2, 0], [0.4, 0.12])], { resolution: 40 })
    );
    const k = -0.14;
    let samples = 0;
    for (let i = 0; i < report.vertices; i++) {
        const [x, y, z] = position(mesh.positions, i);
        if (y < 0.3 || y > 1.8) continue;
        const distance = Math.hypot(x, z) * Math.sqrt(1 - k * k) - (0.4 + k * y);
        assert.ok(Math.abs(distance) < 0.003);
        samples++;
    }
    assert.ok(samples > 500);
    for (const radii of [
        [0.35, 0.2],
        [0.2, 0.35],
    ]) {
        const contained = check(
            volume([capsule([0, 0, 0], [0, 0.1, 0], radii)], { resolution: 16 })
        );
        assert.ok(contained.report.size.every((s) => Math.abs(s - 0.7) < 0.001));
        assert.ok(Math.abs(contained.report.center[1] - (radii[0] > 0.2 ? 0 : 0.1)) < 0.001);
    }
});

test('rotated ellipsoid follows local YXZ axes, with scale and translation independent of pitch', () => {
    const center = [0.1, 2, -1],
        radii = [0.3, 0.5, 0.75],
        rotation = [0.54, -0.74, 0.35];
    const { mesh, report } = check(volume([oval(center, radii, { rotation })], { resolution: 40 }));
    for (let i = 0; i < report.vertices; i++) {
        const p = offset(position(mesh.positions, i), center, -1);
        for (const axis of [1, 0, 2]) {
            const a = (axis + 1) % 3,
                b = (axis + 2) % 3;
            const c = Math.cos(rotation[axis]),
                s = Math.sin(rotation[axis]);
            [p[a], p[b]] = [p[a] * c + p[b] * s, p[b] * c - p[a] * s];
        }
        assert.ok(Math.abs(Math.hypot(...p.map((x, j) => x / radii[j])) - 1) < 0.001);
    }
    const scaled = check(
        volume(
            [
                oval(
                    center,
                    radii.map((r) => 2 * r),
                    { rotation }
                ),
            ],
            { resolution: 40 }
        )
    );
    assert.ok(Math.abs(scaled.report.signedVolume / report.signedVolume - 8) < 1e-5);
});

test('local smoothing can connect separated anatomy, and zero can explicitly override it', () => {
    const a = ball([-0.43, 0, 0], 0.4),
        b = ball([0.43, 0, 0], 0.4);
    const hard = check(volume([a, b], { resolution: 32 }), 2);
    const soft = check(volume([a, b], { resolution: 32, blend: 0.2 }));
    assert.ok(soft.report.signedVolume > hard.report.signedVolume);
    assert.deepEqual(
        buildMesh(volume([a, { ...b, blend: 0 }], { resolution: 32, blend: 0.2 })),
        hard.mesh
    );
    assert.deepEqual(buildMesh(volume([a, { ...b, blend: 0.2 }], { resolution: 32 })), soft.mesh);
});

test('subtraction orients internal walls, bores a handle and honors later additions', () => {
    const cavity = ball([0, 0, 0], 0.55, remove);
    const { mesh, report } = check(volume([unit, cavity], { resolution: 32 }), 2);
    for (let i = 0; i < report.vertices; i++) {
        const p = position(mesh.positions, i),
            n = position(mesh.normals, i);
        assert.ok(dot(p, n) * (Math.hypot(...p) < 0.8 ? -1 : 1) > 0.53);
    }
    const bore = capsule([0, -1.3, 0], [0, 1.3, 0], 0.24, remove);
    check(volume([unit, bore], { resolution: 30, blend: 0.08 }), 1, 1);
    const core = ball([0, 0, 0], 0.21);
    const restored = check(volume([unit, cavity, core], { resolution: 32 }), 3);
    assert.ok(restored.report.signedVolume > report.signedVolume);
});

test('all nonempty sign patterns close across neighboring cells, including checkerboards', () => {
    const layout = {
        origin: [0, 0, 0],
        dimensions: [6, 6, 6],
        step: 1,
        maxVertices: 256,
        maxTriangles: 256,
    };
    for (let mask = 1; mask < 256; mask++) {
        const grid = new Float64Array(216).fill(1);
        for (let i = 0; i < 8; i++) {
            const id = 86 + (i & 1) + 6 * ((i >> 1) & 1) + 36 * (i >> 2);
            grid[id] = mask & (1 << i) ? -1 : 1;
        }
        const report = inspectMesh(finish(polygonize(layout, grid, 0.001)));
        assert.ok(report.closed && report.signedVolume > 0, 'cell mask ' + mask);
    }
});

test('branched tapered horns and recessed details share one oriented, repeatable skin', () => {
    const parts = [
        oval([0, 0, 0], [0.8, 0.72, 0.92]),
        capsule([0, -0.18, 0.32], [0, -0.25, 1.12], [0.48, 0.29]),
        ...[-1, 1].flatMap((s) => [
            capsule([s * 0.451, 0.442, -0.414], [s * 0.76, 0.82, -0.8], [0.246, 0.155]),
            capsule([s * 0.76, 0.82, -0.8], [s * 0.91, 1.199, -1], [0.155, 0.054]),
            capsule([s * 0.91, 1.199, -1], [s * 0.94, 1.429, -0.95], [0.054, 0]),
            oval([s * 0.45, 0.275, 0.472], [0.316, 0.177, 0.221], {
                rotation: [0, s * 0.3, s * -0.205],
            }),
            oval([s * 0.56, 0.169, 0.575], [0.19, 0.119, 0.23], {
                rotation: [0, s * 0.34, s * 0.14],
                ...remove,
                blend: 0.04,
            }),
            capsule([s * 0.105, -0.054, 1.1], [s * 0.157, -0.04, 1.309], [0.044, 0.065], {
                ...remove,
                blend: 0.026,
            }),
        ]),
    ];
    const recipe = volume(parts, { blend: 0.09 });
    const copy = structuredClone(recipe);
    const { mesh, report } = check(recipe);
    assert.deepEqual(recipe, copy);
    assert.deepEqual(buildMesh(copy), mesh);
    assert.ok(report.max[1] > 1.31 && report.max[2] > 1.39);
    assert.equal(report.weldedVertices, report.vertices);
    checkShading(mesh);
    const { samples, evaluations } = implicitLayout(recipe);
    assert.ok(evaluations < (samples * parts.length) / 8);
});

function checkShading(mesh) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const ids = mesh.indices.slice(i, i + 3);
        const [a, b, c] = ids.map((id) => position(mesh.positions, id));
        const n = cross(offset(b, a, -1), offset(c, a, -1));
        const gradient = ids.map((id) => position(mesh.normals, id)).reduce((p, q) => offset(p, q));
        assert.ok(dot(n, gradient) > 0);
    }
}

test('interpolated normals stay outward along a thin oblique rim on a coarse grid', () => {
    const cut = capsule([-0.1, 0.1, 0.2], [-0.5, 0.3, -0.1], [0.1, 0.2], remove);
    const { mesh } = check(
        volume([ball([0, 0, 0], 0.44), cut], { resolution: 10, blend: 0.1 }),
        1,
        1
    );
    checkShading(mesh);
});

test('subsequent brushes, UV charts, skinning and remeshing preserve the joined arm', () => {
    const parts = [
        capsule([0, -1, 0], [0, 0, 0], [0.18, 0.24]),
        capsule([0, 0, 0], [0, 1, 0], [0.24, 0.165]),
        oval([0.09, 0.39, 0], [0.21, 0.4, 0.21]),
    ];
    const recipe = volume(parts, { resolution: 30, blend: 0.08 });
    const rest = check(recipe);
    const sculpt = {
        kind: 'sculpt',
        strokes: [{ mode: 'inflate', center: [0.285, 0.25, 0], radius: 0.34, amount: 0.03 }],
    };
    const { mesh, report } = check({ ...recipe, modifiers: [sculpt, { kind: 'packUV' }] });
    assert.ok(report.max[0] > rest.report.max[0] + 0.01);
    assert.ok(mesh.atlas.islands.length > 1 && report.vertices > report.weldedVertices);
    const skin = bindSkin(mesh, {
        bones: [
            { start: [0, -1, 0], end: [0, 0, 0], radius: 0.5 },
            { start: [0, 0, 0], end: [0, 1, 0], radius: 0.5 },
        ],
    });
    assert.equal(skin.uncovered, 0);
    const welded = new Map();
    for (let i = 0; i < report.vertices; i++) {
        const key = position(mesh.positions, i).join();
        const weights = skin.weights.slice(4 * i, 4 * i + 4);
        if (welded.has(key)) assert.deepEqual(weights, welded.get(key));
        else welded.set(key, weights);
    }
    const coarser = check({
        ...recipe,
        modifiers: [{ kind: 'remesh', length: 0.145, iterations: 2 }],
    });
    assert.ok(coarser.report.triangles < report.triangles * 0.7);
    assert.ok(Math.abs(coarser.report.signedVolume / rest.report.signedVolume - 1) < 0.04);
});

test('pitch, clipped work and output reservations are bounded independently', () => {
    const slender = volume([capsule([0, -2, 0], [0, 2, 0], 0.1)], { resolution: 192 });
    const layout = implicitLayout(slender);
    assert.ok(layout.samples < 50000);
    assert.ok(Math.abs(layout.step - 4.2 / 192) < 1e-10);
    assert.equal(estimateMesh(slender).triangles, layout.maxTriangles);
    check(slender);
    const clipped = implicitLayout(volume([unit, ball([500, 0, 0], 10, remove)]));
    assert.deepEqual(clipped.dimensions, implicitLayout(volume([unit])).dimensions);
    assert.equal(clipped.evaluations, implicitLayout(volume([unit])).evaluations);
    assert.throws(() => estimateMesh(volume([unit], { resolution: 192 })), /sample budget/);
    assert.throws(
        () => estimateMesh(volume(Array(128).fill(unit), { resolution: 80 })),
        /field budget/
    );
    assert.throws(
        () => buildMesh(volume([unit], { resolution: 8, maxTriangles: 64 })),
        /mesh budget/
    );
    assert.throws(() => buildMesh(volume([unit, { ...unit, ...remove }])), /Empty implicit/);
    assert.throws(() => estimateMesh(volume([ball([9999, 0, 0], 0.0001)])), /float32/);
});

test('invalid recipes fail before allocation', () => {
    for (const bad of [
        { parts: [] },
        { parts: Array(129).fill(unit) },
        { parts: [undefined] },
        { parts: [{ kind: 'sphere' }] },
        { parts: [{ ...unit, ...remove }] },
        { parts: [{ ...unit, operation: 'add' }] },
        { parts: [{ ...unit, blend: -0.01 }] },
        { parts: [{ ...unit, typo: 1 }] },
        { parts: [{ ...unit, rotation: [0, Infinity, 0] }] },
        { parts: [{ ...unit, radii: [1, 0, 1] }] },
        { parts: [capsule([0, 0, 0], [0, 0, 0], 1)] },
        { parts: [capsule([0, 0, 0], [Number.MIN_VALUE, 0, 0], [1, 2])] },
        { parts: [capsule([0, 1, 0], [0, 0, 0], [0, 0])] },
        { parts: [capsule([0, 1, 0], [0, 0, 0], [1, -0.01])] },
        { parts: [capsule([0, 1, 0], [0, 0, 0], [1])] },
        { resolution: 7 },
        { resolution: 193 },
        { resolution: 9.5 },
        { blend: NaN },
        { blend: -1 },
        { maxTriangles: 131073 },
        { maxTriangles: 0 },
        { maxTriangles: null },
        { typo: 7 },
    ])
        assert.throws(() => estimateMesh(volume([unit], bad)), RangeError);
});
