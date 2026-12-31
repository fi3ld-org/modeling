import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyCageTopologyEdit,
    buildMesh,
    estimateMesh,
    inspectMesh,
    inspectTopology,
    prepareTopology,
} from '../src/geometry/index.ts';
import { dot, normalize, position, renderedNormal } from '../src/geometry/math.ts';
import { topology } from '../src/geometry/topology.ts';
import { inspectUV } from '../src/uvInspection.ts';

const cube = { kind: 'box', size: [2, 2, 2] };
const notch = {
    kind: 'extrude',
    polygon: [
        [-2, -2],
        [2, -2],
        [2, 0],
        [0, 0],
        [0, 2],
        [-2, 2],
    ],
    depth: 2,
};
const cylinder = (segments) => ({ kind: 'cylinder', radius: 1, height: 2, segments });
const taper = { ...cube, modifiers: [{ kind: 'taper', factor: 0.72 }] };
const pyramid = {
    kind: 'mesh',
    positions: [-1, -1, -1, -1, -1, 1, 1, -1, 1, 1, -1, -1, 0, 1, 0],
    indices: [0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4],
};
const append = (recipe, modifier) => ({
    ...recipe,
    modifiers: [...(recipe.modifiers ?? []), modifier],
});
const bevel = (recipe, edges = 'sharp', options = {}) =>
    append(recipe, { kind: 'bevel', edges, width: 0.2, ...options });
const original = buildMesh(cube);
const edgeList = (mesh) => inspectTopology(mesh, { kind: 'edge', limit: 32 }).items;
const creases = edgeList(original)
    .filter((e) => e.normalSeam)
    .map((e) => e.id);

function allEdges(mesh) {
    const read = prepareTopology(mesh);
    const result = [];
    for (let offset = 0; offset !== undefined; ) {
        const page = read({ kind: 'edge', offset, limit: 32 });
        result.push(...page.items);
        offset = page.nextOffset;
    }
    return result;
}

test('geometry bend, not the shading split, governs inspected sharp selections', () => {
    const plane = edgeList(buildMesh({ kind: 'plane', size: [1, 1] }));
    assert.equal(plane.filter((e) => e.bendDegrees === null).length, 4);
    assert.equal(plane.filter((e) => e.bendDegrees === 0).length, 1);
    assert.equal(edgeList(original).filter((e) => e.bendDegrees === 90).length, 12);
    const rounded = allEdges(buildMesh(bevel(cube, 'sharp', { segments: 4 })));
    assert.ok(rounded.every((e) => e.bendDegrees >= 0 && e.bendDegrees < 30));
    assert.equal(rounded.filter((e) => e.bendDegrees === 22.5 && !e.normalSeam).length, 36);
    assert.equal(rounded.filter((e) => e.bendDegrees === 11.25 && !e.normalSeam).length, 24);
    const shape = cylinder(12);
    const physical = allEdges(buildMesh(shape)).filter((e) => e.bendDegrees >= 30);
    assert.equal(physical.filter((e) => e.bendDegrees === 30).length, 12);
    assert.deepEqual(
        buildMesh(bevel(shape)),
        buildMesh(
            bevel(
                shape,
                physical.map((e) => e.id)
            )
        )
    );
});
const near = (x, y, error = 1e-6) => assert.ok(Math.abs(x - y) < error, x + ' differs from ' + y);

function checked(recipe) {
    const budget = estimateMesh(recipe),
        mesh = buildMesh(recipe),
        report = inspectMesh(mesh);
    assert.ok(report.vertices <= budget.vertices && report.triangles <= budget.triangles);
    assert.equal(report.closed, true);
    assert.equal(report.eulerCharacteristic, 2 * report.components);
    assert.equal(
        report.degenerateTriangles + report.inconsistentEdges + report.nonManifoldVertices,
        0
    );
    assert.ok(report.signedVolume > 0);
    assert.ok(mesh.uvs.every(Number.isFinite));
    return { mesh, report };
}

