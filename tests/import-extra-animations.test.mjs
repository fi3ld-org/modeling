import test from 'node:test';
import assert from 'node:assert/strict';
import { Binary, VERTEX } from '../src/gltf/binary.ts';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';

function library(changes = () => {}) {
    const bin = new Binary();
    const primitive = {
        attributes: {
            POSITION: bin.accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', VERTEX),
            JOINTS_0: bin.accessor(new Uint8Array(12), 'VEC4', VERTEX),
            WEIGHTS_0: bin.accessor([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 'VEC4', VERTEX),
        },
    };
    const input = bin.accessor([0, 1], 'SCALAR');
    const scene = {
        meshes: [{ primitives: [primitive] }],
        skins: [{ joints: [1] }],
        nodes: [{ mesh: 0, skin: 0 }, { name: 'joint' }, { name: 'other' }],
        animations: Array.from({ length: 13 }, (_, i) => ({
            samplers: [{ input, output: bin.accessor([0, 0, 0, i + 1, 0, 0], 'VEC3') }],
            channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }],
        })),
    };
    changes(bin, scene);
    return bin.glb(scene);
}

function instance(r) {
    return editProject(emptyProject(), [
        ...r.edits,
        { op: 'node', id: 'actor', scene: 'main', value: { model: r.model } },
    ]);
}

test('cyclic and one-shot glTF takes preserve the selected playback mode', async () => {
    const r = await importGlb(library(), {
        id: 'toy',
        animation: 0,
        extraAnimations: [4],
        loop: true,
    });
    const p = instance(r);
    assert.equal(p.clips.toy_clip0.loop, true);
    assert.equal(p.clips.toy_clip4.loop, true);
    await assert.rejects(importGlb(library(), { id: 'toy', loop: 'yes' }), /GLB loop/);
});

test('alternate GLB takes share one rig, keep request order and do not write model channels', async () => {
    const source = library();
    const extraAnimations = [2, 10, 1, 0, 3, 4, 5, 6, 8, 9, 11, 12];
    const expected = extraAnimations.map((i) => 'fox_clip' + i);
    const pending = importGlb(source, { id: 'fox', animation: 7, extraAnimations });
    extraAnimations.fill(7);
    const r = await pending;
    const project = instance(r);
    assert.deepEqual(r.report.extraClips, expected);
    assert.equal(r.report.clip, 'fox_clip7');
    assert.deepEqual(project.models.fox.clips, ['fox_clip7']);
    assert.equal(Object.keys(project.clips).length, 13);
    assert.equal(Object.keys(project.meshes).length, 1);
    assert.equal(Object.keys(project.skins).length, 1);
    for (let i = 0; i < 13; i++)
        assert.equal(project.clips['fox_clip' + i].tracks[0].keys[1][1], i + 1);
    const stage = (await compileProject(project)).scenes.main;
    assert.equal(stage.channels.length, 1);
    assert.equal(stage.channels[0].node, 'actor/joint');
    assert.equal(stage.channels[0].keys[1][1], 8);
    project.clips.fox_clip2.tracks[0].keys[1][1] = 100;
    assert.equal(project.clips.fox_clip7.tracks[0].keys[1][1], 8);
    const single = await importGlb(source, { id: 'fox', animation: 7 });
    assert.deepEqual(
        single.edits,
        r.edits.filter((e) => !expected.includes(e.id))
    );
    assert.equal(single.report.extraClips, undefined);
});

test('extras may include take zero when autoplay is disabled', async () => {
    const r = await importGlb(library(), { id: 'pup', animation: 'none', extraAnimations: [0, 1] });
    const p = instance(r);
    assert.equal(r.report.clip, undefined);
    assert.deepEqual(r.report.extraClips, ['pup_clip0', 'pup_clip1']);
    assert.equal(p.models.pup.clips, undefined);
    assert.deepEqual((await compileProject(p)).scenes.main.channels, []);
});

test('reject duplicate, malformed and unplayable extras, including scale writes on an unbound rig', async () => {
    const file = library();
    for (const extraAnimations of [
        [0],
        [1, 1],
        [13],
        [128],
        [-1],
        [1.5],
        [NaN],
        ['3'],
        null,
        {},
        new Array(1),
        Array.from({ length: 13 }, (_, i) => i + 1),
    ]) {
        await assert.rejects(importGlb(file, { id: 'owl', extraAnimations }), /animation/i);
    }
    await assert.rejects(
        importGlb(file, { id: 'owl', animation: 3, extraAnimations: [3] }),
        /duplicate/
    );
    const bad = library((bin, scene) => {
        const alt = scene.animations[3];
        alt.channels[0].target.path = 'scale';
        alt.samplers[0].output = bin.accessor([1, 1, 1, 1.1, 1.1, 1.1], 'VEC3');
    });
    await assert.rejects(
        importGlb(bad, { id: 'owl', extraAnimations: [3] }),
        /rig needs constant uniform/
    );
    const outside = library((_, scene) => (scene.animations[1].channels[0].target.node = 2));
    await assert.rejects(
        importGlb(outside, { id: 'owl', roots: [0, 1], extraAnimations: [1] }),
        /no animation channels/
    );
});

test('a shared conversion budget is charged even when all takes alias the same key buffers', async () => {
    const file = library((bin, scene) => {
        const input = bin.accessor(
            Array.from({ length: 2048 }, (_, i) => i),
            'SCALAR'
        );
        const output = bin.accessor(Array(2048 * 3).fill(0), 'VEC3');
        const take = {
            samplers: [{ input, output }],
            channels: [0, 1, 2].map((node) => ({
                sampler: 0,
                target: { node, path: 'translation' },
            })),
        };
        scene.animations.fill(take);
    });
    await assert.rejects(
        importGlb(file, { id: 'owl', extraAnimations: [1, 2, 3, 4, 5, 6, 7, 8] }),
        /key budget across all selected takes/
    );
});
