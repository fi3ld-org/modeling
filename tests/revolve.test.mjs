import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh, prepareTopology } from '../src/geometry/index.ts';
import { dot, position, renderedNormal } from '../src/geometry/math.ts';
import { topology } from '../src/geometry/topology.ts';
import { inspectUV } from '../src/uvInspection.ts';
import { booleanMesh } from '../src/solid.ts';

const turn = 2 * Math.PI;

const housing = {
    kind: 'revolve',
    profile: [
        [0.7, -1],
        [1, -1],
        [1, 0.65],
        [1.16, 0.65],
        [1.16, 1],
        [0.63, 1],
        [0.63, 0.8],
        [0.7, 0.8],
    ],
};
const sleeve = {
    kind: 'revolve',
    profile: [
        [0.75, -1],
        [1, -1],
        [1, 1],
        [0.75, 1],
    ],
};
const spindle = {
    kind: 'revolve',
    profile: [
        [0, -1],
        [1, -1],
        [1, 1],
        [0, 1],
    ],
};
const tip = {
    kind: 'revolve',
    profile: [
        [0, -1],
        [1, -1],
        [0, 1],
    ],
};
const lens = {
    kind: 'revolve',
    profile: [
        [0, -1],
        [0.65, -0.75],
        [0.79, -0.3],
        [0.79, 0.3],
        [0.65, 0.75],
        [0, 1],
    ],
    creases: [],
};

function near(x, y, error = 2e-6) {
    assert.ok(Math.abs(x - y) < error, x + ' differs from ' + y);
}

// Integrate the radius over the cross-section independently of the sweep.
// Every angular interval replaces a circular sector by its chordal wedge.
function volume({ profile, segments = 32, angle = turn }) {
    let moment = 0;
    for (const [i, [a, y]] of profile.entries()) {
        const [b, z] = profile[(i + 1) % profile.length];
        moment += ((a + b) * (a * z - b * y)) / 6;
    }
    return Math.abs(moment) * segments * Math.sin(angle / segments);
}

function checked(recipe, euler) {
    const snapshot = structuredClone(recipe);
    const estimate = estimateMesh(recipe);
    const mesh = buildMesh(recipe);
    assert.deepEqual(recipe, snapshot);
    const report = inspectMesh(mesh);
    assert.ok(report.closed);
    assert.equal(report.eulerCharacteristic, euler);
    assert.equal(report.components, 1);
    assert.ok(report.vertices <= estimate.vertices && report.triangles <= estimate.triangles);
    assert.equal(
        report.boundaryEdges +
            report.inconsistentEdges +
            report.nonManifoldVertices +
            report.degenerateTriangles,
        0
    );
    if (!recipe.modifiers?.length) {
        assert.equal(report.bytes, estimate.bytes);
        near(report.signedVolume, volume(recipe));
    }
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const normal = renderedNormal(mesh.positions, mesh.indices, i);
        for (let k = i; k < i + 3; k++) {
            const unit = position(mesh.normals, mesh.indices[k]);
            near(Math.hypot(...unit), 1, 1e-10);
            assert.ok(dot(unit, normal) > 0, 'inward normal at corner ' + k);
        }
    }
    return { mesh, report };
}

function edges(mesh) {
    const read = prepareTopology(mesh);
    const result = [];
    for (let offset = 0; offset !== undefined; ) {
        const page = read({ kind: 'edge', offset, limit: 32 });
        result.push(...page.items);
        offset = page.nextOffset;
    }
    return result;
}

test('return along the bore and form both lips from one profile in either winding', () => {
    for (const axis of ['x', 'y', 'z'])
        for (const angle of [turn, 1.5 * Math.PI, 0.45]) {
            const recipe = { ...housing, axis, start: -0.31, angle };
            const { mesh } = checked(recipe, angle === turn ? 0 : 2);
            // Keep the first authored corner fixed as the perimeter seam.
            const profile = [housing.profile[0], ...housing.profile.slice(1).reverse()];
            assert.deepEqual(buildMesh({ ...recipe, profile }), mesh);
            assert.equal(mesh.indices.length / 3, angle === turn ? 512 : 524);
        }
    assert.throws(() => estimateMesh({ kind: 'lathe', profile: housing.profile }), /ascend/);
});

