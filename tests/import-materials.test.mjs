import assert from 'node:assert/strict';
import test from 'node:test';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';
import { Binary, VERTEX, png } from '../src/gltf/binary.ts';
import { decodeBufferMesh } from '../src/buffer.ts';
import { decodeRaster } from '../src/pbr/raster/index.ts';
import { developPhoto } from '../src/pbr/photoSource.ts';

function artwork(change = () => {}) {
    const bin = new Binary();
    const primitive = {
        attributes: {
            POSITION: bin.accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', VERTEX),
            TEXCOORD_0: bin.accessor([0, 0, 1, 0, 0, 1], 'VEC2', VERTEX),
        },
        material: 0,
    };
    const material = { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } };
    const scene = {
        meshes: [{ primitives: [primitive] }],
        nodes: [{ name: 'Lens', mesh: 0 }],
        materials: [material],
        textures: [{ source: 0 }, { source: 1 }, { source: 2 }],
        images: [1, 2, 3].map((color) => ({
            mimeType: 'image/png',
            bufferView: bin.add(png({ size: 1, data: Uint8Array.of(color, 2, 3) })),
        })),
    };
    change({ scene, material, bin, primitive });
    return bin.glb(scene);
}
function decodeImage({ bytes, mimeType, index, size }) {
    assert.equal(mimeType, 'image/png');
    assert.equal(bytes[0], 137);
    const rgba = [
        [128, 45, 91, 255],
        [240, 60, 130, 255],
        [160, 125, 249, 255],
    ][index];
    return Uint8Array.from({ length: size * size * 4 }, (_, i) => rgba[i % 4]);
}

const read = (file, settings = {}) =>
    importGlb(file, { id: 'time', size: 64, decodeImage, ...settings });
const project = (r) =>
    editProject(emptyProject(), [
        ...r.edits,
        { op: 'node', scene: 'main', id: 'obj', value: { model: r.model } },
    ]);

test('albedo-only photos retain source color, linear factors and transformed UVs without a host dependency', async () => {
    const file = artwork(({ material, scene }) => {
        const p = material.pbrMetallicRoughness;
        p.baseColorTexture.extensions = {
            KHR_texture_transform: { rotation: Math.PI / 2, offset: [0.1, 0.2], scale: [2, 3] },
        };
        scene.extensionsRequired = scene.extensionsUsed = [
            'KHR_texture_transform',
            'KHR_materials_transmission',
            'KHR_materials_ior',
            'KHR_materials_clearcoat',
            'KHR_materials_emissive_strength',
        ];
        p.baseColorFactor = [1, 0.5, 0.25, 0.25];
        p.metallicFactor = 0.7;
        p.roughnessFactor = 0.3;
        Object.assign(material, {
            doubleSided: true,
            alphaMode: 'BLEND',
            emissiveFactor: [0.003, 0, 1],
            extensions: {
                KHR_materials_transmission: { transmissionFactor: 0.85 },
                KHR_materials_ior: { ior: 1.55 },
                KHR_materials_clearcoat: { clearcoatFactor: 0.6, clearcoatRoughnessFactor: 0.07 },
                KHR_materials_emissive_strength: { emissiveStrength: 3.5 },
            },
        });
    });
    const r = await read(file, { credit: 'Test print' });
    const p = project(r);
    assert.deepEqual(p.materials.time_mat0, {
        color: '#ffbc89',
        metallic: 0.7,
        roughness: 0.3,
        doubleSided: true,
        transmission: 0.85,
        ior: 1.55,
        opacity: 0.25,
        emission: '#0a00ff',
        energy: 3.5,
        coat: 0.6,
        coatRoughness: 0.07,
        texture: 'time_tex0',
    });
    const { kind, ...source } = p.textures.time_tex0;
    assert.equal(kind, 'photo');
    const { base } = developPhoto(source);
    assert.equal(source.credit, 'Test print');
    assert.deepEqual([...base.subarray(0, 3)], [128, 45, 91]);
    const mesh = decodeBufferMesh(p.meshes.time_mesh0);
    assert.deepEqual(mesh.uvs, [0.1, 0.2, 0.1, 2.2, -2.9, 0.2].map(Math.fround));
    await compileProject(p);
});

