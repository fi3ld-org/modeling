import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, inspectMesh } from '../src/geometry/index.ts';
import { opticalProfile } from '../src/geometry/optics.ts';

const lens = [
    [0, -0.75],
    [0.65, -0.43],
    [0.9, -0.1],
    [0.9, 0.12],
    [0.72, 0.3],
    [0, 0.64],
];
const sleeve = [
    [0.5, -1],
    [1, -1],
    [1, 0.75],
    [1.25, 0.75],
    [1.25, 1],
    [0.5, 1],
];
const close = (x, y) => Math.abs(x - y) < 1e-6;

function checked(recipe) {
    const snapshot = structuredClone(recipe);
    const result = opticalProfile(recipe);
    assert.ok(result);
    assert.deepEqual(result, opticalProfile(recipe));
    assert.deepEqual(snapshot, recipe);
    const { axis, edges, normals } = result;
    assert.equal(axis, recipe.axis ?? 'y');
    assert.equal(edges.length, normals.length);
    assert.ok(edges.length > 0 && edges.length <= 64);
    let volumeIntegral = 0;
    for (const [i, [r, y, s, z]] of edges.entries()) {
        const [a, b, c, d] = normals[i];
        assert.ok(r >= 0 && s >= 0 && (r > 0 || s > 0));
        assert.ok((z - y) * a + (r - s) * b > 0 && (z - y) * c + (r - s) * d > 0);
        assert.ok(Math.abs(Math.hypot(a, b) - 1) < 1e-12 && Math.abs(Math.hypot(c, d) - 1) < 1e-12);
        if (!r) assert.equal(a, 0);
        if (!s) assert.equal(c, 0);
        const [u, v] = edges[(i + 1) % edges.length];
        assert.ok((u === s && v === z) || (i === edges.length - 1 && u === 0 && s === 0));
        volumeIntegral += ((r * r + r * s + s * s) * (z - y)) / 3;
    }

    // Independently project every rendered triangle back onto the section,
    // checking positions AND per-corner normals on the same edge. Simply
    // matching a set of positions would miss swapped normals at a crease.
    const mesh = buildMesh(recipe);
    const { signedVolume, closed } = inspectMesh(mesh);
    assert.ok(closed);
    const segments = recipe.segments ?? 32;
    const volume = (volumeIntegral * segments * Math.sin((2 * Math.PI) / segments)) / 2;
    assert.ok(Math.abs(volume - signedVolume) < 1e-6 * volume);
    const axial = { x: 0, y: 1, z: 2 }[axis];
    const corners = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
        const h = i + axial,
            j = i + ((axial + 1) % 3),
            k = i + ((axial + 2) % 3);
        const x = mesh.positions[j],
            z = mesh.positions[k];
        const radius = Math.hypot(x, z);
        const radial = radius ? (x * mesh.normals[j] + z * mesh.normals[k]) / radius : 0;
        corners.push([radius, mesh.positions[h], radial, mesh.normals[h]]);
    }
    const seen = new Set();
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const tri = mesh.indices.slice(i, i + 3).map((id) => corners[id]);
        const found = edges.findIndex((edge, index) =>
            tri.every(([r, y, x, d]) =>
                [0, 2].some(
                    (k) =>
                        close(r, edge[k]) &&
                        close(y, edge[k + 1]) &&
                        close(x, normals[index][k]) &&
                        close(d, normals[index][k + 1])
                )
            )
        );
        assert.notEqual(found, -1, 'Unmatched triangle ' + i / 3 + ' ' + JSON.stringify(tri));
        seen.add(found);
    }
    assert.equal(seen.size, edges.length);
    return result;
}

test('revolve gives outward inner walls and hard lips in either winding on X, Y and Z', () => {
    for (const axis of ['x', 'y', 'z'])
        for (const profile of [sleeve, sleeve.toReversed()]) {
            const { edges, normals } = checked({
                kind: 'revolve',
                axis,
                profile,
                segments: 11,
                start: -2.3,
                angle: 2 * Math.PI,
            });
            assert.equal(edges.length, 6);
            assert.deepEqual(
                normals[edges.findIndex(([r, , s]) => r === 0.5 && s === 0.5)],
                [-1, 0, -1, 0]
            );
        }
});

test('both poles of a smooth lens close once and preserve the authored crease ID', () => {
    const smooth = checked({ kind: 'revolve', profile: lens, creases: [], segments: 113 });
    const reverse = checked({
        kind: 'revolve',
        profile: lens.toReversed(),
        creases: [],
        segments: 7,
    });
    assert.deepEqual(smooth, reverse);
    assert.equal(smooth.edges.length, lens.length - 1);
    const folded = checked({
        kind: 'revolve',
        profile: lens.toReversed(),
        creases: [3],
        axis: 'x',
    });
    for (let i = 1; i < lens.length - 1; i++) {
        const pair = (normals) => [normals[i - 1].slice(2), normals[i].slice(0, 2)];
        assert.deepEqual(...pair(smooth.normals));
        if (i === 2) assert.notDeepEqual(...pair(folded.normals));
        else assert.deepEqual(...pair(folded.normals));
    }
});

