import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, inspectMesh, inspectTopology } from '../src/geometry/index.ts';
import { ProjectCompiler } from '../src/compile.ts';
import { editProject, emptyProject, readProject } from '../src/project.ts';
import { packProject } from '../src/pack.ts';
import { bindSkin, validateSkin } from '../src/skin.ts';

function weight(skin, id, bone) {
    for (let i = id * 4; i < id * 4 + 4; i++) {
        if (skin.bones[i] === bone) return skin.weights[i];
    }
    return 0;
}

function checkWeights(skin) {
    const report = skin.report;
    assert.equal(
        report.bones.reduce((sum, item) => sum + item.dominant, 0),
        report.vertices
    );
    const sum = report.bones.reduce((sum, item) => sum + item.totalWeight, 0);
    assert.ok(Math.abs(sum - report.vertices) < 1e-7 * report.vertices);
    for (let i = 0; i < skin.bones.length; i += 4) {
        let total = 0,
            previous = 1;
        const active = new Set();
        for (let j = i; j < i + 4; j++) {
            const w = skin.weights[j],
                bone = skin.bones[j];
            assert.ok(w >= 0 && w <= previous);
            assert.ok(bone < report.bones.length);
            if (w) {
                assert.ok(!active.has(bone));
                active.add(bone);
            } else assert.equal(bone, 0);
            previous = w;
            total += w;
        }
        assert.ok(Math.abs(total - 1) < 1e-7);
    }
}

// Two narrow sheets separated by less than their width. A shoulder joins the torso
// and the arm at the top. Each side has 17 rings, numbered from the base on the left.
function folded(join = true, accessory = false) {
    const positions = [],
        indices = [];
    for (let i = 0; i < 34; i++) {
        const x = i < 17 ? -0.04 : 0.04,
            y = Math.min(i, 33 - i) / 8 - 1;
        positions.push(x, y, -0.05, x, y, 0.05);
        const v = 2 * i;
        if (i && (join || i !== 17)) indices.push(v - 2, v - 1, v, v, v - 1, v + 1);
    }
    if (accessory) {
        positions.push(-0.2, 0, 0, -0.2, 0.01, 0, -0.2, 0, 0.01);
        indices.push(68, 69, 70);
    }
    return {
        positions,
        indices,
        normals: positions.map(() => 0),
        uvs: Array((positions.length / 3) * 2).fill(0),
    };
}
const sides = [-0.04, 0.04].map((x) => ({ start: [x, -1, 0], end: [x, 1, 0], radius: 0.4 }));

test('a folded limb follows the long route through the shoulder instead of jumping a narrow gap', () => {
    const mesh = folded();
    const binding = { bones: sides, surface: {} };
    const before = structuredClone({ mesh, binding });
    const direct = bindSkin(mesh, { bones: sides });
    const skin = bindSkin(mesh, binding);
    assert.equal(direct.report, undefined);
    assert.ok(weight(direct, 0, 1) > 0.47);
    // The skin stays connected, so the Gaussian tail should be negligible.
    assert.ok(weight(skin, 0, 1) < 1e-14);
    assert.equal(weight(skin, 66, 1), 1);
    assert.ok(weight(skin, 32, 1) > 0.3 && weight(skin, 32, 1) < 0.5);
    assert.equal(skin.report.components, 1);
    assert.equal(skin.report.fallbackComponents, 0);
    assert.equal(skin.uncovered, direct.uncovered);
    for (let i = 0; i < 34; i++) {
        const w = weight(skin, 2 * i, 1);
        assert.ok(Math.abs(w - weight(skin, 2 * i + 1, 1)) < 1e-6);
        assert.ok(Math.abs(1 - w - weight(skin, 66 - 2 * i, 1)) < 1e-6);
    }
    checkWeights(skin);
    assert.deepEqual({ mesh, binding }, before);
    const reversed = sides.map(({ start, end, radius }) => ({ start: end, end: start, radius }));
    assert.deepEqual(skin, bindSkin(mesh, { bones: reversed, surface: { smooth: 4 } }));
});

test('a float32 ring tolerance never seeds a second fold across a 0.00002 gap', () => {
    const mesh = folded();
    for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] /= 4000;
    const bones = [-1e-5, 1e-5].map((x) => ({ start: [x, -1, 0], end: [x, 1, 0], radius: 0.4 }));
    const skin = bindSkin(mesh, { bones, surface: {} });
    assert.deepEqual(
        skin.report.bones.map((b) => b.seeds),
        [20, 20]
    );
    assert.ok(weight(skin, 0, 1) < 1e-14);
    assert.ok(weight(skin, 66, 0) < 1e-14);
});