test('inner normals face the bore and angular cuts share exact normals', () => {
    const { mesh } = checked(sleeve, 0);
    const t = topology(mesh);
    assert.equal(t.points.length, 128);
    const seam = edges(mesh).filter((edge) => edge.uvSeam && !edge.normalSeam);
    assert.equal(seam.length, 4);
    let bore = 0,
        exterior = 0;
    for (let i = 0; i < t.ids.length; i++) {
        const [x, y, z] = position(mesh.positions, i);
        const [a, b, c] = position(mesh.normals, i);
        const r = Math.hypot(x, z);
        if (b === 0) {
            if (r < 0.9) bore++;
            else exterior++;
            near((x * a + z * c) / r, r < 0.9 ? -1 : 1, 1e-10);
        } else assert.equal(b, y);
    }
    assert.equal(bore, 66);
    assert.equal(exterior, 66);
});

test('crease IDs refer to the authored controls, including the closing UV split', () => {
    const profile = sleeve.profile.toReversed();
    const hard = buildMesh({ ...sleeve, profile });
    const mixed = buildMesh({ ...sleeve, profile, creases: [0, 2] });
    const soft = buildMesh({ ...sleeve, profile, creases: [] });
    assert.equal(edges(hard).filter((e) => e.normalSeam).length, 4 * 32);
    assert.equal(edges(soft).filter((e) => e.normalSeam).length, 0);
    const ridges = edges(mixed).filter((e) => e.normalSeam);
    assert.equal(ridges.length, 2 * 32);
    for (const { positions } of ridges)
        for (const [x, y, z] of positions) {
            const expected = profile[y > 0 ? 0 : 2];
            near(Math.hypot(x, z), expected[0]);
            assert.equal(y, expected[1]);
        }
    assert.deepEqual(topology(soft).corners, topology(hard).corners);
    assert.deepEqual(topology(mixed).points, topology(hard).points);
    assert.deepEqual(buildMesh({ ...sleeve, profile, creases: [2, 0] }), mixed);
});

test('right-handed partial revolutions have two flat outward cuts on each axis', () => {
    const cases = [
        ['y', [0, 0, 1], [-1, 0, 0]],
        ['z', [0, -1, 0], [-1, 0, 0]],
        ['x', [0, 0, -1], [0, -1, 0]],
    ];
    for (const [axis, start, end] of cases) {
        const { mesh, report } = checked({ ...sleeve, axis, angle: Math.PI / 2, segments: 16 }, 2);
        const caps = mesh.indices.slice(-12);
        for (let i = 0; i < caps.length; i++) {
            const expected = i < 6 ? start : end;
            near(dot(position(mesh.normals, caps[i]), expected), 1);
        }
        const side = 32 * (1 + 0.75) * 2 * Math.sin(Math.PI / 64);
        const annuli = 16 * (1 - 0.75 ** 2) * Math.sin(Math.PI / 32);
        near(report.area, side + annuli + 1);
    }
});

test('a pole occupies one welded point with a UV midpoint for every wedge', () => {
    for (const recipe of [tip, lens, spindle])
        for (const angle of [turn, Math.PI]) {
            const { mesh } = checked({ ...recipe, angle }, 2);
            assert.equal(topology(mesh).points.filter(([x, , z]) => x === 0 && z === 0).length, 2);
            const bottom = topology(mesh).points.find(([x, y, z]) => !x && !z && y === -1);
            assert.ok(bottom);
        }
    const cone = buildMesh(tip);
    const uv = [];
    for (let id = 0; id < cone.positions.length / 3; id++) {
        if (cone.positions[3 * id + 1] === 1) {
            assert.equal(cone.normals[3 * id + 1], 1);
            uv.push(cone.uvs[id * 2]);
        }
    }
    assert.deepEqual(
        uv,
        Array.from({ length: 32 }, (_, i) => (i + 0.5) / 32)
    );
    const rotated = [...spindle.profile.slice(2), ...spindle.profile.slice(0, 2)];
    assert.deepEqual(buildMesh({ ...spindle, profile: rotated }), buildMesh(spindle));
});

test('cut faces and mantle have separate UV interiors, including on-axis fans', () => {
    for (const recipe of [housing, lens]) {
        const shape = { ...recipe, angle: 4.7, start: 0.4 };
        const { mesh } = checked(shape, 2);
        assert.ok(mesh.uvs.every((u) => Math.fround(u) === u && u >= 0 && u <= 1));
        const points = [];
        for (let i = 0; i < mesh.indices.length; i += 3) {
            const tri = mesh.indices.slice(i, i + 3);
            points.push(
                [0, 1].map((d) => tri.reduce((sum, id) => sum + mesh.uvs[2 * id + d] / 3, 0))
            );
        }
        for (let i = 0; i < points.length; i += 64) {
            const { counts, collapsed } = inspectUV(mesh, { points: points.slice(i, i + 64) });
            assert.equal(collapsed, 0);
            assert.ok(counts.every((x) => x === 1));
        }
        const packed = buildMesh({ ...shape, modifiers: [{ kind: 'packUV', source: 'uv' }] });
        for (let i = 0; i < mesh.indices.length; i++) {
            assert.deepEqual(
                position(packed.normals, packed.indices[i]),
                position(mesh.normals, mesh.indices[i])
            );
        }
    }
});