test('one decode per shared image and independent PBR planes even across material factors', async () => {
    const file = artwork(({ scene, primitive, material }) => {
        scene.images.push({ ...scene.images[1] });
        scene.textures.push({ source: 3 });
        material.pbrMetallicRoughness.metallicRoughnessTexture = { index: 1 };
        material.occlusionTexture = { index: 3, strength: 0.5 };
        material.normalTexture = { index: 2, scale: 1.25 };
        scene.materials.push({ ...material, normalTexture: { index: 2, scale: 0.5 } });
        scene.meshes[0].primitives.push({ ...primitive, material: 1 });
    });
    let calls = 0;
    const r = await read(file, {
        decodeImage: async (info) => {
            calls++;
            file.fill(0); // The hook cannot mutate the manifest or outstanding views.
            const pixels = decodeImage(info);
            info.bytes.fill(0);
            return pixels;
        },
    });
    const p = project(r);
    assert.equal(calls, 3);
    assert.equal(r.report.textures, 1);
    assert.equal(p.materials.time_mat0.normalScale, 1.25);
    assert.equal(p.materials.time_mat1.normalScale, 0.5);
    assert.equal(p.materials.time_mat0.texture, p.materials.time_mat1.texture);
    const { kind, ...raster } = p.textures.time_tex0;
    assert.equal(kind, 'raster');
    const { normal, orm, base } = decodeRaster(raster);
    assert.deepEqual([...normal.subarray(0, 3)], [160, 125, 249]);
    assert.deepEqual([...orm.subarray(0, 3)], [248, 60, 130]);
    assert.deepEqual([...base.subarray(0, 3)], [128, 45, 91]);
    await compileProject(p);
});

test('unlit art and masked or blended albedo use print channels without sharing alpha with opaque draws', async () => {
    const file = artwork(({ scene, primitive, material }) => {
        material.alphaMode = 'MASK';
        material.alphaCutoff = 0.41;
        material.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 0.75];
        for (const [alphaMode, unlit] of [
            ['BLEND', true],
            ['OPAQUE', true],
            ['OPAQUE', false],
        ]) {
            const index =
                scene.materials.push({
                    pbrMetallicRoughness: material.pbrMetallicRoughness,
                    alphaMode,
                    ...(unlit && { extensions: { KHR_materials_unlit: {} } }),
                }) - 1;
            scene.meshes[0].primitives.push({ ...primitive, material: index });
        }
    });
    const result = await read(file, {
        decodeImage: (info) => {
            const rgba = decodeImage(info);
            rgba[3] = 0;
            rgba[7] = 144;
            return rgba;
        },
    });
    const p = project(result);
    const { time_mat0: mask, time_mat1: blend, time_mat2: opaque, time_mat3: photo } = p.materials;
    assert.equal(mask.opacity, 0.75);
    assert.equal(mask.alphaCutoff, 0.41);
    assert.equal(mask.texture, blend.texture);
    assert.equal(blend.alphaCutoff, undefined);
    assert.equal(blend.unlit, true);
    assert.equal(p.textures[mask.texture].kind, 'print');
    assert.equal(p.textures[opaque.texture].kind, 'print');
    assert.equal(p.textures[photo.texture].kind, 'photo');
    const q = await compileProject(p);
    assert.deepEqual([...q.textures[mask.texture].alpha.slice(0, 3)], [0, 144, 255]);
    assert.equal(q.textures[opaque.texture].alpha, undefined);
});

test('no external fetch, implicit omissions or decoder calls before image header and bounds checks', async () => {
    await assert.rejects(importGlb(artwork(), { id: 'a' }), /decodeImage/);
    const omitted = await importGlb(artwork(), { id: 'a', textures: 'omit' });
    assert.equal(omitted.report.textures, 0);
    assert.match(omitted.report.warnings.join(' '), /omitted/);
    const sentinel = () => assert.fail('unexpected image decode');
    for (const [mutate, issue] of [
        [({ scene }) => (scene.images[0].uri = 'file:///work/image.png'), /external/],
        [({ bin, scene }) => (bin.chunks[scene.images[0].bufferView][0] = 42), /PNG/],
        [({ bin, scene }) => (bin.chunks[scene.images[0].bufferView][16] = 1), /budget/],
        [({ scene }) => (scene.images[0].mimeType = 'image/unsupported'), /PNG or JPEG/],
        [
            ({ scene }) => {
                scene.samplers = [{ wrapS: 33071 }];
                scene.textures[0].sampler = 0;
            },
            /repeating/,
        ],
        [({ material }) => (material.normalTexture = { index: 1, texCoord: 1 }), /different UV/],
        [({ material }) => (material.emissiveTexture = { index: 1 }), /emissive textures/],
    ]) {
        await assert.rejects(read(artwork(mutate), { decodeImage: sentinel }), issue);
    }
    await assert.rejects(
        read(artwork(), { decodeImage: () => new Uint8Array(64 * 64 * 3) }),
        /RGBA8/
    );
    await assert.rejects(
        read(artwork(({ primitive }) => delete primitive.attributes.TEXCOORD_0)),
        /UV channel/
    );
});
