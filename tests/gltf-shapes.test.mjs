import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject } from '../src/compile.ts';
import { emptyProject } from '../src/project.ts';
import { exportGlb } from '../src/gltf.ts';

function shapes() {
    const p = emptyProject();
    const sheet = { kind: 'mesh', indices: [0, 1, 2], uvs: [0, 0, 1, 0, 0, 1] };
    p.meshes.flat = { ...sheet, positions: [1, 0, 0, 0, 1, 0, 0, 0, 0] };
    p.meshes.curl = { ...sheet, positions: [2, 0, 0, 0, 1, 1, 0, 0, 0], uvs: [1, 1, 0, 1, 1, 0] };
    p.meshes.fold = { ...sheet, positions: [0.6, 0, 0.2, 0, 1, 0, 0, 0, 0] };
    return p;
}

function rig() {
    const p = shapes();
    p.skins = { flat: { bones: [{ start: [0, 0, 0], radius: 3 }] } };
    p.models.leaf = {
        nodes: {
            sheet: {
                mesh: 'flat',
                joints: ['stem'],
                morph: { targets: ['curl', 'fold'], weights: [0, 0.25] },
            },
            stem: { parent: 'sheet' },
        },
        clips: ['wind'],
    };
    p.clips.wind = {
        duration: 3,
        tracks: [
            {
                node: 'sheet',
                property: 'weights',
                interpolation: 'smooth',
                keys: [
                    [0, 0.5, 0],
                    [2, 0.25, 0.75],
                ],
            },
            { node: 'sheet', property: 'position', keys: [[0, 3, 0, 0]] },
            { node: 'stem', property: 'rotation', keys: [[0, 0, 0, Math.PI / 2]] },
        ],
    };
    p.scenes.main.nodes = {
        row: { model: 'leaf', repeat: { kind: 'line', count: 2, step: [4, 0, 0] } },
        still: { mesh: 'flat', morph: { targets: ['curl', 'fold'] } },
        unseen: { model: 'leaf', hidden: true },
    };
    return p;
}

