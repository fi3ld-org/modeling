import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { compileProject } from '../src/compile.ts';
import { emptyProject } from '../src/project.ts';
import { packProject } from '../src/pack.ts';
import { exportGlb } from '../src/gltf.ts';

function decode(data) {
    const file = Buffer.from(data);
    assert.equal(file.subarray(0, 4).toString(), 'glTF');
    assert.equal(file.readUInt32LE(4), 2);
    assert.equal(file.readUInt32LE(8), file.length);
    assert.equal(file.length % 4, 0);
    const end = 20 + file.readUInt32LE(12);
    assert.equal(end % 4, 0);
    assert.equal(file.subarray(16, 20).toString(), 'JSON');
    const doc = JSON.parse(file.subarray(20, end).toString());
    assert.equal(doc.asset.version, '2.0');
    if (end === file.length) {
        assert.equal(doc.buffers, undefined);
        return { doc };
    }
    const bin = file.subarray(end + 8);
    assert.equal(bin.length, file.readUInt32LE(end));
    assert.equal(file.readUInt32LE(end + 4), 0x004e4942);
    assert.deepEqual(doc.buffers, [{ byteLength: bin.length }]);
    for (const view of doc.bufferViews) {
        assert.equal(view.buffer, 0);
        assert.equal(view.byteOffset % 4, 0);
        assert.ok(view.byteOffset + view.byteLength <= bin.length);
    }

    function payload(i) {
        const { byteOffset, byteLength } = doc.bufferViews[i];
        return bin.subarray(byteOffset, byteOffset + byteLength);
    }
    function values(i) {
        const { componentType, type, count, bufferView } = doc.accessors[i];
        const data = payload(bufferView);
        const stride = componentType === 5123 ? 2 : 4;
        const n = count * { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
        assert.equal(data.length, n * stride);
        return Array.from({ length: n }, (_, k) => {
            if (componentType === 5126) return data.readFloatLE(k * 4);
            if (componentType === 5123) return data.readUInt16LE(k * 2);
            assert.equal(componentType, 5125);
            return data.readUInt32LE(k * 4);
        });
    }
    return { doc, payload, values };
}

test('physical transmission carries coverage and the interface index independently through the player and GLB', async () => {
    const p = emptyProject();
    p.meshes.lens = {
        kind: 'revolve',
        axis: 'z',
        profile: [
            [0, -0.2],
            [1, 0],
            [0.91, 0.1],
            [0, 0.25],
        ],
    };
    const surface = { color: '#eeeedd', roughness: 0.08 };
    p.materials = {
        clear: { ...surface, transmission: 1, ior: 1.55 },
        attenuated: { ...surface, transmission: 0.36, opacity: 0.68 },
        opaque: surface,
    };
    p.scenes.main.nodes = Object.fromEntries(
        Object.keys(p.materials).map((material, i) => [
            material,
            { mesh: 'lens', material, position: [i * 2, 0, 0] },
        ])
    );
    const compiled = await compileProject(p);
    assert.deepEqual(packProject(compiled).materials, p.materials);
    const { doc } = decode(exportGlb(compiled));
    const [clear, attenuated, opaque] = doc.materials;
    assert.ok(doc.extensionsUsed.includes('KHR_materials_transmission'));
    assert.ok(doc.extensionsUsed.includes('KHR_materials_ior'));
    assert.deepEqual(clear.extensions, {
        KHR_materials_transmission: { transmissionFactor: 1 },
        KHR_materials_ior: { ior: 1.55 },
    });
    assert.equal(clear.alphaMode, undefined);
    assert.equal(clear.pbrMetallicRoughness.baseColorFactor[3], 1);
    assert.equal(attenuated.alphaMode, 'BLEND');
    assert.equal(attenuated.pbrMetallicRoughness.baseColorFactor[3], 0.68);
    assert.deepEqual(attenuated.extensions, {
        KHR_materials_transmission: { transmissionFactor: 0.36 },
    });
    assert.equal(opaque.extensions, undefined);
    for (const invalid of [
        { ior: 1.4 },
        { transmission: -0.01 },
        { transmission: 1.01 },
        { transmission: 1, ior: 0.99 },
        { transmission: 0.4, ior: 3.01 },
        { transmission: 1, unlit: true },
        { transmission: 1, water: {} },
    ]) {
        p.materials.clear = { ...surface, ...invalid };
        await assert.rejects(compileProject(p), /ior|transmission|lit solid/);
    }
});

function near(a, b) {
    assert.ok(Math.abs(a - b) < 1e-6, a + ' differs from ' + b);
}

function rgb(png, size) {
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    let offset = 8;
    const blocks = [];
    for (const type of ['IHDR', 'IDAT', 'IEND']) {
        const length = png.readUInt32BE(offset);
        const end = offset + 8 + length;
        assert.equal(png.subarray(offset + 4, offset + 8).toString(), type);
        assert.equal(crc32(png.subarray(offset + 4, end)), png.readUInt32BE(end));
        if (type === 'IHDR') {
            assert.equal(png.readUInt32BE(offset + 8), size);
            assert.equal(png.readUInt32BE(offset + 12), size);
            assert.equal(png[offset + 16], 8);
            assert.equal(png[offset + 17], 2);
        }
        if (type === 'IDAT') blocks.push(png.subarray(offset + 8, end));
        offset = end + 4;
    }
    assert.equal(offset, png.length);
    const rows = inflateSync(Buffer.concat(blocks));
    const stride = size * 3 + 1;
    assert.equal(rows.length, stride * size);
    const result = [];
    for (let i = 0; i < rows.length; i += stride) {
        assert.equal(rows[i], 0);
        result.push(rows.subarray(i + 1, i + stride));
    }
    return Buffer.concat(result);
}

test('standalone binary stores one selected scene and preserves hierarchy, winding and shared geometry', async () => {
    const p = emptyProject();
    p.meshes.form = { kind: 'box', size: [2, 3, 4] };
    p.materials.white = { color: '#ffffff' };
    p.materials.blue = { color: '#0033ff' };
    p.models.unit = { nodes: { part: { mesh: 'form', material: 'blue' } } };
    p.scenes.main.nodes = {
        group: { position: [1, 2, 3], rotation: [Math.PI / 2, Math.PI / 2, 0] },
        row: {
            parent: 'group',
            model: 'unit',
            repeat: { kind: 'line', count: 2, step: [1, 0, 0] },
        },
        third: { mesh: 'form', material: 'white' },
        omitted: { hidden: true, model: 'unit' },
    };
    p.scenes.spare = {
        nodes: { unused: { mesh: 'form' } },
        camera: { position: [0, 0, 1], target: [0, 0, 0] },
    };
    const compiled = await compileProject(p);
    const before = structuredClone(compiled);
    const bytes = exportGlb(compiled);
    assert.deepEqual(compiled, before);
    assert.deepEqual(bytes, exportGlb(compiled, 'main'));
    const { doc, values } = decode(bytes);
    assert.equal(doc.scenes.length, 1);
    assert.equal(doc.scenes[0].name, 'main');
    const group = doc.nodes.find((n) => n.name === 'group');
    assert.deepEqual(group.translation, [1, 2, 3]);
    group.rotation.forEach((v, i) => near(v, [0.5, 0.5, -0.5, 0.5][i]));
    const row = group.children.map((i) => doc.nodes[i]);
    assert.deepEqual(
        row.map((n) => n.name),
        ['row@0', 'row@1']
    );
    const children = row.map((n) => doc.nodes[n.children[0]]);
    assert.equal(children[0].mesh, children[1].mesh);
    assert.equal(
        doc.nodes.some((n) => n.name.includes('omitted') || n.name === 'unused'),
        false
    );
    assert.equal(doc.meshes.length, 2);
    const [a, b] = doc.meshes.map((m) => m.primitives[0]);
    assert.notEqual(a.material, b.material);
    assert.deepEqual(a.attributes, b.attributes);
    assert.equal(a.indices, b.indices);
    assert.deepEqual(values(a.indices), compiled.meshes.form.indices);
    assert.deepEqual(values(a.attributes.POSITION), compiled.meshes.form.positions);
    assert.deepEqual(doc.accessors[a.attributes.POSITION].max, [1, 1.5, 2]);
    assert.deepEqual(doc.accessors[a.attributes.POSITION].min, [-1, -1.5, -2]);
    assert.equal(decode(exportGlb(compiled, 'spare')).doc.scenes[0].name, 'spare');
    assert.throws(() => exportGlb(compiled, 'constructor'));
});

test('one embedded multi-block PNG preserves exact RGB, PBR values, alpha and UV tiling', async () => {
    const p = emptyProject();
    p.meshes.ball = { kind: 'sphere', radius: 1 };
    p.textures.pattern = { kind: 'tiles', size: 256, colors: ['#aabbcc', '#112233'] };
    p.materials.matte = {
        color: '#808080',
        texture: 'pattern',
        uvScale: 3,
        roughness: 0.5,
        metallic: 0.4,
        opacity: 0.7,
        emission: '#ff0000',
        energy: 2,
        doubleSided: true,
    };
    p.materials.flat = { color: '#ffffff', texture: 'pattern', unlit: true };
    p.scenes.main.nodes = {
        a: { mesh: 'ball', material: 'matte' },
        b: { mesh: 'ball', material: 'flat' },
    };
    const result = await compileProject(p);
    const { doc, payload } = decode(exportGlb(result));
    assert.equal(doc.images.length, 1);
    assert.equal(doc.images[0].mimeType, 'image/png');
    assert.equal(doc.images[0].uri, undefined);
    assert.deepEqual(
        rgb(payload(doc.images[0].bufferView), 256),
        Buffer.from(result.textures.pattern.data)
    );
    const [mat, flat] = doc.materials;
    assert.equal(mat.alphaMode, 'BLEND');
    assert.equal(mat.doubleSided, true);
    assert.deepEqual(mat.emissiveFactor, [1, 0, 0]);
    assert.equal(mat.extensions.KHR_materials_emissive_strength.emissiveStrength, 2);
    const pbr = mat.pbrMetallicRoughness;
    assert.equal(pbr.roughnessFactor, 0.5);
    assert.equal(pbr.metallicFactor, 0.4);
    near(pbr.baseColorFactor[0], 0.2158605);
    near(pbr.baseColorFactor[3], 0.7);
    assert.deepEqual(pbr.baseColorTexture.extensions.KHR_texture_transform.scale, [3, 3]);
    assert.equal(pbr.baseColorTexture.index, flat.pbrMetallicRoughness.baseColorTexture.index);
    assert.deepEqual(flat.extensions.KHR_materials_unlit, {});
});

test('camera and lights survive a stage with no binary attributes', async () => {
    const p = emptyProject();
    p.scenes.main.nodes.light = { light: { range: 2, energy: 3, color: '#ff0000' } };
    p.scenes.main.camera = { position: [1, 0, 0], target: [0, 0, 0], orthographic: 12 };
    const { doc } = decode(exportGlb(await compileProject(p)));
    assert.equal(doc.buffers, undefined);
    const lights = doc.extensions.KHR_lights_punctual.lights;
    assert.deepEqual(lights[0], { type: 'point', range: 2, intensity: 3, color: [1, 0, 0] });
    assert.equal(lights[1].type, 'directional');
    assert.equal(doc.cameras[0].orthographic.ymag, 6);
    const camera = doc.nodes.find((n) => n.camera === 0);
    near(camera.rotation[1], Math.SQRT1_2);
    near(camera.rotation[3], Math.SQRT1_2);
});

test('animation retains full turns, cubic tangents, step keys and the last hold', async () => {
    const p = emptyProject();
    p.scenes.main.nodes.arm = {};
    p.clips.wave = {
        duration: 3,
        tracks: [
            {
                node: 'arm',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [2, 0, 2 * Math.PI, 0],
                ],
            },
            {
                node: 'arm',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, 0, 0, 0],
                    [0.5, 1, 1, 1],
                    [2, 3, 2, 1],
                ],
            },
            {
                node: 'arm',
                property: 'scale',
                interpolation: 'step',
                keys: [
                    [0, 1, 1, 1],
                    [1, 0.5, 1, 1],
                ],
            },
        ],
    };
    p.scenes.main.clips = ['wave'];
    const { doc, values } = decode(exportGlb(await compileProject(p)));
    const { channels, samplers } = doc.animations[0];
    assert.deepEqual(
        channels.map((c) => c.target.path),
        ['rotation', 'translation', 'scale']
    );
    const [spin, move, scale] = samplers;
    const times = values(spin.input),
        q = values(spin.output);
    near(q[times.indexOf(1) * 4 + 1], 1);
    near(q[times.indexOf(2) * 4 + 3], -1);
    assert.equal(move.interpolation, 'CUBICSPLINE');
    assert.deepEqual(values(move.input), [0, 0.5, 2, 3]);
    const v = values(move.output);
    assert.deepEqual(v.slice(9, 12), [3, 2, 1]);
    near(v[15], 1);
    assert.deepEqual(v.slice(-9), [0, 0, 0, 3, 2, 1, 0, 0, 0]);
    assert.equal(scale.interpolation, 'STEP');
    assert.deepEqual(values(scale.input), [0, 1, 3]);
});

