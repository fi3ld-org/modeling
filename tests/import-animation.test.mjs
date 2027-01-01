import assert from 'node:assert/strict';
import test from 'node:test';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';
import { Binary, VERTEX } from '../src/gltf/binary.ts';

import { valuesAt, quaternion } from '../src/gltf/animation.ts';
import { exportGlb } from '../src/gltf.ts';

function fixture(change = () => {}) {
    const bin = new Binary();
    const primitive = {
        attributes: {
            POSITION: bin.accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', VERTEX),
        },
    };
    const mesh = { primitives: [primitive] };
    const node = { name: 'hand', mesh: 0 };
    const animation = { channels: [], samplers: [] };
    const scene = { nodes: [node], meshes: [mesh], animations: [animation] };
    function channel(path, values, type, method = 'LINEAR', times = [0, 1], id = 0) {
        const sampler =
            animation.samplers.push({
                input: bin.accessor(times, 'SCALAR'),
                output: bin.accessor(values, type),
                interpolation: method,
            }) - 1;
        animation.channels.push({ sampler, target: { path, node: id } });
    }
    change({ bin, scene, mesh, primitive, animation, node, channel });
    return bin.glb(scene);
}
async function read(bytes, options = {}) {
    const imported = await importGlb(bytes, { id: 'work', ...options });
    const p = editProject(emptyProject(), [
        ...imported.edits,
        { op: 'node', id: 'item', scene: 'main', value: { model: imported.model } },
    ]);
    return { ...imported, p, clip: p.clips[imported.report.clip] };
}

function near(a, b, tolerance = 1e-5) {
    assert.equal(a.length, b.length);
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < tolerance, v + ' != ' + b[i]));
}