test('reserve the exact number of render edges for refinement with poles, cuts and creases', () => {
    for (const shape of [sleeve, tip, lens])
        for (const creases of [[], [1], undefined]) {
            const recipe = {
                ...shape,
                creases,
                angle: Math.PI,
                modifiers: [{ kind: 'subdivide', levels: 1 }],
            };
            const { report } = checked(recipe, 2);
            assert.equal(report.bytes, estimateMesh(recipe).bytes);
            near(report.signedVolume, volume(recipe));
        }
});

test('smooth both lips with a bevel and machine a transverse bore through the housing', async () => {
    const recipe = {
        ...housing,
        modifiers: [{ kind: 'bevel', edges: 'sharp', width: 0.02, segments: 3 }],
    };
    const { mesh: body, report } = checked(recipe, 0);
    assert.equal(report.triangles, 2048);
    const drill = buildMesh({ kind: 'cylinder', radius: 0.095, height: 3, segments: 16 });
    const part = await booleanMesh(
        {
            kind: 'solid',
            operation: 'subtract',
            pieces: [
                { mesh: 'body' },
                { mesh: 'drill', rotation: [0, 0, Math.PI / 2], position: [0, 0.16, 0.03] },
            ],
        },
        { body, drill }
    );
    const cut = inspectMesh(part);
    assert.ok(cut.closed);
    assert.equal(cut.eulerCharacteristic, -4);
    assert.equal(cut.components, 1);
    assert.ok(
        cut.signedVolume > report.signedVolume - 0.02 &&
            cut.signedVolume < report.signedVolume - 0.01
    );
});

test('reject self-intersection, pinched poles, incompatible controls and precision loss', () => {
    for (const profile of [
        [],
        [
            [1, 0],
            [1, 1],
        ],
        [
            [1, 0],
            [1, 1],
            [1, 2],
        ],
        [
            [1, 0],
            [2, 1],
            [1, 1],
            [2, 0],
        ],
        [
            [1, 0],
            [1, 1],
            [2, 1],
            [1, 0],
        ],
        [
            [0, 0],
            [1, 0],
            [1, 1],
        ],
        [
            [0, -1],
            [1, -0.5],
            [0, 0.5],
            [1, 1],
            [2, 1],
            [2, -1],
        ],
        [
            [-1, 0],
            [1, 1],
            [1, 0],
        ],
        [
            [1, 0],
            [2, 1],
            [NaN, 0],
        ],
        [
            [1, 0],
            [1.0000005, 0],
            [1.0000005, 1],
            [1, 1],
        ],
    ])
        assert.throws(() => estimateMesh({ ...sleeve, profile }), RangeError);
    for (const props of [
        { creases: [1, 1] },
        { creases: [4] },
        { creases: [0.5] },
        { creases: null },
        { segments: 2 },
        { segments: 257 },
        { segments: 12.5 },
        { axis: 'r' },
        { start: Infinity },
        { angle: 0 },
        { angle: turn + 1 },
        { angle: turn - 1e-9 },
        { angle: 0.00001 },
        { closed: false },
        { capped: false },
    ])
        assert.throws(() => estimateMesh({ ...sleeve, ...props }), RangeError);
    assert.throws(
        () =>
            buildMesh({
                ...sleeve,
                profile: [
                    [1, 0],
                    [1000, 0],
                    [1000, 1e-6],
                    [1, 1e-6],
                ],
            }),
        /UV collapsed/
    );
});

test('preflight accounts for every slot before high density tessellation', () => {
    const stress = {
        kind: 'revolve',
        profile: Array.from({ length: 256 }, (_, i) => [
            1 + 0.32 * Math.cos((i * Math.PI) / 128),
            0.29 * Math.sin((i * Math.PI) / 128),
        ]),
        segments: 254,
        creases: [],
    };

    assert.equal(estimateMesh(stress).vertices, 65535);
    assert.throws(() => estimateMesh({ ...stress, segments: 255 }), RangeError);
    assert.throws(() => estimateMesh({ ...stress, creases: undefined }), RangeError);
    assert.throws(() => estimateMesh({ ...stress, angle: Math.PI }), RangeError);
    assert.throws(
        () => estimateMesh({ ...stress, profile: [...stress.profile, [2, 3]] }),
        RangeError
    );
});