test('disconnected surfaces stay independent, including a rigid fallback for an unseeded island', () => {
    const mesh = folded(false, true);
    const skin = bindSkin(mesh, { bones: sides, surface: { smooth: 16 } });
    assert.equal(skin.report.components, 3);
    assert.equal(skin.report.fallbackComponents, 1);
    for (let i = 0; i < 71; i++) assert.equal(weight(skin, i, 1), Number(i >= 34 && i < 68));
    assert.deepEqual(
        skin.report.bones.map((b) => [b.vertices, b.dominant, b.totalWeight, b.maxWeight]),
        [
            [37, 37, 37, 1],
            [34, 34, 34, 1],
        ]
    );
    checkWeights(skin);
});

test('explicit welded seeds disambiguate coincident bones while paint pins exact final influences', () => {
    const mesh = folded();
    const bones = [sides[0], sides[0]];
    const seeds = [
        { bone: 0, vertices: [0, 1] },
        { bone: 1, vertices: [66, 67] },
    ];
    const paint = [
        {
            vertices: [0, 1],
            weights: [
                [0, 1],
                [1, 3],
            ],
        },
    ];
    const automatic = bindSkin(mesh, { bones, surface: {} });
    assert.equal(weight(automatic, 0, 1), 0.5);
    const guided = bindSkin(mesh, { bones, surface: { seeds } });
    assert.deepEqual(
        guided.report.bones.map((b) => b.seeds),
        [2, 2]
    );
    assert.equal(weight(guided, 0, 1), 0);
    assert.equal(weight(guided, 66, 1), 1);
    const noSmooth = bindSkin(mesh, { bones, surface: { seeds, smooth: 0 }, paint });
    const pinned = bindSkin(mesh, { bones, surface: { seeds, smooth: 3 }, paint });
    for (const result of [noSmooth, pinned]) {
        assert.equal(result.painted, 2);
        assert.equal(weight(result, 0, 1), 0.75);
        assert.equal(weight(result, 1, 0), 0.25);
        checkWeights(result);
    }
    assert.equal(weight(noSmooth, 2, 1), 0);
    assert.ok(weight(pinned, 2, 1) > 0.1);
    assert.deepEqual(
        pinned,
        bindSkin(mesh, { bones, surface: { seeds: [...seeds].reverse(), smooth: 3 }, paint })
    );
});

test('cut UVs and hard edges share exact float32 slots and painted points count only once', () => {
    const cube = buildMesh({ kind: 'box', size: [2, 2, 2] });
    const bones = Array.from({ length: 6 }, () => ({ start: [0, 0, 0], radius: 0.2 }));
    const paint = [
        {
            vertices: [1],
            weights: [
                [4, 2],
                [5, 1],
            ],
        },
    ];
    const skin = bindSkin(cube, { bones, surface: { smooth: 0 }, paint });
    const base = bindSkin(cube, { bones, paint });
    assert.equal(skin.report.vertices, 8);
    assert.equal(skin.report.edges, 18);
    assert.equal(skin.painted, 1);
    assert.equal(skin.uncovered, 7);
    assert.deepEqual(skin.bones, base.bones);
    assert.deepEqual(skin.weights, base.weights);
    const { items } = inspectTopology(cube, { kind: 'vertex' });
    const copies = items.map(() => []);
    for (let i = 0; i < cube.positions.length; i += 3) {
        const id = items.find((v) => v.position.every((x, j) => x === cube.positions[i + j])).id;
        copies[id].push(i / 3);
    }
    assert.equal(copies[1].length, 3);
    const smoothed = bindSkin(cube, { bones, surface: {}, paint });
    for (const row of copies)
        for (const id of row)
            for (const field of ['bones', 'weights']) {
                assert.deepEqual(
                    smoothed[field].slice(id * 4, id * 4 + 4),
                    smoothed[field].slice(row[0] * 4, row[0] * 4 + 4)
                );
                if (row === copies[1])
                    assert.deepEqual(
                        smoothed[field].slice(id * 4, id * 4 + 4),
                        base[field].slice(id * 4, id * 4 + 4)
                    );
            }
    checkWeights(smoothed);
});