function decode(bytes) {
    const file = Buffer.from(bytes);
    const end = 20 + file.readUInt32LE(12);
    const doc = JSON.parse(file.subarray(20, end).toString());
    const bin = file.subarray(end + 8);
    function get(i) {
        const { componentType, bufferView, type, count } = doc.accessors[i];
        const { byteOffset, byteLength } = doc.bufferViews[bufferView];
        const n = count * { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
        if (componentType === 5121) return [...bin.subarray(byteOffset, byteOffset + n)];
        assert.equal(componentType, 5126);
        assert.equal(byteLength, 4 * n);
        return Array.from({ length: n }, (_, k) => bin.readFloatLE(byteOffset + 4 * k));
    }
    const node = (name) => doc.nodes.find((n) => n.name === name);
    const mesh = (name) => doc.meshes[node(name).mesh];
    const primitive = (name) => mesh(name).primitives[0];
    function track(name, path) {
        const [{ channels, samplers }] = doc.animations;
        const { sampler } = channels.find(
            ({ target }) => doc.nodes[target.node].name === name && target.path === path
        );
        return samplers[sampler];
    }
    return { doc, get, node, mesh, primitive, track };
}

function near(a, b) {
    assert.equal(a.length, b.length);
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${v} != ${b[i]} at ${i}`));
}

test('shape keys reuse local deltas, preserve base UVs and vary rest weights per instance', async () => {
    const p = shapes();
    p.materials.gold = { color: '#ffee44' };
    const targets = ['curl', 'fold'];
    p.scenes.main.nodes = {
        bent: { mesh: 'flat', morph: { targets, weights: [0.6, 0.2] } },
        rest: { mesh: 'flat', morph: { targets } },
        reverse: { mesh: 'flat', morph: { targets: targets.toReversed() } },
        tinted: { mesh: 'flat', morph: { targets }, material: 'gold' },
        basic: { mesh: 'flat' },
        other: { mesh: 'fold', morph: { targets: ['curl'] } },
    };
    const compiled = await compileProject(p);
    const { doc, get, node, mesh, primitive } = decode(exportGlb(compiled));
    assert.deepEqual(node('bent').weights, [0.6, 0.2]);
    assert.deepEqual(node('rest').weights, [0, 0]);
    assert.equal(mesh('bent'), mesh('rest'));
    assert.equal(primitive('basic').targets, undefined);
    assert.equal(node('basic').weights, undefined);
    assert.equal(node('curl'), undefined);
    assert.deepEqual(mesh('bent').extras.targetNames, targets);
    assert.deepEqual(mesh('reverse').extras.targetNames, targets.toReversed());
    const base = primitive('bent');
    assert.equal(base.indices, primitive('basic').indices);
    assert.deepEqual(base.attributes, primitive('basic').attributes);
    near(get(base.attributes.TEXCOORD_0), p.meshes.flat.uvs);
    assert.deepEqual(primitive('reverse').targets, base.targets.toReversed());
    assert.deepEqual(primitive('tinted').targets, base.targets);
    assert.notEqual(primitive('tinted').material, base.material);
    assert.notEqual(primitive('other').targets[0].POSITION, base.targets[0].POSITION);
    for (const [j, key] of base.targets.entries()) {
        assert.deepEqual(Object.keys(key).sort(), ['NORMAL', 'POSITION']);
        const target = compiled.meshes[targets[j]];
        for (const [attribute, expected] of [
            ['POSITION', target.positions],
            ['NORMAL', target.normals],
        ]) {
            const delta = get(key[attribute]);
            assert.ok(delta.some((v) => v !== 0));
            near(
                get(base.attributes[attribute]).map((v, i) => v + delta[i]),
                expected
            );
        }
        const { min, max } = doc.accessors[key.POSITION];
        for (let axis = 0; axis < 3; axis++) {
            const values = get(key.POSITION).filter((_, i) => i % 3 === axis);
            assert.equal(min[axis], Math.min(...values));
            assert.equal(max[axis], Math.max(...values));
        }
    }
});

test('repeated skinned models morph before joint motion and reuse smooth weight curves', async () => {
    const { doc, node, primitive, get, track } = decode(exportGlb(await compileProject(rig())));
    const [{ channels, samplers }] = doc.animations;
    assert.equal(channels.length, 6);
    assert.equal(samplers.length, 3);
    const pivot = 'row@0/sheet',
        draw = pivot + '#skin',
        stem = 'row@0/stem';
    assert.equal(node(pivot).mesh, undefined);
    assert.equal(node(pivot).weights, undefined);
    assert.deepEqual(node(draw).weights, [0, 0.25]);
    assert.deepEqual(primitive(draw).targets, primitive('still').targets);
    assert.equal(node(draw).mesh, node('row@1/sheet#skin').mesh);
    assert.notEqual(node(draw).skin, node('row@1/sheet#skin').skin);
    const weight = track(draw, 'weights');
    assert.equal(weight, track('row@1/sheet#skin', 'weights'));
    assert.equal(weight.interpolation, 'CUBICSPLINE');
    assert.equal(doc.accessors[weight.output].type, 'SCALAR');
    near(get(weight.input), [0, 2, 3]);
    const values = get(weight.output);
    near(values, [0, 0, 0.5, 0, 0, 0, 0, 0, 0.25, 0.75, 0, 0, 0, 0, 0.25, 0.75, 0, 0]);
    // Zero-derivative Hermite at 0.5 s, a quarter of the two-second segment.
    const blend = 0.25 ** 2 * (3 - 2 * 0.25);
    near(
        [0, 1].map((i) => (1 - blend) * values[i + 2] + blend * values[i + 8]),
        [0.4609375, 0.1171875]
    );

    const { attributes, targets } = primitive(draw);
    const skin = doc.skins[node(draw).skin];
    assert.equal(doc.nodes[skin.joints[get(attributes.JOINTS_0)[0]]], node(stem));
    assert.equal(get(attributes.WEIGHTS_0)[0], 1);
    near(get(skin.inverseBindMatrices), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    // First pose differs from the rest pose. Reconstruct the first vertex from the GLB.
    const [x, y, z] = get(attributes.POSITION)
        .slice(0, 3)
        .map((v, i) => targets.reduce((n, t, k) => n + get(t.POSITION)[i] * values[2 + k], v));
    const [qx, qy, qz, qw] = get(track(stem, 'rotation').output);
    near([qx, qy], [0, 0]);
    const cos = 1 - 2 * qz * qz,
        sin = 2 * qz * qw;
    const [tx, ty, tz] = get(track(pivot, 'translation').output);
    near([tx + x * cos - y * sin, ty + x * sin + y * cos, tz + z], [3, 1.5, 0]);
});

test('one to eight shape weights pack as scalar samples and hold until the clip ends', async () => {
    const p = shapes();
    const targets = Array.from({ length: 8 }, (_, i) => 'shape' + i);
    for (const [i, t] of targets.entries()) {
        p.meshes[t] = { ...p.meshes.flat, positions: [2 + i, 0, 0, 0, 1, 0, 0, 0, 0] };
    }
    const start = [1, 0, 0, 0, 0, 0, 0, 0],
        end = start.toReversed();
    p.scenes.main.nodes = {
        one: { mesh: 'flat', morph: { targets: ['curl'] } },
        many: { mesh: 'flat', morph: { targets } },
    };
    p.clips.mix = {
        duration: 4,
        tracks: [
            {
                node: 'one',
                property: 'weights',
                interpolation: 'step',
                keys: [
                    [0, 1],
                    [1, 0.5],
                ],
            },
            {
                node: 'many',
                property: 'weights',
                keys: [
                    [0, ...start],
                    [1, ...end],
                ],
            },
        ],
    };
    p.scenes.main.clips = ['mix'];
    const { doc, get, track } = decode(exportGlb(await compileProject(p)));
    const single = track('one', 'weights'),
        multi = track('many', 'weights');
    assert.equal(single.interpolation, 'STEP');
    assert.equal(multi.interpolation, 'LINEAR');
    for (const { input, output } of [single, multi]) {
        assert.equal(doc.accessors[output].type, 'SCALAR');
        near(get(input), [0, 1, 4]);
    }
    near(get(single.output), [1, 0.5, 0.5]);
    near(get(multi.output), [...start, ...end, ...end]);
});