test('set back both planes by width and leave unselected faces and UVs intact', () => {
    const edge = edgeList(original).find((e) =>
        e.positions.every(([x, , z]) => x === -1 && z === -1)
    );
    const width = 0.25;
    const { mesh, report } = checked(bevel(cube, [edge.id], { width }));
    assert.equal(report.triangles, 16);
    assert.equal(report.weldedVertices, 10);
    near(report.signedVolume, 8 - width ** 2);
    near(report.area, 24 - 4 * width - width ** 2 + 2 * Math.SQRT2 * width);
    const points = topology(mesh).points;
    for (const y of [-1, 1]) {
        assert.ok(points.some(([x, h, z]) => x === -1 && h === y && z === -1 + width));
        assert.ok(points.some(([x, h, z]) => z === -1 && h === y && x === -1 + width));
    }
    const before = topology(original);
    let unchanged = 0;
    for (let i = 0; i < original.indices.length; i += 3) {
        if (before.corners.slice(i, i + 3).some((id) => edge.vertices.includes(id))) continue;
        unchanged++;
        for (let j = i; j < i + 3; j++) {
            const id = original.indices[j];
            assert.equal(mesh.indices[j], id);
            for (const key of ['positions', 'normals'])
                assert.deepEqual(position(mesh[key], id), position(original[key], id));
            assert.deepEqual(
                mesh.uvs.slice(2 * id, 2 * id + 2),
                original.uvs.slice(2 * id, 2 * id + 2)
            );
        }
    }
    assert.ok(unchanged >= 4);
    // The first face remains on its original plane, with the old texture
    // gradient. A new endpoint cannot simply inherit the deleted corner UV.
    for (let j = 0; j < mesh.positions.length / 3; j++) {
        const [x, y, z] = position(mesh.positions, j);
        const n = position(mesh.normals, j);
        if (n[0] === -1) {
            assert.equal(x, -1);
            near(mesh.uvs[2 * j], (1 - y) / 2);
            near(mesh.uvs[2 * j + 1], (1 + z) / 2);
        }
    }
});

test('one roll uses exact circular stations even on the inside of a machined cut', () => {
    const width = 0.25;
    const inside = edgeList(buildMesh(notch)).find((e) =>
        e.positions.every(([x, y]) => x === 0 && y === 0)
    );
    for (const segments of [1, 2, 5, 12]) {
        const lost = 2 * width ** 2 * (1 - (segments / 2) * Math.sin(Math.PI / (2 * segments)));
        const outer = checked(bevel(cube, [0], { width, segments }));
        const inner = checked(bevel(notch, [inside.id], { width, segments }));
        near(outer.report.signedVolume, 8 - lost);
        near(inner.report.signedVolume, 24 + lost);
        const rim = topology(outer.mesh).points.filter(([x, , z]) => x < 0 && z < 0);
        assert.equal(rim.length, 2 * (segments + 1));
        for (const [x, , z] of rim) near(Math.hypot(x + 1 - width, z + 1 - width), width);
    }
});

test('all three-fold corner selections and reversed edge orders are repeatable', () => {
    assert.equal(creases.length, 12);
    const around = [0, 1, 10];
    for (let mask = 1; mask < 8; mask++) {
        const ids = around.filter((_, k) => mask & (1 << k));
        const first = bevel(cube, ids, { segments: 4 });
        const untouched = structuredClone(first);
        const { mesh } = checked(first);
        assert.deepEqual(first, untouched);
        assert.deepEqual(mesh, buildMesh(bevel(cube, ids.toReversed(), { segments: 4 })));
    }
    assert.deepEqual(
        buildMesh(bevel(cube)),
        buildMesh(bevel(cube, creases.toReversed(), { segments: 1, smooth: false }))
    );
});

