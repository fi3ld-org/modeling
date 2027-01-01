import test from 'node:test';
import assert from 'node:assert/strict';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';
import { exportGlb } from '../src/gltf.ts';
import { Binary, VERTEX } from '../src/gltf/binary.ts';
import { valuesAt } from '../src/gltf/animation.ts';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function fixture({ move = false, change, morph = false } = {}) {
    const bin = new Binary();
    const primitive = {
        attributes: {
            POSITION: bin.accessor([1, 0, 0, 2, 0, 0, 1, 1, 0], 'VEC3', VERTEX),
            JOINTS_0: bin.accessor(
                Uint8Array.from([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
                'VEC4',
                VERTEX
            ),
            WEIGHTS_0: bin.accessor([0.5, 0.5, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 'VEC4', VERTEX),
        },
    };
    const mesh = { primitives: [primitive] };
    if (morph) {
        primitive.targets = [
            { POSITION: bin.accessor([0, 0, 2, 0, 0, 2, 0, 0, 2], 'VEC3', VERTEX) },
        ];
        mesh.weights = [0.25];
    }
    const tip = {
        name: 'tip',
        translation: [2, 0, 0],
        rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
    };
    const skin = { skeleton: 1, joints: [2, 1] };
    const inverse = identity.slice();
    inverse[12] = -1;
    const scene = {
        nodes: [
            { name: 'draw', mesh: 0, skin: 0, translation: [0, -999, 0] },
            { name: 'elbow', children: [2] },
            tip,
            { name: 'rig', children: [1], translation: [0, 5, 0] },
        ],
        skins: [skin],
        meshes: [mesh],
    };
    if (move)
        scene.animations = [
            {
                channels: [{ sampler: 0, target: { node: 2, path: 'translation' } }],
                samplers: [
                    {
                        input: bin.accessor([0, 2], 'SCALAR'),
                        output: bin.accessor([2, 0, 0, 4, 0, 0], 'VEC3'),
                    },
                ],
            },
        ];
    change?.({ bin, scene, tip, inverse, mesh, skin, primitive });
    skin.inverseBindMatrices = bin.accessor([...inverse, ...identity], 'MAT4');
    return bin.glb(scene);
}

async function ingest(src, options = {}) {
    const r = await importGlb(src, { id: 'work', ...options });
    const p = editProject(emptyProject(), [
        ...r.edits,
        { op: 'node', id: 'actor', scene: 'main', value: { model: r.model } },
    ]);
    const q = await compileProject(p);
    return { p, q, report: r.report, clip: p.clips[r.report.clip] };
}

function near(actual, want) {
    assert.equal(actual.length, want.length);
    actual.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, v + ' != ' + want[i]));
}

test('recover rest from reversed joint palette and retain a default posed character with no take', async () => {
    for (const move of [true, false]) {
        const { p, q, clip, report } = await ingest(
            fixture({ move, morph: true }),
            move ? { animation: 'none' } : {}
        );
        const nodes = p.models.work.nodes;
        near(nodes.tip.position, [1, 0, 0]);
        assert.equal(nodes.tip.rotation, undefined);
        assert.equal(report.clip, 'work_pose');
        assert.equal(clip.tracks.length, 2);
        near(
            valuesAt(
                clip.tracks.find((t) => t.property === 'position'),
                0.6
            ),
            [2, 0, 0]
        );
        near(
            valuesAt(
                clip.tracks.find((t) => t.property === 'rotation'),
                0.2
            ),
            [0, 0, Math.PI / 2]
        );
        near(report.bounds.min, [1, 5, 0.5]);
        near(report.bounds.max, [2, 6, 0.5]);
        const draw = Object.values(nodes).find((n) => n.joints);
        assert.deepEqual(draw.joints, ['elbow', 'tip']);
        near(p.skins[draw.mesh].bones[1].start, [1, 0, 0]);
        const { clip: again } = await ingest(exportGlb(q));
        near(
            valuesAt(
                again.tracks.find((t) => t.property === 'rotation'),
                0.5
            ),
            [0, 0, Math.PI / 2]
        );
    }
});

test('selected take overrides only the keyed pose channels and keeps defaults unique across primitives', async () => {
    const src = fixture({
        move: true,
        change: ({ mesh, primitive, tip, inverse }) => {
            mesh.primitives.push(primitive);
            tip.scale = [0.99999, 1, 1];
            inverse[4] = 0.00001;
        },
    });
    const { report, clip, p } = await ingest(src, { fit: 2, origin: 'floor' });
    assert.equal(report.clip, 'work_clip0');
    assert.equal(report.meshes, 2);
    assert.equal(clip.tracks.length, 2);
    assert.equal(p.models.work.nodes.tip.scale, undefined);
    near(
        valuesAt(
            clip.tracks.find((t) => t.property === 'position'),
            1
        ),
        [3, 0, 0]
    );
    near(
        valuesAt(
            clip.tracks.find((t) => t.property === 'rotation'),
            1.8
        ),
        [0, 0, Math.PI / 2]
    );
    near(report.bounds.min, [-1, 0, 0]);
    near(report.bounds.max, [1, 1.99998, 0]);
    assert.ok(report.warnings.some((w) => w.includes('recovered')));
});

test('pose defaults can restore identity on a joint with a nontrivial bind rotation and offset', async () => {
    const src = fixture({
        change: ({ tip, inverse }) => {
            delete tip.translation;
            delete tip.rotation;
            // Inverse of a quarter turn around Z followed by a translation of 1 in X.
            inverse.splice(0, 16, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1);
        },
    });
    const { p, clip } = await ingest(src);
    const tip = p.models.work.nodes.tip;
    near(tip.position, [1, 0, 0]);
    near(tip.rotation, [0, 0, Math.PI / 2]);
    assert.equal(clip.tracks.length, 2);
    for (const track of clip.tracks) near(valuesAt(track, 0), [0, 0, 0]);
});

test('reject ambiguous palettes, incompatible shared rests and invalid inverse-bind matrices', async () => {
    for (const [change, reason] of [
        [({ tip }) => (tip.scale = [1, 1, 1.2]), /nonuniform/],
        [({ tip }) => (tip.scale = [2, 2, 2]), /scale/],
        [({ inverse }) => (inverse[0] = 0), /singular/],
        [({ inverse }) => (inverse[0] = -1), /reflected/],
        [({ inverse }) => (inverse[4] = 0.004), /shear/],
        [({ inverse }) => (inverse[15] = 0), /affine/],
        [({ skin }) => (skin.skeleton = 3), /root in the joint palette/],
        [
            ({ scene }) => {
                scene.nodes[1].children = [4];
                scene.nodes.push({ children: [2] });
            },
            /direct parent/,
        ],
        [
            ({ scene, skin, bin, inverse }) => {
                const other = inverse.slice();
                other[12] = -1.5;
                scene.nodes.push({ mesh: 0, skin: 1 });
                scene.skins.push({
                    ...skin,
                    inverseBindMatrices: bin.accessor([...other, ...identity], 'MAT4'),
                });
            },
            /incompatible rest/,
        ],
    ]) {
        await assert.rejects(ingest(fixture({ change })), reason, String(change));
    }
});