test('quaternion interpolation follows the shortest arc and glTF Hermite tangents use seconds', async () => {
    const angle = 2.7;
    const axis = [1, 2, -3].map((x) => x / Math.hypot(1, 2, -3));
    const q = (t) => [...axis.map((x) => x * Math.sin((t * angle) / 2)), Math.cos((t * angle) / 2)];
    const file = fixture(({ channel }) => {
        channel('rotation', [...q(0), ...q(1).map((x) => -x)], 'VEC4');
        channel(
            'translation',
            [0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
            'VEC3',
            'CUBICSPLINE',
            [0, 2]
        );
        channel('scale', [1, 1, 1, 2, 2, 2], 'VEC3', 'STEP');
    });
    const { p, clip, report } = await read(file);
    const [turn, position, scale] = clip.tracks;
    assert.equal(clip.duration, 2);
    assert.deepEqual(p.models.work.clips, [report.clip]);
    assert.ok(turn.keys.length > 2);
    assert.ok(position.keys.length > 2);
    for (let i = 0; i <= 400; i++) {
        const t = i / 400;
        const actual = quaternion(valuesAt(turn, t));
        const cosine = Math.abs(q(t).reduce((sum, x, j) => sum + x * actual[j], 0));
        assert.ok((2 * Math.acos(Math.min(1, cosine)) * 180) / Math.PI < 0.03);
        near(valuesAt(position, t * 2), [2 * t * (1 - t) * (1 - 2 * t), 0, 0], 0.00012);
    }
    near(valuesAt(scale, 0.9), [1, 1, 1]);
    near(valuesAt(scale, 1), [2, 2, 2]);
    assert.ok(exportGlb(await compileProject(p)).length > 0);
});

test('Euler unwrapping crosses a pitch pole and preserves reflected translations', async () => {
    const file = fixture(({ scene, channel }) => {
        scene.nodes.push({ scale: [-1, 1, 1], children: [0] });
        channel(
            'rotation',
            [1.3, Math.PI / 2, 1.9].flatMap((x) => quaternion([x, 0.4, 0.7])),
            'VEC4',
            'LINEAR',
            [0, 0.5, 1]
        );
        channel('translation', [0, 0, 0, 2, 0, 0], 'VEC3');
    });
    const { clip } = await read(file);
    const [rotation, position] = clip.tracks;
    near(valuesAt(position, 1), [-2, 0, 0]);
    for (const [t, x] of [
        [0, 1.3],
        [0.5, Math.PI / 2],
        [1, 1.9],
    ]) {
        const expected = quaternion([x, -0.4, -0.7]);
        const actual = quaternion(valuesAt(rotation, t));
        assert.ok(Math.abs(expected.reduce((s, v, i) => s + v * actual[i], 0)) > 1 - 1e-6);
    }
    assert.ok(rotation.keys.length < 10);
});

test('constant scale channels tolerate float32 exporter drift but reject a real change on a rig', async () => {
    function file(amount) {
        return fixture(({ bin, primitive, scene, node, channel }) => {
            scene.nodes.push({ name: 'joint', scale: [1, 1 + 3.6e-7, 1 - 6e-8] });
            scene.skins = [{ joints: [1] }];
            node.skin = 0;
            primitive.attributes.JOINTS_0 = bin.accessor(new Uint8Array(12), 'VEC4', VERTEX);
            primitive.attributes.WEIGHTS_0 = bin.accessor(
                [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
                'VEC4',
                VERTEX
            );
            channel('scale', [1, 1, 1, 1, 1 + amount, 1], 'VEC3', 'LINEAR', [0, 1], 1);
            channel('translation', [0, 0, 0, 1, 0, 0], 'VEC3', 'LINEAR', [0, 1], 1);
        });
    }
    const { p, clip, report } = await read(file(4e-7));
    assert.equal(p.models.work.nodes.joint.scale, undefined);
    assert.equal(clip.tracks.length, 1);
    assert.match(report.warnings.join(' '), /Constant scale/);
    await assert.rejects(read(file(0.001)), /constant uniform/);
});

test('shape targets follow each primitive and fitting includes default weights', async () => {
    const file = fixture(({ bin, primitive, mesh, channel }) => {
        primitive.targets = [
            { POSITION: bin.accessor([0, 0, 0, 2, 0, 0, 0, 0, 0], 'VEC3', VERTEX) },
        ];
        mesh.primitives.push({ ...primitive });
        mesh.weights = [0.5];
        channel('weights', [0.5, 1], 'SCALAR');
    });
    const { clip, report, p } = await read(file, { fit: 4, origin: 'floor' });
    assert.equal(report.meshes, 4);
    assert.equal(clip.tracks.length, 2);
    assert.equal(report.scale, 2);
    assert.deepEqual(report.bounds, { min: [-2, 0, 0], max: [2, 2, 0] });
    for (const t of clip.tracks) assert.equal(p.models.work.nodes[t.node].morph.weights[0], 0.5);
    const compiled = await compileProject(p);
    for (const draw of compiled.scenes.main.nodes.filter((n) => !!n.mesh)) {
        const end = compiled.meshes[draw.morph.targets[0]];
        assert.equal(end.positions[3], 3);
    }
});

test('skinned GLB export and re-import preserve local bind frames, paint, morph and motion on copies', async () => {
    const p = emptyProject();
    p.meshes.sheet = { kind: 'plane', size: [2, 1], segments: 5, rings: 2 };
    p.meshes.tall = { ...p.meshes.sheet, size: [2, 1.25] };
    p.skins = {
        sheet: {
            bones: [
                { start: [-0.5, 0, 0], radius: 1 },
                { start: [0.5, 0, 0], radius: 1 },
            ],
            paint: [
                {
                    vertices: [0],
                    weights: [
                        [1, 3],
                        [0, 1],
                    ],
                },
            ],
        },
    };
    p.models.leaf = {
        nodes: {
            pivot: {
                mesh: 'sheet',
                joints: ['stem', 'tip'],
                morph: { targets: ['tall'], weights: [0.2] },
                position: [0.2, 0.3, 0.4],
                scale: [0.5, 0.5, 0.5],
                rotation: [0.3, 0.7, 0.1],
            },
            stem: { parent: 'pivot', position: [-0.5, 0, 0] },
            tip: { parent: 'stem', position: [1, 0, 0] },
        },
        clips: ['grow'],
    };
    p.clips.grow = {
        duration: 1,
        tracks: [
            {
                node: 'pivot',
                property: 'weights',
                keys: [
                    [0, 0.2],
                    [1, 0.8],
                ],
            },
            {
                node: 'tip',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [1, 0.4, 0.5, 0.6],
                ],
            },
        ],
    };
    p.scenes.main.nodes = {
        grove: {
            model: 'leaf',
            position: [40, -20, 32],
            repeat: { kind: 'line', count: 2, step: [3, 0, 0] },
        },
    };
    const original = await compileProject(p);
    const { p: restored, clip } = await read(exportGlb(original));
    assert.equal(clip.tracks.length, 4);
    const q = await compileProject(restored);
    const leaves = q.scenes.main.nodes.filter((n) => n.joints);
    assert.equal(leaves.length, 2);
    assert.notEqual(leaves[0].joints[0], leaves[1].joints[0]);
    for (const piece of leaves) {
        const actual = q.meshes[piece.mesh].skin,
            expected = original.meshes.sheet.skin;
        near([...actual.weights], [...expected.weights]);
        assert.deepEqual(actual.bones, expected.bones);
        const binding = restored.skins[piece.mesh];
        near(binding.bones[0].start, [-0.5, 0, 0]);
        near(binding.bones[1].start, [0.5, 0, 0]);
        assert.equal(piece.morph.targets.length, 1);
        assert.equal(binding.paint.flatMap((s) => s.vertices).length, 18);
    }
    const again = await read(exportGlb(q));
    assert.equal(again.clip.tracks.length, 4);
});

test('skin pose mismatch, non-unit weights, invalid channels and unsupported requests fail explicitly', async () => {
    function rig({ bin, primitive, node, scene }, weights, offset) {
        scene.nodes.push({ name: 'joint', translation: [offset, 0, 0] });
        scene.skins = [{ joints: [1] }];
        node.skin = 0;
        primitive.attributes.JOINTS_0 = bin.accessor(new Uint8Array(12), 'VEC4', VERTEX);
        primitive.attributes.WEIGHTS_0 = bin.accessor(
            [weights, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
            'VEC4',
            VERTEX
        );
    }
    await assert.rejects(
        read(
            fixture((args) => rig(args, 0.4, 0)),
            { animation: 'none' }
        ),
        /sum/
    );
    await assert.rejects(
        read(
            fixture((args) => {
                rig(args, 1, 0);
                args.scene.nodes.push({ translation: [0, 1, 0] });
                args.scene.nodes[1].children = [2];
                args.scene.skins[0].joints.push(2);
            }),
            { animation: 'none' }
        ),
        /bind pose/
    );
    const file = fixture(({ scene, channel, animation }) => {
        channel('translation', [0, 0, 0, 1, 2, 3], 'VEC3');
        scene.animations.unshift({ ...animation });
    });
    assert.equal((await read(file, { animation: 1 })).report.clip, 'work_clip1');
    assert.equal((await read(file, { animation: 'none' })).clip, undefined);
    await assert.rejects(read(file, { animation: 2 }), /animation index/);
    await assert.rejects(
        read(fixture(({ channel }) => channel('rotation', Array(8).fill(0), 'VEC4'))),
        /quaternion/
    );
    await assert.rejects(
        read(
            fixture(({ channel }) =>
                channel('translation', Array(6).fill(0), 'VEC3', 'LINEAR', [1, 1])
            )
        ),
        /times/
    );
    await assert.rejects(
        read(fixture(({ channel }) => channel('scale', [1, 1, 1, 1, 0, 1], 'VEC3'))),
        /scale/
    );
});