test('spherical junctions converge in volume and reproduce exact tangent shading across UV cuts', () => {
    const width = 0.2,
        side = 2 - 2 * width;
    const exact =
        side ** 3 +
        6 * side ** 2 * width +
        3 * Math.PI * side * width ** 2 +
        (4 * Math.PI * width ** 3) / 3;
    let previous = 0;
    for (const segments of [1, 2, 4, 8, 12]) {
        const { mesh, report } = checked(bevel(cube, 'sharp', { width, segments }));
        assert.equal(report.triangles, 12 + 24 * segments + 8 * segments ** 2);
        assert.ok(report.signedVolume > previous && report.signedVolume < exact);
        previous = report.signedVolume;
        for (let i = 0; i < report.vertices; i++) {
            const p = position(mesh.positions, i);
            const outward = p.map((v) => Math.max(0, Math.abs(v) - side / 2) * Math.sign(v));
            near(Math.hypot(...outward), width);
            if (segments > 1) near(dot(position(mesh.normals, i), normalize(outward)), 1, 1e-10);
        }
    }
    near(previous, exact, 0.003);
});

test('smooth changes shading only, and later geometry edits recompute normals', () => {
    const recipe = bevel(cube, 'sharp', { segments: 4 });
    const rounded = buildMesh(recipe);
    const { mesh: flat } = checked(bevel(cube, 'sharp', { segments: 4, smooth: false }));
    assert.equal(flat.indices.length, rounded.indices.length);
    for (let i = 0; i < flat.indices.length; i++) {
        assert.deepEqual(
            position(flat.positions, flat.indices[i]),
            position(rounded.positions, rounded.indices[i])
        );
        const expected = normalize(renderedNormal(flat.positions, flat.indices, i - (i % 3)));
        near(dot(position(flat.normals, flat.indices[i]), expected), 1);
    }
    const mirrored = buildMesh(append(recipe, { kind: 'mirror', axis: 'x' }));
    for (let i = 0; i < mirrored.indices.length; i += 3) {
        const normal = normalize(renderedNormal(mirrored.positions, mirrored.indices, i));
        for (let j = i; j < i + 3; j++)
            assert.ok(dot(normal, position(mirrored.normals, mirrored.indices[j])) > 0.9);
    }
});

test('both packing paths preserve tangency, face IDs and inspectable UVs', () => {
    const recipe = bevel(cube, 'sharp', { segments: 4 });
    const raw = buildMesh(recipe);
    for (const source of ['uv', 'conformal']) {
        const { mesh } = checked(append(recipe, { kind: 'packUV', source }));
        assert.deepEqual(topology(mesh).corners, topology(raw).corners);
        for (let k = 0; k < mesh.indices.length; k++) {
            assert.deepEqual(
                position(mesh.normals, mesh.indices[k]),
                position(raw.normals, raw.indices[k])
            );
        }
        const triangle = mesh.indices.length / 3 - 1;
        const point = [0, 1].map((d) =>
            mesh.indices.slice(-3).reduce((s, id) => s + mesh.uvs[2 * id + d] / 3, 0)
        );
        const hit = inspectUV(mesh, { point });
        assert.equal(hit.collapsed, 0);
        assert.equal(hit.total, 1);
        assert.equal(hit.hits[0].triangle, triangle);
    }
});

test('match the same surface on segmented edges, constrain flat diagonals and incomplete runs', () => {
    const divided = { ...cube, segments: 3 };
    const a = checked(bevel(cube, 'sharp', { segments: 5 }));
    const b = checked(bevel(divided, 'sharp', { segments: 5 }));
    near(a.report.area, b.report.area);
    near(a.report.signedVolume, b.report.signedVolume);
    assert.throws(() => buildMesh(bevel(divided, [0])), /straight run/);
    assert.throws(() => buildMesh(bevel(cube, [2])), /flat/);
});

test('sharp mode rounds both cylinder rims while preserving the original smooth side', () => {
    const { mesh, report } = checked(bevel(cylinder(24), 'sharp', { segments: 4 }));
    assert.equal(report.triangles, 4 * 24 + 2 * 48 * 4);
    const t = topology(mesh);
    const groups = new Map();
    for (let i = 0; i < t.ids.length; i++) {
        const p = position(mesh.normals, i);
        if (groups.has(t.ids[i])) assert.deepEqual(p, groups.get(t.ids[i]));
        groups.set(t.ids[i], p);
    }
    assert.ok(t.ids.length > groups.size);
    // Exactly 30 degrees includes the vertical creases on a dodecagon.
    assert.equal(checked(bevel(cylinder(12))).report.triangles, 144);
});

