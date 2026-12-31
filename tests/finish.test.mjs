import test from 'node:test';
import assert from 'node:assert/strict';
import {
    compileProject,
    ProjectCompiler,
    packProject,
    exportGlb,
    emptyProject,
    surfaceAtHit,
} from '../src/index.ts';

function fixture() {
    const p = emptyProject();
    p.meshes.plate = {
        kind: 'mesh',
        positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
        indices: [0, 1, 2, 0, 2, 3],
        uvs: [0, 1, 1, 1, 1, 0, 1, 1],
    };
    p.textures.dial = {
        kind: 'finish',
        size: 64,
        colors: ['#122f53', '#259a98'],
        finish: { kind: 'brushed', direction: 'radial', wear: 0.12 },
    };
    p.materials.coat = {
        color: '#ffffff',
        coat: 0.55,
        normalScale: 0.8,
        texture: 'dial',
        uvScale: 2,
    };
    p.scenes.main.nodes.panel = { mesh: 'plate', material: 'coat' };
    return p;
}
test('mirrored charts have signed frames without altering the editable mesh or source picks', async () => {
    const p = fixture(),
        engine = new ProjectCompiler();
    const built = await engine.compile(p);
    const m = built.meshes.plate;
    assert.equal(m.positions.length, 12);
    const d = m.draw;
    assert.equal(d.positions.length, 18);
    for (const [i, v] of d.indices.entries()) {
        assert.deepEqual(
            d.positions.slice(v * 3, v * 3 + 3),
            m.positions.slice(m.indices[i] * 3, m.indices[i] * 3 + 3)
        );
        assert.equal(d.tangents[v * 4 + 3], i < 3 ? -1 : 1);
    }
    const maps = built.textures.dial;
    const pick = surfaceAtHit(built, {
        mesh: 'plate',
        material: 'coat',
        triangle: 1,
        localPoint: [-0.5, 0, 0],
    });
    const index = pick.texel.x + pick.texel.y * 64;
    assert.equal(pick.physical.roughness, maps.orm[index * 3 + 1] / 255);
    assert.equal(pick.physical.metallic, maps.orm[index * 3 + 2] / 255);
    assert.equal(pick.physical.height, maps.height[index] / 255);
    const wire = packProject(built);
    for (const field of ['orm', 'height', 'normal', 'data'])
        assert.deepEqual(
            Buffer.from(wire.textures.dial[field], 'base64'),
            Buffer.from(maps[field])
        );
    assert.equal(Buffer.from(wire.meshes.plate.tangents, 'base64').length, 6 * 4 * 4);
    p.textures.dial.seed = 1234;
    const next = await engine.compile(p);
    assert.notEqual(next.textures.dial, maps);
    assert.equal(next.meshes.plate, m);
    assert.equal(packProject(next, built).meshes.plate, null);
    const glb = exportGlb(next),
        bytes = Buffer.from(glb);
    const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
    const mat = json.materials[0],
        attr = json.meshes[0].primitives[0].attributes;
    assert.equal(json.images.length, 3);
    assert.equal(json.accessors[attr.TANGENT].count, 6);
    assert.equal(mat.extensions.KHR_materials_clearcoat.clearcoatFactor, 0.55);
    assert.equal(
        mat.occlusionTexture.index,
        mat.pbrMetallicRoughness.metallicRoughnessTexture.index
    );
    assert.equal(mat.pbrMetallicRoughness.metallicFactor, 1);
    assert.equal(mat.normalTexture.scale, 0.8);
    assert.deepEqual(mat.normalTexture.extensions.KHR_texture_transform.scale, [2, 2]);
    delete p.materials.coat.texture;
    delete p.materials.coat.normalScale;
    const plain = await engine.compile(p);
    assert.equal(plain.meshes.plate.draw, undefined);
    assert.ok(packProject(plain, next).meshes.plate);
});
test('deformation and painted skin channels survive a shared corner split', async () => {
    const p = fixture();
    p.meshes.raised = structuredClone(p.meshes.plate);
    p.meshes.raised.positions[5] = 0.5;
    p.meshes.raised.uvs = [0, 1, 1, 1, 1, 0, 0, 0];
    p.skins = { plate: { bones: [{ start: [0, 0, 0], radius: 4 }] } };
    p.scenes.main.nodes.joint = {};
    Object.assign(p.scenes.main.nodes.panel, { morph: { targets: ['raised'] }, joints: ['joint'] });
    const built = await compileProject(p);
    const { plate, raised } = built.meshes;
    assert.deepEqual(plate.draw.indices, raised.draw.indices);
    assert.equal(plate.draw.positions.length, raised.draw.positions.length);
    assert.equal(plate.draw.skin.bones.length, 24);
    assert.equal(plate.draw.skin.weights[20], 1);
    assert.ok(exportGlb(built).length > 1000);
});
test('failed edits leave the same GPU baseline and scenes only reuse validated layouts', async () => {
    const p = fixture(),
        engine = new ProjectCompiler();
    const a = await engine.compile(p);
    const bad = structuredClone(p);
    bad.materials.coat.unlit = true;
    await assert.rejects(engine.compile(bad), /lit solid/);
    const n = await engine.compile(p);
    assert.equal(a.scenes.main.nodes, n.scenes.main.nodes);
    assert.equal(a.meshes.plate, n.meshes.plate);
    p.scenes.main.camera.position = [0, 2, 4];
    const moved = await engine.compile(p);
    assert.equal(moved.scenes.main.nodes, a.scenes.main.nodes);
    assert.deepEqual(moved.scenes.main.camera.position, [0, 2, 4]);
    p.scenes.main.nodes.panel.position = [1, 2, 3];
    assert.notEqual((await engine.compile(p)).scenes.main.nodes, a.scenes.main.nodes);
    p.materials.coat.normalScale = -1;
    await assert.rejects(engine.compile(p), /normalScale/);
});
test('repeated expansion charges the actual cloth budget per scene', async () => {
    const p = emptyProject();
    p.meshes.panel = { kind: 'plane', size: [2, 2], segments: 31, rings: 31 };
    p.models.flag = { nodes: { sheet: { mesh: 'panel', fabric: { pins: [0, 1] } } } };
    p.scenes.main.nodes.pair = {
        model: 'flag',
        repeat: { kind: 'line', count: 2, step: [3, 0, 0] },
    };
    const engine = new ProjectCompiler();
    await engine.compile(p);
    p.scenes.main.nodes.pair.repeat.count = 3;
    await assert.rejects(engine.compile(p), /fabric budget/);
});