test('lathe smooth shading follows angular tessellation even with few sides', () => {
    const source = { kind: 'lathe', profile: lens, capped: false };
    const low = checked({ ...source, segments: 3 });
    const high = checked({ ...source, segments: 71 });
    assert.deepEqual(low.edges, high.edges);
    assert.notDeepEqual(low.normals, high.normals);
    const capped = checked({ kind: 'lathe', profile: lens.slice(1, -1) });
    assert.equal(capped.edges.length, lens.length - 1);
    assert.deepEqual(capped.normals.at(0), [0, -1, 0, -1]);
    assert.deepEqual(capped.normals.at(-1), [0, 1, 0, 1]);
});

test('cylinders and cones emit flat cap normals and omit the zero-radius cap', () => {
    const source = { kind: 'cylinder', height: 2, radius: 1, segments: 17 };
    const drum = checked(source);
    assert.deepEqual(drum.edges, [
        [0, -1, 1, -1],
        [1, -1, 1, 1],
        [1, 1, 0, 1],
    ]);
    assert.deepEqual(drum.normals, [
        [0, -1, 0, -1],
        [1, 0, 1, 0],
        [0, 1, 0, 1],
    ]);
    assert.equal(checked({ ...source, topRadius: 0 }).edges.length, 2);
    assert.equal(checked({ ...source, topRadius: 0.36 }).edges.length, 3);
});

test('spheres follow the rendered number of bands without extra polar edges', () => {
    for (const segments of [3, 17, 32, 61]) {
        const section = checked({ kind: 'sphere', radius: 2, segments });
        assert.equal(section.edges.length, Math.ceil(segments / 2));
    }
    assert.equal(checked({ kind: 'sphere', radius: 0.5, rings: 64, segments: 7 }).edges.length, 64);
    assert.equal(opticalProfile({ kind: 'sphere', radius: 0.5, rings: 65 }), undefined);
});

test('budget counts the two caps, omits the axis and never truncates the solid', () => {
    const cylinder = (n) => ({
        kind: 'lathe',
        profile: Array.from({ length: n }, (_, i) => [1, i]),
        segments: 3,
    });
    assert.equal(checked(cylinder(63)).edges.length, 64);
    assert.equal(opticalProfile(cylinder(64)), undefined);
    const bead = (n) => ({
        kind: 'revolve',
        profile: Array.from({ length: n }, (_, i) => {
            const a = (i * Math.PI * 2) / n;
            return [2 + Math.cos(a), Math.sin(a)];
        }),
        segments: 5,
        creases: [],
    });
    assert.equal(checked(bead(64)).edges.length, 64);
    assert.equal(opticalProfile(bead(65)), undefined);
    const dome = (n) => ({
        kind: 'revolve',
        profile: Array.from({ length: n + 1 }, (_, i) => {
            const a = (i * Math.PI) / n;
            return [i === 0 || i === n ? 0 : Math.sin(a), -Math.cos(a)];
        }),
        segments: 5,
        creases: [],
    });
    assert.equal(checked(dome(64)).edges.length, 64);
    assert.equal(opticalProfile(dome(65)), undefined);
});

test('unsupported, deformed, open or collapsed profiles fall back to ordinary shading', () => {
    const wheel = { kind: 'revolve', profile: sleeve };
    for (const recipe of [
        { kind: 'box', size: [1, 1, 1] },
        { kind: 'solid', operation: 'subtract', pieces: [] },
        { ...wheel, angle: Math.PI },
        { ...wheel, modifiers: [{ kind: 'subdivide' }] },
        { ...wheel, morph: { targets: ['stretch'] } },
        { ...wheel, skin: {} },
        { ...wheel, profile: [...sleeve, sleeve[0]] },
        {
            kind: 'lathe',
            profile: [
                [1, 0],
                [1, 0],
                [1, 1],
            ],
        },
        {
            kind: 'lathe',
            profile: [
                [1, 0],
                [1, 1],
            ],
            capped: false,
        },
        {
            kind: 'lathe',
            profile: [
                [0, 0],
                [1, 1],
            ],
            capped: false,
        },
        {
            kind: 'lathe',
            profile: [
                [0, 0],
                [0, 1],
            ],
        },
        {
            kind: 'lathe',
            profile: [
                [1, 1],
                [1, 1 + 1e-10],
            ],
        },
        { kind: 'sphere', radius: 1, rings: 10000000 },
    ])
        assert.equal(opticalProfile(recipe), undefined);
    assert.deepEqual(opticalProfile({ ...wheel, modifiers: [] }), opticalProfile(wheel));
});