test('handle high valence, non-orthogonal, concave and previously inset geometry', () => {
    const recessed = append(cube, {
        kind: 'extrudeRegion',
        triangle: 0,
        distance: -0.3,
        inset: 0.3,
    });
    for (const piece of [notch, recessed, pyramid, taper]) {
        for (const segments of [1, 5, 12])
            checked(bevel(piece, 'sharp', { width: 0.08, segments }));
    }
    assert.throws(() => buildMesh(bevel(taper, [0, 4], { segments: 3 })), /unequal angles/);
});

function hollow(scale, x = 0, z = 0) {
    const t = topology(original);
    const cavity = t.points.flatMap(([a, b, c]) => [a * scale + x, b * scale, c * scale + z]);
    return {
        kind: 'mesh',
        positions: [...t.points.flat(), ...cavity],
        indices: [
            ...t.corners,
            ...Array.from(t.corners)
                .reverse()
                .map((v) => v + 8),
        ],
    };
}

test('reject local collapse, crossing a thin wall and stepping entirely past an internal void', () => {
    assert.throws(() => buildMesh(bevel(cube, 'sharp', { width: 1 })), /width/);
    assert.throws(() => buildMesh(bevel(cube, [0], { width: 3 })), /width/);
    assert.throws(() => buildMesh(bevel(hollow(0.9), [0], { width: 0.5, segments: 8 })), /contact/);
    const cavity = hollow(0.05, -0.9, -0.9);
    assert.throws(() => buildMesh(bevel(cavity, [0], { width: 0.5 })), /enclosed shell/);
    assert.equal(checked(bevel(cavity, [0], { width: 0.025 })).report.components, 2);
    const t = topology(original);
    const distant = {
        kind: 'mesh',
        positions: t.points.flatMap(([x, y, z]) => [x + 5000, y, z + 5000]),
        indices: [...t.corners],
    };
    assert.throws(
        () => buildMesh(bevel(distant, [0], { width: 0.00005, segments: 8 })),
        /precision/
    );
});

test('reject bad options, open surfaces, excessive work and unknown welded edges', () => {
    for (const bad of [
        { width: null },
        { width: 0 },
        { width: Infinity },
        { radius: 1 },
        { segments: 13 },
        { segments: null },
        { segments: 1.5 },
        { smooth: 1 },
    ]) {
        assert.throws(() => estimateMesh(bevel(cube, [0], bad)), RangeError);
    }
    for (const ids of [
        [1, 1],
        ['0'],
        [-1],
        [0.5],
        [],
        null,
        'all',
        Array.from({ length: 257 }, (_, i) => i),
    ]) {
        assert.throws(() => estimateMesh(bevel(cube, ids)), RangeError);
    }
    assert.throws(() => buildMesh(bevel(cube, [18])), RangeError);
    assert.throws(() => buildMesh(bevel({ kind: 'plane', size: [1, 1] }, [0])), /closed/);
    assert.throws(
        () => buildMesh(bevel({ kind: 'sphere', radius: 1, segments: 32, rings: 16 })),
        /No bevel edges/
    );
    checked(bevel(cylinder(128), 'sharp', { segments: 12 }));
    assert.throws(() => buildMesh(bevel(cylinder(129))), /256 sharp/);
    assert.throws(
        () => estimateMesh(bevel(cylinder(128), 'sharp', { segments: 12, smooth: false })),
        /mesh budget/
    );
    const cage = {
        kind: 'cage',
        levels: 0,
        positions: [-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, -1],
        quads: [0, 1, 2, 3],
    };
    assert.throws(
        () => applyCageTopologyEdit(bevel(cage, [0]), { op: 'cutLoop', id: 'shell', edge: [0, 1] }),
        /targeting surface/
    );
});
