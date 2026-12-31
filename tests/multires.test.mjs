import assert from 'node:assert/strict';
import test from 'node:test';
import {
    appendSculptLayer,
    applyCageTransform,
    buildMesh,
    estimateMesh,
    inspectMesh,
    removeSculptLayer,
    setSculptLevel,
    setSculptStrength,
} from '../src/geometry/index.ts';
import { topology, vertexNormal } from '../src/geometry/topology.ts';

const patch = { kind: 'plane', size: [2, 2], segments: 2 };
const linear = { kind: 'multires', levels: 3, scheme: 'linear' };
const fine = {
    level: 3,
    strokes: [
        { mode: 'inflate', amount: 0.07, center: [0.25, 0, -0.125], radius: 0.38 },
        { mode: 'drag', delta: [0.02, 0.04, -0.01], center: [0.25, 0.04, -0.125], radius: 0.31 },
        { mode: 'smooth', strength: 0.25, center: [0.25, 0.1, -0.125], radius: 0.25 },
    ],
};
const layers = (r) => r.modifiers.find((m) => m.kind === 'multires').layers;
function near(actual, expected, tolerance = 1e-6) {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++)
        assert.ok(
            Math.abs(actual[i] - expected[i]) <= tolerance,
            'index ' + i + ': ' + actual[i] + ' vs ' + expected[i]
        );
}

test('capture at a hidden level is sparse and matches a linear subdivision followed by the same stamps', () => {
    const recipe = { ...patch, modifiers: [{ ...linear, preview: 0 }] };
    const untouched = structuredClone(recipe);
    const captured = appendSculptLayer(recipe, fine);
    assert.deepEqual(recipe, untouched);
    assert.equal(layers(captured).length, 1);
    assert.ok(layers(captured)[0].offsets.length < 40);
    assert.ok(!JSON.stringify(captured).includes('center'));
    assert.deepEqual(captured, appendSculptLayer(recipe, fine));
    for (let level = 0; level <= 3; level++) {
        const preview = setSculptLevel(captured, level);
        const expected = { ...patch, modifiers: [] };
        if (level) expected.modifiers.push({ kind: 'subdivide', levels: level });
        if (level === 3) expected.modifiers.push({ kind: 'sculpt', strokes: fine.strokes });
        const reference = buildMesh(expected),
            mesh = buildMesh(preview);
        const size = estimateMesh(preview);
        assert.equal(size.vertices, (2 * 2 ** level + 1) ** 2);
        assert.equal(size.vertices, mesh.positions.length / 3);
        assert.equal(size.triangles, 8 * 4 ** level);
        assert.equal(size.triangles, mesh.indices.length / 3);
        assert.deepEqual(mesh.uvs, reference.uvs);
        assert.deepEqual(mesh.indices, reference.indices);
        near(mesh.positions, reference.positions, 1e-7);
        near(mesh.normals, reference.normals);
        assert.deepEqual(layers(preview), layers(captured));
    }
    assert.deepEqual(
        buildMesh(setSculptLevel(JSON.parse(JSON.stringify(captured)), 3)),
        buildMesh(setSculptLevel(captured, 3))
    );
});

test('a later coarse edit moves detail outside its original brush radius and layer controls stay reversible', () => {
    const source = { ...patch, modifiers: [linear] };
    const relief = appendSculptLayer(source, fine);
    const delta = [1.5, 0.25, -0.5];
    const base = appendSculptLayer(relief, {
        level: 0,
        strokes: [{ mode: 'drag', delta, center: [0, 0, 0], radius: 3, falloff: 'constant' }],
    });
    const shifted = buildMesh(base),
        original = buildMesh(relief);
    near(
        shifted.positions,
        original.positions.map((x, i) => x + delta[i % 3])
    );
    assert.deepEqual(buildMesh(removeSculptLayer(base, 1)), original);
    assert.deepEqual(buildMesh(setSculptStrength(base, 1, 0)), original);
    const bare = buildMesh(setSculptStrength(base, 0, 0)).positions;
    const inverted = buildMesh(setSculptStrength(base, 0, -0.5)).positions;
    near(
        inverted,
        bare.map((x, i) => x - (shifted.positions[i] - x) / 2)
    );
    const low = buildMesh(setSculptLevel(base, 0));
    assert.ok(low.positions.every((v, i) => i % 3 !== 1 || v === delta[1]));
    const removed = removeSculptLayer(relief, 0);
    assert.deepEqual(removed, source);
    removed.size[0] = 4;
    assert.equal(relief.size[0], 2);
    assert.deepEqual(layers(relief)[0], layers(base)[0]);
});