test('65536 vertices use uint32 to avoid the reserved ushort index', async () => {
    const p = emptyProject();
    p.meshes.grid = { kind: 'plane', size: [1, 1], segments: 255, rings: 255 };
    p.scenes.main.nodes.floor = { mesh: 'grid' };
    const { doc, values } = decode(exportGlb(await compileProject(p)));
    const index = doc.meshes[0].primitives[0].indices;
    assert.equal(doc.accessors[index].componentType, 5125);
    assert.ok(values(index).includes(65535));
});

test('model instances share curve buffers and preserve separate channel targets', async () => {
    const p = emptyProject();
    p.models.actuator = { nodes: { hinge: {} }, clips: ['movement'] };
    p.clips.movement = {
        duration: 1,
        tracks: [
            {
                node: 'hinge',
                property: 'rotation',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 0, 0],
                    [1, 1, 1, 1],
                ],
            },
        ],
    };
    p.scenes.main.nodes.row = {
        model: 'actuator',
        repeat: { kind: 'line', count: 6, step: [1, 0, 0] },
    };
    const { doc } = decode(exportGlb(await compileProject(p)));
    const [{ channels, samplers }] = doc.animations;
    assert.equal(samplers.length, 1);
    assert.deepEqual(
        channels.map((c) => c.sampler),
        [0, 0, 0, 0, 0, 0]
    );
    assert.deepEqual(
        channels.map((c) => doc.nodes[c.target.node].name),
        Array.from({ length: 6 }, (_, i) => 'row@' + i + '/hinge')
    );
});