test('a ninety-degree elbow stays closed, balanced and continuous across the bend', () => {
    const sleeve = buildMesh({
        kind: 'lathe',
        segments: 16,
        profile: Array.from({ length: 33 }, (_, i) => [0.1, (i - 16) / 16]),
    });
    const bones = [
        { start: [0, -1, 0], end: [0, 0, 0], radius: 0.25 },
        { start: [0, 0, 0], end: [0, 1, 0], radius: 0.25 },
    ];
    const skin = bindSkin(sleeve, { bones, surface: {} });
    const raw = bindSkin(sleeve, { bones, surface: { smooth: 0 } });
    checkWeights(skin);
    const rings = new Map(),
        positions = [];
    for (let i = 0; i < sleeve.positions.length; i += 3) {
        const [x, y, z] = sleeve.positions.slice(i, i + 3),
            w = weight(skin, i / 3, 1);
        if (rings.has(y)) assert.ok(Math.abs(rings.get(y) - w) < 1e-6);
        rings.set(y, w);
        positions.push(Math.fround((1 - w) * x - w * y), Math.fround((1 - w) * y + w * x), z);
    }
    assert.equal(rings.get(0), 0.5);
    for (const [y, w] of rings) {
        assert.ok(Math.abs(1 - w - rings.get(-y)) < 1e-6);
        if (y > -1) assert.ok(w >= rings.get(y - 1 / 16));
    }
    const maxJump = (s) => {
        let jump = 0;
        for (let i = 0; i < sleeve.indices.length; i++) {
            const a = sleeve.indices[i],
                b = sleeve.indices[i % 3 === 2 ? i - 2 : i + 1];
            jump = Math.max(jump, Math.abs(weight(s, a, 1) - weight(s, b, 1)));
        }
        return jump;
    };
    assert.ok(maxJump(skin) < 0.14);
    assert.ok(maxJump(skin) < maxJump(raw));
    const bent = inspectMesh({ ...sleeve, positions });
    assert.equal(bent.closed, true);
    assert.equal(bent.degenerateTriangles, 0);
    assert.ok(bent.signedVolume / inspectMesh(sleeve).signedVolume > 0.92);
});

test('surface settings survive project edits, repaint and erase, while the player receives just four slots', async () => {
    const project = emptyProject();
    project.meshes.plate = { kind: 'box', size: [2, 1, 0.2] };
    project.scenes.main.nodes = {
        left: {},
        right: { parent: 'left' },
        plate: { mesh: 'plate', joints: ['left', 'right'] },
    };
    const value = {
        bones: [-1, 1].map((x) => ({ start: [x, 0, 0], radius: 1 })),
        surface: { seeds: [{ bone: 0, vertices: [0] }] },
    };
    project.skins = { plate: { bones: value.bones } };
    const configured = editProject(project, [{ op: 'skin', id: 'plate', value }]);
    const compiled = new ProjectCompiler();
    const original = await compiled.compile(readProject(JSON.stringify(configured)));
    const { skin } = original.meshes.plate;
    assert.equal(skin.report.bones[0].seeds, 1);
    assert.deepEqual(Object.keys(packProject(original).meshes.plate.skin).sort(), [
        'bones',
        'weights',
    ]);
    const paint = { op: 'paint', id: 'plate', vertices: [0] };
    const changed = editProject(configured, [{ ...paint, weights: [[1, 1]] }]);
    const updated = await compiled.compile(changed);
    assert.equal(updated.meshes.plate.positions, original.meshes.plate.positions);
    assert.equal(weight(updated.meshes.plate.skin, 0, 1), 1);
    assert.deepEqual(changed.skins.plate.surface, value.surface);
    const restored = await compiled.compile(editProject(changed, [paint]));
    assert.deepEqual(restored.meshes.plate.skin, skin);
});

test('invalid surface settings, unavailable welded IDs and excessive work fail before path solving', () => {
    const seed = { bone: 0, vertices: [0] };
    for (const surface of [
        null,
        [],
        { unknown: 0 },
        { smooth: -1 },
        { smooth: 17 },
        { smooth: 1.5 },
        { smooth: '4' },
        { seeds: null },
        { seeds: [{ ...seed, unknown: true }] },
        { seeds: [seed, seed] },
        { seeds: [{ ...seed, bone: 2 }] },
        { seeds: [{ ...seed, bone: 0.5 }] },
        { seeds: [{ bone: 0, vertices: [] }] },
        ...[[-1], [0.2], [65536], [1, 1], Array.from({ length: 257 }, (_, i) => i)].map(
            (vertices) => ({ seeds: [{ bone: 0, vertices }] })
        ),
    ])
        assert.throws(() => validateSkin({ bones: sides, surface }), /skin surface/);
    const seeds = Array.from({ length: 17 }, (_, bone) => ({
        bone,
        vertices: Array.from({ length: 256 }, (_, i) => i),
    }));
    assert.throws(
        () => validateSkin({ bones: Array(17).fill(sides[0]), surface: { seeds } }),
        /seed budget/
    );
    const mesh = folded();
    assert.throws(
        () => bindSkin(mesh, { bones: sides, surface: { seeds: [{ bone: 0, vertices: [68] }] } }),
        /seed ID outside/
    );
    assert.throws(
        () =>
            bindSkin(mesh, {
                bones: sides,
                surface: {},
                paint: [{ vertices: [68], weights: [[0, 1]] }],
            }),
        /painted vertex ID outside/
    );
    const dense = buildMesh({
        kind: 'lathe',
        segments: 28,
        profile: Array.from({ length: 150 }, (_, i) => [0.1, i / 50]),
    });
    assert.throws(
        () => bindSkin(dense, { bones: Array(64).fill(sides[0]), surface: { smooth: 16 } }),
        /surface work budget/
    );
});