test('all displacement components rotate with an edited coarse Catmull–Clark cage', () => {
    const cage = {
        kind: 'cage',
        positions: [-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, -1],
        quads: [0, 1, 2, 3],
        levels: 1,
        modifiers: [{ kind: 'multires', levels: 3 }],
    };
    const captured = appendSculptLayer(cage, {
        level: 3,
        strokes: [
            { mode: 'drag', delta: [0.04, 0.1, -0.05], center: [0.25, 0, -0.125], radius: 0.4 },
        ],
    });
    const edited = applyCageTransform(captured, {
        op: 'shapeCage',
        id: 'panel',
        points: [0, 1, 2, 3],
        rotation: [0, 0, Math.PI / 2],
        move: [2, -3, 0.75],
    });
    const a = buildMesh(captured),
        b = buildMesh(edited);
    for (let i = 0; i < a.positions.length; i += 3) {
        const [x, y, z] = a.positions.slice(i, i + 3);
        near(b.positions.slice(i, i + 3), [2 - y, x - 3, z + 0.75], 3e-7);
    }
    assert.deepEqual(a.indices, b.indices);
    assert.deepEqual(a.uvs, b.uvs);
});

test('mirrored detail follows the bent normal and retains its local height across welded UV cuts', () => {
    const recipe = {
        kind: 'sphere',
        radius: 1,
        segments: 16,
        modifiers: [{ kind: 'multires', levels: 2 }],
    };
    const detail = appendSculptLayer(recipe, {
        level: 2,
        symmetry: 'x',
        strokes: [{ mode: 'inflate', amount: 0.04, center: [1, 0, 0], radius: 0.26 }],
    });
    const bent = appendSculptLayer(detail, {
        level: 0,
        strokes: [
            { mode: 'drag', center: [0.8, 0.4, 0.1], radius: 1.6, delta: [0.15, 0.22, 0.07] },
        ],
    });
    const result = buildMesh(bent),
        base = buildMesh(setSculptStrength(bent, 0, 0));
    assert.ok(inspectMesh(result).closed);
    assert.deepEqual(result.indices, base.indices);
    const after = topology(result),
        before = topology(base);
    const sides = new Set(),
        copies = [];
    for (const [id, , x, y, height] of layers(bent)[0].offsets) {
        near([x, y], [0, 0], 1e-12);
        const normal = vertexNormal(before, id);
        const actual = after.points[id].map((x, k) => x - before.points[id][k]);
        near(
            actual,
            normal.map((v) => v * height),
            1e-7
        );
        sides.add(Math.sign(before.points[id][0]));
        const first = after.ids.indexOf(id),
            last = after.ids.lastIndexOf(id);
        if (first !== last) {
            copies.push(id);
            assert.deepEqual(
                result.normals.slice(first * 3, first * 3 + 3),
                result.normals.slice(last * 3, last * 3 + 3)
            );
            assert.equal(Math.abs(result.uvs[first * 2] - result.uvs[last * 2]), 1);
        }
    }
    assert.equal(sides.size, 2);
    assert.ok(copies.length > 0);
});

test('one welded corner offset moves three texture slots without merging their hard normals', () => {
    const box = { kind: 'box', size: [2, 2, 2], modifiers: [{ ...linear, levels: 2 }] };
    const stamped = appendSculptLayer(box, {
        level: 2,
        strokes: [{ mode: 'inflate', amount: 0.08, center: [1, 1, 1], radius: 0.38 }],
    });
    assert.equal(layers(stamped)[0].offsets.length, 1);
    const original = buildMesh(box),
        mesh = buildMesh(stamped);
    const copies = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
        if (original.positions.slice(i, i + 3).every((x) => x === 1)) copies.push(i);
    }
    assert.equal(copies.length, 3);
    const expected = Array(3).fill(1 + 0.08 / Math.sqrt(3));
    for (const i of copies) near(mesh.positions.slice(i, i + 3), expected);
    assert.equal(new Set(copies.map((i) => mesh.normals.slice(i, i + 3).join())).size, 3);
    assert.deepEqual(mesh.uvs, original.uvs);
    assert.ok(inspectMesh(mesh).closed);
});

test('the preview matches each refinement scheme exactly before any strokes, including analytic level zero', () => {
    const sphere = { kind: 'sphere', radius: 1, segments: 12 };
    for (const scheme of ['loop', 'linear']) {
        const recipe = { ...sphere, modifiers: [{ kind: 'multires', levels: 2, scheme }] };
        assert.deepEqual(buildMesh(setSculptLevel(recipe, 0)), buildMesh(sphere));
        assert.deepEqual(
            buildMesh(recipe),
            buildMesh({
                ...sphere,
                modifiers: [{ kind: scheme === 'loop' ? 'loop' : 'subdivide', levels: 2 }],
            })
        );
    }
});

test('stamps use the modifier input coordinates and keep later projection and shell steps intact', () => {
    const stack = [
        { kind: 'mirror', axis: 'x' },
        linear,
        { kind: 'projectUV', projection: 'planar', axis: 'y' },
        { kind: 'solidify', thickness: 0.025 },
    ];
    const recipe = appendSculptLayer({ ...patch, modifiers: stack }, fine);
    const output = buildMesh(recipe);
    const expected = buildMesh({
        ...patch,
        modifiers: [
            stack[0],
            { kind: 'subdivide', levels: 3 },
            { kind: 'sculpt', strokes: fine.strokes },
            ...stack.slice(2),
        ],
    });
    assert.ok(inspectMesh(output).closed);
    near(output.positions, expected.positions);
    assert.deepEqual(output.indices, expected.indices);
});
